import type { IGeoJSOsmLayer, IGeoJSTile } from "@/store/model";

const PIN_MAX_LEVEL = 2;
const MAX_PINNED_COARSE_TILES = 40;

interface IPinnedTileEntry {
  level: number;
  image: HTMLImageElement;
  width: number;
  height: number;
}

interface IFallbackQuad {
  ul: { x: number; y: number; z: number };
  ll: { x: number; y: number; z: number };
  ur: { x: number; y: number; z: number };
  lr: { x: number; y: number; z: number };
  image: HTMLImageElement;
  crop: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  };
  zOffset?: number;
}

interface IGeoJSQuadFeatureLike {
  geoTrigger?: unknown;
  gcs: (gcs?: string) => unknown;
  data: (data?: IFallbackQuad[]) => IGeoJSQuadFeatureLike;
  _update: () => void;
  draw: () => void;
}

// Minimal runtime shape of a GeoJS tileLayer (which inherits featureLayer)
// needed for transient cropped-ancestor fallback rendering.
export interface IFallbackCapableTileLayer extends IGeoJSOsmLayer {
  _options?: {
    minLevel?: number;
    maxLevel?: number;
    tileWidth?: number;
    tileHeight?: number;
    gcs?: string;
    tileRounding?: (zoom: number) => number;
  };
  _activeTiles?: Record<string, IGeoJSTile>;
  cache?: {
    get: (hash: string, noMove?: boolean) => IGeoJSTile | null | undefined;
  };
  reference?: number | string;
  createFeature?: (
    type: string,
    opts?: Record<string, unknown>,
  ) => IGeoJSQuadFeatureLike | null;
  deleteFeature?: (feature: IGeoJSQuadFeatureLike) => void;
  rendererName?: () => string | null;
  _getTileRange?: (
    level: number,
    bounds: unknown,
  ) => { start: { x: number; y: number }; end: { x: number; y: number } };
  tilesAtZoom?: (level: number) => { x: number; y: number };
  tilesMaxBounds?: (level: number) => { x: number; y: number } | null;
  _tileOffset?: (level: number) => { x: number; y: number };
  tileCropFromBounds?: (
    tile: IGeoJSTile,
  ) => { x: number; y: number } | undefined;
  fromLevel?: (
    pt: { x: number; y: number },
    level: number,
  ) => { x: number; y: number };
  fromLocal?: (
    pt: { x: number; y: number },
    zoom: number,
  ) => { x: number; y: number; z?: number };
  _update?: (request?: unknown) => unknown;
  _purge?: (zoom?: number, doneLoading?: boolean, bounds?: unknown) => unknown;
  drawTile?: (tile: IGeoJSTile) => unknown;
  clear?: () => unknown;
  _exit?: (...args: unknown[]) => unknown;
}

/**
 * GeoJS `tile.toString()` hash format (`node_modules/geojs/src/tile.js:154`):
 * `${level}_${y}_${x}_${reference}` (note `y` precedes `x`).
 */
export function geojsTileHash(
  level: number,
  x: number,
  y: number,
  reference: number | string = 0,
): string {
  return `${level || 0}_${y}_${x}_${reference || 0}`;
}

/**
 * Return true if two pyramid tile footprints overlap (identical tile, ancestor,
 * or descendant).
 */
export function tilesOverlap(
  a: { level: number; x: number; y: number },
  b: { level: number; x: number; y: number },
): boolean {
  if (a.level === b.level) {
    return a.x === b.x && a.y === b.y;
  }
  if (a.level > b.level) {
    const factor = Math.pow(2, a.level - b.level);
    return Math.floor(a.x / factor) === b.x && Math.floor(a.y / factor) === b.y;
  }
  const factor = Math.pow(2, b.level - a.level);
  return Math.floor(b.x / factor) === a.x && Math.floor(b.y / factor) === a.y;
}

export interface IFallbackCropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Compute the `quad.crop` source rectangle for rendering a child tile
 * `(childLevel, childX, childY)` (optionally edge-cropped to `cropW x cropH`)
 * from an ancestor tile image `(ancLevel, ancX, ancY)` of dimensions
 * `ancImgW x ancImgH`.
 *
 * GeoJS WebGL (`webgl/quadFeature.js:471`, `quadFeatureImage.vert:15-16`,
 * `vgl/texture.js:75` with `UNPACK_FLIP_Y_WEBGL = true`) maps `crop.top` and
 * `crop.bottom` bottom-up, whereas GeoJS Canvas (`canvas/quadFeature.js:190`)
 * maps them top-down via `drawImage`.
 */
