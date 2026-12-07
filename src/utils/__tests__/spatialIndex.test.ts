import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  AnnotationSpatialIndex,
  frameKeyForLocation,
  type IBoundingBox,
} from "../spatialIndex";
import { hashString, selectStableSubset } from "../stableSubset";
import { selectVisibleIds } from "../visibilityBudget";

describe("AnnotationSpatialIndex", () => {
  let index: AnnotationSpatialIndex;

  beforeEach(() => {
    index = new AnnotationSpatialIndex();
  });

  describe("bulkLoad", () => {
    it("loads items and allows querying", () => {
      index.bulkLoad([
        { id: "a", x: 10, y: 10 },
        { id: "b", x: 50, y: 50 },
        { id: "c", x: 90, y: 90 },
      ]);
      const result = index.queryBox(0, 0, 20, 20);
      expect(result.has("a")).toBe(true);
      expect(result.has("b")).toBe(false);
    });

    it("clears previous data on re-load", () => {
      index.bulkLoad([{ id: "a", x: 10, y: 10 }]);
      index.bulkLoad([{ id: "b", x: 50, y: 50 }]);
      expect(index.queryBox(0, 0, 20, 20).has("a")).toBe(false);
      expect(index.queryBox(40, 40, 60, 60).has("b")).toBe(true);
    });
  });

  describe("insert and remove", () => {
    it("inserts a single item", () => {
      index.insert("a", 10, 10);
      expect(index.queryBox(0, 0, 20, 20).has("a")).toBe(true);
    });

    it("removes a single item", () => {
      index.insert("a", 10, 10);
      index.remove("a");
      expect(index.queryBox(0, 0, 20, 20).has("a")).toBe(false);
    });

    it("upserts when an id is inserted again (no stale node leak)", () => {
      // Finding 5: re-inserting the same id must replace the old node, not
      // orphan it. Without upsert the old (10,10) node leaks: remove() deletes
      // only the newest node, leaving the stale one queryable forever.
      index.insert("a", 10, 10);
      index.insert("a", 500, 500);

      // The stale location must no longer match; the new one must.
      expect(index.queryBox(0, 0, 20, 20).has("a")).toBe(false);
      expect(index.queryBox(490, 490, 510, 510).has("a")).toBe(true);

      // After removal nothing remains at either location.
      index.remove("a");
      expect(index.queryBox(0, 0, 20, 20).has("a")).toBe(false);
      expect(index.queryBox(490, 490, 510, 510).has("a")).toBe(false);
    });
  });

  describe("splitByViewport", () => {
    it("splits IDs into in-viewport and out-of-viewport", () => {
      index.bulkLoad([
        { id: "a", x: 10, y: 10 },
        { id: "b", x: 50, y: 50 },
        { id: "c", x: 90, y: 90 },
      ]);
      const { inViewportIds, outOfViewportIds } = index.splitByViewport(
        ["a", "b", "c"],
        0,
        0,
        60,
        60,
      );
      expect(inViewportIds).toContain("a");
      expect(inViewportIds).toContain("b");
      expect(outOfViewportIds).toContain("c");
    });

    it("only returns IDs from the provided list", () => {
      index.bulkLoad([
        { id: "a", x: 10, y: 10 },
        { id: "b", x: 50, y: 50 },
      ]);
      const { inViewportIds } = index.splitByViewport(["a"], 0, 0, 100, 100);
      expect(inViewportIds).toEqual(["a"]);
    });
  });

  describe("partitionByViewports", () => {
    it("classifies IDs into viewport / ring / outside in one pass", () => {
      index.bulkLoad([
        { id: "in", x: 50, y: 50 }, // inside inner (0..60)
        { id: "ring", x: 80, y: 80 }, // outside inner, inside outer (0..120)
        { id: "out", x: 200, y: 200 }, // outside outer
      ]);
      const { inViewport, ring, outside } = index.partitionByViewports(
        ["in", "ring", "out"],
        { minX: 0, minY: 0, maxX: 60, maxY: 60 },
        { minX: 0, minY: 0, maxX: 120, maxY: 120 },
      );
      expect(inViewport).toEqual(["in"]);
      expect(ring).toEqual(["ring"]);
      expect(outside).toEqual(["out"]);
    });

    it("only returns IDs from the provided list and preserves order", () => {
      index.bulkLoad([
        { id: "a", x: 10, y: 10 },
        { id: "b", x: 90, y: 90 },
        { id: "unlisted", x: 15, y: 15 },
      ]);
      const { inViewport, ring, outside } = index.partitionByViewports(
        ["b", "a"], // "unlisted" omitted; order preserved
        { minX: 0, minY: 0, maxX: 50, maxY: 50 },
        { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      );
      expect(inViewport).toEqual(["a"]);
      expect(ring).toEqual(["b"]);
      expect(outside).toEqual([]);
    });
  });

  describe("queryBox", () => {
    it("returns empty set for empty tree", () => {
      expect(index.queryBox(0, 0, 100, 100).size).toBe(0);
    });

    it("includes boundary points", () => {
      index.insert("a", 10, 10);
      expect(index.queryBox(10, 10, 10, 10).has("a")).toBe(true);
    });
  });

  describe("clear", () => {
    it("removes all items", () => {
      index.bulkLoad([{ id: "a", x: 10, y: 10 }]);
      index.clear();
      expect(index.queryBox(0, 0, 100, 100).size).toBe(0);
      expect(index.size).toBe(0);
    });
  });

  describe("size and getHash", () => {
    it("tracks size across bulkLoad, insert, upsert, remove, and clear", () => {
      expect(index.size).toBe(0);
      index.bulkLoad([
        { id: "a", x: 1, y: 1 },
        { id: "b", x: 2, y: 2 },
      ]);
      expect(index.size).toBe(2);
      index.insert("c", 3, 3);
      expect(index.size).toBe(3);
      // Upsert keeps size unchanged
      index.insert("a", 10, 10);
      expect(index.size).toBe(3);
      index.remove("b");
      expect(index.size).toBe(2);
      index.remove("missing");
      expect(index.size).toBe(2);
      index.clear();
      expect(index.size).toBe(0);
    });

    it("returns the exact hashString uint32 for both indexed and unindexed ids", () => {
      const ids = ["65f0a1b2c3d4e5f60718293a", "ann-1", "ann-2"];
      index.bulkLoad(ids.map((id, i) => ({ id, x: i, y: i })));
      for (const id of ids) {
        expect(index.getHash(id)).toBe(hashString(id));
      }
      expect(index.getHash("not-indexed")).toBe(hashString("not-indexed"));
    });
  });

  describe("selectVisibleByViewports", () => {
    function naiveReference(
      allIds: string[],
      matches: (id: string) => boolean,
      innerBox: IBoundingBox | null,
      outerBox: IBoundingBox | null,
      budget: number,
    ) {
      const matching = allIds.filter(matches);
      let inViewport = matching;
      let ring: string[] = [];
      let outside: string[] = [];
      if (innerBox && outerBox) {
        ({ inViewport, ring, outside } = index.partitionByViewports(
          matching,
          innerBox,
          outerBox,
        ));
      }
      const visibleIds = selectVisibleIds({
        inViewportIds: inViewport,
        marginIds: ring,
        offViewportIds: outside,
        budget,
        selectSubset: selectStableSubset,
      });
      const inViewportRendered = Math.min(
        inViewport.length,
        Math.max(0, budget),
      );
      const visibleInViewport = visibleIds.slice(0, inViewportRendered);
      const offSelected = visibleIds.slice(inViewportRendered);
      const marginRendered = Math.min(ring.length, offSelected.length);
      return {
        inViewportTotal: inViewport.length,
        visibleInViewport,
        visibleMargin: offSelected.slice(0, marginRendered),
        visibleOutside: offSelected.slice(marginRendered),
      };
    }

    it("returns empty results on an empty index", () => {
      const res = index.selectVisibleByViewports(
        () => true,
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { minX: -5, minY: -5, maxX: 15, maxY: 15 },
        100,
      );
      expect(res).toEqual({
        inViewportTotal: 0,
        visibleInViewport: [],
        visibleMargin: [],
        visibleOutside: [],
      });
    });

    it("returns exact inViewportTotal with empty selection when budget is 0", () => {
      index.bulkLoad([
        { id: "a", x: 5, y: 5 },
        { id: "b", x: 8, y: 8 },
        { id: "c", x: 50, y: 50 },
      ]);
      const res = index.selectVisibleByViewports(
        () => true,
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { minX: -5, minY: -5, maxX: 15, maxY: 15 },
        0,
      );
      expect(res).toEqual({
        inViewportTotal: 2,
        visibleInViewport: [],
        visibleMargin: [],
        visibleOutside: [],
      });
    });

    it("matches naive reference across random viewports, zoom levels, multi-frame, and filters", () => {
      // Deterministic PRNG (mulberry32) so failures are reproducible.
      let seed = 0x12345678;
      const rand = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const count = 600;
      const items: { id: string; x: number; y: number; frame: number }[] = [];
      for (let i = 0; i < count; i++) {
        items.push({
          id: `65f000000000000000${i.toString(16).padStart(6, "0")}`,
          x: rand() * 1000,
          y: rand() * 1000,
          frame: i % 3,
        });
      }
      index.bulkLoad(items);
      const allIds = items.map((it) => it.id);
      const frameById = new Map(items.map((it) => [it.id, it.frame]));

      const predicates: ((id: string) => boolean)[] = [
        () => true,
        (id) => frameById.get(id) === 0,
        (id) => frameById.get(id) === 1 && hashString(id) % 5 === 0,
      ];

      // Cover all zoom regimes: tiny sparse viewport (needs outside), mid-zoom
      // (filled by ring or inViewport), full-bounds zoomed-out, and null bounds.
      const boxes: (IBoundingBox | null)[] = [
        null,
        { minX: -100, minY: -100, maxX: 1100, maxY: 1100 }, // covers all
        { minX: 100, minY: 100, maxX: 150, maxY: 150 }, // sparse zoomed-in
        { minX: 200, minY: 200, maxX: 400, maxY: 400 }, // mid-zoom
        { minX: 500, minY: 500, maxX: 500, maxY: 500 }, // zero-area degenerate
        { minX: 2000, minY: 2000, maxX: 2100, maxY: 2100 }, // completely empty
      ];
      for (let t = 0; t < 10; t++) {
        const x = rand() * 900;
        const y = rand() * 900;
        const w = 20 + rand() * 500;
        const h = 20 + rand() * 500;
        boxes.push({ minX: x, minY: y, maxX: x + w, maxY: y + h });
      }

      const budgets = [0, 5, 30, 120, 1000];

      for (const matches of predicates) {
        for (const innerBox of boxes) {
          const outerBox = innerBox
            ? {
                minX: innerBox.minX - (innerBox.maxX - innerBox.minX) * 0.5,
                minY: innerBox.minY - (innerBox.maxY - innerBox.minY) * 0.5,
                maxX: innerBox.maxX + (innerBox.maxX - innerBox.minX) * 0.5,
                maxY: innerBox.maxY + (innerBox.maxY - innerBox.minY) * 0.5,
              }
            : null;
          for (const budget of budgets) {
            const actual = index.selectVisibleByViewports(
              matches,
              innerBox,
              outerBox,
              budget,
            );
            const expected = naiveReference(
              allIds,
              matches,
              innerBox,
              outerBox,
              budget,
            );
            expect(actual.inViewportTotal).toBe(expected.inViewportTotal);
            expect(new Set(actual.visibleInViewport)).toEqual(
              new Set(expected.visibleInViewport),
            );
            expect(new Set(actual.visibleMargin)).toEqual(
              new Set(expected.visibleMargin),
            );
            expect(new Set(actual.visibleOutside)).toEqual(
              new Set(expected.visibleOutside),
            );
            expect(actual.visibleInViewport.length).toBe(
              expected.visibleInViewport.length,
            );
            expect(actual.visibleMargin.length).toBe(
              expected.visibleMargin.length,
            );
            expect(actual.visibleOutside.length).toBe(
              expected.visibleOutside.length,
            );
          }
        }
      }
    });

    it("exercises radix sort (>= 4096 items) and breaks 32-bit hash collisions identically", () => {
      // Known 32-bit hash collision pair from annotationStubUtils.test.ts.
      const largerId = "d63cf0eeecc40375b230be50";
      const smallerId = "38817f7125d2721c2651e6cb";
      expect(hashString(largerId)).toBe(hashString(smallerId));

      const items: { id: string; x: number; y: number }[] = [
        { id: largerId, x: 950, y: 950 },
        { id: smallerId, x: 960, y: 960 },
      ];
      for (let i = 0; i < 4500; i++) {
        items.push({
          id: `obj-${i}`,
          x: (i * 37) % 1000,
          y: (i * 53) % 1000,
        });
      }
      index.bulkLoad(items);
      const allIds = items.map((it) => it.id);

      // Sparse zoomed-in box forces tier 3 (`outside`) to build the radix-sorted
      // cache; full-bounds box exercises the zoomed-out path over the same cache.
      const sparseInner = { minX: 0, minY: 0, maxX: 20, maxY: 20 };
      const sparseOuter = { minX: -10, minY: -10, maxX: 30, maxY: 30 };
      const sparseActual = index.selectVisibleByViewports(
        () => true,
        sparseInner,
        sparseOuter,
        200,
      );
      const sparseExpected = naiveReference(
        allIds,
        () => true,
        sparseInner,
        sparseOuter,
        200,
      );
      expect(sparseActual.inViewportTotal).toBe(sparseExpected.inViewportTotal);
      expect(sparseActual.visibleOutside).toEqual(
        sparseExpected.visibleOutside,
      );

      // Verify collision tie-breaking directly on a zoomed-out budget cut right
      // at the colliding pair's rank.
      const sortedRef = [...allIds].sort(
        (a, b) => hashString(a) - hashString(b) || (a < b ? -1 : a > b ? 1 : 0),
      );
      const smallerRank = sortedRef.indexOf(smallerId);
      expect(sortedRef[smallerRank + 1]).toBe(largerId);
      const cutAtSmaller = index.selectVisibleByViewports(
        () => true,
        { minX: -10, minY: -10, maxX: 2000, maxY: 2000 },
        { minX: -1000, minY: -1000, maxX: 3000, maxY: 3000 },
        smallerRank + 1,
      );
      expect(cutAtSmaller.visibleInViewport).toEqual(
        sortedRef.slice(0, smallerRank + 1),
      );
      expect(cutAtSmaller.visibleInViewport).toContain(smallerId);
      expect(cutAtSmaller.visibleInViewport).not.toContain(largerId);
    });

    it("invalidates cached hash order and bounds after insert, upsert, remove, and non-finite coords", () => {
      index.bulkLoad([
        { id: "a", x: 10, y: 10 },
        { id: "b", x: 200, y: 200 },
        { id: "c", x: 300, y: 300 },
      ]);
      const inner = { minX: 0, minY: 0, maxX: 50, maxY: 50 };
      const outer = { minX: -25, minY: -25, maxX: 75, maxY: 75 };

      // Prime sortedByHash cache via outside selection.
      const first = index.selectVisibleByViewports(() => true, inner, outer, 3);
      expect(first.inViewportTotal).toBe(1);
      expect(new Set(first.visibleOutside)).toEqual(new Set(["b", "c"]));

      // Move "b" into the viewport via upsert — sortedByHash must reflect new coords.
      index.insert("b", 20, 20);
      const afterMove = index.selectVisibleByViewports(
        () => true,
        inner,
        outer,
        3,
      );
      expect(afterMove.inViewportTotal).toBe(2);
      expect(new Set(afterMove.visibleInViewport)).toEqual(new Set(["a", "b"]));
      expect(afterMove.visibleOutside).toEqual(["c"]);

      // Remove "c" — removed id must not reappear from a stale cache.
      index.remove("c");
      const afterRemove = index.selectVisibleByViewports(
        () => true,
        inner,
        outer,
        3,
      );
      expect(afterRemove.visibleOutside).toEqual([]);

      // Insert a non-finite coordinate — boxContainsAll must not claim it is inside.
      index.insert("bad", Number.NaN, 10);
      const wide = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };
      const afterNaN = index.selectVisibleByViewports(
        () => true,
        wide,
        wide,
        10,
      );
      expect(afterNaN.inViewportTotal).toBe(2);
      expect(new Set(afterNaN.visibleInViewport)).toEqual(new Set(["a", "b"]));
      expect(afterNaN.visibleOutside).toEqual(["bad"]);
    });

    it("keeps boxContainsAll alive on interior removal and heals bounds on demand after boundary or NaN removal", () => {
      index.bulkLoad([
        { id: "minCorner", x: 0, y: 0 },
        { id: "interior", x: 50, y: 50 },
        { id: "maxCorner", x: 100, y: 100 },
      ]);
      const fullBox = { minX: -10, minY: -10, maxX: 110, maxY: 110 };
      const searchSpy = vi.spyOn((index as any).tree, "search");
      const recomputeSpy = vi.spyOn(index as any, "recomputeBounds");

      // Removing a strictly interior point keeps boundsValid === true, so a
      // full-bounds query skips both recomputeBounds and tree.search.
      index.remove("interior");
      const afterInterior = index.selectVisibleByViewports(
        () => true,
        fullBox,
        fullBox,
        10,
      );
      expect(searchSpy).not.toHaveBeenCalled();
      expect(recomputeSpy).not.toHaveBeenCalled();
      expect(afterInterior.inViewportTotal).toBe(2);

      // Removing a boundary point invalidates boundsValid; the next wide-box
      // query heals bounds immediately inside boxContainsAll (no tree.search)
      // and matches naive fallback even when tier 1 alone fills the budget.
      index.remove("maxCorner");
      searchSpy.mockClear();
      recomputeSpy.mockClear();
      const afterBoundary = index.selectVisibleByViewports(
        () => true,
        fullBox,
        fullBox,
        1,
      );
      expect(recomputeSpy).toHaveBeenCalledTimes(1);
      expect(searchSpy).not.toHaveBeenCalled();
      const expectedAfterBoundary = naiveReference(
        ["minCorner"],
        () => true,
        fullBox,
        fullBox,
        1,
      );
      expect(afterBoundary.inViewportTotal).toBe(
        expectedAfterBoundary.inViewportTotal,
      );
      expect(afterBoundary.visibleInViewport).toEqual(
        expectedAfterBoundary.visibleInViewport,
      );

      // Bounds are now healed and tightened to [0,0]..[0,0], so a tighter box
      // also hits boxContainsAll with zero recomputeBounds and zero tree.search.
      recomputeSpy.mockClear();
      searchSpy.mockClear();
      const tightBox = { minX: -1, minY: -1, maxX: 1, maxY: 1 };
      const afterTight = index.selectVisibleByViewports(
        () => true,
        tightBox,
        tightBox,
        10,
      );
      expect(recomputeSpy).not.toHaveBeenCalled();
      expect(searchSpy).not.toHaveBeenCalled();
      expect(afterTight.visibleInViewport).toEqual(["minCorner"]);

      // While a non-finite item is indexed, hasNonFinite short-circuits
      // boxContainsAll without rescanning recomputeBounds on repeated calls.
      index.insert("nan", Number.NaN, 10);
      recomputeSpy.mockClear();
      index.selectVisibleByViewports(() => true, fullBox, fullBox, 10);
      index.selectVisibleByViewports(() => true, fullBox, fullBox, 10);
      expect(recomputeSpy).not.toHaveBeenCalled();

      // Removing the non-finite item clears hasNonFinite so the very next
      // wide-box query heals bounds and skips tree.search.
      index.remove("nan");
      recomputeSpy.mockClear();
      searchSpy.mockClear();
      const afterNaNHeal = index.selectVisibleByViewports(
        () => true,
        fullBox,
        fullBox,
        10,
      );
      expect(recomputeSpy).toHaveBeenCalledTimes(1);
      expect(searchSpy).not.toHaveBeenCalled();
      expect(afterNaNHeal.inViewportTotal).toBe(1);
      expect(afterNaNHeal.visibleInViewport).toEqual(["minCorner"]);

      // Removing the final item resets boundsValid cleanly so a newly inserted
      // item immediately gets the boxContainsAll fast path.
      index.remove("minCorner");
      index.insert("fresh", 20, 20);
      recomputeSpy.mockClear();
      searchSpy.mockClear();
      const afterReset = index.selectVisibleByViewports(
        () => true,
        fullBox,
        fullBox,
        10,
      );
      expect(recomputeSpy).not.toHaveBeenCalled();
      expect(searchSpy).not.toHaveBeenCalled();
      expect(afterReset.inViewportTotal).toBe(1);
      expect(afterReset.visibleInViewport).toEqual(["fresh"]);
    });

    it("scopes multi-frame queries to the current frame with exact parity (100 frames, empty frame, upsert, NaN)", () => {
      const items: { id: string; x: number; y: number; frameKey: string }[] =
        [];
      const numFrames = 100;
      const perFrame = 60;
      for (let f = 0; f < numFrames; f++) {
        const frameKey = frameKeyForLocation({ XY: 0, Z: f, Time: 0 });
        for (let i = 0; i < perFrame; i++) {
          items.push({
            id: `f${f}-obj-${i}`,
            x: ((f * 31 + i * 47) % 1000) + 0.5,
            y: ((f * 53 + i * 29) % 1000) + 0.5,
            frameKey,
          });
        }
      }
      index.bulkLoad(items);
      const allIds = items.map((it) => it.id);
      const frameById = new Map(items.map((it) => [it.id, it.frameKey]));
      const searchSpy = vi.spyOn((index as any).tree, "search");

      const targetFrame = frameKeyForLocation({ XY: 0, Z: 42, Time: 0 });
      const matchesFrame = (id: string) => frameById.get(id) === targetFrame;
      const matchesFrameFiltered = (id: string) =>
        frameById.get(id) === targetFrame && hashString(id) % 3 === 0;

      // Sparse frame (60 items <= 20,000): wide viewport, zoomed-in sparse,
      // mid-zoom, and null bounds must skip tree.search and match naive parity.
      const boxes: (IBoundingBox | null)[] = [
        null,
        { minX: -10, minY: -10, maxX: 1010, maxY: 1010 },
        { minX: 100, minY: 100, maxX: 250, maxY: 250 },
        { minX: 0, minY: 0, maxX: 500, maxY: 500 },
      ];
      for (const matches of [matchesFrame, matchesFrameFiltered]) {
        for (const innerBox of boxes) {
          const outerBox = innerBox
            ? {
                minX: innerBox.minX - (innerBox.maxX - innerBox.minX) * 0.5,
                minY: innerBox.minY - (innerBox.maxY - innerBox.minY) * 0.5,
                maxX: innerBox.maxX + (innerBox.maxX - innerBox.minX) * 0.5,
                maxY: innerBox.maxY + (innerBox.maxY - innerBox.minY) * 0.5,
              }
            : null;
          for (const budget of [0, 10, 40, 100]) {
            searchSpy.mockClear();
            const actual = index.selectVisibleByViewports(
              matches,
              innerBox,
              outerBox,
              budget,
              targetFrame,
            );
            expect(searchSpy).not.toHaveBeenCalled();
            const expected = naiveReference(
              allIds,
              matches,
              innerBox,
              outerBox,
              budget,
            );
            expect(actual.inViewportTotal).toBe(expected.inViewportTotal);
            expect(new Set(actual.visibleInViewport)).toEqual(
              new Set(expected.visibleInViewport),
            );
            expect(new Set(actual.visibleMargin)).toEqual(
              new Set(expected.visibleMargin),
            );
            expect(new Set(actual.visibleOutside)).toEqual(
              new Set(expected.visibleOutside),
            );
          }
        }
      }

      // Empty frame returns immediately in O(1) without touching RBush.
      searchSpy.mockClear();
      const emptyFrame = frameKeyForLocation({ XY: 0, Z: 999, Time: 0 });
      expect(
        index.selectVisibleByViewports(
          () => true,
          { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
          { minX: -500, minY: -500, maxX: 1500, maxY: 1500 },
          100,
          emptyFrame,
        ),
      ).toEqual({
        inViewportTotal: 0,
        visibleInViewport: [],
        visibleMargin: [],
        visibleOutside: [],
      });
      expect(searchSpy).not.toHaveBeenCalled();

      // Upsert moving an item between frames + NaN coord on multi-frame.
      const movedId = "f42-obj-0";
      const destFrame = frameKeyForLocation({ XY: 0, Z: 99, Time: 0 });
      index.insert(movedId, 50, 50, destFrame);
      frameById.set(movedId, destFrame);
      const oldFrameRes = index.selectVisibleByViewports(
        (id) => frameById.get(id) === targetFrame,
        { minX: -10, minY: -10, maxX: 1010, maxY: 1010 },
        { minX: -500, minY: -500, maxX: 1500, maxY: 1500 },
        100,
        targetFrame,
      );
      expect(oldFrameRes.inViewportTotal).toBe(perFrame - 1);
      expect(oldFrameRes.visibleInViewport).not.toContain(movedId);

      // Move (x, y) without passing frameKey preserves destFrame.
      index.insert(movedId, 60, 60);
      const newFrameRes = index.selectVisibleByViewports(
        (id) => frameById.get(id) === destFrame,
        { minX: -10, minY: -10, maxX: 1010, maxY: 1010 },
        { minX: -500, minY: -500, maxX: 1500, maxY: 1500 },
        100,
        destFrame,
      );
      expect(newFrameRes.inViewportTotal).toBe(perFrame + 1);
      expect(newFrameRes.visibleInViewport).toContain(movedId);

      // Non-finite coord on multi-frame lands in outside, never inViewport.
      index.insert("nan-multi", Number.NaN, 10, targetFrame);
      frameById.set("nan-multi", targetFrame);
      const nanRes = index.selectVisibleByViewports(
        (id) => frameById.get(id) === targetFrame,
        { minX: -10, minY: -10, maxX: 1010, maxY: 1010 },
        { minX: -500, minY: -500, maxX: 1500, maxY: 1500 },
        100,
        targetFrame,
      );
      expect(nanRes.inViewportTotal).toBe(perFrame - 1);
      expect(nanRes.visibleOutside).toEqual(["nan-multi"]);
    });

    it("handles single-frame O(1) empty-frame short-circuit and lazy transition to multi-frame on insert", () => {
      const f0 = frameKeyForLocation({ XY: 0, Z: 0, Time: 0 });
      const f1 = frameKeyForLocation({ XY: 0, Z: 1, Time: 0 });
      index.bulkLoad([
        { id: "a", x: 10, y: 10, frameKey: f0 },
        { id: "b", x: 20, y: 20, frameKey: f0 },
      ]);
      // Single-frame dataset keeps byFrame null (0 extra bytes).
      expect((index as any).byFrame).toBeNull();
      const searchSpy = vi.spyOn((index as any).tree, "search");

      // Querying another frame returns empty in O(1).
      const empty = index.selectVisibleByViewports(
        () => true,
        { minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { minX: -50, minY: -50, maxX: 150, maxY: 150 },
        10,
        f1,
      );
      expect(empty.inViewportTotal).toBe(0);
      expect(searchSpy).not.toHaveBeenCalled();

      // Inserting a second frame lazily materializes byFrame.
      index.insert("c", 30, 30, f1);
      expect((index as any).byFrame).not.toBeNull();
      const f1Res = index.selectVisibleByViewports(
        () => true,
        { minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { minX: -50, minY: -50, maxX: 150, maxY: 150 },
        10,
        f1,
      );
      expect(f1Res.inViewportTotal).toBe(1);
      expect(f1Res.visibleInViewport).toEqual(["c"]);
    });

    it("matches naive parity on dense multi-frame datasets exceeding direct-scan threshold", () => {
      // Frame 0 has 21,000 items (> 20,000 threshold) and Frame 1 has 45,000
      // items, exercising both the RBush zoomed-in path and the multi-frame
      // tier-3 outside branches (frame < 50% and frame >= 50% of total).
      const f0 = frameKeyForLocation({ XY: 0, Z: 0, Time: 0 });
      const f1 = frameKeyForLocation({ XY: 0, Z: 1, Time: 0 });
      const items: { id: string; x: number; y: number; frameKey: string }[] =
        [];
      for (let i = 0; i < 21_000; i++) {
        items.push({
          id: `f0-${i}`,
          x: (i * 37) % 10_000,
          y: (i * 53) % 10_000,
          frameKey: f0,
        });
      }
      for (let i = 0; i < 45_000; i++) {
        items.push({
          id: `f1-${i}`,
          x: (i * 41) % 10_000,
          y: (i * 59) % 10_000,
          frameKey: f1,
        });
      }
      index.bulkLoad(items);
      const allIds = items.map((it) => it.id);

      // Tiny zoomed-in box forces tier 3 (`outside`) on both frames.
      const inner = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
      const outer = { minX: -50, minY: -50, maxX: 150, maxY: 150 };
      for (const fk of [f0, f1]) {
        const prefix = fk === f0 ? "f0-" : "f1-";
        const matches = (id: string) => id.startsWith(prefix);
        const actual = index.selectVisibleByViewports(
          matches,
          inner,
          outer,
          500,
          fk,
        );
        const expected = naiveReference(allIds, matches, inner, outer, 500);
        expect(actual.inViewportTotal).toBe(expected.inViewportTotal);
        expect(new Set(actual.visibleInViewport)).toEqual(
          new Set(expected.visibleInViewport),
        );
        expect(new Set(actual.visibleMargin)).toEqual(
          new Set(expected.visibleMargin),
        );
        expect(new Set(actual.visibleOutside)).toEqual(
          new Set(expected.visibleOutside),
        );
      }
    });
  });
});
