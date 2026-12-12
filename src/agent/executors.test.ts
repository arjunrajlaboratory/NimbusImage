import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@/store", () => ({
  default: {
    isLoggedIn: true,
    dataset: {
      id: "ds1",
      name: "Dataset",
      xy: [0],
      z: [0, 1, 2],
      time: [0, 1],
      channels: [0, 1],
      channelNames: new Map([
        [0, "DAPI"],
        [1, "Cy3"],
      ]),
      width: 1024,
      height: 1024,
    },
    configuration: {
      id: "conf1",
      name: "Collection",
      layers: [],
    },
    datasetView: { layerContrasts: {} },
    xy: 0,
    z: 0,
    time: 0,
    layerMode: "multiple",
    unrollXY: false,
    unrollZ: false,
    unrollT: false,
    cameraInfo: {
      center: { x: 0, y: 0 },
      zoom: 1,
      rotate: 0,
      gcsBounds: [],
    },
    layers: [],
    tools: [],
    selectedTool: null,
    maps: [],
    getLayerFromId: vi.fn(),
    getConfigurationLayerFromId: vi.fn(),
    setXY: vi.fn(),
    setZ: vi.fn(),
    setTime: vi.fn(),
    setCameraInfo: vi.fn(),
    setLayerMode: vi.fn(),
    setUnrollXY: vi.fn(),
    setUnrollZ: vi.fn(),
    setUnrollT: vi.fn(),
    changeLayer: vi.fn(),
    syncConfiguration: vi.fn(),
    saveContrastInView: vi.fn(),
    saveContrastInConfiguration: vi.fn(),
    saveScaleInConfiguration: vi.fn(),
    saveScalesInConfiguration: vi.fn(),
    saveCollectionPixelSize: vi.fn(),
    scales: {
      pixelSize: { value: 1, unit: "µm" },
      zStep: { value: 1, unit: "µm" },
      tStep: { value: 1, unit: "s" },
    },
    setViewContrastOverrides: vi.fn(),
    setSelectedToolId: vi.fn(),
    addToolToConfiguration: vi.fn(),
    drawAnnotations: true,
    annotationOpacity: 0.5,
    showScalebar: true,
    scalebarColor: "#ffffff",
    backgroundColor: "black",
    drawAnnotationConnections: true,
    setDrawAnnotations: vi.fn(),
    setAnnotationOpacity: vi.fn(),
    setShowScalebar: vi.fn(),
    setScalebarColor: vi.fn(),
    setBackgroundColor: vi.fn(),
    setDrawAnnotationConnections: vi.fn(),
    agentAPI: { getHelpTopic: vi.fn() },
    annotationsAPI: {
      fetchAnnotationSummary: vi.fn(),
      hydrateAnnotations: vi.fn(),
    },
  },
}));

vi.mock("@/store/volumeView", () => ({
  default: {
    viewMode: "2d",
    setViewMode: vi.fn(),
  },
}));

vi.mock("@/tools/creation/toolFromCatalog", () => ({
  MANUAL_CATALOG: [
    {
      id: "manual:blob",
      name: "Blob",
      kind: "manual",
      defaultShape: "polygon",
    },
    {
      id: "manual:point",
      name: "Point",
      kind: "manual",
      defaultShape: "point",
    },
    { id: "manual:line", name: "Line", kind: "manual", defaultShape: "line" },
  ],
  buildCatalog: vi.fn(() => [
    {
      id: "manual:blob",
      name: "Blob",
      kind: "manual",
      defaultShape: "polygon",
    },
    {
      id: "worker:img:1",
      name: "Cellpose",
      kind: "worker",
      image: "img:1",
      defaultShape: "polygon",
    },
  ]),
  buildToolConfiguration: vi.fn((entry: any, opts: any) => ({
    id: "tool-new",
    name: opts?.name ?? entry.name,
    type: entry.kind === "worker" ? "segmentation" : "create",
  })),
  layerIdForChannelName: vi.fn((name?: string) =>
    name === "DAPI" ? "layer-dapi" : undefined,
  ),
}));

vi.mock("@/store/annotation", () => ({
  default: {
    annotations: [],
    // Stub-only mode (above stubThreshold): `annotations` is empty and the
    // population lives in `annotationStubs`. The getters below mirror the real
    // store's stub-aware ones so a test flips modes by setting these two.
    stubOnlyMode: false,
    annotationStubs: new Map<string, any>(),
    // Bumped by every content/membership mutation in the real store.
    contentRevision: 0,
    get allAnnotationIds(): string[] {
      return this.stubOnlyMode
        ? Array.from(this.annotationStubs.keys())
        : this.annotations.map((a: any) => a.id);
    },
    get getAnnotationOrStubFromId() {
      return (id: string) =>
        this.annotations.find((a: any) => a.id === id) ??
        this.annotationStubs.get(id);
    },
    annotationCount: 0,
    selectedAnnotationIds: new Set<string>(),
    resolvedSelectedAnnotationIds: [] as string[],
    annotationTags: new Set<string>(),
    setSelected: vi.fn(),
    selectAnnotations: vi.fn(),
    unselectAnnotations: vi.fn(),
    colorAnnotationIds: vi.fn(),
    applyColorByProperty: vi.fn(),
    removeColorByProperty: vi.fn(),
    addTagsByAnnotationIds: vi.fn(),
    removeTagsByAnnotationIds: vi.fn(),
    replaceTagsByAnnotationIds: vi.fn(),
    undoOrRedo: vi.fn(),
    computeAnnotationsWithWorker: vi.fn(),
  },
}));

vi.mock("@/store/filters", () => ({
  default: {
    tagFilter: { id: "tagFilter", exclusive: false, enabled: false, tags: [] },
    onlyCurrentFrame: false,
    filteredAnnotations: [],
    propertyFilters: [] as any[],
    setTagFilter: vi.fn(),
    setOnlyCurrentFrame: vi.fn(),
    updatePropertyFilter: vi.fn(),
    // Analysis panel (scatter gating)
    analysisPlots: [] as any[],
    analysisGateIds: {} as Record<string, string[]>,
    canAddAnalysisPlot: true,
    addAnalysisPlot: vi.fn(),
    removeAnalysisPlot: vi.fn(),
    setAnalysisPlotAxes: vi.fn(),
    setAnalysisPlotGate: vi.fn(),
    hydrateAnalysisPlots: vi.fn(),
    // Mirrors the real action: hydrate PLUS persist. Modeled as two separate
    // recordable calls so a test can tell "restored in memory" apart from
    // "restored durably" — the distinction the memory-only revert turned on.
    restoreAnalysisPlots: vi.fn(),
    refreshAnalysis: vi.fn(),
  },
}));

vi.mock("@/store/properties", () => ({
  default: {
    workerImageList: {},
    getWorkerInterface: vi.fn(() => null),
    fetchWorkerInterface: vi.fn(),
    fetchWorkerImageList: vi.fn(),
    properties: [] as any[],
    propertyValues: {} as any,
    computedPropertyPaths: [] as string[][],
    allVirtualPropertyPaths: [] as string[][],
    propertyStatuses: {} as any,
    // Real store: a getter returning (path) => "Prop / sub" | null. Default to
    // null here so propertyPathLabel falls back to the dotted path.
    getFullNameFromPath: () => null as string | null,
    fetchPropertyValues: vi.fn(),
    createProperty: vi.fn(),
    computeProperty: vi.fn(),
    // The server-side property histogram, which is where an open gate bound
    // gets the axis extent. Defaults to empty (a dataset whose extent cannot
    // be measured) so a test that cares must say so.
    propertiesAPI: {
      getPropertyHistogram: vi.fn(async () => [] as any[]),
      // Stub-only mode's value source (the batch endpoint, projected).
      getPropertyValuesForIds: vi.fn(async () => [] as any[]),
    },
  },
}));

vi.mock("@/store/jobs", () => ({
  default: {
    // Tracked tool jobs per dataset: { [datasetId]: { [toolId]: jobId } }
    trackedToolJobs: {} as Record<string, Record<string, string>>,
    jobIdForToolInDataset(toolId: string, datasetId: string | null) {
      return this.trackedToolJobs[String(datasetId)]?.[toolId] ?? null;
    },
    // Runs requested but not tracked yet: { [datasetId]: toolId[] }
    toolRunsInFlight: {} as Record<string, string[]>,
    isToolRunInFlight(toolId: string, datasetId: string | null) {
      return !!this.toolRunsInFlight[String(datasetId)]?.includes(toolId);
    },
    // Tracked property jobs per dataset: { [datasetId]: { [propertyId]: jobId } }
    trackedPropertyJobs: {} as Record<string, Record<string, string>>,
    jobIdForPropertyInDataset(propertyId: string, datasetId: string | null) {
      return this.trackedPropertyJobs[String(datasetId)]?.[propertyId] ?? null;
    },
    // Never settles by default: tests that care resolve their own promise.
    addJob: vi.fn(() => new Promise<boolean>(() => {})),
    getPromiseForJobId: vi.fn(() => undefined as Promise<boolean> | undefined),
    fetchJobStatus: vi.fn(async () => null as number | null),
  },
}));

vi.mock("@/utils/interfaceCapture", () => ({
  captureInterfaceScreenshot: vi.fn(async () => null),
  captureViewportScreenshot: vi.fn(async () => null),
  dataUrlToBase64: vi.fn(() => null),
}));

import main from "@/store";
import annotationStore from "@/store/annotation";
import jobsStore from "@/store/jobs";
import propertyStore from "@/store/properties";
import volumeViewStore from "@/store/volumeView";
import filterStore from "@/store/filters";
import {
  AGENT_TOOL_NAMES,
  annotationsBoundingBox,
  clearTrackedAgentJobs,
  describeAgentToolCall,
  buildInterfaceState,
  clearAgentTurnLimits,
  executeAgentTool,
  isGatedTool,
  restoreViewState,
  snapshotViewState,
  ToolExecutionError,
  viewIdentityChangedSince,
} from "./executors";
import { MAX_BOX_POINTS, MAX_PLOT_POINTS, MAX_SAMPLE_ROWS } from "./analysis";
import { jobStates } from "@/store/jobConstants";
import { clearPlots, getPlot } from "./plotRegistry";
import { resetBatchRuns, runBatch } from "@/store/batchRuns";
import {
  PANELS,
  PANEL_IDS,
  PanelId,
  WORKSPACES,
  applyOpen,
} from "@/utils/panelRegistry";
import {
  IPanelLayoutController,
  registerPanelLayoutController,
} from "@/utils/panelLayoutController";

const mockMain = main as any;
const mockAnnotations = annotationStore as any;
const mockJobs = jobsStore as any;
const mockProperties = propertyStore as any;
const mockVolumeView = volumeViewStore as any;
const mockFilters = filterStore as any;

const context = { panelElement: null, notify: vi.fn() };

function makeAnnotation(overrides: any = {}) {
  return {
    id: "a1",
    name: null,
    shape: "polygon",
    tags: [],
    channel: 0,
    location: { XY: 0, Z: 0, Time: 0 },
    coordinates: [{ x: 0, y: 0 }],
    color: null,
    datasetId: "ds1",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockMain.isLoggedIn = true;
  mockMain.tools = [];
  mockMain.layers = [];
  mockMain.maps = [];
  mockAnnotations.annotations = [];
  mockAnnotations.stubOnlyMode = false;
  mockAnnotations.contentRevision = 0;
  mockAnnotations.annotationStubs = new Map();
  mockAnnotations.annotationCount = 0;
  mockAnnotations.selectedAnnotationIds = new Set();
  mockAnnotations.resolvedSelectedAnnotationIds = [];
  // clearAllMocks keeps implementations, so a test's summary would leak
  // into the next; start each from an empty dataset.
  mockMain.annotationsAPI.fetchAnnotationSummary = vi.fn(async () => ({
    total: 0,
    tags: [],
    shapes: [],
    channels: [],
    properties: [],
  }));
  mockFilters.filteredAnnotations = [];
  mockJobs.trackedToolJobs = {};
  mockJobs.trackedPropertyJobs = {};
  mockProperties.workerImageList = {};
  mockProperties.properties = [];
  mockProperties.propertyValues = {};
  mockProperties.computedPropertyPaths = [];
  mockProperties.allVirtualPropertyPaths = [];
  mockProperties.propertyStatuses = {};
  mockProperties.getWorkerInterface = vi.fn(() => ({}));
  // Reassigned (not just cleared) by tests that make a persist reject, so
  // reset them here — clearAllMocks only resets call history.
  mockMain.syncConfiguration = vi.fn();
  mockMain.setViewContrastOverrides = vi.fn();
  mockMain.drawAnnotations = true;
  mockMain.annotationOpacity = 0.5;
  mockMain.showScalebar = true;
  mockMain.scalebarColor = "#ffffff";
  mockMain.backgroundColor = "black";
  mockMain.drawAnnotationConnections = true;
  mockProperties.getFullNameFromPath = () => null;
  mockVolumeView.viewMode = "2d";
  mockFilters.propertyFilters = [];
  mockJobs.getPromiseForJobId = vi.fn(() => undefined);
  mockJobs.fetchJobStatus = vi.fn(async () => null);
  mockJobs.addJob = vi.fn(() => new Promise<boolean>(() => {}));
  clearTrackedAgentJobs();
  // Per-turn agent budgets are real module state; a leaked count made later
  // tests hit the turn limit instead of the behavior they assert.
  clearAgentTurnLimits();
  clearPlots();
});

describe("describeAgentToolCall", () => {
  // Tool inputs come from the model and are not schema-enforced; the
  // describe helper must never throw, whatever shape arrives.
  const malformedInputs = [
    undefined,
    null,
    "a string",
    42,
    { tags: "not-an-array" },
    { tags: { nested: true } },
    { visibleLayers: "DAPI" },
    { target: 7, tags: 0 },
    { target: { tags: "spot", ids: "abc" } },
    { query: { tags: 3 } },
    // An axis whose propertyPath is a bare string rather than an array.
    { xAxis: { propertyPath: "Area" }, yAxis: { propertyPath: 5 } },
  ];
  // Derived from the registry rather than hand-listed. A hand-listed copy
  // drifts silently the moment a tool is added — create_analysis_plot went in
  // with a `.join` on an unvalidated field, exactly the bug this test exists
  // to catch, and the test never saw it because the name was not in the list.
  const toolNames = [...AGENT_TOOL_NAMES, "unknown_tool"];

  it("never throws on malformed input", () => {
    for (const name of toolNames) {
      for (const input of malformedInputs) {
        expect(() => describeAgentToolCall(name, input)).not.toThrow();
        expect(typeof describeAgentToolCall(name, input)).toBe("string");
      }
    }
  });

  it("names the tool being activated", () => {
    mockMain.tools = [{ id: "t1", name: "My Blob Tool", values: {} }];
    expect(describeAgentToolCall("select_tool", { toolId: "t1" })).toContain(
      "My Blob Tool",
    );
  });

  it("describes a set_camera fit as fitting the view", () => {
    expect(describeAgentToolCall("set_camera", { fit: "annotations" })).toBe(
      "Fit the view to annotations",
    );
    // A zoom-only call keeps its own description.
    expect(describeAgentToolCall("set_camera", { zoom: 3 })).toBe(
      "Zoom to level 3",
    );
  });

  it("warns that property recoloring is irreversible on the approval card", () => {
    // This line is all the gated approval card shows; without the warning
    // the user gets less than the Color by Property dialog tells them
    // (review finding, PR #1345 round 4).
    expect(
      describeAgentToolCall("color_annotations_by_property", {
        propertyPath: ["p1", "Area"],
      }),
    ).toMatch(/overwrites every existing annotation color; cannot be undone/);
    expect(
      describeAgentToolCall("color_annotations_by_property", { clear: true }),
    ).toMatch(/cannot be undone/);
  });
});

describe("isGatedTool", () => {
  it("gates run_worker but not view tools", () => {
    expect(isGatedTool("run_worker")).toBe(true);
    expect(isGatedTool("set_location")).toBe(false);
    expect(isGatedTool("get_interface_state")).toBe(false);
  });

  it("gates set_scale (mutates the shared collection, not revertable)", () => {
    expect(isGatedTool("set_scale")).toBe(true);
  });

  it("gates clear_analysis_plots but not create_analysis_plot", () => {
    // Same rationale as set_scale: the plots live in the shared
    // annotationBrowserConfig, so this discards gating work anyone on the
    // dataset drew, and a hand-drawn polygon cannot be reconstructed.
    // Creating one is additive and revertable, so it stays ungated.
    expect(isGatedTool("clear_analysis_plots")).toBe(true);
    expect(isGatedTool("create_analysis_plot")).toBe(false);
  });
});