export function computeAncestorCropRect(options: {
  childLevel: number;
  childX: number;
  childY: number;
  ancLevel: number;
  ancX: number;
  ancY: number;
  tileWidth: number;
  tileHeight: number;
  ancImgWidth: number;
  ancImgHeight: number;
  cropWidth?: number;
  cropHeight?: number;
  isWebGL: boolean;
}): IFallbackCropRect | null {
  const {
    childLevel,
    childX,
    childY,
    ancLevel,
    ancX,
    ancY,
    tileWidth,
    tileHeight,
    ancImgWidth,
    ancImgHeight,
    cropWidth,
    cropHeight,
    isWebGL,
  } = options;

  const delta = childLevel - ancLevel;
  if (
    delta <= 0 ||
    tileWidth <= 0 ||
    tileHeight <= 0 ||
    ancImgWidth <= 0 ||
    ancImgHeight <= 0
  ) {
    return null;
  }

  const factor = Math.pow(2, delta);
  const relX = childX - ancX * factor;
  const relY = childY - ancY * factor;
  if (relX < 0 || relX >= factor || relY < 0 || relY >= factor) {
    return null;
  }

  const effectiveCropW =
    cropWidth !== undefined ? Math.min(cropWidth, tileWidth) : tileWidth;
  const effectiveCropH =
    cropHeight !== undefined ? Math.min(cropHeight, tileHeight) : tileHeight;
  if (effectiveCropW <= 0 || effectiveCropH <= 0) {
    return null;
  }

  const subW = ancImgWidth / factor;
  const subH = ancImgHeight / factor;
  const imgLeft = relX * subW;
  const imgTop = relY * subH;
  const imgRight = Math.min(
    ancImgWidth,
    imgLeft + (effectiveCropW / tileWidth) * subW,
  );
  const imgBottom = Math.min(
    ancImgHeight,
    imgTop + (effectiveCropH / tileHeight) * subH,
  );
  if (imgRight <= imgLeft || imgBottom <= imgTop) {
    return null;
  }

  if (isWebGL) {
    return {
      left: imgLeft,
      top: ancImgHeight - imgBottom,
      right: imgRight,
      bottom: ancImgHeight - imgTop,
    };
  }
  return {
    left: imgLeft,
    top: imgTop,
    right: imgRight,
    bottom: imgBottom,
  };
}

function isUsableImage(img: unknown): img is HTMLImageElement {
  if (!img || typeof img !== "object") {
    return false;
  }
  const el = img as HTMLImageElement;
  if (el.complete === false) {
    return false;
  }
  // GeoJS creates `new Image(tileW, tileH)`, so a failed Image has
  // `complete === true`, `width === tileW`, and `naturalWidth === 0`.
  // Prefer `naturalWidth`/`naturalHeight` whenever present so broken images
  // are never handed to `quadFeature` (which would leave `layer.idle` stuck).
  const hasNaturalDims =
    typeof el.naturalWidth === "number" && typeof el.naturalHeight === "number";
  const width = hasNaturalDims ? el.naturalWidth : el.width ?? 0;
  const height = hasNaturalDims ? el.naturalHeight : el.height ?? 0;
  return width > 0 && height > 0;
}

/**
 * Attach transient cropped-ancestor fallback rendering to a transparent GeoJS
 * tile layer (`keepLower: false`).
 *
 * Whenever a viewport tile `(z, x, y)` is still loading and no coarser ancestor
 * is already drawn in `_activeTiles` (the panning case after a zoom settles),
 * renders a cropped sub-rectangle of the nearest already-cached coarser
 * ancestor on a child `quad` feature of the same layer (reusing the ancestor's
 * existing image & WebGL texture with zero extra network requests). Removes
 * each placeholder the instant its target tile draws, so transparent tiles
 * never suffer coarse-level halo bleed-through.
 */
