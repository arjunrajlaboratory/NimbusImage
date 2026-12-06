/**
 * Real-store tests for `annotationStore.updateVisibilityAndHydration`:
 *   - Spatial-index fast path vs naive reference across zoom regimes, frames,
 *     and small/large filteredIds (verifying visibleAnnotationIds,
 *     viewportAnnotationCount, viewportRenderedCount, hydrationMode, and
 *     hydration selection).
 *   - `immediateHydration: true` collapsing the stacked camera+hydration
 *     debounce while preserving abort-on-supersede and default 200 ms debounce
 *     for direct rapid callers (e.g. frame scrubbing).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { markRaw } from "vue";

vi.mock("@/store/index", () => ({
  default: {
    dataset: { id: "ds-1" },
    isLoggedIn: true,
    xy: 0,
    z: 0,
    time: 0,
    layers: [],
    annotationsAPI: {
      hydrateAnnotations: vi.fn().mockResolvedValue([]),
    },
  },
}));
vi.mock("@/store/sync", () => ({
  default: { setSaving: vi.fn() },
}));
vi.mock("@/store/jobs", () => ({
  default: {},
  jobStates: {},
  createProgressEventCallback: () => () => {},
}));
vi.mock("@/store/progress", () => ({
  default: { create: vi.fn(), complete: vi.fn() },
  ProgressType: {},
}));
vi.mock("@/tools/creation/templates/AnnotationConfiguration.vue", () => ({}));
vi.mock("geojs", () => ({
  default: { util: { pointInPolygon: () => false } },
}));

import annotationStore, {
  IMMEDIATE_HYDRATION_COALESCE_MS,
} from "@/store/annotation";
import store from "@/store/root";
import { AnnotationShape, type IAnnotationStub } from "@/store/model";
import { annotationSpatialIndex } from "@/utils/spatialIndex";
import {
  selectStableSubset,
  selectLargestBySize,
  idHasHydratableShape,
} from "@/utils/annotation";
import { selectVisibleIds } from "@/utils/visibilityBudget";

function makeStub(
  id: string,
  x: number,
  y: number,
  opts: Partial<IAnnotationStub> = {},
): IAnnotationStub {
  return {
    id,
    centroid: { x, y },
    location: { XY: 0, Z: 0, Time: 0 },
    shape: AnnotationShape.Polygon,
    channel: 0,
    tags: [],
    color: null,
    estimatedRadius: 10,
    ...opts,
  };
}

function boundsRect(minX: number, minY: number, maxX: number, maxY: number) {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

describe("annotationStore.updateVisibilityAndHydration (real store)", () => {
  let hydrateSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    hydrateSpy = vi.fn().mockResolvedValue([]);
    (store.state as any).annotation.annotationsAPI = {
      hydrateAnnotations: hydrateSpy,
    };
    annotationStore.resetAnnotationState();
    annotationStore.replaceVisibilityConfig({
      maxVisible: 5000,
      maxHydrated: 2000,
      minimumVisible: 0,
    });
    annotationStore.setStubOnlyMode(true);
  });

  afterEach(() => {
    annotationStore.resetAnnotationState();
    vi.useRealTimers();
  });

  function naiveExpected(
    stubs: IAnnotationStub[],
    params: {
      filteredIds?: string[];
      gcsBounds?: { x: number; y: number }[];
      currentFrameLocation: { XY: number; Z: number; Time: number };
      visibleBudget: number;
      hydrationBudget: number;
    },
  ) {
    const stubsMap = new Map(stubs.map((s) => [s.id, s]));
    const onFrame = (stub: IAnnotationStub | undefined) =>
      !!stub &&
      stub.location.XY === params.currentFrameLocation.XY &&
      stub.location.Z === params.currentFrameLocation.Z &&
      stub.location.Time === params.currentFrameLocation.Time;
    const currentFrameIds = (
      params.filteredIds ?? stubs.map((s) => s.id)
    ).filter((id) => onFrame(stubsMap.get(id)));

    let inViewport = currentFrameIds;
    let ring: string[] = [];
    let outside: string[] = [];
    if (params.gcsBounds && params.gcsBounds.length === 4) {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const pt of params.gcsBounds) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
      const width = maxX - minX;
      const height = maxY - minY;
      ({ inViewport, ring, outside } =
        annotationSpatialIndex.partitionByViewports(
          currentFrameIds,
          { minX, minY, maxX, maxY },
          {
            minX: minX - width * 0.5,
            minY: minY - height * 0.5,
            maxX: maxX + width * 0.5,
            maxY: maxY + height * 0.5,
          },
        ));
    }
    const visibleIds = selectVisibleIds({
      inViewportIds: inViewport,
      marginIds: ring,
      offViewportIds: outside,
      budget: params.visibleBudget,
      selectSubset: selectStableSubset,
    });
    const visibleSet = new Set(visibleIds);
    const viewportRendered = inViewport.filter((id) =>
      visibleSet.has(id),
    ).length;

    const needsHyd = (id: string) =>
      visibleSet.has(id) && idHasHydratableShape(id, stubsMap);
    const sizeOf = (id: string) => stubsMap.get(id)?.estimatedRadius ?? 0;
    const hydIn = inViewport.filter(needsHyd);
    let idsToHydrate: string[];
    if (hydIn.length >= params.hydrationBudget) {
      idsToHydrate = selectLargestBySize(hydIn, sizeOf, params.hydrationBudget);
    } else {
      const offHyd = [...ring, ...outside].filter(needsHyd);
      idsToHydrate = [
        ...hydIn,
        ...selectLargestBySize(
          offHyd,
          sizeOf,
          params.hydrationBudget - hydIn.length,
        ),
      ];
    }

    return {
      visibleSet,
      viewportTotal: inViewport.length,
      viewportRendered,
      hydrateSet: new Set(idsToHydrate),
    };
  }

  it("matches naive reference across sparse zoomed-in, dense mid-zoom, zoomed-out, multi-frame, and filters", () => {
    const stubs: IAnnotationStub[] = [];
    for (let i = 0; i < 300; i++) {
      stubs.push(
        makeStub(
          `65f0a1b2c3d4e5f6000${i.toString(16).padStart(5, "0")}`,
          (i * 41) % 1000,
          (i * 67) % 1000,
          {
            location: { XY: 0, Z: i % 2, Time: 0 },
            shape:
              i % 7 === 0 ? AnnotationShape.Point : AnnotationShape.Polygon,
            estimatedRadius: 2 + (i % 15),
          },
        ),
      );
    }
    annotationStore.setStubsFromServer(stubs);

    const frame0 = { XY: 0, Z: 0, Time: 0 };
    const smallFilter = stubs.slice(0, 20).map((s) => s.id); // < 25% → fallback path
    const largeFilter = stubs.slice(0, 200).map((s) => s.id); // >= 25% → fast path

    const cases = [
      // Sparse zoomed-in: inViewport + ring < visibleBudget (pulls from outside)
      {
        gcsBounds: boundsRect(0, 0, 80, 80),
        maxVisible: 60,
        maxHydrated: 30,
      },
      // Dense mid-zoom: inViewport >= visibleBudget
      {
        gcsBounds: boundsRect(0, 0, 600, 600),
        maxVisible: 25,
        maxHydrated: 15,
      },
      // Full-bounds zoomed-out: boxContainsAll(innerBox)
      {
        gcsBounds: boundsRect(-50, -50, 1050, 1050),
        maxVisible: 40,
        maxHydrated: 20,
      },
      // No gcsBounds
      {
        gcsBounds: undefined,
        maxVisible: 35,
        maxHydrated: 10,
      },
      // Small filteredIds (fallback path)
      {
        filteredIds: smallFilter,
        gcsBounds: boundsRect(0, 0, 200, 200),
        maxVisible: 15,
        maxHydrated: 8,
      },
      // Large filteredIds (fast path)
      {
        filteredIds: largeFilter,
        gcsBounds: boundsRect(0, 0, 200, 200),
        maxVisible: 45,
        maxHydrated: 20,
      },
    ];

    for (const c of cases) {
      hydrateSpy.mockClear();
      annotationStore.updateVisibilityAndHydration({
        ...(c.filteredIds ? { filteredIds: c.filteredIds } : {}),
        ...(c.gcsBounds ? { gcsBounds: c.gcsBounds } : {}),
        currentFrameLocation: frame0,
        maxVisible: c.maxVisible,
        maxHydrated: c.maxHydrated,
        immediateHydration: true,
      });
      vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);

      const expected = naiveExpected(stubs, {
        filteredIds: c.filteredIds,
        gcsBounds: c.gcsBounds,
        currentFrameLocation: frame0,
        visibleBudget: c.maxVisible,
        hydrationBudget: Math.min(c.maxHydrated, c.maxVisible),
      });

      expect(annotationStore.visibleAnnotationIds).toEqual(expected.visibleSet);
      expect(annotationStore.viewportAnnotationCount).toBe(
        expected.viewportTotal,
      );
      expect(annotationStore.viewportRenderedCount).toBe(
        expected.viewportRendered,
      );
      expect(annotationStore.hydrationMode).toBe(
        expected.hydrateSet.size > 0 ? "shapes" : "dots",
      );

      if (expected.hydrateSet.size > 0) {
        expect(hydrateSpy).toHaveBeenCalledTimes(1);
        expect(new Set(hydrateSpy.mock.calls[0][0])).toEqual(
          expected.hydrateSet,
        );
      } else {
        expect(hydrateSpy).not.toHaveBeenCalled();
      }
    }
  });

  it("falls back safely when annotationStubs is populated without the spatial index", () => {
    const s1 = makeStub("manual-1", 10, 10);
    const s2 = makeStub("manual-2", 500, 500);
    // Deliberately populate annotationStubs directly without touching spatialIndex.
    (store.state as any).annotation.annotationStubs = markRaw(
      new Map([
        [s1.id, s1],
        [s2.id, s2],
      ]),
    );
    expect(annotationSpatialIndex.size).toBe(0);

    annotationStore.updateVisibilityAndHydration({
      gcsBounds: boundsRect(0, 0, 100, 100),
      currentFrameLocation: { XY: 0, Z: 0, Time: 0 },
      maxVisible: 10,
      maxHydrated: 10,
    });

    // Unindexed items are classified as outside; both still selected within budget.
    expect(annotationStore.visibleAnnotationIds).toEqual(
      new Set(["manual-1", "manual-2"]),
    );
    expect(annotationStore.viewportAnnotationCount).toBe(0);
    expect(annotationStore.viewportRenderedCount).toBe(0);
  });

  it("debounces hydration by 200 ms by default, and coalesces immediateHydration within 16 ms", () => {
    annotationStore.setStubsFromServer([makeStub("poly-1", 50, 50)]);
    const loc = { XY: 0, Z: 0, Time: 0 };

    // Default (e.g. frame scrub): waits 200 ms.
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: loc,
      gcsBounds: boundsRect(0, 0, 100, 100),
    });
    expect(hydrateSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(199);
    expect(hydrateSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    const firstSignal: AbortSignal = hydrateSpy.mock.calls[0][1];
    expect(firstSignal.aborted).toBe(false);

    // Immediate (e.g. post-camera-debounce pan): waits only the 16 ms coalesce
    // window, then aborts previous in-flight fetch and starts the new one.
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: loc,
      gcsBounds: boundsRect(0, 0, 100, 100),
      immediateHydration: true,
    });
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS - 1);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(firstSignal.aborted).toBe(true);
    expect(hydrateSpy).toHaveBeenCalledTimes(2);
    const secondSignal: AbortSignal = hydrateSpy.mock.calls[1][1];
    expect(secondSignal.aborted).toBe(false);
  });

  it("coalesces multiple immediateHydration calls across viewers into a single /hydrate POST with 0 aborts", () => {
    annotationStore.setStubsFromServer([
      makeStub("poly-a", 50, 50),
      makeStub("poly-b", 60, 60),
    ]);
    const loc = { XY: 0, Z: 0, Time: 0 };
    const bounds = boundsRect(0, 0, 100, 100);

    // Simulate 3 mounted AnnotationViewers in unroll mode firing their trailing
    // camera debounce callbacks within a few milliseconds of each other.
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: loc,
      gcsBounds: bounds,
      immediateHydration: true,
    });
    vi.advanceTimersByTime(3);
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: loc,
      gcsBounds: bounds,
      immediateHydration: true,
    });
    vi.advanceTimersByTime(3);
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: loc,
      gcsBounds: bounds,
      immediateHydration: true,
    });

    expect(hydrateSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);

    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    expect(hydrateSpy.mock.calls[0][1].aborted).toBe(false);
  });

  it("cancels a pending debounced hydration when an immediateHydration call arrives", () => {
    annotationStore.setStubsFromServer([
      makeStub("poly-z0", 50, 50, { location: { XY: 0, Z: 0, Time: 0 } }),
      makeStub("poly-z1", 50, 50, { location: { XY: 0, Z: 1, Time: 0 } }),
    ]);

    // Schedule debounced hydration on Z=0.
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: { XY: 0, Z: 0, Time: 0 },
      gcsBounds: boundsRect(0, 0, 100, 100),
    });
    vi.advanceTimersByTime(100);
    expect(hydrateSpy).not.toHaveBeenCalled();

    // Immediate call on Z=1 cancels the Z=0 timer and fetches Z=1 after 16 ms.
    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: { XY: 0, Z: 1, Time: 0 },
      gcsBounds: boundsRect(0, 0, 100, 100),
      immediateHydration: true,
    });
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    expect(hydrateSpy.mock.calls[0][0]).toEqual(["poly-z1"]);

    // Advancing past the original 200 ms must not fire the canceled Z=0 fetch.
    vi.advanceTimersByTime(500);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
  });

  it("suppress: true cancels hydration even when immediateHydration is set", () => {
    annotationStore.setStubsFromServer([makeStub("poly-1", 50, 50)]);

    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: { XY: 0, Z: 0, Time: 0 },
      gcsBounds: boundsRect(0, 0, 100, 100),
      immediateHydration: true,
    });
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    const signal: AbortSignal = hydrateSpy.mock.calls[0][1];
    expect(signal.aborted).toBe(false);

    annotationStore.updateVisibilityAndHydration({
      currentFrameLocation: { XY: 0, Z: 0, Time: 0 },
      suppress: true,
      immediateHydration: true,
    });
    expect(signal.aborted).toBe(true);
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
  });

  it("matches naive parity on a 100-frame dataset and handles empty frames in O(1)", () => {
    const stubs: IAnnotationStub[] = [];
    for (let t = 0; t < 100; t++) {
      for (let i = 0; i < 20; i++) {
        stubs.push(
          makeStub(`t${t}-a${i}`, (i * 50) % 1000, (t * 10 + i * 30) % 1000, {
            location: { XY: 0, Z: 0, Time: t },
            estimatedRadius: 3 + (i % 7),
          }),
        );
      }
    }
    annotationStore.setStubsFromServer(stubs);

    const loc = { XY: 0, Z: 0, Time: 57 };
    const bounds = boundsRect(-10, -10, 1010, 1010);
    annotationStore.updateVisibilityAndHydration({
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 12,
      maxHydrated: 6,
      immediateHydration: true,
    });
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);

    const expected = naiveExpected(stubs, {
      gcsBounds: bounds,
      currentFrameLocation: loc,
      visibleBudget: 12,
      hydrationBudget: 6,
    });
    expect(annotationStore.visibleAnnotationIds).toEqual(expected.visibleSet);
    expect(annotationStore.viewportAnnotationCount).toBe(
      expected.viewportTotal,
    );
    expect(annotationStore.viewportRenderedCount).toBe(
      expected.viewportRendered,
    );
    expect(new Set(hydrateSpy.mock.calls[0][0])).toEqual(expected.hydrateSet);

    // Empty frame on multi-frame dataset
    hydrateSpy.mockClear();
    annotationStore.updateVisibilityAndHydration({
      gcsBounds: bounds,
      currentFrameLocation: { XY: 0, Z: 0, Time: 999 },
      maxVisible: 12,
      maxHydrated: 6,
      immediateHydration: true,
    });
    vi.advanceTimersByTime(IMMEDIATE_HYDRATION_COALESCE_MS);
    expect(annotationStore.visibleAnnotationIds.size).toBe(0);
    expect(annotationStore.viewportAnnotationCount).toBe(0);
    expect(annotationStore.viewportRenderedCount).toBe(0);
    expect(hydrateSpy).not.toHaveBeenCalled();
  });

  it("honors empty filteredIds ([] and empty Set) as zero matches against a non-empty stub map", () => {
    annotationStore.setStubsFromServer([
      makeStub("a", 10, 10),
      makeStub("b", 20, 20),
      makeStub("c", 30, 30),
    ]);
    const loc = { XY: 0, Z: 0, Time: 0 };
    const bounds = boundsRect(0, 0, 100, 100);

    for (const emptyFilter of [[] as string[], new Set<string>()]) {
      hydrateSpy.mockClear();
      annotationStore.updateVisibilityAndHydration({
        filteredIds: emptyFilter,
        gcsBounds: bounds,
        currentFrameLocation: loc,
        maxVisible: 100,
        maxHydrated: 100,
        immediateHydration: true,
      });
      expect(annotationStore.visibleAnnotationIds.size).toBe(0);
      expect(annotationStore.viewportAnnotationCount).toBe(0);
      expect(annotationStore.viewportRenderedCount).toBe(0);
      expect(annotationStore.hydrationMode).toBe("dots");
      expect(hydrateSpy).not.toHaveBeenCalled();
    }
  });

  it("accepts a ReadonlySet<string> for filteredIds on both fast and fallback paths", () => {
    const stubs = Array.from({ length: 40 }, (_, i) =>
      makeStub(`ann-${i}`, i * 10, i * 10),
    );
    annotationStore.setStubsFromServer(stubs);
    const loc = { XY: 0, Z: 0, Time: 0 };
    const bounds = boundsRect(0, 0, 150, 150);

    // Small set (< 25% of 40 → fallback path)
    const smallIds = stubs.slice(0, 5).map((s) => s.id);
    annotationStore.updateVisibilityAndHydration({
      filteredIds: new Set(smallIds),
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 3,
      maxHydrated: 2,
      immediateHydration: true,
    });
    const smallSetResult = {
      visible: new Set(annotationStore.visibleAnnotationIds),
      total: annotationStore.viewportAnnotationCount,
      rendered: annotationStore.viewportRenderedCount,
    };
    annotationStore.updateVisibilityAndHydration({
      filteredIds: smallIds,
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 3,
      maxHydrated: 2,
      immediateHydration: true,
    });
    expect(smallSetResult.visible).toEqual(
      annotationStore.visibleAnnotationIds,
    );
    expect(smallSetResult.total).toBe(annotationStore.viewportAnnotationCount);
    expect(smallSetResult.rendered).toBe(annotationStore.viewportRenderedCount);

    // Large set (>= 25% of 40 → fast path)
    const largeIds = stubs.slice(0, 30).map((s) => s.id);
    annotationStore.updateVisibilityAndHydration({
      filteredIds: new Set(largeIds),
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 10,
      maxHydrated: 5,
      immediateHydration: true,
    });
    const largeSetResult = {
      visible: new Set(annotationStore.visibleAnnotationIds),
      total: annotationStore.viewportAnnotationCount,
      rendered: annotationStore.viewportRenderedCount,
    };
    annotationStore.updateVisibilityAndHydration({
      filteredIds: largeIds,
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 10,
      maxHydrated: 5,
      immediateHydration: true,
    });
    expect(largeSetResult.visible).toEqual(
      annotationStore.visibleAnnotationIds,
    );
    expect(largeSetResult.total).toBe(annotationStore.viewportAnnotationCount);
    expect(largeSetResult.rendered).toBe(annotationStore.viewportRenderedCount);
  });

  it("deduplicates duplicate array entries in filteredIds on the fallback path", () => {
    // 20 stubs in total; passing 3 entries (2 duplicates + 1 distinct) stays
    // under 25% so it exercises the fallback path.
    const stubs = Array.from({ length: 20 }, (_, i) =>
      makeStub(`dup-${i}`, i * 5, i * 5),
    );
    annotationStore.setStubsFromServer(stubs);
    const loc = { XY: 0, Z: 0, Time: 0 };
    const bounds = boundsRect(0, 0, 100, 100);

    annotationStore.updateVisibilityAndHydration({
      filteredIds: ["dup-0", "dup-0", "dup-1"],
      gcsBounds: bounds,
      currentFrameLocation: loc,
      maxVisible: 2,
      maxHydrated: 2,
      immediateHydration: true,
    });

    // Without deduplication, dup-0 would be counted twice (viewportTotal = 3)
    // and consume both budget slots, dropping dup-1.
    expect(annotationStore.viewportAnnotationCount).toBe(2);
    expect(annotationStore.viewportRenderedCount).toBe(2);
    expect(annotationStore.visibleAnnotationIds).toEqual(
      new Set(["dup-0", "dup-1"]),
    );
  });
});
