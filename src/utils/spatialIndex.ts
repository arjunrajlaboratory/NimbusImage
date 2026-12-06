import RBush from "rbush";
import { hashString, selectStableSubset } from "@/utils/stableSubset";

export interface IBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface IViewportSelectionResult {
  inViewportTotal: number;
  visibleInViewport: string[];
  visibleMargin: string[];
  visibleOutside: string[];
}

export function frameKeyForLocation(location: {
  XY: number;
  Z: number;
  Time: number;
}): string {
  return `${location.XY}:${location.Z}:${location.Time}`;
}

interface SpatialItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
  hash: number;
  frameKey?: string;
  // Position in `byFrame.get(frameKey)` when multi-frame tracking is active,
  // enabling O(1) swap-remove on remove/upsert. `-1` when unused.
  frameIdx: number;
}

// Below this size a direct Array.prototype.sort avoids allocating the 256 KB
// radix histogram buffer; above it, 2-pass 16-bit radix sort is O(N) (~15 ms
// at 709K vs ~200 ms for comparison sort).
const RADIX_SORT_THRESHOLD = 4096;

// On multi-frame datasets, scanning a single frame's compact SpatialItem[]
// directly (reading inline minX/minY/hash with zero Map.get lookups) beats
// searching a dataset-wide RBush or scanning a dataset-wide hash-sorted array
// when the frame holds at most this many items (e.g. 7K/frame in a 100-frame
// 700K-stub timelapse: <1 ms vs ~125 ms scanning all 700K across 100 frames).
const FRAME_DIRECT_SCAN_THRESHOLD = 20_000;

