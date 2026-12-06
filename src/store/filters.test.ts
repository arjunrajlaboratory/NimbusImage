/**
 * Regression test for the property-filter leak across dataset switches.
 *
 * Bug: switching datasets left the previous dataset's property filters (and
 * ROI / tag / selection / id filters) in the global `filters` module. In the
 * next dataset those chips referenced property IDs that no longer resolved, so
 * they rendered as broken, uneditable filters the user had to delete by hand.
 *
 * Fix: `setSelectedDataset` now dispatches `resetFilterState` alongside the
 * existing annotation/property resets. This test pins the reset behavior:
 * every dataset-scoped field is cleared, while the generic `onlyCurrentFrame`
 * view toggle is preserved.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  scheduleAnnotationBrowserSave: vi.fn(),
}));

// The filters module only touches these dependencies inside getters/actions
// that this test does not exercise, but they must be importable so the module
// evaluates. Mock them to avoid pulling in the full store/geojs graph.
// Reactive, so getters that read it (filtersOutsideListSchema) recompute.
vi.mock("./index", async () => {
  const { reactive } = await import("vue");
  return {
    default: reactive({
      xy: 0,
      z: 0,
      time: 0,
      dataset: null,
      configuration: null as any,
      showAnnotationsFromHiddenLayers: true,
      scheduleAnnotationBrowserSave: mocks.scheduleAnnotationBrowserSave,
    }),
  };
});
vi.mock("./annotation", () => ({
  default: {
    annotations: [],
    selectedAnnotationIds: ["a", "b"],
    stubOnlyMode: false,
    annotationCentroids: {},
    // Minimal population for the filteredAnnotations / gate tests below.
    annotationsForIteration: [{ id: "a" }, { id: "b" }, { id: "c" }],
  },
}));
vi.mock("./properties", () => ({
  default: {
    propertyValues: {},
    propertiesAPI: { getPropertyHistogram: () => Promise.resolve([]) },
    // A dataset with a UMAP property, for the UMAP-plot tests.
    computedPropertyPaths: [
      ["area", "Area"],
      ["umap", "x"],
      ["umap", "y"],
    ],
    getPropertyById: (id: string) =>
      ({ umap: { name: "UMAP" }, area: { name: "Blob metrics" } })[id],
  },
}));
vi.mock("geojs", () => ({
  default: { util: { pointInPolygon: () => false } },
}));
vi.mock("@/utils/annotation", () => ({
  tagCloudFilterFunction: () => true,
  annotationTestPoints: () => [],
}));

import filters from "./filters";
import {
  IGeoJSPosition,
  PropertyFilterMode,
  TPropertyHistogram,
} from "./model";

function populateEveryFilter() {
  filters.setTagFilter({
    id: "tagFilter",
    exclusive: true,
    enabled: true,
    tags: ["nucleus", "red blob"],
  });
  filters.togglePropertyPathFiltering(["prop-id-from-dataset-A", "Area"]);
  filters.updatePropertyFilter({
    range: { min: 400, max: 975 },
    id: "filter-A",
    propertyPath: ["prop-id-from-dataset-A", "Area"],
    exclusive: false,
    enabled: true,
    valuesOrRange: PropertyFilterMode.Range,
  });
  filters.newROIFilter();
  const roi: IGeoJSPosition[] = [{ x: 0, y: 0 }];
  filters.validateNewROIFilter(roi);
  filters.newROIFilter(); // leaves an in-progress emptyROIFilter set
  filters.newAnnotationIdFilter(["ann-1", "ann-2"]);
  filters.addSelectionAsFilter(); // reads annotation.selectedAnnotationIds
  const histogram: TPropertyHistogram = [];
  filters.setPropertyHistograms({ "prop-id-from-dataset-A###Area": histogram });
}

describe("filters.resetFilterState", () => {
  beforeEach(() => {
    filters.resetFilterState();
    filters.setOnlyCurrentFrame(false);
  });

  it("clears every dataset-scoped filter so nothing leaks into the next dataset", () => {
    populateEveryFilter();

    // Sanity: state is actually populated before the reset.
    expect(filters.propertyFilters.length).toBe(1);
    expect(filters.filterPaths.length).toBe(1);
    expect(filters.roiFilters.length).toBe(1);
    expect(filters.emptyROIFilter).not.toBeNull();
    expect(filters.annotationIdFilters.length).toBe(1);
    expect(filters.tagFilter.tags.length).toBe(2);
    expect(filters.selectionFilter.enabled).toBe(true);
    expect(Object.keys(filters.histograms).length).toBe(1);

    filters.resetFilterState();

    expect(filters.propertyFilters).toEqual([]);
    expect(filters.filterPaths).toEqual([]);
    expect(filters.roiFilters).toEqual([]);
    expect(filters.emptyROIFilter).toBeNull();
    expect(filters.annotationIdFilters).toEqual([]);
    expect(filters.histograms).toEqual({});
    expect(filters.tagFilter.enabled).toBe(false);
    expect(filters.tagFilter.tags).toEqual([]);
    expect(filters.selectionFilter.enabled).toBe(false);
    expect(filters.selectionFilter.annotationIds).toEqual([]);
  });

  it("preserves the generic onlyCurrentFrame view toggle across a reset", () => {
    filters.setOnlyCurrentFrame(true);

    filters.resetFilterState();

    expect(filters.onlyCurrentFrame).toBe(true);
  });

  it("clears analysis plots on reset", () => {
    filters.addAnalysisPlot("plot-1");

    filters.resetFilterState();

    expect(filters.analysisPlots).toEqual([]);
  });
});

describe("analysis plot gates", () => {
  beforeEach(() => {
    filters.resetFilterState();
    mocks.scheduleAnnotationBrowserSave.mockClear();
  });

  const filteredIds = () =>
    filters.filteredAnnotations.map(
      (annotation: { id: string }) => annotation.id,
    );

  // A gate is a polygon; the ids inside it are derived by
  // refreshAnalysisGateIds. These tests drive the derived map directly so they
  // pin the COMPOSITION rules; resolveAnalysisGateIds (polygon -> ids) is
  // covered in analysisGating.test.ts.
  const GATE = {
    categoryKeyVersion: 1 as const,
    vertices: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ],
    xCategories: null,
    yCategories: null,
  };

  it("passes everything through while no gate is drawn", () => {
    filters.addAnalysisPlot("p1");
    expect(filteredIds()).toEqual(["a", "b", "c"]);
    expect(filters.activeAnalysisGateCount).toBe(0);
    expect(filters.activeFilterCount).toBe(0);
  });

  it("does not constrain a drawn gate until its ids have been resolved", () => {
    // The window between drawing a gate and the values needed to resolve it
    // arriving must not hide everything.
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    expect(filteredIds()).toEqual(["a", "b", "c"]);
    expect(filters.activeAnalysisGateCount).toBe(0);
    expect(filters.activeFilterCount).toBe(0);
  });

  it("ANDs the enabled resolved gates into filteredAnnotations", () => {
    filters.addAnalysisPlot("p1");
    filters.addAnalysisPlot("p2");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisPlotGate({ id: "p2", gate: GATE });

    filters.setAnalysisGateIds({ p1: ["a", "b"] });
    expect(filteredIds()).toEqual(["a", "b"]);
    // Gates count on the ANALYSIS badge, not the Filters badge: each badge
    // counts what its own panel shows, so a lone gate no longer makes the
    // Filters button claim a filter its panel cannot display.
    expect(filters.activeAnalysisGateCount).toBe(1);
    expect(filters.activeFilterCount).toBe(0);

    filters.setAnalysisGateIds({ p1: ["a", "b"], p2: ["b", "c"] });
    expect(filteredIds()).toEqual(["b"]);
    expect(filters.activeAnalysisGateCount).toBe(2);
    expect(filters.activeFilterCount).toBe(0);

    // Disabling drops the constraint without losing the drawn polygon.
    filters.toggleAnalysisPlotGateEnabled("p2");
    expect(filteredIds()).toEqual(["a", "b"]);
    expect(
      filters.analysisPlots.find((plot) => plot.id === "p2")?.gate,
    ).toEqual(GATE);

    // Clearing the other gate restores the full population.
    filters.setAnalysisPlotGate({ id: "p1", gate: null });
    expect(filteredIds()).toEqual(["a", "b", "c"]);
  });

  it("treats an empty resolved gate as filtering everything out", () => {
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: [] });
    expect(filteredIds()).toEqual([]);
  });

  it("changes display and color without touching the gate or its ids", () => {
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: ["a"] });
    mocks.scheduleAnnotationBrowserSave.mockClear();

    filters.setAnalysisPlotDisplay({
      id: "p1",
      display: "dots",
      colorBy: { type: "categorical", key: "tags" },
    });

    expect(filters.analysisPlots[0]).toMatchObject({
      gate: GATE,
      display: "dots",
      colorBy: { type: "categorical", key: "tags" },
    });
    expect(filters.analysisGateIds.p1).toEqual(["a"]);
    expect(filteredIds()).toEqual(["a"]);
    // Saved with the configuration, like any plot edit.
    expect(mocks.scheduleAnnotationBrowserSave).toHaveBeenCalled();
  });

  it("opens the UMAP as colored dots, reusing a plot of the same axes", async () => {
    const umapX = { type: "property" as const, path: ["umap", "x"] };
    const umapY = { type: "property" as const, path: ["umap", "y"] };
    expect(filters.umapAxes).toEqual({ xAxis: umapX, yAxis: umapY });

    expect(await filters.ensureUmapPlot("u1")).toBe("u1");
    expect(filters.analysisPlots).toEqual([
      {
        id: "u1",
        xAxis: umapX,
        yAxis: umapY,
        display: "dots",
        colorBy: { type: "categorical", key: "tags" },
        gate: null,
        gateEnabled: true,
      },
    ]);
    // Asking again reuses it.
    expect(await filters.ensureUmapPlot("u2")).toBe("u1");
    expect(filters.analysisPlots).toHaveLength(1);

    // A saved density plot of the UMAP is switched to dots, keeping its
    // color and its gate.
    filters.resetFilterState();
    filters.addAnalysisPlot("d1");
    filters.setAnalysisPlotAxes({ id: "d1", xAxis: umapX, yAxis: umapY });
    filters.setAnalysisPlotGate({ id: "d1", gate: GATE });
    filters.setAnalysisPlotDisplay({
      id: "d1",
      colorBy: { type: "property", path: ["area", "Area"] },
    });
    expect(await filters.ensureUmapPlot("u3")).toBe("d1");
    expect(filters.analysisPlots[0]).toMatchObject({
      display: "dots",
      colorBy: { type: "property", path: ["area", "Area"] },
      gate: GATE,
    });
  });

  it("invalidates the gate and its ids when an axis changes", () => {
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: ["a"] });
    expect(filteredIds()).toEqual(["a"]);

    filters.setAnalysisPlotAxes({
      id: "p1",
      xAxis: { type: "categorical", key: "tags" },
    });

    expect(filters.analysisPlots[0].gate).toBeNull();
    expect(filters.analysisGateIds.p1).toBeUndefined();
    expect(filters.analysisPlots[0].xAxis).toEqual({
      type: "categorical",
      key: "tags",
    });
    expect(filteredIds()).toEqual(["a", "b", "c"]);
  });

  it("drops missing property axes and invalidates their dependent plot suffix", () => {
    filters.hydrateAnalysisPlots([
      {
        id: "p1",
        xAxis: { type: "property", path: ["kept", "Area"] },
        yAxis: { type: "categorical", key: "tags" },
        gate: GATE,
        gateEnabled: true,
      },
      {
        id: "p2",
        xAxis: { type: "property", path: ["deleted", "Area"] },
        yAxis: { type: "categorical", key: "shape" },
        gate: GATE,
        gateEnabled: true,
      },
      {
        id: "p3",
        xAxis: { type: "categorical", key: "channel" },
        yAxis: { type: "categorical", key: "tags" },
        gate: GATE,
        gateEnabled: true,
      },
    ]);
    filters.setAnalysisGateIds({ p1: ["a", "b"], p2: ["b"], p3: ["b"] });

    filters.reconcileAnalysisPlotsForPropertyIds(["kept"]);

    expect(filters.analysisPlots[0].xAxis).toEqual({
      type: "property",
      path: ["kept", "Area"],
    });
    expect(filters.analysisPlots[0].gate).toEqual(GATE);
    expect(filters.analysisPlots[1].xAxis).toBeNull();
    expect(filters.analysisPlots[1].gate).toBeNull();
    expect(filters.analysisGateIds).toEqual({ p1: ["a", "b"] });
    expect(mocks.scheduleAnnotationBrowserSave).toHaveBeenCalledTimes(1);
  });

  it("removing a plot removes its gate from the composition", () => {
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: ["a"] });
    expect(filteredIds()).toEqual(["a"]);

    filters.removeAnalysisPlot("p1");
    expect(filters.analysisPlots).toEqual([]);
    expect(filters.analysisGateIds.p1).toBeUndefined();
    expect(filteredIds()).toEqual(["a", "b", "c"]);
  });

  it.each([
    {
      edit: "replacing an upstream gate",
      mutate: () =>
        filters.setAnalysisPlotGate({
          id: "p1",
          gate: { ...GATE, vertices: [...GATE.vertices] },
        }),
      expectedFirstIds: undefined,
    },
    {
      edit: "changing an upstream axis",
      mutate: () =>
        filters.setAnalysisPlotAxes({
          id: "p1",
          xAxis: { type: "categorical" as const, key: "tags" as const },
        }),
      expectedFirstIds: undefined,
    },
    {
      edit: "removing an upstream plot",
      mutate: () => filters.removeAnalysisPlot("p1"),
      expectedFirstIds: undefined,
    },
    {
      edit: "toggling an upstream gate",
      mutate: () => filters.toggleAnalysisPlotGateEnabled("p1"),
      // Enabling/disabling a plot changes the population reaching later plots,
      // but not the population against which this plot's own gate was resolved.
      expectedFirstIds: ["a", "b"],
    },
  ])("drops stale downstream ids after $edit", async (testCase) => {
    for (const id of ["p1", "p2", "p3"]) {
      await filters.addAnalysisPlot(id);
      await filters.setAnalysisPlotGate({ id, gate: GATE });
    }
    filters.setAnalysisGateIds({
      p1: ["a", "b"],
      p2: ["b"],
      p3: ["b"],
    });

    await testCase.mutate();

    expect(filters.analysisGateIds.p1).toEqual(testCase.expectedFirstIds);
    expect(filters.analysisGateIds.p2).toBeUndefined();
    expect(filters.analysisGateIds.p3).toBeUndefined();
  });

  it("exposes active gates as raw id lists, not Sets", () => {
    // buildListFilters forwards these straight to the backend, so materializing
    // a Set per gate just to hand it back as an array would be pure waste.
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: ["a", "b"] });
    expect(filters.activeAnalysisGateIdLists).toEqual([["a", "b"]]);
    filters.toggleAnalysisPlotGateEnabled("p1");
    expect(filters.activeAnalysisGateIdLists).toEqual([]);
  });

  it("short-circuits the analysis signature when nothing needs resolving", () => {
    // Guards the cost: with no gate and nobody looking, this getter must not
    // touch the population.
    filters.addAnalysisPlot("p1");
    expect(filters.analysisInputSignature).toBe("idle");
    filters.setAnalysisPlotAxes({
      id: "p1",
      xAxis: { type: "property", path: ["prop", "Area"] },
      yAxis: { type: "property", path: ["prop", "Intensity"] },
    });
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    expect(filters.analysisInputSignature).not.toBe("idle");
  });

  it("wakes the analysis signature when the panel opens with no gate", () => {
    // The panel needs values for ungated plots to draw them, so opening it has
    // to trigger the fetch even though no gate needs resolving.
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotAxes({
      id: "p1",
      xAxis: { type: "property", path: ["prop", "Area"] },
      yAxis: { type: "categorical", key: "shape" },
    });
    expect(filters.analysisInputSignature).toBe("idle");
    filters.setAnalysisPanelOpen(true);
    expect(filters.analysisInputSignature).not.toBe("idle");
    filters.setAnalysisPanelOpen(false);
  });

  it("signs the id-membership filters without serializing their ids", () => {
    // A select-all puts tens of thousands of ids in the selection filter, and
    // the watchers keyed off this re-evaluate on every frame scrub.
    filters.newAnnotationIdFilter(["aaa", "bbb", "ccc"]);
    const sig = filters.membershipFilterSignature;
    expect(sig).not.toContain("aaa");
    expect(sig).not.toContain("ccc");
    // ...and it still changes when the membership does, including a same-length
    // change at a position a sampled signature would have missed.
    filters.removeAnnotationIdFilter("Annotation List Filter 0");
    filters.newAnnotationIdFilter(["aaa", "ZZZ", "ccc"]);
    expect(filters.membershipFilterSignature).not.toBe(sig);
  });
});

describe("filtersOutsideListSchema", () => {
  it("names the hidden-layer rule only when a layer is actually hidden", async () => {
    const main = (await import("./index")).default as any;
    main.showAnnotationsFromHiddenLayers = false;
    main.configuration = { layers: [{ visible: true }, { visible: true }] };
    expect(filters.filtersOutsideListSchema).toEqual([]);
    main.configuration = { layers: [{ visible: true }, { visible: false }] };
    expect(filters.filtersOutsideListSchema).toEqual([
      "hidden-layer visibility",
    ]);
    main.showAnnotationsFromHiddenLayers = true;
    main.configuration = null;
  });
});

describe("hasActiveAnnotationFilters and hasActiveNonGateFilters", () => {
  const GATE = {
    categoryKeyVersion: 1 as const,
    vertices: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ],
    xCategories: null,
    yCategories: null,
  };

  beforeEach(() => {
    filters.resetFilterState();
    filters.setOnlyCurrentFrame(false);
  });

  it("is false by default and ignores non-narrowing states", async () => {
    const main = (await import("./index")).default as any;
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // Hidden-layer visibility does not narrow filteredAnnotations.
    main.showAnnotationsFromHiddenLayers = false;
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);
    main.showAnnotationsFromHiddenLayers = true;

    // An in-progress ROI filter (emptyROIFilter) narrows nothing yet.
    filters.newROIFilter();
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);
    filters.cancelROISelection();

    // A drawn gate whose ids are unresolved narrows nothing yet.
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // An enabled values-mode property filter with empty values is a no-op
    // pass-all (matching collectActiveConstraints / dropNoOpPropertyFilters)
    // and must stay on the no-filter fast path.
    filters.updatePropertyFilter({
      id: "pf-empty-values",
      propertyPath: ["p", "kind"],
      range: { min: 0, max: 0 },
      exclusive: false,
      enabled: true,
      valuesOrRange: PropertyFilterMode.Values,
      values: [],
    });
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);
    const annotation = (await import("./annotation")).default as any;
    expect(filters.filteredAnnotations).toBe(
      annotation.annotationsForIteration,
    );

    // Adding a value narrows the population and flips both flags true.
    filters.updatePropertyFilter({
      id: "pf-empty-values",
      propertyPath: ["p", "kind"],
      range: { min: 0, max: 0 },
      exclusive: false,
      enabled: true,
      valuesOrRange: PropertyFilterMode.Values,
      values: ["A"],
    });
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
  });

  it("turns true for each non-gate filter kind and false again when disabled", () => {
    // onlyCurrentFrame
    filters.setOnlyCurrentFrame(true);
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.setOnlyCurrentFrame(false);
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // selectionFilter
    filters.addSelectionAsFilter();
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.clearSelection();
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // tagFilter
    filters.setTagFilter({
      id: "tagFilter",
      exclusive: false,
      enabled: true,
      tags: ["cell"],
    });
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.setTagFilter({
      id: "tagFilter",
      exclusive: false,
      enabled: false,
      tags: ["cell"],
    });
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // propertyFilter
    filters.updatePropertyFilter({
      id: "pf1",
      propertyPath: ["p", "Area"],
      range: { min: 0, max: 10 },
      exclusive: false,
      enabled: true,
      valuesOrRange: PropertyFilterMode.Range,
    });
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.updatePropertyFilter({
      id: "pf1",
      propertyPath: ["p", "Area"],
      range: { min: 0, max: 10 },
      exclusive: false,
      enabled: false,
      valuesOrRange: PropertyFilterMode.Range,
    });
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // roiFilter
    filters.newROIFilter();
    filters.validateNewROIFilter([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]);
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.toggleRoiFilterEnabled("Region Filter 0");
    expect(filters.hasActiveAnnotationFilters).toBe(false);

    // annotationIdFilter
    filters.newAnnotationIdFilter(["a"]);
    expect(filters.hasActiveNonGateFilters).toBe(true);
    expect(filters.hasActiveAnnotationFilters).toBe(true);
    filters.toggleAnnotationIdFilterEnabled("Annotation List Filter 0");
    expect(filters.hasActiveAnnotationFilters).toBe(false);
  });

  it("reflects resolved enabled analysis gates in hasActiveAnnotationFilters only", () => {
    filters.addAnalysisPlot("p1");
    filters.setAnalysisPlotGate({ id: "p1", gate: GATE });
    filters.setAnalysisGateIds({ p1: [] });
    // Even an empty resolved gate IS an active filter (matches 0 objects).
    expect(filters.hasActiveNonGateFilters).toBe(false);
    expect(filters.hasActiveAnnotationFilters).toBe(true);

    filters.toggleAnalysisPlotGateEnabled("p1");
    expect(filters.hasActiveAnnotationFilters).toBe(false);
  });
});