describe("executeAgentTool", () => {
  it("throws ToolExecutionError for unknown tools", async () => {
    await expect(
      executeAgentTool("not_a_tool", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("filters annotations by tags, shape, frame and ids", async () => {
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1", tags: ["nucleus"], shape: "polygon" }),
      makeAnnotation({ id: "a2", tags: ["spot"], shape: "point" }),
      makeAnnotation({
        id: "a3",
        tags: ["nucleus", "spot"],
        shape: "polygon",
        location: { XY: 0, Z: 1, Time: 0 },
      }),
    ];
    const byTag = await executeAgentTool(
      "list_annotations",
      { query: { tags: ["nucleus"] } },
      context,
    );
    expect(byTag.result.annotations.map((a: any) => a.id)).toEqual([
      "a1",
      "a3",
    ]);

    const exclusive = await executeAgentTool(
      "list_annotations",
      { query: { tags: ["nucleus", "spot"], exclusive: true } },
      context,
    );
    expect(exclusive.result.annotations.map((a: any) => a.id)).toEqual(["a3"]);

    const currentFrame = await executeAgentTool(
      "list_annotations",
      { query: { currentFrameOnly: true } },
      context,
    );
    expect(currentFrame.result.annotations.map((a: any) => a.id)).toEqual([
      "a1",
      "a2",
    ]);

    const paged = await executeAgentTool(
      "list_annotations",
      { limit: 1, offset: 1 },
      context,
    );
    expect(paged.result.totalMatching).toBe(3);
    expect(paged.result.annotations.map((a: any) => a.id)).toEqual(["a2"]);
  });

  it("reports paging state so the model can page deliberately", async () => {
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1" }),
      makeAnnotation({ id: "a2" }),
      makeAnnotation({ id: "a3" }),
    ];

    // A page that does not reach the end signals more pages and where to
    // resume.
    const firstPage = await executeAgentTool(
      "list_annotations",
      { limit: 2, offset: 0 },
      context,
    );
    expect(firstPage.result.returned).toBe(2);
    expect(firstPage.result.hasMore).toBe(true);
    expect(firstPage.result.nextOffset).toBe(2);

    // A page that reaches the end has no more pages and omits nextOffset.
    const lastPage = await executeAgentTool(
      "list_annotations",
      { limit: 2, offset: 2 },
      context,
    );
    expect(lastPage.result.returned).toBe(1);
    expect(lastPage.result.hasMore).toBe(false);
    expect(lastPage.result.nextOffset).toBeUndefined();
  });

  describe("get_annotation_summary", () => {
    it("reports the server summary, not the loaded annotations", async () => {
      // Stub-only mode: annotations[] is empty, the server sees 250K.
      mockAnnotations.annotations = [];
      mockMain.annotationsAPI.fetchAnnotationSummary.mockResolvedValue({
        total: 250000,
        tags: [
          { tag: "cell", count: 200000 },
          { tag: "nucleus", count: 50000 },
        ],
        shapes: [
          { shape: "polygon", count: 240000 },
          { shape: "point", count: 10000 },
        ],
        channels: [
          { channel: 1, count: 150000 },
          { channel: 0, count: 100000 },
        ],
        properties: [],
      });
      mockFilters.filteredAnnotations = [makeAnnotation({ id: "a1" })];
      // "gone" is a stale id a delete left in the selection.
      mockAnnotations.selectedAnnotationIds = new Set(["a1", "a2", "gone"]);
      mockAnnotations.resolvedSelectedAnnotationIds = ["a1", "a2"];

      const { result } = await executeAgentTool(
        "get_annotation_summary",
        {},
        context,
      );

      // The whole dataset, unfiltered, with no property statistics.
      expect(
        mockMain.annotationsAPI.fetchAnnotationSummary,
      ).toHaveBeenCalledWith("ds1", {}, []);
      expect(result).toEqual({
        total: 250000,
        filtered: 1,
        selected: 2,
        byTag: { cell: 200000, nucleus: 50000 },
        byShape: { polygon: 240000, point: 10000 },
        byChannel: { "0": 100000, "1": 150000 },
      });
    });

    it("aborts when the dataset changes during the request", async () => {
      // The switch happens while the request is in flight, so only a check
      // after the await can catch it.
      let switched = false;
      mockMain.annotationsAPI.fetchAnnotationSummary.mockImplementation(
        async () => {
          switched = true;
          return {
            total: 1,
            tags: [],
            shapes: [],
            channels: [],
            properties: [],
          };
        },
      );
      await expect(
        executeAgentTool(
          "get_annotation_summary",
          {},
          { ...context, hasViewIdentityChanged: () => switched },
        ),
      ).rejects.toThrow(/dataset changed/);
    });

    it("errors without an open dataset instead of calling the server", async () => {
      const dataset = mockMain.dataset;
      mockMain.dataset = null;
      try {
        await expect(
          executeAgentTool("get_annotation_summary", {}, context),
        ).rejects.toThrow(ToolExecutionError);
        expect(
          mockMain.annotationsAPI.fetchAnnotationSummary,
        ).not.toHaveBeenCalled();
      } finally {
        mockMain.dataset = dataset;
      }
    });
  });

  it("hints toward get_annotation_summary for large result sets", async () => {
    // Small result sets carry no hint: enumerating them is fine.
    mockAnnotations.annotations = [makeAnnotation({ id: "a1" })];
    const small = await executeAgentTool("list_annotations", {}, context);
    expect(small.result.hint).toBeUndefined();

    // Large result sets nudge the model to summarize instead of paging
    // through everything and echoing it back.
    mockAnnotations.annotations = Array.from({ length: 250 }, (_unused, i) =>
      makeAnnotation({ id: `a${i}` }),
    );
    const large = await executeAgentTool("list_annotations", {}, context);
    expect(large.result.totalMatching).toBe(250);
    expect(typeof large.result.hint).toBe("string");
    expect(large.result.hint).toContain("get_annotation_summary");
  });

  it("caps a single list_annotations page so it can't dump an unbounded set", async () => {
    mockAnnotations.annotations = Array.from({ length: 5000 }, (_unused, i) =>
      makeAnnotation({ id: `a${i}` }),
    );
    // A model ignoring the summary hint and asking for a huge page must still
    // get at most the hard cap (200), with paging state pointing to the rest.
    const result = (
      await executeAgentTool("list_annotations", { limit: 1000000 }, context)
    ).result;
    expect(result.returned).toBe(200);
    expect(result.annotations.length).toBe(200);
    expect(result.totalMatching).toBe(5000);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(200);
  });

  it("floors a fractional page limit so pagination can't stall", async () => {
    mockAnnotations.annotations = Array.from({ length: 3 }, (_unused, i) =>
      makeAnnotation({ id: `a${i}` }),
    );
    // limit: 0.5 previously sliced to zero rows yet reported a fractional
    // nextOffset (0.5) that normalized back to 0 -> an infinite stall.
    const result = (
      await executeAgentTool("list_annotations", { limit: 0.5 }, context)
    ).result;
    expect(result.returned).toBe(1);
    expect(result.annotations.length).toBe(1);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(1);
    expect(Number.isInteger(result.nextOffset)).toBe(true);
  });

  it("reports each tool's pin so the model can answer which are pinned", async () => {
    mockMain.tools = [
      { id: "t1", name: "Nuclei", type: "create", pinned: true, values: {} },
      { id: "t2", name: "Spots", type: "create", values: {} },
    ] as any;
    const { result } = await executeAgentTool("list_tools", {}, context);
    expect((result as any).tools.map((t: any) => [t.id, t.pinned])).toEqual([
      ["t1", true],
      ["t2", false],
    ]);
  });

  it("routes contrast to the personal view, other fields to the config", async () => {
    const layer = {
      id: "l1",
      name: "DAPI",
      color: "#0000ff",
      visible: true,
      contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
    };
    mockMain.layers = [layer];
    mockMain.getLayerFromId = vi.fn(() => layer);
    const contrast = { mode: "percentile", blackPoint: 5, whitePoint: 95 };
    await executeAgentTool(
      "update_layer",
      { layer: "DAPI", color: "#ff0000", contrast },
      context,
    );
    expect(mockMain.changeLayer).toHaveBeenCalledWith({
      layerId: "l1",
      delta: { color: "#ff0000" },
      throwOnError: true,
    });
    expect(mockMain.saveContrastInView).toHaveBeenCalledWith({
      layerId: "l1",
      contrast,
      throwOnError: true,
    });
  });

  it("fails loudly on mutating tools when logged out", async () => {
    mockMain.isLoggedIn = false;
    await expect(
      executeAgentTool(
        "color_annotations",
        { target: "selection", color: "#ff0000" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.colorAnnotationIds).not.toHaveBeenCalled();
  });

  it("rejects malformed edit targets instead of hitting all annotations", async () => {
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1" }),
      makeAnnotation({ id: "a2" }),
    ];
    // Missing target (schema requires it, but model input is not enforced).
    await expect(
      executeAgentTool("color_annotations", { color: "#ffffff" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // A garbage string that is not "selection".
    await expect(
      executeAgentTool(
        "tag_annotations",
        { target: "everything", tags: ["x"], mode: "add" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // An object with only an unrecognized field would otherwise match all.
    await expect(
      executeAgentTool(
        "color_annotations",
        { target: { foo: 1 }, color: "#ffffff" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // A recognized field of the wrong type.
    await expect(
      executeAgentTool(
        "color_annotations",
        { target: { tags: "nucleus" }, color: "#ffffff" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.colorAnnotationIds).not.toHaveBeenCalled();
    expect(mockAnnotations.addTagsByAnnotationIds).not.toHaveBeenCalled();
  });

  it("still resolves valid edit targets: selection, query, explicit all", async () => {
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1", tags: ["nucleus"] }),
      makeAnnotation({ id: "a2", tags: [] }),
    ];
    mockAnnotations.selectedAnnotationIds = new Set(["a2"]);

    await executeAgentTool(
      "color_annotations",
      { target: "selection", color: "#ffffff" },
      context,
    );
    expect(mockAnnotations.colorAnnotationIds).toHaveBeenLastCalledWith(
      expect.objectContaining({ annotationIds: ["a2"] }),
    );

    await executeAgentTool(
      "color_annotations",
      { target: { tags: ["nucleus"] }, color: "#ffffff" },
      context,
    );
    expect(mockAnnotations.colorAnnotationIds).toHaveBeenLastCalledWith(
      expect.objectContaining({ annotationIds: ["a1"] }),
    );

    // An explicit empty query is a legitimate "all annotations" request.
    await executeAgentTool(
      "color_annotations",
      { target: {}, color: "#ffffff" },
      context,
    );
    expect(mockAnnotations.colorAnnotationIds).toHaveBeenLastCalledWith(
      expect.objectContaining({ annotationIds: ["a1", "a2"] }),
    );
  });

  it("color_annotations_by_property is gated and validates its input", async () => {
    expect(isGatedTool("color_annotations_by_property")).toBe(true);
    // Missing propertyPath (and no clear).
    await expect(
      executeAgentTool("color_annotations_by_property", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // A bare string instead of a path array.
    await expect(
      executeAgentTool(
        "color_annotations_by_property",
        { propertyPath: "p1.Area" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // An unknown mode.
    await expect(
      executeAgentTool(
        "color_annotations_by_property",
        { propertyPath: ["p1", "Area"], mode: "rainbow" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // A non-numeric bound.
    await expect(
      executeAgentTool(
        "color_annotations_by_property",
        { propertyPath: ["p1", "Area"], rangeMin: "0" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.applyColorByProperty).not.toHaveBeenCalled();

    mockMain.isLoggedIn = false;
    await expect(
      executeAgentTool(
        "color_annotations_by_property",
        { propertyPath: ["p1", "Area"] },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.applyColorByProperty).not.toHaveBeenCalled();
  });

  it("color_annotations_by_property applies and summarizes the legend", async () => {
    mockAnnotations.applyColorByProperty.mockResolvedValue({
      colored: 120,
      uncolored: 3,
      legend: {
        type: "continuous",
        propertyPath: ["p1", "Area"],
        colormap: "viridis",
        stops: ["#000000", "#ffffff"],
        min: 10,
        max: 90,
        dataMin: 1,
        dataMax: 400,
        clippedLow: true,
        clippedHigh: true,
      },
      assignment: [],
    });
    const out = await executeAgentTool(
      "color_annotations_by_property",
      { propertyPath: ["p1", "Area"], colormap: "viridis" },
      context,
    );
    expect(mockAnnotations.applyColorByProperty).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyPath: ["p1", "Area"],
        // getFullNameFromPath is mocked to null, so the label falls back to
        // the dotted path.
        propertyName: "p1.Area",
        colormap: "viridis",
      }),
    );
    expect(out.result.colored).toBe(120);
    expect(out.result.uncolored).toBe(3);
    // The legend is summarized: bounds and clipping, no raw stops.
    expect(out.result.legend).toEqual({
      type: "continuous",
      colormap: "viridis",
      min: 10,
      max: 90,
      dataMin: 1,
      dataMax: 400,
      clippedLow: true,
      clippedHigh: true,
    });
  });

  it("color_annotations_by_property caps echoed categories", async () => {
    mockAnnotations.applyColorByProperty.mockResolvedValue({
      colored: 40,
      uncolored: 0,
      legend: {
        type: "categorical",
        propertyPath: ["p1", "Cluster"],
        categories: Array.from({ length: 30 }, (_, i) => ({
          value: `${i}`,
          color: "#112233",
          count: 1,
        })),
      },
    });
    const out = await executeAgentTool(
      "color_annotations_by_property",
      { propertyPath: ["p1", "Cluster"], mode: "categorical" },
      context,
    );
    expect(out.result.legend.categoryCount).toBe(30);
    expect(out.result.legend.categories).toHaveLength(25);
    expect(out.result.legend.categoriesTruncated).toBe(true);
  });

  it("color_annotations_by_property clears via the store twin", async () => {
    mockMain.colorByPropertyForCurrentDataset = {
      propertyName: "Area",
      propertyPath: ["p1", "Area"],
      type: "continuous",
      showLegend: true,
    };
    const out = await executeAgentTool(
      "color_annotations_by_property",
      { clear: true },
      context,
    );
    expect(mockAnnotations.removeColorByProperty).toHaveBeenCalled();
    expect(mockAnnotations.applyColorByProperty).not.toHaveBeenCalled();
    expect(out.result.cleared).toBe(true);
    mockMain.colorByPropertyForCurrentDataset = null;
  });

  it("color_annotations_by_property refuses clear with no active coloring", async () => {
    // Review finding (Codex, PR #1345): the backend's clear resets EVERY
    // annotation color, not just property-assigned ones, and is not
    // undoable — so with no active legend the clear must be a no-op, like
    // the dialog's hasActiveColoring-gated Remove button.
    mockMain.colorByPropertyForCurrentDataset = null;
    const out = await executeAgentTool(
      "color_annotations_by_property",
      { clear: true },
      context,
    );
    expect(mockAnnotations.removeColorByProperty).not.toHaveBeenCalled();
    expect(out.result.cleared).toBe(false);
    expect(out.result.note).toMatch(/no property-based coloring/i);
  });

  it("validates select_annotations queries but allows omitting for all", async () => {
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1" }),
      makeAnnotation({ id: "a2" }),
    ];
    // Garbage query is rejected rather than silently selecting everything.
    await expect(
      executeAgentTool(
        "select_annotations",
        { mode: "replace", query: "everything" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.setSelected).not.toHaveBeenCalled();

    // Omitting the query is a legitimate "select all".
    await executeAgentTool("select_annotations", { mode: "replace" }, context);
    expect(mockAnnotations.setSelected).toHaveBeenCalledWith(["a1", "a2"]);
  });

  it("creates a manual tool bound to a channel", async () => {
    const { result } = await executeAgentTool(
      "create_tool",
      { manualShape: "polygon", channelName: "DAPI", name: "DAPI Blob" },
      context,
    );
    expect(mockMain.addToolToConfiguration).toHaveBeenCalledTimes(1);
    expect(result.type).toBe("create");
    expect(result.toolId).toBe("tool-new");
    expect(result.channelName).toBe("DAPI");
  });

  it("passes tags through to the built tool configuration", async () => {
    const { buildToolConfiguration } = await import(
      "@/tools/creation/toolFromCatalog"
    );
    const { result } = await executeAgentTool(
      "create_tool",
      { manualShape: "polygon", tags: ["nucleus"] },
      context,
    );
    expect(buildToolConfiguration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tags: ["nucleus"] }),
    );
    expect(result.tags).toEqual(["nucleus"]);
  });

  it("creates a worker tool by image", async () => {
    const { result } = await executeAgentTool(
      "create_tool",
      { workerImage: "img:1", channelName: "DAPI" },
      context,
    );
    expect(mockMain.addToolToConfiguration).toHaveBeenCalledTimes(1);
    expect(result.type).toBe("segmentation");
  });

  it("saves resolved worker parameters on a created worker tool", async () => {
    const { buildToolConfiguration } = await import(
      "@/tools/creation/toolFromCatalog"
    );
    // Overrides land on top of interface defaults, so the saved tool has a
    // concrete value for every parameter slot.
    mockProperties.getWorkerInterface = vi.fn(() => ({
      Channel: { type: "channel", required: true },
      Diameter: { type: "number", default: 30 },
    }));
    const { result } = await executeAgentTool(
      "create_tool",
      { workerImage: "img:1", workerInterfaceValues: { Channel: 1 } },
      context,
    );
    expect(buildToolConfiguration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workerInterfaceValues: { Channel: 1, Diameter: 30 },
      }),
    );
    expect(result.parameters).toEqual({ Channel: 1, Diameter: 30 });
  });

  it("resolves a channel name and normalizes channelCheckboxes", async () => {
    // The mock dataset has channels 0 (DAPI) and 1 (Cy3). The agent may pass a
    // channel name, an index, or an array; all normalize to the on-disk shape.
    mockProperties.getWorkerInterface = vi.fn(() => ({
      Channel: { type: "channel", required: true },
      "Channel for Slot 1": { type: "channelCheckboxes" },
    }));
    const { result } = await executeAgentTool(
      "create_tool",
      {
        workerImage: "img:1",
        workerInterfaceValues: {
          Channel: "DAPI",
          "Channel for Slot 1": ["DAPI"],
        },
      },
      context,
    );
    expect(result.parameters).toEqual({
      Channel: 0,
      "Channel for Slot 1": { 0: true, 1: false },
    });
  });

  it("rejects a channelCheckboxes value that selects nothing", async () => {
    // The original bug: {"0": 0} means "channel 0" to the model but 0 is falsy,
    // so no channel is selected and the worker fails with "No channel selected".
    mockProperties.getWorkerInterface = vi.fn(() => ({
      "Channel for Slot 1": { type: "channelCheckboxes" },
    }));
    await expect(
      executeAgentTool(
        "create_tool",
        {
          workerImage: "img:1",
          workerInterfaceValues: { "Channel for Slot 1": { 0: 0 } },
        },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects unknown worker parameters on create_tool", async () => {
    mockProperties.getWorkerInterface = vi.fn(() => ({
      Diameter: { type: "number", default: 30 },
    }));
    await expect(
      executeAgentTool(
        "create_tool",
        { workerImage: "img:1", workerInterfaceValues: { Bogus: 1 } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects workerInterfaceValues on a manual tool", async () => {
    await expect(
      executeAgentTool(
        "create_tool",
        { manualShape: "point", workerInterfaceValues: { Diameter: 30 } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects providing both or neither of manualShape/workerImage", async () => {
    await expect(
      executeAgentTool(
        "create_tool",
        { manualShape: "point", workerImage: "img:1" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    await expect(
      executeAgentTool("create_tool", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects an unknown worker image", async () => {
    await expect(
      executeAgentTool(
        "create_tool",
        { workerImage: "does-not-exist" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects an unsupported manual shape", async () => {
    await expect(
      executeAgentTool("create_tool", { manualShape: "rectangle" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("rejects a channelName that doesn't resolve to a layer", async () => {
    // The mocked layerIdForChannelName only resolves "DAPI"; an unknown channel
    // must error rather than silently create a channel-0 tool.
    mockMain.layers = [{ id: "l0", name: "DAPI", channel: 0 }];
    await expect(
      executeAgentTool(
        "create_tool",
        { manualShape: "polygon", channelName: "Nonexistent" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("requires being logged in to create a tool", async () => {
    mockMain.isLoggedIn = false;
    await expect(
      executeAgentTool("create_tool", { manualShape: "point" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.addToolToConfiguration).not.toHaveBeenCalled();
  });

  it("gates create_tool", () => {
    expect(isGatedTool("create_tool")).toBe(true);
  });

  it("does not double-submit a worker whose job is already running", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    mockJobs.trackedToolJobs = { ds1: { t1: "job42" } };
    const { result } = await executeAgentTool(
      "run_worker",
      { toolId: "t1" },
      context,
    );
    expect(result.alreadyRunning).toBe(true);
    expect(result.jobId).toBe("job42");
    expect(mockAnnotations.computeAnnotationsWithWorker).not.toHaveBeenCalled();
  });

  it("does not start a worker whose run from the menu is still being submitted", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    // No job is tracked until the submission is answered
    (mockJobs as any).toolRunsInFlight = { [mockMain.dataset.id]: ["t1"] };
    try {
      const { result } = await executeAgentTool(
        "run_worker",
        { toolId: "t1" },
        context,
      );
      expect(result.started).toBe(false);
      expect(result.alreadyRunning).toBe(true);
      expect(
        mockAnnotations.computeAnnotationsWithWorker,
      ).not.toHaveBeenCalled();
    } finally {
      (mockJobs as any).toolRunsInFlight = {};
    }
  });

  it("does not start a worker whose batch over the collection is running", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    mockMain.selectedConfigurationId = "config-1";
    // The batch is on another dataset and has not reached this one
    void runBatch(
      "workerTool",
      "config-1",
      "t1",
      3,
      () => new Promise(() => {}),
    );
    try {
      const { result } = await executeAgentTool(
        "run_worker",
        { toolId: "t1" },
        context,
      );
      expect(result.started).toBe(false);
      expect(result.alreadyRunning).toBe(true);
      expect(
        mockAnnotations.computeAnnotationsWithWorker,
      ).not.toHaveBeenCalled();
    } finally {
      resetBatchRuns();
      delete mockMain.selectedConfigurationId;
    }
  });

  it("runs a worker whose only running job is on another dataset", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    // Tool ids are shared by every dataset of a collection
    mockJobs.trackedToolJobs = { "ds-other": { t1: "job42" } };
    mockAnnotations.computeAnnotationsWithWorker = vi.fn(async () => ({
      jobId: "job7",
    }));
    const { result } = await executeAgentTool(
      "run_worker",
      { toolId: "t1" },
      context,
    );
    expect(result.alreadyRunning).toBeUndefined();
    expect(result.jobId).toBe("job7");
  });

  it("does not submit a worker job if the dataset changed during setup", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    mockJobs.trackedToolJobs = {};
    // The active dataset changed while the worker interface was being fetched;
    // the job must not be submitted against the new dataset.
    await expect(
      executeAgentTool(
        "run_worker",
        { toolId: "t1" },
        {
          ...context,
          hasViewIdentityChanged: () => true,
        },
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockAnnotations.computeAnnotationsWithWorker).not.toHaveBeenCalled();
  });

  it("submits the worker job when the dataset is unchanged", async () => {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    mockJobs.trackedToolJobs = {};
    mockAnnotations.computeAnnotationsWithWorker = vi.fn(async () => ({
      jobId: "job7",
    }));
    const { result } = await executeAgentTool(
      "run_worker",
      { toolId: "t1" },
      {
        ...context,
        hasViewIdentityChanged: () => false,
      },
    );
    expect(result.started).toBe(true);
    expect(result.jobId).toBe("job7");
    expect(mockAnnotations.computeAnnotationsWithWorker).toHaveBeenCalled();
  });
});

// wait_for_job exists so the agent never has to poll for a background job:
// polling a Cellpose run burned every turn of the budget before the job
// finished. These tests hold the two properties that make that true — it
// returns on the completion event (not on a timer), and a wait that comes back
// "still running" has actually blocked for at least the 30s floor.
describe("wait_for_job", () => {
  // Submit a worker job through run_worker and hand back the store-side
  // completion callback plus the progress/error objects it writes into.
  async function startWorkerJob(jobId = "job7") {
    mockMain.tools = [
      { id: "t1", name: "Cellpose", values: { image: { image: "img:1" } } },
    ];
    mockJobs.trackedToolJobs = {};
    let submitted: any;
    mockAnnotations.computeAnnotationsWithWorker = vi.fn(async (args: any) => {
      submitted = args;
      return { jobId };
    });
    const { result } = await executeAgentTool(
      "run_worker",
      { toolId: "t1" },
      context,
    );
    expect(result.jobId).toBe(jobId);
    return {
      complete: (success: boolean) => submitted.callback(success),
      errors: () => submitted.error as { errors: any[] },
      progress: () => submitted.progress as { progress?: number },
    };
  }

  it("is read-only, so it is not gated", () => {
    expect(isGatedTool("wait_for_job")).toBe(false);
  });

  it("returns as soon as the completion event arrives, without polling", async () => {
    const job = await startWorkerJob();
    const pending = executeAgentTool(
      "wait_for_job",
      { jobId: "job7" },
      context,
    );
    job.complete(true);
    const { result } = await pending;
    expect(result).toMatchObject({
      jobId: "job7",
      finished: true,
      success: true,
    });
    // The whole point: no status requests were needed to learn the outcome.
    expect(mockJobs.fetchJobStatus).not.toHaveBeenCalled();
  });

  it("reports the worker's own errors when the job fails", async () => {
    const job = await startWorkerJob();
    const pending = executeAgentTool(
      "wait_for_job",
      { jobId: "job7" },
      context,
    );
    job.errors().errors.push({ error: "CUDA out of memory" });
    job.complete(false);
    const { result } = await pending;
    expect(result).toMatchObject({ finished: true, success: false });
    expect(result.errors).toContain("CUDA out of memory");
    expect(context.notify).toHaveBeenCalledWith(
      expect.stringContaining("CUDA out of memory"),
    );
  });

  it("returns immediately for a job that already finished", async () => {
    const job = await startWorkerJob();
    job.complete(true);
    const { result } = await executeAgentTool(
      "wait_for_job",
      { jobId: "job7" },
      context,
    );
    expect(result).toMatchObject({ finished: true, success: true });
    expect(result.waitedSeconds).toBe(0);
  });

  it("waits at least the 30s floor before reporting a job still running", async () => {
    vi.useFakeTimers();
    try {
      const job = await startWorkerJob();
      job.progress().progress = 0.4;
      // A 1s budget must be clamped up: a model that re-waits in a loop with a
      // tiny timeout would otherwise spin through its turns.
      const pending = executeAgentTool(
        "wait_for_job",
        { jobId: "job7", timeoutSeconds: 1 },
        context,
      );
      let settled = false;
      pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(settled).toBe(false);
      // Budget spent: one status check confirms the job really is still going.
      mockJobs.fetchJobStatus = vi.fn(async () => jobStates.running);
      await vi.advanceTimersByTimeAsync(2_000);
      const { result } = await pending;
      expect(result).toMatchObject({ finished: false, stillRunning: true });
      expect(result.waitedSeconds).toBeGreaterThanOrEqual(30);
      expect(result.progress).toBe(0.4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a completion the notification stream missed", async () => {
    vi.useFakeTimers();
    try {
      await startWorkerJob();
      // No completion callback ever fires (e.g. a dropped WebSocket), but the
      // server says the job succeeded — report that, not "still running".
      mockJobs.fetchJobStatus = vi.fn(async () => jobStates.success);
      const pending = executeAgentTool(
        "wait_for_job",
        { jobId: "job7", timeoutSeconds: 30 },
        context,
      );
      await vi.advanceTimersByTimeAsync(31_000);
      const { result } = await pending;
      expect(result).toMatchObject({ finished: true, success: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("unwinds at once when the user stops the run", async () => {
    const job = await startWorkerJob();
    const controller = new AbortController();
    const pending = executeAgentTool(
      "wait_for_job",
      { jobId: "job7" },
      { ...context, abortSignal: controller.signal },
    );
    controller.abort();
    const { result } = await pending;
    expect(result).toMatchObject({ finished: false, aborted: true });
    // The job itself is untouched — it keeps running in the background.
    job.complete(true);
  });

  it("forgets a tracked job when the conversation is cleared", async () => {
    // A cleared conversation (which is also what an authenticated-user change
    // triggers) must not leave the previous user's job label and worker errors
    // readable by job id; without a record the wait goes through the
    // access-checked server request instead.
    const job = await startWorkerJob();
    job.errors().errors.push({ error: "path /user/alice/private" });
    job.complete(false);
    clearTrackedAgentJobs();

    mockJobs.fetchJobStatus = vi.fn(async () => jobStates.error);
    const { result } = await executeAgentTool(
      "wait_for_job",
      { jobId: "job7" },
      context,
    );
    expect(mockJobs.fetchJobStatus).toHaveBeenCalledTimes(1);
    expect(result.errors).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("alice");
    expect(JSON.stringify(result)).not.toContain("Cellpose");
  });

  it("reads the server status for a job this session did not start", async () => {
    mockJobs.fetchJobStatus = vi.fn(async () => jobStates.error);
    const { result } = await executeAgentTool(
      "wait_for_job",
      { jobId: "job-from-a-previous-page-load" },
      context,
    );
    expect(result).toMatchObject({ finished: true, success: false });
    expect(mockJobs.fetchJobStatus).toHaveBeenCalledTimes(1);
  });

  it("polls an untracked job on a slow interval, not in a tight loop", async () => {
    vi.useFakeTimers();
    try {
      let checks = 0;
      mockJobs.fetchJobStatus = vi.fn(async () =>
        ++checks >= 2 ? jobStates.success : jobStates.running,
      );
      const pending = executeAgentTool(
        "wait_for_job",
        { jobId: "untracked" },
        context,
      );
      await vi.advanceTimersByTimeAsync(9_000);
      expect(mockJobs.fetchJobStatus).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      const { result } = await pending;
      expect(result).toMatchObject({ finished: true, success: true });
      expect(mockJobs.fetchJobStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a job id it cannot resolve", async () => {
    mockJobs.fetchJobStatus = vi.fn(async () => null);
    await expect(
      executeAgentTool("wait_for_job", { jobId: "bogus" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("requires a job id", async () => {
    await expect(
      executeAgentTool("wait_for_job", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockJobs.fetchJobStatus).not.toHaveBeenCalled();
  });

  it("waits for a property computation and notes its completion", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Area" }];
    mockProperties.computeProperty = vi.fn(async () => ({ jobId: "job-prop" }));
    let finishJob!: (success: boolean) => void;
    mockJobs.addJob = vi.fn(
      () => new Promise<boolean>((resolve) => (finishJob = resolve)),
    );
    const { result: started } = await executeAgentTool(
      "compute_property",
      { propertyId: "prop1" },
      context,
    );
    expect(started.jobId).toBe("job-prop");
    const pending = executeAgentTool(
      "wait_for_job",
      { jobId: "job-prop" },
      context,
    );
    finishJob(true);
    const { result } = await pending;
    expect(result).toMatchObject({ finished: true, success: true });
    // Property jobs get the same transcript note worker jobs do.
    expect(context.notify).toHaveBeenCalledWith(
      expect.stringContaining('Property "Area" finished'),
    );
  });
});

// The executor registry lives here; the schemas the model sees are served by
// the girder-claude-chat plugin. Nothing else keeps the two in step, and a
// mismatch fails silently in one direction (a tool the model is never told
// about) and loudly in the other ("Unknown tool" mid-turn).
describe("tool schema parity with the backend", () => {
  // Vitest runs from the repository root.
  const schemaPath = resolve(
    process.cwd(),
    "devops/girder/plugins/girder-claude-chat/girder_claude_chat/agent_tools.json",
  );

  it("defines exactly the tools the backend advertises", () => {
    const schemaNames = JSON.parse(readFileSync(schemaPath, "utf8")).map(
      (tool: { name: string }) => tool.name,
    );
    expect([...AGENT_TOOL_NAMES].sort()).toEqual([...schemaNames].sort());
  });
});

// The auto-approve switch's tooltip is the only place a user learns what
// enabling it stops confirming. A gated tool missing from it (found in
// review on PR #1345: the property recoloring, and clear_analysis_plots
// before it) means users opt into bypassing an action they were never
// warned about — and nothing else keeps the tooltip and the gated registry
// in step.
describe("auto-approve warning coverage", () => {
  // The phrase in AiPanel.vue's tooltip that names each gated tool. Adding
  // a gated tool without mapping it here fails this test: extend the
  // tooltip text in AiPanel.vue first, then map the phrase.
  const TOOLTIP_PHRASE_BY_GATED_TOOL: { [name: string]: string } = {
    run_worker: "worker runs",
    compute_property: "property computation",
    create_tool: "tool / property / scale creation",
    create_property: "tool / property / scale creation",
    set_scale: "tool / property / scale creation",
    color_annotations_by_property: "recoloring the whole dataset by a property",
    clear_analysis_plots: "removing analysis plots",
  };

  it("names every gated tool in AiPanel.vue's auto-approve tooltip", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/AiPanel.vue"),
      "utf8",
    );
    const tooltip = source.match(/text="(Skip the confirmation[^"]*)"/)?.[1];
    expect(tooltip).toBeTruthy();
    for (const name of AGENT_TOOL_NAMES.filter(isGatedTool)) {
      const phrase = TOOLTIP_PHRASE_BY_GATED_TOOL[name];
      expect(
        phrase,
        `gated tool "${name}" has no auto-approve tooltip phrase — name it ` +
          "in AiPanel.vue's tooltip and map the phrase here",
      ).toBeTruthy();
      expect(tooltip).toContain(phrase);
    }
  });
});

describe("read_help_topic", () => {
  it("returns a topic's markdown", async () => {
    mockMain.agentAPI = {
      getHelpTopic: vi.fn(async () => "# Workflows\nStep one…"),
    };
    const { result } = await executeAgentTool(
      "read_help_topic",
      { topic: "workflows" },
      context,
    );
    expect(mockMain.agentAPI.getHelpTopic).toHaveBeenCalledWith("workflows");
    expect(result.topic).toBe("workflows");
    expect(result.markdown).toContain("Workflows");
  });

  it("requires a topic string", async () => {
    await expect(
      executeAgentTool("read_help_topic", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("surfaces the backend's valid-slug list on an unknown topic", async () => {
    mockMain.agentAPI = {
      getHelpTopic: vi.fn(async () => {
        throw {
          response: {
            data: {
              message:
                "Unknown help topic. Available: workflows, troubleshooting",
            },
          },
        };
      }),
    };
    await expect(
      executeAgentTool("read_help_topic", { topic: "bogus" }, context),
    ).rejects.toThrow(/Available: workflows, troubleshooting/);
  });
});

describe("annotationsBoundingBox", () => {
  it("computes a padded box and returns null when empty", () => {
    expect(annotationsBoundingBox([])).toBeNull();
    const box = annotationsBoundingBox(
      [
        makeAnnotation({ coordinates: [{ x: 10, y: 20 }] }),
        makeAnnotation({
          coordinates: [
            { x: 30, y: 60 },
            { x: 0, y: 0 },
          ],
        }),
      ],
      0.1,
    );
    // raw box x:[0,30] y:[0,60]; pad 10% -> x±3, y±6
    expect(box).toEqual({ left: -3, top: -6, right: 33, bottom: 66 });
  });

  it("applies a minimum pad so a single point still frames", () => {
    const box = annotationsBoundingBox(
      [makeAnnotation({ coordinates: [{ x: 100, y: 100 }] })],
      0.1,
      20,
    );
    expect(box).toEqual({ left: 80, top: 80, right: 120, bottom: 120 });
  });
});

describe("set_camera fit", () => {
  it("errors when the map is not ready", async () => {
    mockMain.maps = [];
    await expect(
      executeAgentTool("set_camera", { fit: "full" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("fits to annotations with y-negated (map gcs is y-up) bounds", async () => {
    const boundsFn = vi.fn();
    mockMain.maps = [
      {
        map: {
          bounds: boundsFn,
          maxBounds: vi.fn(() => ({
            left: 0,
            right: 1024,
            top: 0,
            bottom: -1024,
          })),
        },
      },
    ];
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1", coordinates: [{ x: 100, y: 200 }] }),
      makeAnnotation({ id: "a2", coordinates: [{ x: 300, y: 600 }] }),
    ];
    await executeAgentTool("set_camera", { fit: "annotations" }, context);
    expect(boundsFn).toHaveBeenCalledTimes(1);
    const arg = boundsFn.mock.calls[0][0];
    // pixel bbox x:[100,300] (pad 20) -> left 80, right 320
    // pixel bbox y:[200,600] (pad 40) -> negated: top -160, bottom -640
    expect(arg).toEqual({ left: 80, right: 320, top: -160, bottom: -640 });
    // valid GeoJS y-up bounds: top must be greater than bottom
    expect(arg.top).toBeGreaterThan(arg.bottom);
  });

  it("fit=full applies maxBounds directly (already map gcs)", async () => {
    const boundsFn = vi.fn();
    const maxB = { left: 0, right: 1024, top: 0, bottom: -1024 };
    mockMain.maps = [
      { map: { bounds: boundsFn, maxBounds: vi.fn(() => maxB) } },
    ];
    await executeAgentTool("set_camera", { fit: "full" }, context);
    expect(boundsFn).toHaveBeenCalledWith(maxB, null);
  });
});

describe("update_layer contrast scope", () => {
  const layer = {
    id: "l1",
    name: "DAPI",
    color: "#0000ff",
    visible: true,
    contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
  };
  const contrast = { mode: "percentile", blackPoint: 5, whitePoint: 95 } as any;

  beforeEach(() => {
    mockMain.layers = [layer];
    mockMain.getLayerFromId = vi.fn(() => layer);
  });

  it("defaults contrast to the personal view", async () => {
    await executeAgentTool("update_layer", { layer: "l1", contrast }, context);
    expect(mockMain.saveContrastInView).toHaveBeenCalledWith({
      layerId: "l1",
      contrast,
      throwOnError: true,
    });
    expect(mockMain.saveContrastInConfiguration).not.toHaveBeenCalled();
  });

  it("saves to the shared configuration when scope is configuration", async () => {
    await executeAgentTool(
      "update_layer",
      { layer: "l1", contrast, contrastScope: "configuration" },
      context,
    );
    expect(mockMain.saveContrastInConfiguration).toHaveBeenCalledWith({
      layerId: "l1",
      contrast,
      delta: {},
      throwOnError: true,
    });
    expect(mockMain.saveContrastInView).not.toHaveBeenCalled();
  });

  it("writes layer fields and a collection-scoped contrast in one call", async () => {
    // Both land in the configuration's "layers" key. Two separate writes
    // could leave the shared collection partially updated if the second
    // failed (Codex P2 on PR #1262).
    await executeAgentTool(
      "update_layer",
      {
        layer: "l1",
        color: "#ff0000",
        contrast,
        contrastScope: "configuration",
      },
      context,
    );
    expect(mockMain.saveContrastInConfiguration).toHaveBeenCalledTimes(1);
    expect(mockMain.saveContrastInConfiguration).toHaveBeenCalledWith({
      layerId: "l1",
      contrast,
      delta: { color: "#ff0000" },
      throwOnError: true,
    });
    // No separate changeLayer write for the color.
    expect(mockMain.changeLayer).not.toHaveBeenCalled();
  });
});

describe("surfaces backend sync failures (#1239)", () => {
  const layer = {
    id: "l1",
    name: "DAPI",
    color: "#0000ff",
    visible: true,
    contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
  };
  const contrast = { mode: "percentile", blackPoint: 5, whitePoint: 95 } as any;

  beforeEach(() => {
    mockMain.layers = [layer];
    mockMain.getLayerFromId = vi.fn(() => layer);
    // Reset to benign resolving mocks (a prior test may have made one reject).
    mockMain.changeLayer = vi.fn(async () => undefined);
    mockMain.syncConfiguration = vi.fn(async () => undefined);
    mockMain.saveContrastInView = vi.fn(async () => undefined);
    mockMain.saveContrastInConfiguration = vi.fn(async () => undefined);
    mockMain.setLayerMode = vi.fn(async () => undefined);
    mockMain.saveScaleInConfiguration = vi.fn(async () => undefined);
    mockMain.saveScalesInConfiguration = vi.fn(async () => undefined);
    mockMain.saveCollectionPixelSize = vi.fn(async () => undefined);
    mockMain.addToolToConfiguration = vi.fn(async () => undefined);
    mockMain.configuration = { id: "conf1", name: "Collection", layers: [] };
    mockProperties.workerImageList = {
      "prop:1": {
        isPropertyWorker: "x",
        interfaceName: "Intensity",
        annotationShape: "polygon",
      },
    };
    mockProperties.getWorkerInterface = vi.fn(() => ({}));
  });

  it("update_layer reports a failed config save instead of success", async () => {
    // syncConfiguration with throwOnError rejects on a read-only collection;
    // changeLayer propagates it. The tool must fail, not report the layer as
    // updated.
    mockMain.changeLayer = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool(
        "update_layer",
        { layer: "l1", color: "#ff0000" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("update_layer reports a failed contrast save", async () => {
    mockMain.saveContrastInView = vi.fn(async () => {
      throw new Error("network error");
    });
    await expect(
      executeAgentTool("update_layer", { layer: "l1", contrast }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("set_layer_visibility reports a failed sync instead of success", async () => {
    mockMain.syncConfiguration = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool(
        "set_layer_visibility",
        { visibleLayers: ["l1"] },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // The failing sync is the one that opted into throwOnError.
    expect(mockMain.syncConfiguration).toHaveBeenCalledWith({
      key: "layers",
      throwOnError: true,
    });
  });

  it("update_layer still succeeds when the save succeeds", async () => {
    const { result } = await executeAgentTool(
      "update_layer",
      { layer: "l1", color: "#ff0000" },
      context,
    );
    expect(result.layer.id).toBe("l1");
    expect(mockMain.changeLayer).toHaveBeenCalledWith({
      layerId: "l1",
      delta: { color: "#ff0000" },
      throwOnError: true,
    });
  });

  it("set_layer_mode reports a failed sync instead of success", async () => {
    mockMain.setLayerMode = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool("set_layer_mode", { mode: "multiple" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.setLayerMode).toHaveBeenCalledWith({
      mode: "multiple",
      throwOnError: true,
    });
  });

  it("set_scale reports a failed sync instead of success", async () => {
    mockMain.saveCollectionPixelSize = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool(
        "set_scale",
        { pixelSize: { value: 0.65, unit: "µm" } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("create_tool reports a failed sync instead of success", async () => {
    mockMain.addToolToConfiguration = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool("create_tool", { manualShape: "polygon" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    // The AI panel opts into error propagation via the options form.
    expect(mockMain.addToolToConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ throwOnError: true }),
    );
  });

  it("create_property reports a failed backend save instead of success", async () => {
    mockProperties.createProperty = vi.fn(async () => {
      throw new Error("Write access denied");
    });
    await expect(
      executeAgentTool(
        "create_property",
        { propertyWorkerImage: "prop:1", shape: "polygon" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });
});

describe("display + view mode tools", () => {
  it("set_display_options applies only the provided settings", async () => {
    await executeAgentTool(
      "set_display_options",
      { drawAnnotations: false, annotationOpacity: 0.8 },
      context,
    );
    expect(mockMain.setDrawAnnotations).toHaveBeenCalledWith(false);
    expect(mockMain.setAnnotationOpacity).toHaveBeenCalledWith(0.8);
    expect(mockMain.setShowScalebar).not.toHaveBeenCalled();
    expect(mockMain.setBackgroundColor).not.toHaveBeenCalled();
  });

  it("set_display_options rejects an out-of-range opacity", async () => {
    await expect(
      executeAgentTool(
        "set_display_options",
        { annotationOpacity: 5 },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.setAnnotationOpacity).not.toHaveBeenCalled();
  });

  it("set_display_options requires at least one option", async () => {
    await expect(
      executeAgentTool("set_display_options", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  describe("set_panels", () => {
    // A stand-in for App.vue's layout owner that applies the real placement
    // rules, so "what ends up open" is what the app would do.
    function registerLayout(overrides: Partial<IPanelLayoutController> = {}): {
      open: PanelId[];
      unregister: () => void;
    } {
      const state = { open: ["navigatorPanel", "layersPanel"] as PanelId[] };
      const unregister = registerPanelLayoutController({
        inViewer: () => true,
        openPanels: () => [...state.open],
        allHidden: () => false,
        isAvailable: (id) => id !== "transcriptsPanel",
        open: (id) => {
          state.open = [...applyOpen(new Set(state.open), id)];
        },
        close: (id) => {
          state.open = state.open.filter((other) => other !== id);
        },
        applyOpenSet: (ids) => {
          state.open = [...ids];
        },
        layoutSnapshot: () => ({ version: 1, open: [...state.open] }),
        restoreLayout: (snapshot) => {
          state.open = [...(snapshot as { open: PanelId[] }).open];
        },
        ...overrides,
      });
      return {
        get open() {
          return state.open;
        },
        unregister,
      };
    }

    let layout: ReturnType<typeof registerLayout> | null = null;
    afterEach(() => {
      layout?.unregister();
      layout = null;
    });

    it("applies a workspace, then opens and closes, and reports what is open", async () => {
      layout = registerLayout();
      const { result } = (await executeAgentTool(
        "set_panels",
        { workspace: "plot", open: ["toolsPanel"], close: ["layersPanel"] },
        context,
      )) as any;
      expect(layout.open).toEqual([
        "filtersPanel",
        "analysisPanel",
        "toolsPanel",
      ]);
      expect(result.panels.open.map((panel: any) => panel.title)).toEqual([
        "Filters",
        "Analysis",
        "Tools",
      ]);
      expect(result.notOpen).toBeUndefined();
    });

    it("says which requested panels the placement rules displaced", async () => {
      layout = registerLayout();
      const { result } = (await executeAgentTool(
        "set_panels",
        { open: ["annotationPanel", "settingsPanel"] },
        context,
      )) as any;
      expect(layout.open).toContain("settingsPanel");
      expect(layout.open).not.toContain("annotationPanel");
      expect(result.notOpen).toEqual(["Object Browser"]);
      expect(result.note).toMatch(/only one/);
    });

    it("refuses outside the viewer, an unknown name, an unavailable panel and an empty request", async () => {
      await expect(
        executeAgentTool("set_panels", { workspace: "plot" }, context),
      ).rejects.toThrow(/dataset viewer/);

      layout = registerLayout();
      for (const [input, message] of [
        [{ workspace: "party" }, /Unknown workspace/],
        [{ open: ["sidePanel"] }, /Unknown panel/],
        [{ close: "layersPanel" }, /list of panel ids/],
        [{ open: ["transcriptsPanel"] }, /not available/],
        [{}, /Give a workspace/],
      ] as const) {
        await expect(
          executeAgentTool("set_panels", input, context),
        ).rejects.toThrow(message);
      }
      // Nothing was changed by a refused request.
      expect(layout.open).toEqual(["navigatorPanel", "layersPanel"]);

      layout.unregister();
      layout = registerLayout({ inViewer: () => false });
      await expect(
        executeAgentTool("set_panels", { workspace: "plot" }, context),
      ).rejects.toThrow(/dataset viewer/);
    });

    it("does not call a panel displaced when the same call closed it", async () => {
      layout = registerLayout();
      const { result } = (await executeAgentTool(
        "set_panels",
        { open: ["analysisPanel"], close: ["analysisPanel"] },
        context,
      )) as any;
      expect(result.notOpen).toBeUndefined();
    });

    it("rejects a name every object inherits", async () => {
      layout = registerLayout();
      await expect(
        executeAgentTool("set_panels", { open: ["constructor"] }, context),
      ).rejects.toThrow(/Unknown panel/);
    });

    it("takes a null workspace as no workspace", async () => {
      layout = registerLayout();
      await executeAgentTool(
        "set_panels",
        { workspace: null, open: ["toolsPanel"], close: null },
        context,
      );
      await executeAgentTool(
        "set_panels",
        { workspace: "annotate", open: null },
        context,
      );
      expect(layout.open).toEqual([
        "navigatorPanel",
        "layersPanel",
        "toolsPanel",
      ]);
    });

    it("the view snapshot carries the panels, and restoring it puts them back", async () => {
      layout = registerLayout();
      const snapshot = snapshotViewState();
      expect(snapshot.panelLayout).toEqual({
        version: 1,
        open: ["navigatorPanel", "layersPanel"],
      });
      await executeAgentTool("set_panels", { workspace: "plot" }, context);
      expect(layout.open).toContain("analysisPanel");

      await restoreViewState(snapshot);
      expect(layout.open).toEqual(["navigatorPanel", "layersPanel"]);
    });

    it("a snapshot taken outside the viewer has no panels to restore", async () => {
      const snapshot = snapshotViewState();
      expect(snapshot.panelLayout).toBeNull();
      layout = registerLayout();
      await restoreViewState(snapshot);
      expect(layout.open).toEqual(["navigatorPanel", "layersPanel"]);
    });

    it("is not gated: it is visible and reversible", () => {
      expect(isGatedTool("set_panels")).toBe(false);
    });

    it("describes the call in words", () => {
      expect(
        describeAgentToolCall("set_panels", {
          workspace: "analyze",
          close: ["layersPanel"],
        }),
      ).toBe("Switch to the Analyze workspace; close Layers");
      expect(
        describeAgentToolCall("set_panels", { open: ["annotationPanel"] }),
      ).toBe("Open Object Browser");
    });

    it("the interface state lists the panels, and nothing outside the viewer", () => {
      expect(buildInterfaceState().panels).toBeNull();
      layout = registerLayout({
        openPanels: () => ["navigatorPanel", "transcriptsPanel"],
        allHidden: () => true,
      });
      const panels = buildInterfaceState().panels!;
      // An unavailable panel is not open, whatever the layout says.
      expect(panels).toMatchObject({
        open: [{ id: "navigatorPanel", title: "Navigator" }],
      });
      expect(Object.keys(panels)).not.toContain("minimized");
      expect(panels.allHidden).toBe(true);
      expect(panels.available.map((panel) => panel.id)).not.toContain(
        "transcriptsPanel",
      );
      expect(panels.workspaces.map((workspace) => workspace.id)).toEqual(
        WORKSPACES.map((workspace) => workspace.id),
      );
    });

    it("the schema the model is given names every workspace and panel", () => {
      const schema = JSON.parse(
        readFileSync(
          resolve(
            process.cwd(),
            "devops/girder/plugins/girder-claude-chat/girder_claude_chat/agent_tools.json",
          ),
          "utf8",
        ),
      ).find((tool: { name: string }) => tool.name === "set_panels");
      const properties = schema.input_schema.properties;
      expect(properties.workspace.enum).toEqual(
        WORKSPACES.map((workspace) => workspace.id),
      );
      expect(properties.open.items.enum).toEqual(PANEL_IDS);
      expect(properties.close.items.enum).toEqual(PANEL_IDS);
      // The description is where the model learns what each one is.
      for (const workspace of WORKSPACES) {
        expect(schema.description).toContain(workspace.id);
      }
      for (const panel of PANELS) {
        expect(schema.description).toContain(`${panel.id} (${panel.title}`);
      }
    });
  });

  it("set_view_mode switches 2D/3D and rejects other values", async () => {
    await executeAgentTool("set_view_mode", { mode: "3d" }, context);
    expect(mockVolumeView.setViewMode).toHaveBeenCalledWith("3d");
    await expect(
      executeAgentTool("set_view_mode", { mode: "sideways" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("view snapshot captures and restores display options + view mode", async () => {
    mockMain.drawAnnotations = false;
    mockMain.annotationOpacity = 0.3;
    mockVolumeView.viewMode = "3d";
    const snapshot = snapshotViewState();
    expect(snapshot.displayOptions.drawAnnotations).toBe(false);
    expect(snapshot.displayOptions.annotationOpacity).toBe(0.3);
    expect(snapshot.viewMode).toBe("3d");

    await restoreViewState(snapshot);
    expect(mockMain.setDrawAnnotations).toHaveBeenCalledWith(false);
    expect(mockMain.setAnnotationOpacity).toHaveBeenCalledWith(0.3);
    expect(mockVolumeView.setViewMode).toHaveBeenCalledWith("3d");
  });
});

describe("set_scale", () => {
  it("sets pixel size / z-step in the configuration", async () => {
    await executeAgentTool(
      "set_scale",
      {
        pixelSize: { value: 0.65, unit: "µm" },
        zStep: { value: 2, unit: "µm" },
      },
      context,
    );
    // One call for all requested fields, not one per field (Codex P2 on PR
    // #1262), through the action that makes a pixel size take effect on a
    // calibrated file.
    expect(mockMain.saveCollectionPixelSize).toHaveBeenCalledTimes(1);
    expect(mockMain.saveCollectionPixelSize).toHaveBeenCalledWith({
      pixelSize: { value: 0.65, unit: "µm" },
      otherScales: { zStep: { value: 2, unit: "µm" } },
      throwOnError: true,
    });
    expect(mockMain.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("sets a z-step alone without touching the pixel size", async () => {
    await executeAgentTool(
      "set_scale",
      { zStep: { value: 2, unit: "µm" } },
      context,
    );
    expect(mockMain.saveScalesInConfiguration).toHaveBeenCalledWith({
      scales: { zStep: { value: 2, unit: "µm" } },
      throwOnError: true,
    });
    expect(mockMain.saveCollectionPixelSize).not.toHaveBeenCalled();
  });

  it("rejects a non-positive value", async () => {
    await expect(
      executeAgentTool(
        "set_scale",
        { pixelSize: { value: 0, unit: "µm" } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("rejects a length unit on the time step and vice versa", async () => {
    await expect(
      executeAgentTool(
        "set_scale",
        { tStep: { value: 1, unit: "µm" } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    await expect(
      executeAgentTool(
        "set_scale",
        { pixelSize: { value: 1, unit: "s" } },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("writes nothing when a later field is invalid", async () => {
    // Validation used to be interleaved with saving, so a valid pixelSize was
    // already persisted before an invalid tStep threw, leaving the shared
    // collection partially updated (Codex P2 on PR #1262).
    await expect(
      executeAgentTool(
        "set_scale",
        {
          pixelSize: { value: 0.65, unit: "µm" },
          tStep: { value: 1, unit: "µm" },
        },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockMain.saveScalesInConfiguration).not.toHaveBeenCalled();
    expect(mockMain.saveCollectionPixelSize).not.toHaveBeenCalled();
    expect(mockMain.saveScaleInConfiguration).not.toHaveBeenCalled();
  });

  it("requires at least one dimension", async () => {
    await expect(
      executeAgentTool("set_scale", {}, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });
});

describe("set_annotation_filter property filters", () => {
  it("adds a range property filter from a propertyPath", async () => {
    await executeAgentTool(
      "set_annotation_filter",
      { propertyFilters: [{ propertyPath: ["prop1", "area"], min: 100 }] },
      context,
    );
    expect(mockFilters.updatePropertyFilter).toHaveBeenCalledTimes(1);
    const filter = mockFilters.updatePropertyFilter.mock.calls[0][0];
    expect(filter).toMatchObject({
      propertyPath: ["prop1", "area"],
      enabled: true,
      valuesOrRange: "range",
    });
    expect(filter.range.min).toBe(100);
    expect(filter.range.max).toBe(Number.MAX_VALUE);
  });

  it("rejects a property filter with neither min nor max", async () => {
    await expect(
      executeAgentTool(
        "set_annotation_filter",
        { propertyFilters: [{ propertyPath: ["prop1", "area"] }] },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockFilters.updatePropertyFilter).not.toHaveBeenCalled();
  });

  it("rejects a property filter with a bad propertyPath", async () => {
    await expect(
      executeAgentTool(
        "set_annotation_filter",
        { propertyFilters: [{ propertyPath: [], min: 1 }] },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("clearPropertyFilters disables active property filters", async () => {
    mockFilters.propertyFilters = [
      { id: "p", enabled: true, propertyPath: ["prop1", "area"], range: {} },
    ];
    await executeAgentTool(
      "set_annotation_filter",
      { clearPropertyFilters: true },
      context,
    );
    expect(mockFilters.updatePropertyFilter).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });
});

describe("property tools", () => {
  it("gates create_property and compute_property, not the read tools", () => {
    expect(isGatedTool("create_property")).toBe(true);
    expect(isGatedTool("compute_property")).toBe(true);
    expect(isGatedTool("list_properties")).toBe(false);
    expect(isGatedTool("get_property_values")).toBe(false);
  });

  it("list_properties returns existing definitions with computed status", async () => {
    mockProperties.properties = [
      {
        id: "prop1",
        name: "DAPI Intensity",
        image: "prop:1",
        shape: "polygon",
        tags: { tags: ["nucleus"], exclusive: false },
      },
    ];
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];
    const { result } = await executeAgentTool("list_properties", {}, context);
    expect(result.properties).toHaveLength(1);
    expect(result.properties[0]).toMatchObject({
      id: "prop1",
      name: "DAPI Intensity",
      image: "prop:1",
      shape: "polygon",
      computed: true,
    });
  });

  it("create_property builds a config and calls createProperty", async () => {
    mockProperties.workerImageList = {
      "prop:1": {
        isPropertyWorker: "x",
        interfaceName: "Intensity",
        annotationShape: "polygon",
      },
    };
    mockProperties.getWorkerInterface = vi.fn(() => ({}));
    mockProperties.createProperty = vi.fn(async (config: any) => ({
      id: "prop-new",
      ...config,
    }));

    const { result } = await executeAgentTool(
      "create_property",
      {
        propertyWorkerImage: "prop:1",
        shape: "polygon",
        tags: ["nucleus"],
        name: "DAPI Intensity",
      },
      context,
    );
    expect(mockProperties.createProperty).toHaveBeenCalledTimes(1);
    const config = mockProperties.createProperty.mock.calls[0][0];
    expect(config).toMatchObject({
      name: "DAPI Intensity",
      image: "prop:1",
      shape: "polygon",
      tags: { tags: ["nucleus"], exclusive: false },
    });
    expect(result.propertyId).toBe("prop-new");
  });

  it("create_property rejects a non-property worker image", async () => {
    mockProperties.workerImageList = {
      "seg:1": { isAnnotationWorker: "x" },
    };
    await expect(
      executeAgentTool(
        "create_property",
        { propertyWorkerImage: "seg:1", shape: "polygon" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockProperties.createProperty).not.toHaveBeenCalled();
  });

  it("create_property rejects a worker whose shape doesn't match", async () => {
    // Worker operates on points; asking for a polygon property is unusable.
    mockProperties.workerImageList = {
      "prop:1": { isPropertyWorker: "x", annotationShape: "point" },
    };
    await expect(
      executeAgentTool(
        "create_property",
        { propertyWorkerImage: "prop:1", shape: "polygon" },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockProperties.createProperty).not.toHaveBeenCalled();
  });

  it("create_property accepts an 'any'-shape property worker", async () => {
    mockProperties.workerImageList = {
      "prop:any": { isPropertyWorker: "x", annotationShape: "any" },
    };
    mockProperties.getWorkerInterface = vi.fn(() => ({}));
    mockProperties.createProperty = vi.fn(async (config: any) => ({
      id: "prop-any",
      ...config,
    }));
    const { result } = await executeAgentTool(
      "create_property",
      { propertyWorkerImage: "prop:any", shape: "polygon" },
      context,
    );
    expect(result.propertyId).toBe("prop-any");
  });

  it("compute_property runs an existing property by id", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockProperties.computeProperty = vi.fn(async () => ({ jobId: "job1" }));
    const { result } = await executeAgentTool(
      "compute_property",
      { propertyId: "prop1" },
      context,
    );
    expect(mockProperties.computeProperty).toHaveBeenCalledTimes(1);
    expect(mockProperties.computeProperty.mock.calls[0][0].property.id).toBe(
      "prop1",
    );
    expect(result.started).toBe(true);
  });

  it("compute_property rejects an unknown property id", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    await expect(
      executeAgentTool("compute_property", { propertyId: "nope" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockProperties.computeProperty).not.toHaveBeenCalled();
  });

  it("compute_property does not double-submit a running property job", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockJobs.trackedPropertyJobs = { ds1: { prop1: "job99" } };
    mockProperties.computeProperty = vi.fn();
    const { result } = await executeAgentTool(
      "compute_property",
      { propertyId: "prop1" },
      context,
    );
    expect(result.alreadyRunning).toBe(true);
    expect(result.jobId).toBe("job99");
    expect(mockProperties.computeProperty).not.toHaveBeenCalled();
  });

  it("compute_property does not report another dataset's run as this one's", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    // Property ids are shared by every dataset of a collection
    mockJobs.trackedPropertyJobs = { "ds-other": { prop1: "job99" } };
    mockProperties.computeProperty = vi.fn(async () => ({ jobId: "job7" }));
    const { result } = await executeAgentTool(
      "compute_property",
      { propertyId: "prop1" },
      context,
    );
    expect(result.alreadyRunning).toBeUndefined();
    expect(mockProperties.computeProperty).toHaveBeenCalledTimes(1);
  });

  it("compute_property reports failure when no job starts", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    // computeProperty returns null when job creation fails.
    mockProperties.computeProperty = vi.fn(async () => null);
    await expect(
      executeAgentTool("compute_property", { propertyId: "prop1" }, context),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("get_property_values summarizes computed values as stats", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1" }),
      makeAnnotation({ id: "a2" }),
      makeAnnotation({ id: "a3" }),
    ];
    mockProperties.propertyValues = {
      a1: { prop1: { mean: 10 } },
      a2: { prop1: { mean: 20 } },
      a3: { prop1: { mean: 30 } },
    };
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];

    const { result } = await executeAgentTool(
      "get_property_values",
      {},
      context,
    );
    expect(mockProperties.fetchPropertyValues).toHaveBeenCalled();
    expect(result.stats).toHaveLength(1);
    // Hand-computed over [10, 20, 30]: sample std sqrt(200/2)=10; inclusive
    // quantiles p25=15, median=20, p75=25.
    expect(result.stats[0]).toMatchObject({
      propertyId: "prop1",
      property: "Intensity",
      count: 3,
      mean: 20,
      std: 10,
      min: 10,
      max: 30,
      median: 20,
      p25: 15,
      p75: 25,
    });
  });

  it("get_property_values reads the store, not the server, when fully loaded", async () => {
    mockAnnotations.annotations = [makeAnnotation({ id: "a1" })];
    mockProperties.propertyValues = { a1: { prop1: { mean: 7 } } };
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];
    const { result } = await executeAgentTool(
      "get_property_values",
      {},
      context,
    );
    expect(result.stats[0]).toMatchObject({ count: 1, mean: 7 });
    expect(
      mockProperties.propertiesAPI.getPropertyValuesForIds,
    ).not.toHaveBeenCalled();
  });

  it("get_property_values rounds stats to 6 significant digits", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1" }),
      makeAnnotation({ id: "a2" }),
    ];
    mockProperties.propertyValues = {
      a1: { prop1: { mean: 1 } },
      a2: { prop1: { mean: 2 } },
    };
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];

    const { result } = await executeAgentTool(
      "get_property_values",
      {},
      context,
    );
    // Sample std of [1, 2] = sqrt(0.5) = 0.70710678… -> 6 sig digits.
    expect(result.stats[0]).toMatchObject({
      count: 2,
      mean: 1.5,
      std: 0.707107,
      min: 1,
      max: 2,
      median: 1.5,
      p25: 1.25,
      p75: 1.75,
    });
  });

  it("get_property_values filters by annotation query", async () => {
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockAnnotations.annotations = [
      makeAnnotation({ id: "a1", tags: ["nucleus"] }),
      makeAnnotation({ id: "a2", tags: [] }),
    ];
    mockProperties.propertyValues = {
      a1: { prop1: { mean: 10 } },
      a2: { prop1: { mean: 100 } },
    };
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];

    const { result } = await executeAgentTool(
      "get_property_values",
      { query: { tags: ["nucleus"] } },
      context,
    );
    expect(result.stats[0]).toMatchObject({ count: 1, mean: 10 });
  });

  it("get_property_values handles a very large value set without RangeError", async () => {
    // Spreading an uncapped array into Math.min/max throws past the engine's
    // argument limit (~65k). Use enough values to exceed it comfortably.
    const count = 200000;
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    const annotations: any[] = [];
    const propertyValues: { [id: string]: any } = {};
    for (let i = 0; i < count; i++) {
      const id = `a${i}`;
      annotations.push(makeAnnotation({ id }));
      propertyValues[id] = { prop1: { mean: i } };
    }
    mockAnnotations.annotations = annotations;
    mockProperties.propertyValues = propertyValues;
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];

    const { result } = await executeAgentTool(
      "get_property_values",
      {},
      context,
    );
    expect(result.stats[0]).toMatchObject({
      count,
      min: 0,
      max: count - 1,
      mean: (count - 1) / 2,
    });
  });
});

describe("data analysis tools", () => {
  // Point a1..aN each at prop1.mean = its supplied value; tag them as given.
  function seedValues(values: { [id: string]: number }, tags: string[] = []) {
    mockAnnotations.annotations = Object.keys(values).map((id) =>
      makeAnnotation({ id, tags }),
    );
    mockProperties.propertyValues = Object.fromEntries(
      Object.entries(values).map(([id, v]) => [id, { prop1: { mean: v } }]),
    );
  }

  describe("get_property_histogram", () => {
    it("bins values so bucket counts sum to the value count", async () => {
      seedValues({
        a0: 0,
        a1: 1,
        a2: 2,
        a3: 3,
        a4: 4,
        a5: 5,
        a6: 6,
        a7: 7,
        a8: 8,
        a9: 9,
      });
      const { result } = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"], buckets: 5 },
        context,
      );
      expect(result.buckets).toHaveLength(5);
      expect(result.totalCount).toBe(10);
      const summed = result.buckets.reduce(
        (sum: number, b: any) => sum + b.count,
        0,
      );
      expect(summed).toBe(10);
    });

    it("restricts the histogram to a query", async () => {
      // a1/a2 tagged keep, a3/a4 untagged; the query keeps only the tagged two.
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1", tags: ["keep"] }),
        makeAnnotation({ id: "a2", tags: ["keep"] }),
        makeAnnotation({ id: "a3", tags: [] }),
        makeAnnotation({ id: "a4", tags: [] }),
      ];
      mockProperties.propertyValues = {
        a1: { prop1: { mean: 1 } },
        a2: { prop1: { mean: 2 } },
        a3: { prop1: { mean: 3 } },
        a4: { prop1: { mean: 4 } },
      };
      const all = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"] },
        context,
      );
      expect(all.result.totalCount).toBe(4);
      const restricted = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"], query: { tags: ["keep"] } },
        context,
      );
      expect(restricted.result.totalCount).toBe(2);
    });

    it("errors helpfully on a path with no numeric values", async () => {
      seedValues({ a1: 1, a2: 2 });
      await expect(
        executeAgentTool(
          "get_property_histogram",
          { propertyPath: ["prop1", "missing"] },
          context,
        ),
      ).rejects.toThrow(/prop1\.missing.*get_property_values/s);
    });

    it("aborts if the dataset changed during the property-value fetch", async () => {
      seedValues({ a1: 1, a2: 2 });
      // The user navigated to a different dataset while fetchPropertyValues
      // was in flight; the tool must not analyze the now-current dataset.
      const changedContext = { ...context, hasViewIdentityChanged: () => true };
      await expect(
        executeAgentTool(
          "get_property_histogram",
          { propertyPath: ["prop1", "mean"] },
          changedContext,
        ),
      ).rejects.toThrow(/active dataset changed/);
    });

    it("excludes property values orphaned by deleted annotations", async () => {
      // Two live annotations, but propertyValues also carries a value for
      // "ghost" — an annotation that was deleted (the backend leaves such
      // values behind). Analysis must count only the live pair, not the ghost.
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1" }),
        makeAnnotation({ id: "a2" }),
      ];
      mockProperties.propertyValues = {
        a1: { prop1: { mean: 1 } },
        a2: { prop1: { mean: 2 } },
        ghost: { prop1: { mean: 999 } },
      };
      const { result } = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"] },
        context,
      );
      expect(result.totalCount).toBe(2);
    });

    it("clamps buckets above the maximum", async () => {
      seedValues({
        a0: 0,
        a1: 1,
        a2: 2,
        a3: 3,
        a4: 4,
        a5: 5,
        a6: 6,
        a7: 7,
        a8: 8,
        a9: 9,
      });
      const { result } = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"], buckets: 1000 },
        context,
      );
      // MAX_HISTOGRAM_BUCKETS is 200.
      expect(result.buckets).toHaveLength(200);
    });
  });

  describe("get_sample_values", () => {
    it("returns rows of id, tags and requested path values (null if missing)", async () => {
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1", tags: ["nucleus"] }),
        makeAnnotation({ id: "a2", tags: [] }),
        makeAnnotation({ id: "a3", tags: ["spot"] }),
      ];
      mockProperties.propertyValues = {
        a1: { prop1: { mean: 10 } },
        a2: { prop1: { mean: 20 } },
        a3: {},
      };
      const { result } = await executeAgentTool(
        "get_sample_values",
        { propertyPaths: [["prop1", "mean"]] },
        context,
      );
      expect(result.totalMatching).toBe(3);
      expect(result.rows).toHaveLength(3);
      const byId = Object.fromEntries(
        result.rows.map((row: any) => [row.annotationId, row]),
      );
      expect(byId.a1).toMatchObject({
        tags: ["nucleus"],
        "prop1.mean": 10,
      });
      // a3 has no value on the path -> null, not dropped.
      expect(byId.a3["prop1.mean"]).toBeNull();
    });

    it("clamps n to MAX_SAMPLE_ROWS", async () => {
      const values: { [id: string]: any } = {};
      const annotations: any[] = [];
      for (let i = 0; i < 300; i++) {
        annotations.push(makeAnnotation({ id: `a${i}` }));
        values[`a${i}`] = { prop1: { mean: i } };
      }
      mockAnnotations.annotations = annotations;
      mockProperties.propertyValues = values;
      const { result } = await executeAgentTool(
        "get_sample_values",
        { propertyPaths: [["prop1", "mean"]], n: 1000 },
        context,
      );
      expect(result.rows).toHaveLength(MAX_SAMPLE_ROWS);
      expect(result.totalMatching).toBe(300);
    });

    it("rejects an empty propertyPaths array", async () => {
      seedValues({ a1: 1 });
      await expect(
        executeAgentTool("get_sample_values", { propertyPaths: [] }, context),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    });
  });

  describe("create_scatter_plot", () => {
    it("plots only annotations with a numeric value on both axes", async () => {
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1" }),
        makeAnnotation({ id: "a2" }),
        makeAnnotation({ id: "a3" }),
      ];
      mockProperties.propertyValues = {
        a1: { px: { v: 1 }, py: { v: 2 } },
        a2: { px: { v: 3 } }, // no y -> dropped
        a3: { py: { v: 4 } }, // no x -> dropped
      };
      const { result, plots } = await executeAgentTool(
        "create_scatter_plot",
        {
          xPropertyPath: ["px", "v"],
          yPropertyPath: ["py", "v"],
          title: "x vs y",
        },
        context,
      );
      expect(result.pointCount).toBe(1);
      expect(result.downsampled).toBe(false);
      expect(plots).toHaveLength(1);
      // The plot is registered and retrievable, with full-precision points.
      const plot = getPlot(result.plotId);
      expect(plot).toBeDefined();
      const trace = (plot!.data as any[])[0];
      expect(trace.type).toBe("scattergl");
      expect(trace.x).toEqual([1]);
      expect(trace.y).toEqual([2]);
    });

    it("colors by first tag with one trace per tag plus untagged", async () => {
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1", tags: ["nucleus"] }),
        makeAnnotation({ id: "a2", tags: [] }),
        makeAnnotation({ id: "a3", tags: ["nucleus"] }),
      ];
      mockProperties.propertyValues = {
        a1: { px: { v: 1 }, py: { v: 1 } },
        a2: { px: { v: 2 }, py: { v: 2 } },
        a3: { px: { v: 3 }, py: { v: 3 } },
      };
      const { result } = await executeAgentTool(
        "create_scatter_plot",
        {
          xPropertyPath: ["px", "v"],
          yPropertyPath: ["py", "v"],
          title: "colored",
          colorByTag: true,
        },
        context,
      );
      const plot = getPlot(result.plotId)!;
      const names = (plot.data as any[]).map((trace) => trace.name);
      expect(names).toContain("nucleus");
      expect(names).toContain("untagged");
      expect(plot.data).toHaveLength(2);
    });

    it("errors with both axis counts when nothing overlaps", async () => {
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1" }),
        makeAnnotation({ id: "a2" }),
      ];
      mockProperties.propertyValues = {
        a1: { px: { v: 1 } },
        a2: { py: { v: 2 } },
      };
      await expect(
        executeAgentTool(
          "create_scatter_plot",
          {
            xPropertyPath: ["px", "v"],
            yPropertyPath: ["py", "v"],
            title: "empty",
          },
          context,
        ),
      ).rejects.toThrow(/px\.v.*py\.v/s);
    });

    it("requires a non-empty title", async () => {
      seedValues({ a1: 1 });
      await expect(
        executeAgentTool(
          "create_scatter_plot",
          {
            xPropertyPath: ["prop1", "mean"],
            yPropertyPath: ["prop1", "mean"],
            title: "",
          },
          context,
        ),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    });

    it("downsamples beyond MAX_PLOT_POINTS and flags the title", async () => {
      const annotations: any[] = [];
      const propertyValues: { [id: string]: any } = {};
      const total = MAX_PLOT_POINTS + 10000;
      for (let i = 0; i < total; i++) {
        const id = `a${i}`;
        annotations.push(makeAnnotation({ id }));
        propertyValues[id] = { px: { v: i }, py: { v: i } };
      }
      mockAnnotations.annotations = annotations;
      mockProperties.propertyValues = propertyValues;
      const { result } = await executeAgentTool(
        "create_scatter_plot",
        {
          xPropertyPath: ["px", "v"],
          yPropertyPath: ["py", "v"],
          title: "big",
        },
        context,
      );
      expect(result.downsampled).toBe(true);
      expect(result.pointCount).toBeLessThanOrEqual(MAX_PLOT_POINTS);
      expect(result.title.endsWith("(downsampled)")).toBe(true);
    });
  });

  describe("create_histogram_plot", () => {
    it("builds a bar trace with matching x/width/y lengths", async () => {
      seedValues({
        a0: 0,
        a1: 1,
        a2: 2,
        a3: 3,
        a4: 4,
        a5: 5,
        a6: 6,
        a7: 7,
        a8: 8,
        a9: 9,
      });
      const { result, plots } = await executeAgentTool(
        "create_histogram_plot",
        { propertyPath: ["prop1", "mean"], title: "dist", buckets: 5 },
        context,
      );
      expect(result.bucketCount).toBe(5);
      expect(plots).toHaveLength(1);
      const trace = (getPlot(result.plotId)!.data as any[])[0];
      expect(trace.type).toBe("bar");
      expect(trace.x).toHaveLength(5);
      expect(trace.width).toHaveLength(5);
      expect(trace.y).toHaveLength(5);
    });

    it("omits bar width for constant data so the single bar is visible", async () => {
      // All values equal -> one zero-width bucket; an explicit width of 0 would
      // render an invisible bar, so width must be omitted (Plotly auto-sizes).
      seedValues({ a1: 5, a2: 5, a3: 5 });
      const { result } = await executeAgentTool(
        "create_histogram_plot",
        { propertyPath: ["prop1", "mean"], title: "const" },
        context,
      );
      const trace = (getPlot(result.plotId)!.data as any[])[0];
      expect(trace.y).toEqual([3]);
      expect(trace.width).toBeUndefined();
    });
  });

  describe("create_box_plot", () => {
    it("names one trace per property path", async () => {
      seedValues({ a1: 1, a2: 2, a3: 3 });
      const { result } = await executeAgentTool(
        "create_box_plot",
        { propertyPaths: [["prop1", "mean"]], title: "spread" },
        context,
      );
      expect(result.traceCount).toBe(1);
      const trace = (getPlot(result.plotId)!.data as any[])[0];
      expect(trace.type).toBe("box");
      // getFullNameFromPath returns null -> dotted-path fallback.
      expect(trace.name).toBe("prop1.mean");
      expect(trace.y).toEqual([1, 2, 3]);
    });

    it("rejects groupByTag with more than one path", async () => {
      seedValues({ a1: 1 });
      await expect(
        executeAgentTool(
          "create_box_plot",
          {
            propertyPaths: [
              ["prop1", "mean"],
              ["prop2", "mean"],
            ],
            title: "bad",
            groupByTag: true,
          },
          context,
        ),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    });

    it("uses exact precomputed stats above the point cap, not a downsample", async () => {
      // 0..MAX_BOX_POINTS inclusive => MAX_BOX_POINTS+1 values, over the cap.
      const values: { [id: string]: number } = {};
      for (let i = 0; i <= MAX_BOX_POINTS; i++) {
        values[`a${i}`] = i;
      }
      seedValues(values);
      const { result } = await executeAgentTool(
        "create_box_plot",
        { propertyPaths: [["prop1", "mean"]], title: "big" },
        context,
      );
      const trace = (getPlot(result.plotId)!.data as any[])[0];
      // No raw y array (that path would have been downsampled); exact quartiles
      // computed from the full data instead.
      expect(trace.y).toBeUndefined();
      expect(trace.q1).toEqual([5000]);
      expect(trace.median).toEqual([10000]);
      expect(trace.q3).toEqual([15000]);
      // Uniform data has no outliers, so whiskers reach the extremes.
      expect(trace.lowerfence).toEqual([0]);
      expect(trace.upperfence).toEqual([MAX_BOX_POINTS]);
    });

    it("clamps precomputed whiskers to the Tukey fence above the cap", async () => {
      // Over-cap: a tight cluster plus one extreme value. The whisker must end
      // at the cluster (the outlier stays outside), not at the extreme.
      const values: { [id: string]: number } = {};
      for (let i = 0; i < MAX_BOX_POINTS; i++) {
        values[`a${i}`] = 10;
      }
      values.outlier = 1_000_000;
      seedValues(values);
      const { result } = await executeAgentTool(
        "create_box_plot",
        { propertyPaths: [["prop1", "mean"]], title: "outlier" },
        context,
      );
      const trace = (getPlot(result.plotId)!.data as any[])[0];
      expect(trace.y).toBeUndefined();
      expect(trace.upperfence).toEqual([10]);
      expect(trace.lowerfence).toEqual([10]);
    });

    it("groups one box per first tag when groupByTag is set", async () => {
      mockAnnotations.annotations = [
        makeAnnotation({ id: "a1", tags: ["nucleus"] }),
        makeAnnotation({ id: "a2", tags: ["spot"] }),
        makeAnnotation({ id: "a3", tags: ["nucleus"] }),
      ];
      mockProperties.propertyValues = {
        a1: { prop1: { mean: 1 } },
        a2: { prop1: { mean: 2 } },
        a3: { prop1: { mean: 3 } },
      };
      const { result } = await executeAgentTool(
        "create_box_plot",
        {
          propertyPaths: [["prop1", "mean"]],
          title: "by tag",
          groupByTag: true,
        },
        context,
      );
      const names = (getPlot(result.plotId)!.data as any[]).map((t) => t.name);
      expect(names).toContain("nucleus");
      expect(names).toContain("spot");
    });
  });
});

describe("snapshotViewState / restoreViewState", () => {
  it("snapshots configuration layers, not the view-merged contrast", () => {
    const configContrast = {
      mode: "percentile",
      blackPoint: 0,
      whitePoint: 100,
    };
    const viewContrast = { mode: "percentile", blackPoint: 10, whitePoint: 90 };
    mockMain.configuration.layers = [
      {
        id: "l1",
        name: "DAPI",
        color: "#0000ff",
        visible: true,
        contrast: configContrast,
      },
    ];
    // The merged view would show the override; the snapshot must not.
    mockMain.layers = [
      { ...mockMain.configuration.layers[0], contrast: viewContrast },
    ];
    mockMain.datasetView = { layerContrasts: { l1: viewContrast } };

    const snapshot = snapshotViewState();
    expect(snapshot.layers[0].contrast).toEqual(configContrast);
    expect(snapshot.viewContrasts).toEqual({ l1: viewContrast });
  });

  it("restores view overrides through the view channel, in one call", async () => {
    const snapshot = snapshotViewState();
    snapshot.viewContrasts = {
      l1: { mode: "percentile", blackPoint: 1, whitePoint: 99 } as any,
    };
    await restoreViewState(snapshot);
    expect(mockMain.setViewContrastOverrides).toHaveBeenCalledTimes(1);
    expect(mockMain.setViewContrastOverrides).toHaveBeenCalledWith(
      snapshot.viewContrasts,
    );
  });

  it("only syncs the configuration when a config layer actually changed", async () => {
    mockMain.configuration.layers = [
      {
        id: "l1",
        name: "DAPI",
        color: "#0000ff",
        visible: true,
        contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
      },
    ];
    mockMain.getConfigurationLayerFromId = vi.fn(
      () => mockMain.configuration.layers[0],
    );
    const snapshot = snapshotViewState();

    // Unchanged: no writes at all
    await restoreViewState(snapshot);
    expect(mockMain.changeLayer).not.toHaveBeenCalled();
    expect(mockMain.syncConfiguration).not.toHaveBeenCalled();

    // Now the live config differs from the snapshot: one batched sync
    mockMain.configuration.layers[0].color = "#00ff00";
    await restoreViewState(snapshot);
    expect(mockMain.changeLayer).toHaveBeenCalledWith(
      expect.objectContaining({ layerId: "l1", sync: false }),
    );
    expect(mockMain.syncConfiguration).toHaveBeenCalledTimes(1);
    // The revert must opt into error propagation, otherwise a rejected write
    // is swallowed and revertViewChanges still reports "Reverted the view
    // changes" for a change that only applied locally (issue #1239).
    expect(mockMain.syncConfiguration).toHaveBeenCalledWith({
      key: "layers",
      throwOnError: true,
    });
  });

  it("rejects when the revert's configuration sync fails", async () => {
    mockMain.configuration.layers = [
      {
        id: "l1",
        name: "DAPI",
        color: "#0000ff",
        visible: true,
        contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
      },
    ];
    mockMain.getConfigurationLayerFromId = vi.fn(
      () => mockMain.configuration.layers[0],
    );
    const snapshot = snapshotViewState();
    mockMain.configuration.layers[0].color = "#00ff00";
    mockMain.syncConfiguration = vi.fn(async () => {
      throw new Error("Read-only collection");
    });

    await expect(restoreViewState(snapshot)).rejects.toBeInstanceOf(
      ToolExecutionError,
    );
  });

  it("rejects when the revert's view-contrast persist fails", async () => {
    const snapshot = snapshotViewState();
    mockMain.setViewContrastOverrides = vi.fn(async () => {
      throw new Error("Dataset view is read-only");
    });

    await expect(restoreViewState(snapshot)).rejects.toBeInstanceOf(
      ToolExecutionError,
    );
  });

  it("reverts property filters added or changed during the turn", async () => {
    const savedFilter = {
      id: "p1/area",
      enabled: true,
      exclusive: false,
      propertyPath: ["p1", "area"],
      range: { min: 10, max: 20 },
    };
    mockFilters.propertyFilters = [savedFilter];
    const snapshot = snapshotViewState();

    // During the turn the model added a second property filter.
    mockFilters.propertyFilters = [
      savedFilter,
      {
        id: "p2/mean",
        enabled: true,
        exclusive: false,
        propertyPath: ["p2", "mean"],
        range: { min: 0, max: 5 },
      },
    ];

    await restoreViewState(snapshot);

    // The filter added during the turn is disabled, and the snapshot's filter
    // is re-applied.
    expect(mockFilters.updatePropertyFilter).toHaveBeenCalledWith(
      expect.objectContaining({ propertyPath: ["p2", "mean"], enabled: false }),
    );
    expect(mockFilters.updatePropertyFilter).toHaveBeenCalledWith(
      expect.objectContaining({ propertyPath: ["p1", "area"], enabled: true }),
    );
  });
});

describe("view identity binding (finding #1)", () => {
  beforeEach(() => {
    mockMain.dataset = {
      id: "ds1",
      name: "Dataset",
      xy: [0],
      z: [0],
      time: [0],
      channels: [0],
      channelNames: new Map([[0, "DAPI"]]),
      width: 10,
      height: 10,
    };
    mockMain.configuration = { id: "conf1", name: "Collection", layers: [] };
    mockMain.datasetView = { id: "view1", layerContrasts: {} };
  });

  it("snapshotViewState captures dataset/config/view identity", () => {
    const snapshot = snapshotViewState();
    expect(snapshot.datasetId).toBe("ds1");
    expect(snapshot.configurationId).toBe("conf1");
    expect(snapshot.datasetViewId).toBe("view1");
  });

  it("viewIdentityChangedSince detects a dataset switch", () => {
    const snapshot = snapshotViewState();
    expect(viewIdentityChangedSince(snapshot)).toBe(false);
    mockMain.dataset = { ...mockMain.dataset, id: "ds2" };
    expect(viewIdentityChangedSince(snapshot)).toBe(true);
  });

  it("restoreViewState refuses to revert after the dataset changed", async () => {
    const snapshot = snapshotViewState();
    // Simulate the user navigating to a different dataset mid-response.
    mockMain.dataset = { ...mockMain.dataset, id: "ds2" };
    await expect(restoreViewState(snapshot)).rejects.toBeInstanceOf(
      ToolExecutionError,
    );
    // Must not write the old dataset's contrast into the new dataset's view.
    expect(mockMain.setViewContrastOverrides).not.toHaveBeenCalled();
  });

  it("restoreViewState proceeds when identity is unchanged", async () => {
    const snapshot = snapshotViewState();
    await restoreViewState(snapshot);
    expect(mockMain.setViewContrastOverrides).toHaveBeenCalled();
  });
});

// Analysis-panel gating tools. A gate narrows the same `filteredAnnotations`
// the other filters do, so these must resolve before reporting counts —
// gate ids are derived, not stored.
// What the real addAnalysisPlot does: APPEND, and no-op at the cap rather
// than throw. A bare vi.fn() left analysisPlots empty, so no test could
// observe whether the executor's plot actually landed — which is precisely
// the state the cap race produces, and precisely what the executor now
// verifies. Exported as a helper so a test layering extra side effects on
// top does not silently drop the append.
function appendAnalysisPlot(id: string) {
  if (!mockFilters.canAddAnalysisPlot) {
    return;
  }
  mockFilters.analysisPlots = [
    ...mockFilters.analysisPlots,
    { id, xAxis: null, yAxis: null, gate: null, gateEnabled: true },
  ];
}

describe("analysis panel tools", () => {
  beforeEach(() => {
    mockFilters.analysisPlots = [];
    mockFilters.analysisGateIds = {};
    mockFilters.canAddAnalysisPlot = true;
    // mockReset, not mockClear: one test installs an implementation that
    // reads addAnalysisPlot.mock.calls, which throws once those are cleared.
    // Reset alongside the mock it gates: a test that fills the panel mid-await
    // would otherwise leak both the cap and its histogram stub into every
    // later describe.
    mockFilters.canAddAnalysisPlot = true;
    mockFilters.analysisPlots = [];
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(
      async () => [] as any[],
    );
    mockFilters.addAnalysisPlot.mockReset();
    mockFilters.addAnalysisPlot.mockImplementation(appendAnalysisPlot);
    mockFilters.removeAnalysisPlot.mockReset();
    mockFilters.setAnalysisPlotAxes.mockReset();
    mockFilters.setAnalysisPlotGate.mockReset();
    mockFilters.refreshAnalysis.mockReset();
  });

  it("creates a plot with property axes and no gate", async () => {
    const out = await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
      },
      context,
    );
    expect(mockFilters.addAnalysisPlot).toHaveBeenCalledTimes(1);
    expect(mockFilters.setAnalysisPlotGate).not.toHaveBeenCalled();
    // Still refreshes: the panel needs values for the new axes.
    expect(mockFilters.refreshAnalysis).toHaveBeenCalled();
    expect(out.result.gate).toBeNull();
    expect(out.result.note).toMatch(/draw/i);
  });

  it("turns ranges into a rectangular gate", async () => {
    await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
        xRange: { min: 100, max: 500 },
        yRange: { max: 40 },
      },
      // No ids will land from the mock; skip the resolution wait.
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    const gate = mockFilters.setAnalysisPlotGate.mock.calls[0][0].gate;
    expect(gate.categoryKeyVersion).toBe(1);
    expect(gate.xCategories).toBeNull();
    const xs = gate.vertices.map((v: any) => v.x);
    const ys = gate.vertices.map((v: any) => v.y);
    expect(Math.min(...xs)).toBe(100);
    expect(Math.max(...xs)).toBe(500);
    // Omitted min is one-sided, not zero.
    expect(Math.min(...ys)).toBeLessThan(-1e6);
    expect(Math.max(...ys)).toBe(40);
  });

  it("reports the resolved gate count, not the request", async () => {
    mockFilters.addAnalysisPlot.mockImplementation((id: string) => {
      appendAnalysisPlot(id);
      // The store resolves asynchronously; emulate ids appearing.
      mockFilters.analysisGateIds = {};
    });
    mockFilters.refreshAnalysis.mockImplementation(() => {
      const id = mockFilters.addAnalysisPlot.mock.calls[0][0];
      mockFilters.analysisGateIds = { [id]: ["a", "b", "c"] };
    });
    const out = await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
        xRange: { min: 1 },
      },
      context,
    );
    expect(out.result.gatedCount).toBe(3);
  });

  it("refuses to gate by range when an axis is categorical", async () => {
    await expect(
      executeAgentTool(
        "create_analysis_plot",
        {
          xAxis: { categorical: "tags" },
          yAxis: { propertyPath: ["p1", "Area"] },
          yRange: { min: 1 },
        },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockFilters.addAnalysisPlot).not.toHaveBeenCalled();
  });

  it("allows a categorical plot without ranges", async () => {
    await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { categorical: "tags" },
        yAxis: { propertyPath: ["p1", "Area"] },
      },
      context,
    );
    const axes = mockFilters.setAnalysisPlotAxes.mock.calls[0][0];
    expect(axes.xAxis).toEqual({ type: "categorical", key: "tags" });
  });

  it("rejects an unknown categorical key and a bad property path", async () => {
    for (const xAxis of [
      { categorical: "nope" },
      { propertyPath: [] },
      { propertyPath: [123 as any] },
    ]) {
      await expect(
        executeAgentTool(
          "create_analysis_plot",
          { xAxis, yAxis: { propertyPath: ["p1", "Area"] } },
          context,
        ),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    }
  });

  it("rejects an inverted range rather than silently selecting nothing", async () => {
    await expect(
      executeAgentTool(
        "create_analysis_plot",
        {
          xAxis: { propertyPath: ["p1", "Area"] },
          yAxis: { propertyPath: ["p1", "Perimeter"] },
          xRange: { min: 500, max: 100 },
        },
        context,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
  });

  it("never reports a plot that was removed while its gate resolved", async () => {
    // The twin of the cap race, reached from the other end. Insertion is
    // confirmed before configuring the plot, but refreshAnalysis and the
    // resolution wait take seconds on a large dataset, and the user can
    // delete the plot in that window — after which this returned the removed
    // plotId with a "still resolving" note.
    mockFilters.refreshAnalysis.mockImplementation(() => {
      mockFilters.analysisPlots = []; // the user deletes it mid-resolution
    });
    const out = await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
        xRange: { min: 1 },
      },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    expect(out.result.plotId).toBeNull();
    expect(out.result.removed).toBe(true);
    expect(out.result.note).toMatch(/removed while its gate was resolving/i);
  });

  it("never reports a plot the store refused to create", async () => {
    // Sizing an open bound awaits the backend, so the cap check at the top of
    // the executor is stale by the time the plot is added — the user can fill
    // the last slot during that wait. addAnalysisPlot no-ops at the cap
    // instead of throwing, so the executor went on to apply axes and a gate
    // to an id that does not exist, waited for it to resolve, and returned a
    // plotId it had never created.
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(async () => {
      mockFilters.canAddAnalysisPlot = false; // the panel fills up mid-await
      return [{ count: 1, min: 0, max: 10 }];
    });
    await expect(
      executeAgentTool(
        "create_analysis_plot",
        {
          xAxis: { propertyPath: ["p1", "Area"] },
          yAxis: { propertyPath: ["p1", "Perimeter"] },
          xRange: { min: 1 },
        },
        context,
      ),
    ).rejects.toThrow(/filled up/);
    // ...and the failed call must not consume the per-turn budget or leave a
    // half-configured plot behind.
    expect(mockFilters.setAnalysisPlotAxes).not.toHaveBeenCalled();
    expect(mockFilters.setAnalysisPlotGate).not.toHaveBeenCalled();
  });

  it("refuses past the plot cap with an actionable message", async () => {
    mockFilters.canAddAnalysisPlot = false;
    await expect(
      executeAgentTool(
        "create_analysis_plot",
        {
          xAxis: { propertyPath: ["p1", "Area"] },
          yAxis: { propertyPath: ["p1", "Perimeter"] },
        },
        context,
      ),
    ).rejects.toThrow(/clear_analysis_plots/);
  });

  it("clears every plot and re-resolves", async () => {
    mockFilters.analysisPlots = [{ id: "a" }, { id: "b" }];
    const out = await executeAgentTool("clear_analysis_plots", {}, context);
    expect(mockFilters.removeAnalysisPlot).toHaveBeenCalledTimes(2);
    expect(mockFilters.refreshAnalysis).toHaveBeenCalled();
    expect(out.result.removed).toBe(2);
  });

  it("reports the dataset's annotation count in stub-only mode", () => {
    // annotations[] is empty above the stub threshold; annotationCount
    // counts the stubs, which hold the whole population.
    mockAnnotations.annotations = [];
    mockAnnotations.annotationCount = 250000;
    expect((buildInterfaceState() as any).annotations.total).toBe(250000);
  });

  it("reports gates in the interface state so the model can explain counts", () => {
    mockFilters.analysisPlots = [
      {
        id: "plot-1",
        xAxis: { type: "property", path: ["p1", "Area"] },
        yAxis: { type: "categorical", key: "tags" },
        gate: { vertices: [] },
        gateEnabled: true,
      },
    ];
    mockFilters.analysisGateIds = { "plot-1": ["a", "b"] };
    const state = buildInterfaceState() as any;
    expect(state.analysisPlots).toHaveLength(1);
    expect(state.analysisPlots[0]).toMatchObject({
      plotId: "plot-1",
      hasGate: true,
      gateEnabled: true,
      gatedCount: 2,
    });
    expect(state.analysisPlots[0].yAxis).toEqual({
      type: "categorical",
      key: "tags",
    });
  });

  it("reports the color-by-property legend in the interface state", () => {
    // Absent (mock without the getter) reads as null.
    expect((buildInterfaceState() as any).colorByProperty).toBeNull();
    mockMain.colorByPropertyForCurrentDataset = {
      propertyName: "Area",
      propertyPath: ["p1", "Area"],
      type: "continuous",
      colormap: "viridis",
      stops: ["#000000", "#ffffff"],
      min: 10,
      max: 90,
      showLegend: true,
    };
    expect((buildInterfaceState() as any).colorByProperty).toEqual({
      propertyName: "Area",
      propertyPath: ["p1", "Area"],
      type: "continuous",
      colormap: "viridis",
      min: 10,
      max: 90,
      categoryCount: null,
    });
    mockMain.colorByPropertyForCurrentDataset = null;
  });
});

// Live-found: awaiting refreshAnalysis is not enough. It claims a sequence
// token first, so a concurrent refresh (the Viewer watches the same inputs)
// supersedes ours and the await resolves before any commit. Observed in the
// browser as a gate that resolved to 0 while the tool reported all 52,282
// objects still passing.
describe("create_analysis_plot waits for gate resolution", () => {
  beforeEach(() => {
    mockFilters.analysisPlots = [];
    mockFilters.analysisGateIds = {};
    mockFilters.canAddAnalysisPlot = true;
    // Reset alongside the mock it gates: a test that fills the panel mid-await
    // would otherwise leak both the cap and its histogram stub into every
    // later describe.
    mockFilters.canAddAnalysisPlot = true;
    mockFilters.analysisPlots = [];
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(
      async () => [] as any[],
    );
    mockFilters.addAnalysisPlot.mockReset();
    mockFilters.addAnalysisPlot.mockImplementation(appendAnalysisPlot);
    mockFilters.setAnalysisPlotAxes.mockReset();
    mockFilters.setAnalysisPlotGate.mockReset();
    mockFilters.refreshAnalysis.mockReset();
  });

  it("reports no counts when the gate never resolves", async () => {
    mockFilters.filteredAnnotations = new Array(52282).fill({});
    // refreshAnalysis resolves without committing — the superseded case.
    mockFilters.refreshAnalysis.mockResolvedValue(undefined);
    const out = await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
        xRange: { min: 50, max: 90 },
      },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    // The pre-gate count is the misleading answer; null is the honest one.
    expect(out.result.filteredCount).toBeNull();
    expect(out.result.note).toMatch(/still resolving/i);
    mockFilters.filteredAnnotations = [];
  });

  it("reports counts once the ids land", async () => {
    mockFilters.refreshAnalysis.mockImplementation(() => {
      const id = mockFilters.addAnalysisPlot.mock.calls[0][0];
      mockFilters.analysisGateIds = { [id]: [] };
      mockFilters.filteredAnnotations = [];
    });
    const out = await executeAgentTool(
      "create_analysis_plot",
      {
        xAxis: { propertyPath: ["p1", "Area"] },
        yAxis: { propertyPath: ["p1", "Perimeter"] },
        xRange: { min: 50, max: 90 },
      },
      context,
    );
    expect(out.result.gatedCount).toBe(0);
    expect(out.result.filteredCount).toBe(0);
    expect(out.result.note).toBeUndefined();
  });
});

// Codex round 6. These are all "the fix created the next bug" shapes, so each
// asserts the specific failure rather than the happy path.
describe("analysis tools: round 6 hardening", () => {
  beforeEach(() => {
    mockFilters.analysisPlots = [];
    mockFilters.analysisGateIds = {};
    mockFilters.canAddAnalysisPlot = true;
    // Reset alongside the mock it gates: a test that fills the panel mid-await
    // would otherwise leak both the cap and its histogram stub into every
    // later describe.
    mockFilters.canAddAnalysisPlot = true;
    mockFilters.analysisPlots = [];
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(
      async () => [] as any[],
    );
    mockFilters.addAnalysisPlot.mockReset();
    mockFilters.addAnalysisPlot.mockImplementation(appendAnalysisPlot);
    mockFilters.setAnalysisPlotAxes.mockReset();
    mockFilters.setAnalysisPlotGate.mockReset();
    mockFilters.refreshAnalysis.mockReset();
  });

  const axes = {
    xAxis: { propertyPath: ["p1", "Area"] },
    yAxis: { propertyPath: ["p1", "Perimeter"] },
  };

  it("leaves no orphan plot when the gate is invalid", async () => {
    // The inverted range satisfies the JSON schema, so it can only be caught
    // here — and throwing after addAnalysisPlot used to strand an ungated
    // plot, letting a few corrected retries exhaust the plot cap.
    await expect(
      executeAgentTool(
        "create_analysis_plot",
        { ...axes, xRange: { min: 500, max: 100 } },
        { ...context, waitForGateTimeoutMs: 0 } as any,
      ),
    ).rejects.toBeInstanceOf(ToolExecutionError);
    expect(mockFilters.addAnalysisPlot).not.toHaveBeenCalled();
    expect(mockFilters.setAnalysisPlotAxes).not.toHaveBeenCalled();
  });

  it("caps gate creations per turn, since each re-resolves everything", async () => {
    const call = () =>
      executeAgentTool("create_analysis_plot", axes, {
        ...context,
        waitForGateTimeoutMs: 0,
      } as any);
    for (let i = 0; i < 4; i++) {
      await call();
    }
    await expect(call()).rejects.toThrow(/limit/i);
    // ...and a new turn starts fresh.
    clearAgentTurnLimits();
    await expect(call()).resolves.toBeTruthy();
  });

  it("stops waiting for gate resolution when the turn is aborted", async () => {
    const controller = new AbortController();
    mockFilters.refreshAnalysis.mockImplementation(() => {
      controller.abort(); // user pressed Stop while the refresh was superseded
    });
    const started = Date.now();
    const out = await executeAgentTool(
      "create_analysis_plot",
      { ...axes, xRange: { min: 1 } },
      { ...context, abortSignal: controller.signal } as any,
    );
    // Unwinds immediately rather than sitting out the 15s deadline.
    expect(Date.now() - started).toBeLessThan(3000);
    expect(out.result.filteredCount).toBeNull();
  });

  const gateVertexRange = (axis: "x" | "y") => {
    const gate = mockFilters.setAnalysisPlotGate.mock.calls[0][0].gate;
    const values = gate.vertices.map((v: any) => v[axis]);
    return { min: Math.min(...values), max: Math.max(...values) };
  };

  it("derives an open bound from the server's extent, not a fixed sentinel", async () => {
    // A property whose values exceed the old 1e12 constant: everything above
    // it was silently excluded from an otherwise unbounded gate.
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(async () => [
      { count: 2, min: 1, max: 5e12 },
    ]);
    await executeAgentTool(
      "create_analysis_plot",
      { ...axes, xRange: { min: 100 } },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    expect(gateVertexRange("x").max).toBeGreaterThan(5e12);
  });

  it("does not read the extent from the annotation store", async () => {
    // The regime this whole feature exists for: above the plotting cap the
    // annotations are stubs, so annotationStore.annotations is EMPTY and
    // propertyStore.propertyValues holds nothing to walk. Deriving the extent
    // from those collapsed every open bound to the floor — a smaller silent
    // sentinel than the constant it replaced — and quietly dropped every
    // object past it from a gate the user was told was unbounded.
    mockAnnotations.annotations = [];
    mockProperties.propertyValues = {};
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(async () => [
      { count: 700000, min: 0, max: 4e9 },
    ]);
    await executeAgentTool(
      "create_analysis_plot",
      { ...axes, xRange: { min: 100 } },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    expect(gateVertexRange("x").max).toBeGreaterThan(4e9);
  });

  it("reaches past an explicit bound larger than the measured extent", async () => {
    // The open side must clear the requested bound too, or the rectangle is
    // inverted and a legitimate one-sided request is rejected as bad input.
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(async () => [
      { count: 10, min: 0, max: 5 },
    ]);
    await executeAgentTool(
      "create_analysis_plot",
      { ...axes, xRange: { min: 9e9 } },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    expect(gateVertexRange("x").max).toBeGreaterThan(9e9);
  });

  it("still reaches far out when the extent cannot be measured", async () => {
    mockProperties.propertiesAPI.getPropertyHistogram = vi.fn(async () => {
      throw new Error("network");
    });
    await executeAgentTool(
      "create_analysis_plot",
      { ...axes, xRange: { min: 100 } },
      { ...context, waitForGateTimeoutMs: 0 } as any,
    );
    expect(gateVertexRange("x").max).toBeGreaterThan(1e24);
  });

  it("captures and restores analysis plots in the revert snapshot", async () => {
    const plot = {
      id: "p1",
      xAxis: null,
      yAxis: null,
      gate: null,
      gateEnabled: true,
    };
    mockFilters.analysisPlots = [plot];
    const snap = snapshotViewState();
    expect(snap.analysisPlots).toEqual([plot]);

    // A tool then adds a gate; reverting must put the saved plots back.
    mockFilters.analysisPlots = [plot, { ...plot, id: "p2" }];
    mockFilters.restoreAnalysisPlots = vi.fn();
    mockFilters.hydrateAnalysisPlots = vi.fn();
    await restoreViewState(snap);
    // restoreAnalysisPlots, NOT hydrateAnalysisPlots. Hydration deliberately
    // does not schedule a configuration save, so reverting through it undid
    // the agent's gates in memory while the shared configuration kept them:
    // the next reload brought them back and any unrelated debounced save
    // wrote the reverted state instead. Whichever happened first won.
    expect(mockFilters.restoreAnalysisPlots).toHaveBeenCalledWith([plot]);
    expect(mockFilters.hydrateAnalysisPlots).not.toHaveBeenCalled();
    expect(mockFilters.refreshAnalysis).toHaveBeenCalled();
  });

  it("does not re-resolve gates on a revert that did not touch them", async () => {
    mockFilters.analysisPlots = [];
    const snap = snapshotViewState();
    mockFilters.restoreAnalysisPlots = vi.fn();
    mockFilters.refreshAnalysis.mockClear();
    await restoreViewState(snap);
    expect(mockFilters.restoreAnalysisPlots).not.toHaveBeenCalled();
    expect(mockFilters.refreshAnalysis).not.toHaveBeenCalled();
  });
});

// Above stubThreshold (100K by default) the store runs in stub-only mode:
// `annotations` is EMPTY, the population lives in `annotationStubs`, and
// propertyStore.propertyValues holds only the rendered annotations' values.
// Every tool that read `annotations` (or that store map) reported zero matches
// there while get_annotation_summary reported the whole dataset from the
// server (AI_PANEL_SPEC.md §4). Each test fails against reading `annotations`.
describe("stub-only mode", () => {
  function makeStub(overrides: any = {}) {
    return {
      id: "s1",
      centroid: { x: 0, y: 0 },
      location: { XY: 0, Z: 0, Time: 0 },
      shape: "polygon",
      channel: 0,
      tags: [],
      color: null,
      ...overrides,
    };
  }

  function seedStubs(stubs: any[]) {
    mockAnnotations.stubOnlyMode = true;
    mockAnnotations.annotations = [];
    mockAnnotations.annotationStubs = new Map(stubs.map((s) => [s.id, s]));
    mockAnnotations.annotationCount = stubs.length;
  }

  // The batch endpoint's answer: the stored values for the requested ids.
  function serveValues(values: { [id: string]: any }) {
    mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(
      async (_datasetId: string, ids: string[]) =>
        ids
          .filter((id) => values[id] !== undefined)
          .map((id) => ({ annotationId: id, values: values[id] })),
    );
  }

  beforeEach(() => {
    seedStubs([
      makeStub({ id: "s1", tags: ["nucleus"], centroid: { x: 10, y: 20 } }),
      makeStub({ id: "s2", tags: ["nucleus"], centroid: { x: 30, y: 40 } }),
      makeStub({
        id: "s3",
        tags: ["spot"],
        shape: "point",
        channel: 1,
        location: { XY: 0, Z: 1, Time: 0 },
        centroid: { x: 50, y: 60 },
      }),
    ]);
    mockMain.annotationsAPI.hydrateAnnotations = vi.fn(async (ids: string[]) =>
      ids.map((id) => makeAnnotation({ id, name: `name-${id}` })),
    );
    // What the store holds in stub-only mode: one rendered annotation's
    // values. Analysis must not mistake this viewport subset for the dataset.
    mockProperties.propertyValues = { s1: { prop1: { mean: 999 } } };
    mockProperties.properties = [{ id: "prop1", name: "Intensity" }];
    mockProperties.computedPropertyPaths = [["prop1", "mean"]];
    serveValues({
      s1: { prop1: { mean: 10 } },
      s2: { prop1: { mean: 20 } },
      s3: { prop1: { mean: 30 } },
    });
  });

  describe("queries", () => {
    it("list_annotations lists stubs, with names from one batch hydrate", async () => {
      const { result } = await executeAgentTool(
        "list_annotations",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.totalMatching).toBe(2);
      expect(result.annotations).toEqual([
        expect.objectContaining({
          id: "s1",
          name: "name-s1",
          tags: ["nucleus"],
          centroid: { x: 10, y: 20 },
        }),
        expect.objectContaining({
          id: "s2",
          name: "name-s2",
          centroid: { x: 30, y: 40 },
        }),
      ]);
      // Only the page's rows are hydrated, in one call.
      expect(mockMain.annotationsAPI.hydrateAnnotations).toHaveBeenCalledTimes(
        1,
      );
      expect(mockMain.annotationsAPI.hydrateAnnotations).toHaveBeenCalledWith([
        "s1",
        "s2",
      ]);
    });

    it("list_annotations hydrates only the requested page", async () => {
      const { result } = await executeAgentTool(
        "list_annotations",
        { limit: 1, offset: 1 },
        context,
      );
      expect(result.totalMatching).toBe(3);
      expect(result.annotations.map((a: any) => a.id)).toEqual(["s2"]);
      expect(mockMain.annotationsAPI.hydrateAnnotations).toHaveBeenCalledWith([
        "s2",
      ]);
    });

    it("list_annotations aborts if the dataset changes during the name fetch", async () => {
      await expect(
        executeAgentTool(
          "list_annotations",
          {},
          { ...context, hasViewIdentityChanged: () => true },
        ),
      ).rejects.toThrow(/dataset changed/);
    });

    it("list_annotations reports a failed name fetch as an error", async () => {
      mockMain.annotationsAPI.hydrateAnnotations = vi.fn(async () => {
        throw new Error("network down");
      });
      await expect(
        executeAgentTool("list_annotations", {}, context),
      ).rejects.toThrow(/Could not load annotation names: network down/);
    });

    it("filters stubs by shape, channel and current frame", async () => {
      const byShape = await executeAgentTool(
        "list_annotations",
        { query: { shape: "point" } },
        context,
      );
      expect(byShape.result.annotations.map((a: any) => a.id)).toEqual(["s3"]);
      const byChannel = await executeAgentTool(
        "list_annotations",
        { query: { channel: 0 } },
        context,
      );
      expect(byChannel.result.totalMatching).toBe(2);
      // main.z is 0; s3 sits at Z=1.
      const currentFrame = await executeAgentTool(
        "list_annotations",
        { query: { currentFrameOnly: true } },
        context,
      );
      expect(currentFrame.result.annotations.map((a: any) => a.id)).toEqual([
        "s1",
        "s2",
      ]);
    });

    it("select_annotations selects matching stubs", async () => {
      await executeAgentTool(
        "select_annotations",
        { query: { tags: ["spot"] }, mode: "replace" },
        context,
      );
      expect(mockAnnotations.setSelected).toHaveBeenCalledWith(["s3"]);
    });

    it("color_annotations and tag_annotations resolve a query over stubs into one batch call", async () => {
      const color = await executeAgentTool(
        "color_annotations",
        { target: { tags: ["nucleus"] }, color: "#ff0000" },
        context,
      );
      expect(color.result.affectedCount).toBe(2);
      expect(mockAnnotations.colorAnnotationIds).toHaveBeenCalledTimes(1);
      expect(mockAnnotations.colorAnnotationIds).toHaveBeenCalledWith(
        expect.objectContaining({ annotationIds: ["s1", "s2"] }),
      );
      const tag = await executeAgentTool(
        "tag_annotations",
        { target: { tags: ["nucleus"] }, tags: ["cell"], mode: "add" },
        context,
      );
      expect(tag.result.affectedCount).toBe(2);
      expect(mockAnnotations.addTagsByAnnotationIds).toHaveBeenCalledWith({
        annotationIds: ["s1", "s2"],
        tags: ["cell"],
      });
    });
  });

  describe("analysis", () => {
    it("get_property_values computes stats over the whole stub population", async () => {
      const { result } = await executeAgentTool(
        "get_property_values",
        {},
        context,
      );
      // [10, 20, 30] from the batch fetch, not the store's viewport subset.
      expect(result.stats).toEqual([
        expect.objectContaining({ count: 3, mean: 20, min: 10, max: 30 }),
      ]);
      // One call, projected to the paths being summarized, for every live id.
      const fetchValues = mockProperties.propertiesAPI.getPropertyValuesForIds;
      expect(fetchValues).toHaveBeenCalledTimes(1);
      expect(fetchValues).toHaveBeenCalledWith(
        "ds1",
        ["s1", "s2", "s3"],
        [["prop1"]],
      );
    });

    it("sends only the query's matches, and drops values for ids that are not live", async () => {
      // A value document left behind by a deleted annotation (issue #1243).
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(async () => [
        { annotationId: "s1", values: { prop1: { mean: 10 } } },
        { annotationId: "s2", values: { prop1: { mean: 20 } } },
        { annotationId: "ghost", values: { prop1: { mean: 1e6 } } },
      ]);
      const { result } = await executeAgentTool(
        "get_property_values",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledWith("ds1", ["s1", "s2"], [["prop1"]]);
      expect(result.stats[0]).toMatchObject({ count: 2, max: 20 });
    });

    it("merges several value documents for one annotation", async () => {
      mockProperties.computedPropertyPaths = [
        ["prop1", "mean"],
        ["prop2", "area"],
      ];
      mockProperties.properties = [
        { id: "prop1", name: "Intensity" },
        { id: "prop2", name: "Area" },
      ];
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(async () => [
        { annotationId: "s1", values: { prop1: { mean: 10 } } },
        { annotationId: "s1", values: { prop2: { area: 5 } } },
      ]);
      const { result } = await executeAgentTool(
        "get_property_values",
        {},
        context,
      );
      expect(result.stats.map((s: any) => [s.propertyId, s.count])).toEqual([
        ["prop1", 1],
        ["prop2", 1],
      ]);
    });

    it("never fetches unprojected values when there is nothing to summarize", async () => {
      // An empty path list means "no projection" (every value) to the
      // endpoint, so it must not be sent at all.
      const { result } = await executeAgentTool(
        "get_property_values",
        { propertyId: "no-such-property" },
        context,
      );
      expect(result.stats).toEqual([]);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).not.toHaveBeenCalled();
    });

    it("aborts if the dataset changes during the value fetch", async () => {
      let switched = false;
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(async () => {
        switched = true;
        return [];
      });
      await expect(
        executeAgentTool(
          "get_property_histogram",
          { propertyPath: ["prop1", "mean"] },
          { ...context, hasViewIdentityChanged: () => switched },
        ),
      ).rejects.toThrow(/dataset changed/);
    });

    it("reports a failed value fetch as an error, not as zero values", async () => {
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(async () => {
        throw new Error("timeout");
      });
      await expect(
        executeAgentTool("get_property_values", {}, context),
      ).rejects.toThrow(/Could not load property values: timeout/);
    });

    it("get_property_histogram and create_histogram_plot count every stub", async () => {
      const histogram = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"], buckets: 3 },
        context,
      );
      expect(histogram.result.totalCount).toBe(3);
      const plot = await executeAgentTool(
        "create_histogram_plot",
        { propertyPath: ["prop1", "mean"], title: "Intensity", buckets: 3 },
        context,
      );
      const trace = getPlot(plot.result.plotId)!.data[0] as any;
      expect(trace.y.reduce((sum: number, n: number) => sum + n, 0)).toBe(3);
    });

    it("get_sample_values reads values from the fetch and tags from the stubs", async () => {
      const { result } = await executeAgentTool(
        "get_sample_values",
        { propertyPaths: [["prop1", "mean"]], n: 10 },
        context,
      );
      expect(result.totalMatching).toBe(3);
      expect(result.rows).toEqual(
        expect.arrayContaining([
          { annotationId: "s1", tags: ["nucleus"], "prop1.mean": 10 },
          { annotationId: "s3", tags: ["spot"], "prop1.mean": 30 },
        ]),
      );
    });

    it("create_scatter_plot groups stubs by their first tag", async () => {
      serveValues({
        s1: { prop1: { mean: 10, max: 1 } },
        s2: { prop1: { mean: 20, max: 2 } },
        s3: { prop1: { mean: 30, max: 3 } },
      });
      const { result } = await executeAgentTool(
        "create_scatter_plot",
        {
          xPropertyPath: ["prop1", "mean"],
          yPropertyPath: ["prop1", "max"],
          title: "Mean vs max",
          colorByTag: true,
        },
        context,
      );
      expect(result.pointCount).toBe(3);
      const traces = getPlot(result.plotId)!.data as any[];
      expect(traces.map((t) => [t.name, t.x.length]).sort()).toEqual([
        ["nucleus", 2],
        ["spot", 1],
      ]);
    });

    it("create_box_plot groups stubs by their first tag", async () => {
      const { result } = await executeAgentTool(
        "create_box_plot",
        {
          propertyPaths: [["prop1", "mean"]],
          title: "Intensity by tag",
          groupByTag: true,
        },
        context,
      );
      const traces = getPlot(result.plotId)!.data as any[];
      expect(traces.map((t) => [t.name, t.y]).sort()).toEqual([
        ["nucleus", [10, 20]],
        ["spot", [30]],
      ]);
    });
  });

  describe("property paths beyond the sampled documents", () => {
    // In stub-only mode computedPropertyPaths is a 512-document sample. A
    // property computed on a subset of annotations can be absent from it.
    beforeEach(() => {
      mockProperties.computedPropertyPaths = [];
      mockProperties.properties = [
        { id: "prop1", name: "Intensity" },
        { id: "prop2", name: "Spot count" },
      ];
      serveValues({
        s1: { prop1: { mean: 10 } },
        s2: { prop1: { mean: 20 } },
        s3: { prop2: { count: 4 } },
      });
    });

    it("get_property_values finds a property the path sample missed", async () => {
      const { result } = await executeAgentTool(
        "get_property_values",
        { propertyId: "prop2" },
        context,
      );
      expect(result.stats).toEqual([
        expect.objectContaining({
          propertyId: "prop2",
          propertyPath: ["prop2", "count"],
          count: 1,
          mean: 4,
        }),
      ]);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledWith("ds1", ["s1", "s2", "s3"], [["prop2"]]);
    });

    it("get_property_values summarizes every property's paths", async () => {
      const { result } = await executeAgentTool(
        "get_property_values",
        {},
        context,
      );
      expect(result.stats.map((s: any) => s.propertyPath).sort()).toEqual([
        ["prop1", "mean"],
        ["prop2", "count"],
      ]);
    });

    it("get_property_values includes virtual paths", async () => {
      mockProperties.allVirtualPropertyPaths = [["spatial", "GENE1"]];
      serveValues({ s1: { spatial: { GENE1: 3 } } });
      const { result } = await executeAgentTool(
        "get_property_values",
        {},
        context,
      );
      expect(result.stats.map((s: any) => s.propertyPath)).toEqual([
        ["spatial", "GENE1"],
      ]);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledWith(
        "ds1",
        ["s1", "s2", "s3"],
        [["prop1"], ["prop2"], ["spatial", "GENE1"]],
      );
    });

    it("list_properties does not report a sampled-out property as uncomputed", async () => {
      mockProperties.computedPropertyPaths = [["prop1", "mean"]];
      const { result } = await executeAgentTool("list_properties", {}, context);
      expect(result.properties.map((p: any) => [p.id, p.computed])).toEqual([
        ["prop1", true],
        ["prop2", null],
      ]);
    });
  });

  describe("list_annotations revalidation", () => {
    it("re-reads the page when annotations change during the name fetch", async () => {
      let calls = 0;
      mockMain.annotationsAPI.hydrateAnnotations = vi.fn(
        async (ids: string[]) => {
          if (calls++ === 0) {
            mockAnnotations.annotationStubs.get("s1").tags = ["spot"];
            mockAnnotations.contentRevision++;
          }
          return ids.map((id) => makeAnnotation({ id, name: `name-${id}` }));
        },
      );
      const { result } = await executeAgentTool(
        "list_annotations",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.totalMatching).toBe(1);
      expect(result.annotations.map((a: any) => a.id)).toEqual(["s2"]);
    });

    it("reports a color changed during the name fetch", async () => {
      // Coloring by property replaces stubs without bumping contentRevision
      // (no analysis input depends on color), so the rows must be read from
      // the store after the await rather than from the pre-await snapshot.
      mockMain.annotationsAPI.hydrateAnnotations = vi.fn(
        async (ids: string[]) => {
          const stub = mockAnnotations.annotationStubs.get("s1");
          mockAnnotations.annotationStubs.set("s1", {
            ...stub,
            color: "#00ff00",
          });
          return ids.map((id) => makeAnnotation({ id, name: `name-${id}` }));
        },
      );
      const { result } = await executeAgentTool(
        "list_annotations",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.annotations[0]).toMatchObject({
        id: "s1",
        color: "#00ff00",
      });
      expect(mockMain.annotationsAPI.hydrateAnnotations).toHaveBeenCalledTimes(
        1,
      );
    });

    it("gives up with an error when annotations keep changing", async () => {
      mockMain.annotationsAPI.hydrateAnnotations = vi.fn(async () => {
        mockAnnotations.contentRevision++;
        return [];
      });
      await expect(
        executeAgentTool("list_annotations", {}, context),
      ).rejects.toThrow(/kept changing/);
      expect(mockMain.annotationsAPI.hydrateAnnotations).toHaveBeenCalledTimes(
        2,
      );
    });
  });

  describe("analysis edge cases", () => {
    // A content change during the fetch (a worker adding annotations, a
    // retag, a delete) bumps contentRevision; the query is resolved again.
    function changeDuringFirstFetch(change: () => void) {
      let calls = 0;
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(
        async (_datasetId: string, ids: string[]) => {
          if (calls++ === 0) {
            change();
            mockAnnotations.contentRevision++;
          }
          return ids.map((id) => ({
            annotationId: id,
            values: { prop1: { mean: 10 } },
          }));
        },
      );
    }

    it("re-resolves the query when an annotation is deleted during the fetch", async () => {
      changeDuringFirstFetch(() =>
        mockAnnotations.annotationStubs.delete("s2"),
      );
      const { result } = await executeAgentTool(
        "get_property_values",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.stats[0].count).toBe(1);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenLastCalledWith("ds1", ["s1"], [["prop1"]]);
    });

    it("re-resolves the query when matching annotations are added during the fetch", async () => {
      changeDuringFirstFetch(() =>
        mockAnnotations.annotationStubs.set(
          "s4",
          makeStub({ id: "s4", tags: ["nucleus"] }),
        ),
      );
      const { result } = await executeAgentTool(
        "get_property_values",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.stats[0].count).toBe(3);
    });

    it("re-resolves the query when an annotation is retagged during the fetch", async () => {
      changeDuringFirstFetch(() => {
        mockAnnotations.annotationStubs.get("s3").tags = ["nucleus"];
      });
      const { result } = await executeAgentTool(
        "get_property_histogram",
        { propertyPath: ["prop1", "mean"], query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.totalCount).toBe(3);
    });

    it("gives up with an error when the matching annotations keep changing", async () => {
      let added = 0;
      mockProperties.propertiesAPI.getPropertyValuesForIds = vi.fn(async () => {
        added++;
        mockAnnotations.annotationStubs.set(
          `new${added}`,
          makeStub({ id: `new${added}` }),
        );
        mockAnnotations.contentRevision++;
        return [];
      });
      await expect(
        executeAgentTool("get_property_values", {}, context),
      ).rejects.toThrow(/kept changing/);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledTimes(2);
    });

    it("keeps the result when a change leaves the query's matches unchanged", async () => {
      // The revision is global: retagging an annotation the query does not
      // match must not refetch, let alone fail.
      changeDuringFirstFetch(() => {
        mockAnnotations.annotationStubs.get("s3").tags = ["spot", "bright"];
      });
      const { result } = await executeAgentTool(
        "get_property_values",
        { query: { tags: ["nucleus"] } },
        context,
      );
      expect(result.stats[0].count).toBe(2);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledTimes(1);
    });

    it("rejects groupByTag with several paths before fetching values", async () => {
      await expect(
        executeAgentTool(
          "create_box_plot",
          {
            propertyPaths: [
              ["prop1", "mean"],
              ["prop1", "max"],
            ],
            title: "Bad",
            groupByTag: true,
          },
          context,
        ),
      ).rejects.toThrow(/groupByTag requires exactly one propertyPath/);
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).not.toHaveBeenCalled();
    });

    it("never projects a path together with its own ancestor", async () => {
      await executeAgentTool(
        "get_sample_values",
        { propertyPaths: [["prop1"], ["prop1", "mean"]] },
        context,
      );
      expect(
        mockProperties.propertiesAPI.getPropertyValuesForIds,
      ).toHaveBeenCalledWith("ds1", ["s1", "s2", "s3"], [["prop1"]]);
    });
  });

  describe("set_camera fit", () => {
    function mockMap() {
      const boundsFn = vi.fn();
      mockMain.maps = [{ map: { bounds: boundsFn, maxBounds: vi.fn() } }];
      return boundsFn;
    }

    it("fits every stub by centroid and estimated radius", async () => {
      seedStubs([
        makeStub({ id: "s1", centroid: { x: 100, y: 200 } }),
        makeStub({
          id: "s2",
          centroid: { x: 300, y: 600 },
          estimatedRadius: 10,
        }),
      ]);
      const boundsFn = mockMap();
      await executeAgentTool("set_camera", { fit: "annotations" }, context);
      // pixel bbox x:[100,310] (pad 21) -> left 79, right 331
      // pixel bbox y:[200,610] (pad 41) -> negated: top -159, bottom -651
      expect(boundsFn.mock.calls[0][0]).toEqual({
        left: 79,
        right: 331,
        top: -159,
        bottom: -651,
      });
    });

    it("fits the selected stubs, skipping ids that no longer resolve", async () => {
      mockAnnotations.selectedAnnotationIds = new Set(["s3", "deleted"]);
      const boundsFn = mockMap();
      await executeAgentTool("set_camera", { fit: "selection" }, context);
      // A single point at (50, 60) with the 20px minimum pad.
      expect(boundsFn.mock.calls[0][0]).toEqual({
        left: 30,
        right: 70,
        top: -40,
        bottom: -80,
      });
    });
  });
});