export function attachAnnotationOverviewFallback(
  rawLayer: IGeoJSOsmLayer,
): void {
  const layer = rawLayer as IFallbackCapableTileLayer;
  if (
    typeof layer.createFeature !== "function" ||
    typeof layer._update !== "function" ||
    typeof layer.drawTile !== "function" ||
    typeof layer._getTileRange !== "function" ||
    typeof layer.tilesAtZoom !== "function" ||
    typeof layer.fromLevel !== "function" ||
    typeof layer.fromLocal !== "function" ||
    !layer.cache
  ) {
    return;
  }

  const fallbackFeature = layer.createFeature("quad", { selectionAPI: false });
  if (!fallbackFeature) {
    return;
  }
  fallbackFeature.geoTrigger = undefined;
  const map = layer.map?.();
  const gcs = layer._options?.gcs || map?.gcs?.();
  if (gcs) {
    fallbackFeature.gcs(gcs);
  }
  fallbackFeature.data([]);
  fallbackFeature._update();

  const pinnedCoarseTiles = new Map<string, IPinnedTileEntry>();
  const activeFallbacks = new Map<
    string,
    {
      key: string;
      level: number;
      x: number;
      y: number;
      quad: IFallbackQuad;
    }
  >();
  let exited = false;
  let lastRenderedKey = "";

  const syncFallbackFeature = (forceDraw: boolean) => {
    if (exited) {
      return;
    }
    const nextKey = Array.from(activeFallbacks.values())
      .map((entry) => entry.key)
      .sort()
      .join("|");
    if (nextKey === lastRenderedKey) {
      return;
    }
    lastRenderedKey = nextKey;
    fallbackFeature.data(
      Array.from(activeFallbacks.values(), (entry) => entry.quad),
    );
    fallbackFeature._update();
    if (forceDraw) {
      layer.draw();
    }
  };

  const clearActiveFallbacks = (forceDraw: boolean) => {
    if (activeFallbacks.size === 0 && lastRenderedKey === "") {
      return;
    }
    activeFallbacks.clear();
    syncFallbackFeature(forceDraw);
  };

  const pinIfCoarse = (tile: IGeoJSTile) => {
    const level = tile.index?.level ?? 0;
    const maxLevel = layer._options?.maxLevel ?? 0;
    const maxPinLevel = Math.min(PIN_MAX_LEVEL, maxLevel - 1);
    if (level < 0 || level > maxPinLevel) {
      return;
    }
    const image = (tile as unknown as { image?: HTMLImageElement }).image;
    if (!isUsableImage(image)) {
      return;
    }
    const hash = geojsTileHash(
      level,
      tile.index.x,
      tile.index.y,
      tile.index.reference ?? layer.reference ?? 0,
    );
    if (
      !pinnedCoarseTiles.has(hash) &&
      pinnedCoarseTiles.size >= MAX_PINNED_COARSE_TILES
    ) {
      // Evict the highest-level pinned tile first so z=0 / z=1 stay pinned.
      let evictKey: string | null = null;
      let evictLevel = -1;
      for (const [key, entry] of pinnedCoarseTiles) {
        if (entry.level > evictLevel) {
          evictLevel = entry.level;
          evictKey = key;
        }
      }
      if (evictKey && evictLevel > level) {
        pinnedCoarseTiles.delete(evictKey);
      } else {
        return;
      }
    }
    pinnedCoarseTiles.set(hash, {
      level,
      image,
      width: image.naturalWidth || image.width || tile.size?.x || 0,
      height: image.naturalHeight || image.height || tile.size?.y || 0,
    });
  };

  const hasActiveOverlap = (level: number, x: number, y: number): boolean => {
    const activeTiles = layer._activeTiles;
    if (!activeTiles) {
      return false;
    }
    const target = { level, x, y };
    for (const key in activeTiles) {
      const tile = activeTiles[key];
      if (!tile?.index) {
        continue;
      }
      if (
        tilesOverlap(target, {
          level: tile.index.level ?? 0,
          x: tile.index.x,
          y: tile.index.y,
        })
      ) {
        return true;
      }
    }
    return false;
  };

  const findCachedAncestor = (
    level: number,
    x: number,
    y: number,
    minLevel: number,
    reference: number | string,
  ): {
    ancLevel: number;
    ancX: number;
    ancY: number;
    image: HTMLImageElement;
    width: number;
    height: number;
  } | null => {
    for (let ancLevel = level - 1; ancLevel >= minLevel; ancLevel -= 1) {
      const factor = Math.pow(2, level - ancLevel);
      const ax = Math.floor(x / factor);
      const ay = Math.floor(y / factor);
      const ancHash = geojsTileHash(ancLevel, ax, ay, reference);
      // Pass noMove=true so peeking for fallbacks does not perturb LRU order.
      const cached = layer.cache?.get(ancHash, true) as
        | (IGeoJSTile & {
            fetched?: () => boolean;
            image?: HTMLImageElement;
          })
        | null
        | undefined;
      if (cached && cached.fetched?.() && isUsableImage(cached.image)) {
        return {
          ancLevel,
          ancX: ax,
          ancY: ay,
          image: cached.image,
          width: cached.image.naturalWidth || cached.image.width,
          height: cached.image.naturalHeight || cached.image.height,
        };
      }
      const pinned = pinnedCoarseTiles.get(ancHash);
      if (pinned && isUsableImage(pinned.image)) {
        return {
          ancLevel,
          ancX: ax,
          ancY: ay,
          image: pinned.image,
          width: pinned.width,
          height: pinned.height,
        };
      }
    }
    return null;
  };

  const computeFallbackZOffset = (): number | undefined => {
    if (layer.rendererName?.() !== "webgl") {
      return undefined;
    }
    const renderer = layer.renderer?.() as
      | { contextRenderer?: () => { m_depthBits?: number } }
      | null
      | undefined;
    const depthBits = renderer?.contextRenderer?.()?.m_depthBits;
    if (!depthBits) {
      return undefined;
    }
    // Larger zOffset places the fallback quad slightly behind the layer's real
    // tiles (offset 1) in NDC depth space so sharp tiles always win seams.
    return 2 * Math.pow(2, -depthBits) * 2;
  };

  const computeTileEdgeCrop = (
    level: number,
    x: number,
    y: number,
    tileWidth: number,
    tileHeight: number,
    targetTile?: IGeoJSTile | null,
  ): { x: number; y: number } | undefined => {
    // Only invoke GeoJS tileCropFromBounds with a real tile that implements
    // `.bounds()` (tileLayer.tileCropFromBounds delegates to `_tileBounds`,
    // which calls `tile.bounds()`).
    if (
      targetTile &&
      typeof (targetTile as unknown as { bounds?: unknown }).bounds ===
        "function" &&
      typeof layer.tileCropFromBounds === "function"
    ) {
      return layer.tileCropFromBounds(targetTile);
    }
    const maxBounds = layer.tilesMaxBounds?.(level);
    if (!maxBounds) {
      return undefined;
    }
    const left = x * tileWidth;
    const top = y * tileHeight;
    const right = left + tileWidth;
    const bottom = top + tileHeight;
    if (right > maxBounds.x || bottom > maxBounds.y) {
      return {
        x: Math.max(0, Math.min(maxBounds.x, right) - left),
        y: Math.max(0, Math.min(maxBounds.y, bottom) - top),
      };
    }
    return undefined;
  };

  const buildFallbackQuad = (
    level: number,
    x: number,
    y: number,
    tileWidth: number,
    tileHeight: number,
    anc: {
      ancLevel: number;
      ancX: number;
      ancY: number;
      image: HTMLImageElement;
      width: number;
      height: number;
    },
    targetTile?: IGeoJSTile | null,
  ): IFallbackQuad | null => {
    const edgeCrop = computeTileEdgeCrop(
      level,
      x,
      y,
      tileWidth,
      tileHeight,
      targetTile,
    );
    const effectiveW =
      edgeCrop !== undefined ? Math.min(edgeCrop.x, tileWidth) : tileWidth;
    const effectiveH =
      edgeCrop !== undefined ? Math.min(edgeCrop.y, tileHeight) : tileHeight;
    if (effectiveW <= 0 || effectiveH <= 0) {
      return null;
    }

    const isWebGL = layer.rendererName?.() === "webgl";
    const crop = computeAncestorCropRect({
      childLevel: level,
      childX: x,
      childY: y,
      ancLevel: anc.ancLevel,
      ancX: anc.ancX,
      ancY: anc.ancY,
      tileWidth,
      tileHeight,
      ancImgWidth: anc.width,
      ancImgHeight: anc.height,
      cropWidth: edgeCrop?.x,
      cropHeight: edgeCrop?.y,
      isWebGL,
    });
    if (!crop) {
      return null;
    }

    const to = layer._tileOffset?.(level) ?? { x: 0, y: 0 };
    const left = x * tileWidth - to.x;
    const top = y * tileHeight - to.y;
    const right = left + effectiveW;
    const bottom = top + effectiveH;

    const ulRaw = layer.fromLocal!(
      layer.fromLevel!({ x: left, y: top }, level),
      0,
    );
    const llRaw = layer.fromLocal!(
      layer.fromLevel!({ x: left, y: bottom }, level),
      0,
    );
    const urRaw = layer.fromLocal!(
      layer.fromLevel!({ x: right, y: top }, level),
      0,
    );
    const lrRaw = layer.fromLocal!(
      layer.fromLevel!({ x: right, y: bottom }, level),
      0,
    );

    const z = isWebGL ? 0 : anc.ancLevel;
    const quad: IFallbackQuad = {
      ul: { x: ulRaw.x, y: ulRaw.y, z },
      ll: { x: llRaw.x, y: llRaw.y, z },
      ur: { x: urRaw.x, y: urRaw.y, z },
      lr: { x: lrRaw.x, y: lrRaw.y, z },
      image: anc.image,
      crop,
    };
    const zOffset = computeFallbackZOffset();
    if (zOffset !== undefined) {
      quad.zOffset = zOffset;
    }
    return quad;
  };

  const recomputeFallbacks = (forceDraw = false) => {
    if (exited) {
      return;
    }
    if (!layer.visible()) {
      clearActiveFallbacks(false);
      return;
    }
    const currentMap = layer.map?.();
    if (!currentMap) {
      return;
    }
    const opts = layer._options ?? {};
    const minLevel = opts.minLevel ?? 0;
    const maxLevel = opts.maxLevel ?? 0;
    const tileWidth = opts.tileWidth ?? 512;
    const tileHeight = opts.tileHeight ?? 512;
    const tileRounding = opts.tileRounding ?? Math.round;
    const rawZoom = tileRounding(currentMap.zoom());
    const level = Math.min(Math.max(rawZoom, minLevel), maxLevel);
    if (level <= minLevel) {
      clearActiveFallbacks(forceDraw);
      return;
    }

    const bounds = currentMap.bounds(undefined, null);
    const range = layer._getTileRange!(level, bounds);
    const nTiles = layer.tilesAtZoom!(level);
    if (
      nTiles.x <= 0 ||
      nTiles.y <= 0 ||
      range.start.x >= nTiles.x ||
      range.end.x < 0 ||
      range.start.y >= nTiles.y ||
      range.end.y < 0
    ) {
      clearActiveFallbacks(forceDraw);
      return;
    }

    const startX = Math.min(Math.max(range.start.x, 0), nTiles.x - 1);
    const endX = Math.min(Math.max(range.end.x, 0), nTiles.x - 1);
    const startY = Math.min(Math.max(range.start.y, 0), nTiles.y - 1);
    const endY = Math.min(Math.max(range.end.y, 0), nTiles.y - 1);
    const reference = layer.reference ?? 0;

    const nextFallbacks = new Map<
      string,
      {
        key: string;
        level: number;
        x: number;
        y: number;
        quad: IFallbackQuad;
      }
    >();
    for (let x = startX; x <= endX; x += 1) {
      for (let y = startY; y <= endY; y += 1) {
        const hash = geojsTileHash(level, x, y, reference);
        if (layer._activeTiles?.[hash]) {
          continue;
        }
        // Peek without moving in LRU so inspecting pending tiles never evicts
        // recently viewed tiles.
        const cached = layer.cache?.get(hash, true) as
          | (IGeoJSTile & { fetched?: () => boolean })
          | null
          | undefined;
        if (cached?.fetched?.()) {
          continue;
        }
        if (hasActiveOverlap(level, x, y)) {
          continue;
        }
        const ancestor = findCachedAncestor(level, x, y, minLevel, reference);
        if (!ancestor) {
          continue;
        }
        const entryKey = `${hash}:${ancestor.ancLevel}_${ancestor.ancY}_${ancestor.ancX}`;
        const existing = activeFallbacks.get(hash);
        if (existing && existing.key === entryKey) {
          nextFallbacks.set(hash, existing);
          continue;
        }
        const quad = buildFallbackQuad(
          level,
          x,
          y,
          tileWidth,
          tileHeight,
          ancestor,
          cached,
        );
        if (quad) {
          nextFallbacks.set(hash, {
            key: entryKey,
            level,
            x,
            y,
            quad,
          });
        }
      }
    }

    activeFallbacks.clear();
    nextFallbacks.forEach((entry, hash) => {
      activeFallbacks.set(hash, entry);
    });
    syncFallbackFeature(forceDraw);
  };

  const originalDrawTile = layer.drawTile;
  layer.drawTile = (tile: IGeoJSTile) => {
    if (!exited && tile) {
      pinIfCoarse(tile);
      const drawn = {
        level: tile.index?.level ?? 0,
        x: tile.index?.x ?? 0,
        y: tile.index?.y ?? 0,
      };
      let removedAny = false;
      for (const [hash, entry] of activeFallbacks) {
        if (tilesOverlap(entry, drawn)) {
          activeFallbacks.delete(hash);
          removedAny = true;
        }
      }
      if (removedAny) {
        syncFallbackFeature(false);
      }
    }
    return originalDrawTile.call(layer, tile);
  };

  const originalVisible = layer.visible;
  if (typeof originalVisible === "function") {
    layer.visible = ((val?: boolean) => {
      if (val === undefined) {
        return originalVisible.call(layer);
      }
      const result = originalVisible.call(layer, val);
      if (!val) {
        clearActiveFallbacks(false);
      }
      return result;
    }) as IGeoJSOsmLayer["visible"];
  }

  const originalUpdate = layer._update;
  layer._update = (request?: unknown) => {
    const result = originalUpdate.call(layer, request);
    // Match tileLayer.js:1296-1299: GeoJS ignores zoom/rotate events because
    // a pan event always follows them.
    const evtType = (request as { event?: { event?: string } } | undefined)
      ?.event?.event;
    if (evtType === "geo_zoom" || evtType === "geo_rotate") {
      return result;
    }
    recomputeFallbacks(false);
    return result;
  };

  const originalPurge = layer._purge;
  if (typeof originalPurge === "function") {
    layer._purge = (zoom?: number, doneLoading?: boolean, bounds?: unknown) => {
      const beforeCount = layer._activeTiles
        ? Object.keys(layer._activeTiles).length
        : 0;
      const result = originalPurge.call(layer, zoom, doneLoading, bounds);
      const afterCount = layer._activeTiles
        ? Object.keys(layer._activeTiles).length
        : 0;
      // If GeoJS purged a previous-zoom tile (e.g. an earlier batch's `.done()`
      // fired while current-level tiles are still loading), restore cropped
      // fallbacks immediately so the uncovered area does not flash blank.
      if (!exited && afterCount < beforeCount && layer.visible()) {
        recomputeFallbacks(true);
      }
      return result;
    };
  }

  const originalClear = layer.clear;
  if (typeof originalClear === "function") {
    layer.clear = () => {
      // GeoJS clear() only triggers a draw when `_activeTiles` is non-empty;
      // force a draw if only fallback quads were on screen.
      const hadActiveTiles =
        !!layer._activeTiles && Object.keys(layer._activeTiles).length > 0;
      clearActiveFallbacks(!hadActiveTiles);
      return originalClear.call(layer);
    };
  }

  const originalReset = layer.reset;
  layer.reset = () => {
    pinnedCoarseTiles.clear();
    clearActiveFallbacks(false);
    return originalReset.call(layer);
  };

  const originalExit = layer._exit;
  if (typeof originalExit === "function") {
    layer._exit = (...args: unknown[]) => {
      exited = true;
      pinnedCoarseTiles.clear();
      activeFallbacks.clear();
      lastRenderedKey = "";
      fallbackFeature.data([]);
      layer.deleteFeature?.(fallbackFeature);
      return originalExit.apply(layer, args);
    };
  }
}