function sortSpatialItemsByHash(items: SpatialItem[]): SpatialItem[] {
  const n = items.length;
  if (n <= 1) {
    return items;
  }
  if (n < RADIX_SORT_THRESHOLD) {
    items.sort((a, b) => {
      const diff = a.hash - b.hash;
      if (diff !== 0) return diff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return items;
  }

  const RADIX = 65536;
  const MASK = RADIX - 1;
  const counts = new Int32Array(RADIX);
  const scratch: SpatialItem[] = new Array(n);

  // Pass 1: low 16 bits
  for (let i = 0; i < n; i++) {
    counts[items[i].hash & MASK] += 1;
  }
  let sum = 0;
  for (let i = 0; i < RADIX; i++) {
    const c = counts[i];
    counts[i] = sum;
    sum += c;
  }
  for (let i = 0; i < n; i++) {
    const item = items[i];
    scratch[counts[item.hash & MASK]++] = item;
  }

  // Pass 2: high 16 bits (unsigned right shift so bit 31 never sign-extends)
  counts.fill(0);
  for (let i = 0; i < n; i++) {
    counts[scratch[i].hash >>> 16] += 1;
  }
  sum = 0;
  for (let i = 0; i < RADIX; i++) {
    const c = counts[i];
    counts[i] = sum;
    sum += c;
  }
  for (let i = 0; i < n; i++) {
    const item = scratch[i];
    items[counts[item.hash >>> 16]++] = item;
  }

  // Pass 3: break any 32-bit hash collisions by ascending id (matching `<`/`>`
  // in selectStableSubset).
  for (let i = 1; i < n; i++) {
    if (items[i].hash === items[i - 1].hash) {
      const current = items[i];
      let j = i - 1;
      while (
        j >= 0 &&
        items[j].hash === current.hash &&
        items[j].id > current.id
      ) {
        items[j + 1] = items[j];
        j -= 1;
      }
      items[j + 1] = current;
    }
  }
  return items;
}

export class AnnotationSpatialIndex {
  private tree: RBush<SpatialItem> = new RBush<SpatialItem>();
  private itemById: Map<string, SpatialItem> = new Map();
  // Lazily built array of all indexed items sorted by ascending (hash, id).
  // Invalidated on any mutation. Lets sparse zoomed-in views pick off-screen
  // preload annotations in O(remaining) instead of scanning all ~700K stubs,
  // and lets zoomed-out views collect the lowest-hash subset in a single pass.
  private sortedByHash: SpatialItem[] | null = null;
  // Bounding box of all indexed items when known and finite. Conservatively
  // invalidated on boundary removals / non-finite coordinates and healed on
  // demand in recomputeBounds() (with `hasNonFinite` short-circuiting repeated
  // scans while any non-finite item remains indexed).
  private boundsMinX = Infinity;
  private boundsMinY = Infinity;
  private boundsMaxX = -Infinity;
  private boundsMaxY = -Infinity;
  private boundsValid = true;
  private hasNonFinite = false;
  // Frame bucketing: null on single-frame datasets (0 extra bytes) where
  // `singleFrameKey` records the shared frame. Materialized only once >1
  // distinct frame exists so multi-frame queries scope to the current frame.
  private byFrame: Map<string, SpatialItem[]> | null = null;
  private singleFrameKey: string | null = null;
  private hasUnkeyedItems = false;

  get size(): number {
    return this.itemById.size;
  }

  getHash(id: string): number {
    return this.itemById.get(id)?.hash ?? hashString(id);
  }

  private rebuildByFrame(): void {
    const byFrame = new Map<string, SpatialItem[]>();
    for (const item of this.itemById.values()) {
      if (item.frameKey !== undefined) {
        let bucket = byFrame.get(item.frameKey);
        if (!bucket) {
          bucket = [];
          byFrame.set(item.frameKey, bucket);
        }
        item.frameIdx = bucket.length;
        bucket.push(item);
      } else {
        item.frameIdx = -1;
      }
    }
    this.byFrame = byFrame;
  }

  bulkLoad(
    items: { id: string; x: number; y: number; frameKey?: string }[],
  ): void {
    this.tree = new RBush<SpatialItem>();
    this.itemById = new Map();
    this.sortedByHash = null;
    this.byFrame = null;
    this.singleFrameKey = null;
    this.hasUnkeyedItems = false;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let boundsValid = true;
    let firstFrameKey: string | undefined;
    let hasMultipleFrames = false;
    let hasUnkeyed = false;
    // Skip non-finite points when loading RBush: a single NaN poisons parent
    // node bboxes via Math.min/Math.max and makes tree.search miss valid items.
    // Non-finite entries remain in itemById (and sortedByHash/byFrame) as
    // outside items.
    const treeItems: SpatialItem[] = [];
    for (let i = 0; i < items.length; i++) {
      const { id, x, y, frameKey } = items[i];
      const item: SpatialItem = {
        minX: x,
        minY: y,
        maxX: x,
        maxY: y,
        id,
        hash: hashString(id),
        frameKey,
        frameIdx: -1,
      };
      this.itemById.set(id, item);
      if (frameKey === undefined) {
        hasUnkeyed = true;
      } else if (firstFrameKey === undefined) {
        firstFrameKey = frameKey;
      } else if (frameKey !== firstFrameKey) {
        hasMultipleFrames = true;
      }
      if (Number.isFinite(x) && Number.isFinite(y)) {
        treeItems.push(item);
        if (boundsValid) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      } else {
        boundsValid = false;
      }
    }
    this.boundsMinX = minX;
    this.boundsMinY = minY;
    this.boundsMaxX = maxX;
    this.boundsMaxY = maxY;
    this.boundsValid = boundsValid;
    this.hasNonFinite = !boundsValid;
    this.hasUnkeyedItems = hasUnkeyed;
    if (hasMultipleFrames) {
      this.rebuildByFrame();
    } else if (!hasUnkeyed && firstFrameKey !== undefined) {
      this.singleFrameKey = firstFrameKey;
    }
    this.tree.load(treeItems);
  }

  insert(id: string, x: number, y: number, frameKey?: string): void {
    // Upsert: drop any existing node for this id first so re-inserting can't
    // orphan the old RBush node (itemById would then point only at the new one,
    // making the stale node un-removable and queryable forever — Finding 5).
    const existing = this.itemById.get(id);
    const resolvedFrameKey =
      frameKey !== undefined ? frameKey : existing?.frameKey;
    if (existing) {
      this.remove(id);
    }
    const item: SpatialItem = {
      minX: x,
      minY: y,
      maxX: x,
      maxY: y,
      id,
      hash: existing ? existing.hash : hashString(id),
      frameKey: resolvedFrameKey,
      frameIdx: -1,
    };
    const isFinitePoint = Number.isFinite(x) && Number.isFinite(y);
    if (isFinitePoint) {
      this.tree.insert(item);
    }
    this.itemById.set(id, item);
    this.sortedByHash = null;
    if (!isFinitePoint) {
      this.hasNonFinite = true;
      this.boundsValid = false;
    } else if (this.boundsValid) {
      if (x < this.boundsMinX) this.boundsMinX = x;
      if (x > this.boundsMaxX) this.boundsMaxX = x;
      if (y < this.boundsMinY) this.boundsMinY = y;
      if (y > this.boundsMaxY) this.boundsMaxY = y;
    }
    if (resolvedFrameKey === undefined) {
      this.hasUnkeyedItems = true;
      this.singleFrameKey = null;
    } else if (this.byFrame !== null) {
      let bucket = this.byFrame.get(resolvedFrameKey);
      if (!bucket) {
        bucket = [];
        this.byFrame.set(resolvedFrameKey, bucket);
      }
      item.frameIdx = bucket.length;
      bucket.push(item);
    } else if (this.itemById.size === 1) {
      this.singleFrameKey = resolvedFrameKey;
      this.hasUnkeyedItems = false;
    } else if (
      !this.hasUnkeyedItems &&
      this.singleFrameKey === resolvedFrameKey
    ) {
      // Still a single-frame dataset on the same frameKey.
    } else {
      // A second distinct frame just appeared: lazily materialize per-frame buckets.
      this.singleFrameKey = null;
      this.rebuildByFrame();
    }
  }

  remove(id: string): void {
    const item = this.itemById.get(id);
    if (!item) {
      return;
    }
    const isFinitePoint =
      Number.isFinite(item.minX) && Number.isFinite(item.minY);
    if (isFinitePoint) {
      this.tree.remove(item);
    }
    if (
      this.byFrame !== null &&
      item.frameKey !== undefined &&
      item.frameIdx >= 0
    ) {
      const bucket = this.byFrame.get(item.frameKey);
      if (bucket) {
        const lastIdx = bucket.length - 1;
        const idx = item.frameIdx;
        if (idx !== lastIdx) {
          const lastItem = bucket[lastIdx];
          bucket[idx] = lastItem;
          lastItem.frameIdx = idx;
        }
        bucket.pop();
        if (bucket.length === 0) {
          this.byFrame.delete(item.frameKey);
        }
      }
      item.frameIdx = -1;
    }
    this.itemById.delete(id);
    this.sortedByHash = null;
    if (this.itemById.size === 0) {
      this.boundsMinX = Infinity;
      this.boundsMinY = Infinity;
      this.boundsMaxX = -Infinity;
      this.boundsMaxY = -Infinity;
      this.boundsValid = true;
      this.hasNonFinite = false;
      this.byFrame = null;
      this.singleFrameKey = null;
      this.hasUnkeyedItems = false;
    } else if (!isFinitePoint) {
      // A non-finite item was removed; clear hasNonFinite so recomputeBounds()
      // can check whether any other non-finite items remain and heal bounds.
      this.hasNonFinite = false;
      this.boundsValid = false;
    } else if (
      item.minX <= this.boundsMinX ||
      item.minX >= this.boundsMaxX ||
      item.minY <= this.boundsMinY ||
      item.minY >= this.boundsMaxY
    ) {
      this.boundsValid = false;
    }
  }

  private recomputeBounds(items?: Iterable<SpatialItem>): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const item of items ?? this.itemById.values()) {
      const { minX: x, minY: y } = item;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        this.hasNonFinite = true;
        this.boundsValid = false;
        return;
      }
    }
    this.boundsMinX = minX;
    this.boundsMinY = minY;
    this.boundsMaxX = maxX;
    this.boundsMaxY = maxY;
    this.hasNonFinite = false;
    this.boundsValid = true;
  }

  private getSortedByHash(): SpatialItem[] {
    if (this.sortedByHash === null) {
      const items = Array.from(this.itemById.values());
      if (!this.boundsValid && !this.hasNonFinite) {
        this.recomputeBounds(items);
      }
      this.sortedByHash = sortSpatialItemsByHash(items);
    }
    return this.sortedByHash;
  }

  private boxContainsAll(box: IBoundingBox): boolean {
    if (this.itemById.size === 0 || this.hasNonFinite) {
      return false;
    }
    if (!this.boundsValid) {
      this.recomputeBounds();
      if (!this.boundsValid) {
        return false;
      }
    }
    return (
      box.minX <= this.boundsMinX &&
      box.maxX >= this.boundsMaxX &&
      box.minY <= this.boundsMinY &&
      box.maxY >= this.boundsMaxY
    );
  }

  private selectFromFrameItems(
    frameItems: SpatialItem[],
    matches: (id: string) => boolean,
    innerBox: IBoundingBox | null,
    outerBox: IBoundingBox | null,
    limit: number,
  ): IViewportSelectionResult {
    if (!innerBox || !outerBox) {
      const inViewportItems: SpatialItem[] = [];
      const inViewportIds: string[] = [];
      for (let i = 0; i < frameItems.length; i++) {
        const item = frameItems[i];
        if (matches(item.id)) {
          inViewportItems.push(item);
          inViewportIds.push(item.id);
        }
      }
      return {
        inViewportTotal: inViewportIds.length,
        visibleInViewport: selectStableSubset(
          inViewportIds,
          limit,
          (_id, i) => inViewportItems[i].hash,
        ),
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    const inViewportItems: SpatialItem[] = [];
    const inViewportIds: string[] = [];
    const ringItems: SpatialItem[] = [];
    const ringIds: string[] = [];
    const outsideItems: SpatialItem[] = [];
    const outsideIds: string[] = [];

    const { minX: inMinX, minY: inMinY, maxX: inMaxX, maxY: inMaxY } = innerBox;
    const {
      minX: outMinX,
      minY: outMinY,
      maxX: outMaxX,
      maxY: outMaxY,
    } = outerBox;

    for (let i = 0; i < frameItems.length; i++) {
      const item = frameItems[i];
      if (!matches(item.id)) {
        continue;
      }
      const { minX, minY } = item;
      if (
        minX >= inMinX &&
        minX <= inMaxX &&
        minY >= inMinY &&
        minY <= inMaxY
      ) {
        inViewportItems.push(item);
        inViewportIds.push(item.id);
      } else if (
        minX >= outMinX &&
        minX <= outMaxX &&
        minY >= outMinY &&
        minY <= outMaxY
      ) {
        ringItems.push(item);
        ringIds.push(item.id);
      } else {
        outsideItems.push(item);
        outsideIds.push(item.id);
      }
    }

    const inViewportTotal = inViewportIds.length;
    if (inViewportTotal >= limit) {
      return {
        inViewportTotal,
        visibleInViewport: selectStableSubset(
          inViewportIds,
          limit,
          (_id, i) => inViewportItems[i].hash,
        ),
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    let remaining = limit - inViewportTotal;
    if (ringIds.length >= remaining) {
      return {
        inViewportTotal,
        visibleInViewport: inViewportIds,
        visibleMargin: selectStableSubset(
          ringIds,
          remaining,
          (_id, i) => ringItems[i].hash,
        ),
        visibleOutside: [],
      };
    }

    remaining -= ringIds.length;
    return {
      inViewportTotal,
      visibleInViewport: inViewportIds,
      visibleMargin: ringIds,
      visibleOutside: selectStableSubset(
        outsideIds,
        remaining,
        (_id, i) => outsideItems[i].hash,
      ),
    };
  }

  splitByViewport(
    currentFrameIds: string[],
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ): { inViewportIds: string[]; outOfViewportIds: string[] } {
    const inViewport = this.tree.search({ minX, minY, maxX, maxY });
    const inViewportSet = new Set<string>();
    for (const item of inViewport) {
      inViewportSet.add(item.id);
    }

    const inViewportIds: string[] = [];
    const outOfViewportIds: string[] = [];
    for (const id of currentFrameIds) {
      if (inViewportSet.has(id)) {
        inViewportIds.push(id);
      } else {
        outOfViewportIds.push(id);
      }
    }
    return { inViewportIds, outOfViewportIds };
  }

  /**
   * Classify `currentFrameIds` against TWO nested boxes in a single pass:
   *   - `inViewport`: inside the inner (unexpanded) box — the region the user sees
   *   - `ring`: inside the outer (expanded) box but NOT the inner — the pan-preload margin
   *   - `outside`: outside the outer box
   * The inner box must be contained in the outer box (it always is here: the outer
   * is the inner expanded by 50% each side). This replaces two `splitByViewport`
   * calls plus a caller-side set-difference with one iteration over
   * `currentFrameIds`, using the already-indexed point coordinates directly
   * instead of running two tree searches and building two full result sets.
   * That matters on the hot visibility-update path at ~700K.
   */
  partitionByViewports(
    currentFrameIds: string[],
    innerBox: IBoundingBox,
    outerBox: IBoundingBox,
  ): { inViewport: string[]; ring: string[]; outside: string[] } {
    const inViewport: string[] = [];
    const ring: string[] = [];
    const outside: string[] = [];
    for (const id of currentFrameIds) {
      const item = this.itemById.get(id);
      if (!item) {
        outside.push(id);
        continue;
      }
      // SpatialItem entries are points: bulkLoad and insert always set
      // minX === maxX and minY === maxY.
      const { minX, minY } = item;
      if (
        minX >= innerBox.minX &&
        minX <= innerBox.maxX &&
        minY >= innerBox.minY &&
        minY <= innerBox.maxY
      ) {
        inViewport.push(id);
      } else if (
        minX >= outerBox.minX &&
        minX <= outerBox.maxX &&
        minY >= outerBox.minY &&
        minY <= outerBox.maxY
      ) {
        ring.push(id);
      } else {
        outside.push(id);
      }
    }
    return { inViewport, ring, outside };
  }

  /**
   * Select up to `budget` matching annotation ids in priority tiers using the
   * RBush, per-frame buckets (on multi-frame datasets), and cached hash order:
   *   1. `innerBox` (the actual viewport)
   *   2. `outerBox \ innerBox` (the pan-preload ring)
   *   3. outside `outerBox` (off-screen preload)
   *
   * Returns exact `inViewportTotal` plus the chosen ids per tier. Produces the
   * exact same tier membership and deterministic lowest-(hash, id) subsets as
   * `partitionByViewports` + `selectVisibleIds(..., selectStableSubset)`, while
   * avoiding O(N) full-dataset scans and O(N) hashing on zoomed-in pans and on
   * sparse frames of large multi-frame datasets.
   * `innerBox` must be contained in `outerBox` when both are provided.
   */
  selectVisibleByViewports(
    matches: (id: string) => boolean,
    innerBox: IBoundingBox | null,
    outerBox: IBoundingBox | null,
    budget: number,
    frameKey?: string,
  ): IViewportSelectionResult {
    if (this.itemById.size === 0) {
      return {
        inViewportTotal: 0,
        visibleInViewport: [],
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    const limit = Math.max(0, budget);
    const useFrameIndex = frameKey !== undefined && !this.hasUnkeyedItems;

    // Single-frame dataset queried for a different (empty) frame → O(1).
    if (
      useFrameIndex &&
      this.byFrame === null &&
      this.singleFrameKey !== null &&
      frameKey !== this.singleFrameKey
    ) {
      return {
        inViewportTotal: 0,
        visibleInViewport: [],
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    // Multi-frame dataset: scope directly to the current frame's bucket so
    // sparse frames (e.g. 7K/frame in a 100-frame 700K-stub timelapse) never
    // scan all 700K items across the other 99 frames.
    let frameItems: SpatialItem[] | null = null;
    if (useFrameIndex && this.byFrame !== null) {
      const bucket = this.byFrame.get(frameKey);
      if (!bucket || bucket.length === 0) {
        return {
          inViewportTotal: 0,
          visibleInViewport: [],
          visibleMargin: [],
          visibleOutside: [],
        };
      }
      frameItems = bucket;
      if (
        frameItems.length <= FRAME_DIRECT_SCAN_THRESHOLD ||
        !innerBox ||
        !outerBox ||
        this.boxContainsAll(innerBox)
      ) {
        return this.selectFromFrameItems(
          frameItems,
          matches,
          innerBox,
          outerBox,
          limit,
        );
      }
    }

    // No viewport bounds, or innerBox already covers every indexed item:
    // every matching item belongs to tier 1 (ring and outside are empty).
    if (!innerBox || !outerBox || this.boxContainsAll(innerBox)) {
      const sorted = this.getSortedByHash();
      const visibleInViewport: string[] = [];
      let inViewportTotal = 0;
      for (let i = 0; i < sorted.length; i++) {
        const id = sorted[i].id;
        if (matches(id)) {
          inViewportTotal += 1;
          if (visibleInViewport.length < limit) {
            visibleInViewport.push(id);
          }
        }
      }
      return {
        inViewportTotal,
        visibleInViewport,
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    // Tier 1: actual (unexpanded) viewport via RBush.
    const innerCandidates = this.tree.search(innerBox);
    const inViewportItems: SpatialItem[] = [];
    const inViewportIds: string[] = [];
    for (let i = 0; i < innerCandidates.length; i++) {
      const item = innerCandidates[i];
      if (frameItems !== null && item.frameKey !== frameKey) {
        continue;
      }
      if (matches(item.id)) {
        inViewportItems.push(item);
        inViewportIds.push(item.id);
      }
    }
    const inViewportTotal = inViewportIds.length;

    if (inViewportTotal >= limit) {
      return {
        inViewportTotal,
        visibleInViewport: selectStableSubset(
          inViewportIds,
          limit,
          (_id, i) => inViewportItems[i].hash,
        ),
        visibleMargin: [],
        visibleOutside: [],
      };
    }

    // Whole viewport fits; fill remainder from tier 2 (pan-preload ring).
    let remaining = limit - inViewportTotal;
    const outerCandidates = this.tree.search(outerBox);
    const ringItems: SpatialItem[] = [];
    const ringIds: string[] = [];
    for (let i = 0; i < outerCandidates.length; i++) {
      const item = outerCandidates[i];
      if (frameItems !== null && item.frameKey !== frameKey) {
        continue;
      }
      if (
        item.minX >= innerBox.minX &&
        item.minX <= innerBox.maxX &&
        item.minY >= innerBox.minY &&
        item.minY <= innerBox.maxY
      ) {
        continue;
      }
      if (matches(item.id)) {
        ringItems.push(item);
        ringIds.push(item.id);
      }
    }

    if (ringIds.length >= remaining) {
      return {
        inViewportTotal,
        visibleInViewport: inViewportIds,
        visibleMargin: selectStableSubset(
          ringIds,
          remaining,
          (_id, i) => ringItems[i].hash,
        ),
        visibleOutside: [],
      };
    }

    remaining -= ringIds.length;
    if (this.boxContainsAll(outerBox)) {
      return {
        inViewportTotal,
        visibleInViewport: inViewportIds,
        visibleMargin: ringIds,
        visibleOutside: [],
      };
    }

    // Tier 3 (off-screen preload): on a multi-frame dataset where this frame
    // holds less than half the dataset, scan just `frameItems` directly rather
    // than walking the dataset-wide hash-sorted array across all other frames.
    if (frameItems !== null && frameItems.length * 2 < this.itemById.size) {
      const outsideItems: SpatialItem[] = [];
      const outsideIds: string[] = [];
      for (let i = 0; i < frameItems.length; i++) {
        const item = frameItems[i];
        if (
          item.minX >= outerBox.minX &&
          item.minX <= outerBox.maxX &&
          item.minY >= outerBox.minY &&
          item.minY <= outerBox.maxY
        ) {
          continue;
        }
        if (matches(item.id)) {
          outsideItems.push(item);
          outsideIds.push(item.id);
        }
      }
      return {
        inViewportTotal,
        visibleInViewport: inViewportIds,
        visibleMargin: ringIds,
        visibleOutside: selectStableSubset(
          outsideIds,
          remaining,
          (_id, i) => outsideItems[i].hash,
        ),
      };
    }

    // Otherwise walk the hash-sorted index and stop as soon as `remaining`
    // matching items outside outerBox are collected.
    const sorted = this.getSortedByHash();
    const visibleOutside: string[] = [];
    for (
      let i = 0;
      i < sorted.length && visibleOutside.length < remaining;
      i++
    ) {
      const item = sorted[i];
      if (frameItems !== null && item.frameKey !== frameKey) {
        continue;
      }
      if (
        item.minX >= outerBox.minX &&
        item.minX <= outerBox.maxX &&
        item.minY >= outerBox.minY &&
        item.minY <= outerBox.maxY
      ) {
        continue;
      }
      if (matches(item.id)) {
        visibleOutside.push(item.id);
      }
    }

    return {
      inViewportTotal,
      visibleInViewport: inViewportIds,
      visibleMargin: ringIds,
      visibleOutside,
    };
  }

  queryBox(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ): Set<string> {
    const results = this.tree.search({ minX, minY, maxX, maxY });
    const ids = new Set<string>();
    for (const item of results) {
      ids.add(item.id);
    }
    return ids;
  }

  clear(): void {
    this.tree = new RBush<SpatialItem>();
    this.itemById = new Map();
    this.sortedByHash = null;
    this.boundsMinX = Infinity;
    this.boundsMinY = Infinity;
    this.boundsMaxX = -Infinity;
    this.boundsMaxY = -Infinity;
    this.boundsValid = true;
    this.hasNonFinite = false;
    this.byFrame = null;
    this.singleFrameKey = null;
    this.hasUnkeyedItems = false;
  }
}

// Module-level singleton — lives outside Vuex reactive state.
// RBush internal nodes would be corrupted by Vue's reactivity proxying.
export const annotationSpatialIndex = new AnnotationSpatialIndex();
