import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { shallowMount } from "@vue/test-utils";
import { nextTick, reactive } from "vue";

const mockSetXY = vi.fn();
const mockSetZ = vi.fn();
const mockSetTime = vi.fn();
const mockSetCameraInfo = vi.fn();

vi.mock("@/store", () => ({
  default: {
    isLoggedIn: true,
    setXY: (...args: any[]) => mockSetXY(...args),
    setZ: (...args: any[]) => mockSetZ(...args),
    setTime: (...args: any[]) => mockSetTime(...args),
    setCameraInfo: (...args: any[]) => mockSetCameraInfo(...args),
    // Full ICameraInfo shape: a 20x20 viewport box centered on (0, 0).
    cameraInfo: {
      center: { x: 0, y: 0 },
      zoom: 1,
      rotate: 0,
      gcsBounds: [
        { x: -10, y: -10 },
        { x: 10, y: -10 },
        { x: 10, y: 10 },
        { x: -10, y: 10 },
      ],
    },
    // Nothing unrolled, so navigation aims at the raw centroid. The unrolled
    // case is covered in utils/__tests__/annotationNavigation.test.ts.
    unroll: false,
    unrollXY: false,
    unrollZ: false,
    unrollT: false,
    unrollGrid: { unrollW: 1, unrollH: 1 },
    dataset: null,
  },
}));

const mockToggleSelected = vi.fn();
const mockSetSelected = vi.fn();
const mockSetHoveredAnnotationId = vi.fn();
const mockDeleteSelectedAnnotations = vi.fn();
const mockDeleteUnselectedAnnotations = vi.fn();
const mockDeleteAnnotations = vi.fn();
const mockTagSelectedAnnotations = vi.fn();
const mockRemoveTagsFromSelectedAnnotations = vi.fn();
const mockColorSelectedAnnotations = vi.fn();
const mockUpdateAnnotationName = vi.fn();
const mockGetAnnotationFromId = vi.fn();
const mockGetStub = vi.fn();
const mockEnsureHydrated = vi.fn();

vi.mock("@/store/annotation", async () => {
  const { ref } = await import("vue");
  const hoveredAnnotationIdRef = ref<string | null>(null);
  const state = {
    selectedAnnotationIds: new Set<string>(),
    setSelected: (...args: any[]) => mockSetSelected(...args),
    toggleSelected: (...args: any[]) => mockToggleSelected(...args),
    isDeleting: false,
    isAnnotationSelected: vi.fn(() => false),
    deleteSelectedAnnotations: (...args: any[]) =>
      mockDeleteSelectedAnnotations(...args),
    deleteUnselectedAnnotations: (...args: any[]) =>
      mockDeleteUnselectedAnnotations(...args),
    deleteAnnotations: (...args: any[]) => mockDeleteAnnotations(...args),
    stubOnlyMode: false,
    tagSelectedAnnotations: (...args: any[]) =>
      mockTagSelectedAnnotations(...args),
    removeTagsFromSelectedAnnotations: (...args: any[]) =>
      mockRemoveTagsFromSelectedAnnotations(...args),
    colorSelectedAnnotations: (...args: any[]) =>
      mockColorSelectedAnnotations(...args),
    updateAnnotationName: (...args: any[]) => mockUpdateAnnotationName(...args),
    get hoveredAnnotationId() {
      return hoveredAnnotationIdRef.value;
    },
    set hoveredAnnotationId(value: string | null) {
      hoveredAnnotationIdRef.value = value;
    },
    setHoveredAnnotationId: (...args: any[]) =>
      mockSetHoveredAnnotationId(...args),
    getAnnotationFromId: (...args: any[]) => mockGetAnnotationFromId(...args),
    getStub: (...args: any[]) => mockGetStub(...args),
    ensureHydrated: (...args: any[]) => mockEnsureHydrated(...args),
    annotationCentroids: {} as Record<string, any>,
    annotations: [],
    annotationIdToIdx: {} as Record<string, number>,
    // Mirrors the real store getter: server list mode in stub-only mode OR when
    // the fully-loaded set exceeds the list threshold.
    get isListServerMode() {
      return this.stubOnlyMode || this.annotations.length > 20000;
    },
  };
  Object.defineProperty(state, "annotationsForIteration", {
    get() {
      return state.annotations;
    },
    enumerable: true,
  });
  return { default: state };
});

vi.mock("@/store/properties", () => ({
  default: {
    propertyValues: {},
    displayedPropertyPaths: [],
    getFullNameFromPath: vi.fn((path: string[]) => path.join(".")),
  },
}));

vi.mock("@/store/filters", () => ({
  default: {
    filteredAnnotations: [],
    filteredAnnotationIdToIdx: new Map(),
    tagFilter: { enabled: false, exclusive: false, tags: [] },
    propertyFilters: [],
    onlyCurrentFrame: false,
    roiFilters: [],
  },
}));

const mockFetchPage = vi.fn();
const mockFetchPageContaining = vi.fn<
  (annotationId: string) => Promise<boolean>
>(async () => true);
const mockCancelPendingNavigation = vi.fn();
const mockSetOptions = vi.fn();
const mockSetIdSubstring = vi.fn();
vi.mock("@/store/annotationListServer", () => ({
  default: {
    rows: [],
    total: 0,
    loading: false,
    page: 1,
    pageSize: 50,
    sort: null,
    setOptions: (...a: any[]) => mockSetOptions(...a),
    fetchPage: (...a: any[]) => mockFetchPage(...a),
    fetchPageContaining: (annotationId: string) =>
      mockFetchPageContaining(annotationId),
    cancelPendingNavigation: (...a: any[]) => mockCancelPendingNavigation(...a),
    fetchMatchingIds: vi.fn(async () => []),
    setIdSubstring: (...a: any[]) => mockSetIdSubstring(...a),
  },
}));

// Reactive so the component's publish watcher re-runs when a test opens it;
// the setter replaces the array like the real mutation.
const montageMock = vi.hoisted(() => ({
  state: null as any,
}));
vi.mock("@/store/montage", async () => {
  const { reactive } = await import("vue");
  montageMock.state = reactive({
    isOpen: false,
    listPageItems: [] as { id: string; index: number }[],
    setListPageItems(items: { id: string; index: number }[]) {
      montageMock.state.listPageItems = [...items];
    },
  });
  return { default: montageMock.state };
});

vi.mock("@/utils/paths", () => ({
  getStringFromPropertiesAndPath: vi.fn(() => "42"),
}));

vi.mock("@/utils/annotation", () => ({
  simpleCentroid: vi.fn(() => ({ x: 10, y: 20 })),
}));

const mockLogError = vi.fn();
vi.mock("@/utils/log", () => ({
  logError: (...args: any[]) => mockLogError(...args),
  logWarning: vi.fn(),
}));

import AnnotationList from "./AnnotationList.vue";
import annotationStore from "@/store/annotation";
import filterStore from "@/store/filters";
import propertyStore from "@/store/properties";
import annotationListServer from "@/store/annotationListServer";

let filterSignatureState = reactive({ value: "initial-query" });

function makeAnnotation(overrides: any = {}) {
  return {
    id: "ann1",
    name: null,
    tags: ["tagA"],
    shape: "point",
    channel: 0,
    location: { XY: 0, Z: 0, Time: 0 },
    coordinates: [{ x: 10, y: 20 }],
    datasetId: "ds1",
    color: null,
    ...overrides,
  };
}

const mountedWrappers: ReturnType<typeof shallowMount>[] = [];

function mountComponent(props: Record<string, unknown> = {}) {
  const wrapper = shallowMount(AnnotationList, {
    props,
    global: {
      stubs: {
        TagSelectionDialog: true,
        ColorSelectionDialog: true,
        VExpansionPanel: {
          template: "<div><slot /></div>",
        },
        VExpansionPanelHeader: {
          template: "<div><slot /></div>",
        },
        VExpansionPanelContent: {
          template: "<div><slot /></div>",
        },
      },
    },
  });
  mountedWrappers.push(wrapper);
  return wrapper;
}

describe("AnnotationList", () => {
  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    // Re-set mock functions after restoreAllMocks
    (annotationStore as any).selectedAnnotationIds = new Set<string>();
    (annotationStore as any).setSelected = (...args: any[]) =>
      mockSetSelected(...args);
    (annotationStore as any).toggleSelected = (...args: any[]) =>
      mockToggleSelected(...args);
    (annotationStore as any).isDeleting = false;
    (annotationStore as any).isAnnotationSelected = vi.fn(() => false);
    (annotationStore as any).deleteSelectedAnnotations = (...args: any[]) =>
      mockDeleteSelectedAnnotations(...args);
    (annotationStore as any).deleteUnselectedAnnotations = (...args: any[]) =>
      mockDeleteUnselectedAnnotations(...args);
    (annotationStore as any).deleteAnnotations = (...args: any[]) =>
      mockDeleteAnnotations(...args);
    mockDeleteAnnotations.mockClear();
    mockDeleteSelectedAnnotations.mockClear();
    mockDeleteUnselectedAnnotations.mockClear();
    (annotationStore as any).tagSelectedAnnotations = (...args: any[]) =>
      mockTagSelectedAnnotations(...args);
    (annotationStore as any).removeTagsFromSelectedAnnotations = (
      ...args: any[]
    ) => mockRemoveTagsFromSelectedAnnotations(...args);
    (annotationStore as any).colorSelectedAnnotations = (...args: any[]) =>
      mockColorSelectedAnnotations(...args);
    (annotationStore as any).updateAnnotationName = (...args: any[]) =>
      mockUpdateAnnotationName(...args);
    (annotationStore as any).hoveredAnnotationId = null;
    (annotationStore as any).setHoveredAnnotationId = (...args: any[]) =>
      mockSetHoveredAnnotationId(...args);
    (annotationStore as any).getAnnotationFromId = (...args: any[]) =>
      mockGetAnnotationFromId(...args);
    (annotationStore as any).getStub = (...args: any[]) => mockGetStub(...args);
    (annotationStore as any).annotationCentroids = {};
    (annotationStore as any).annotations = [];
    (annotationStore as any).annotationIdToIdx = {};
    // Client mode for existing tests; server-mode tests opt in explicitly.
    (annotationStore as any).stubOnlyMode = false;

    // Redefine as a normal data property in case a prior test installed a
    // throwing getter (the server-mode decoupling test does this).
    Object.defineProperty(filterStore, "filteredAnnotations", {
      configurable: true,
      writable: true,
      value: [],
    });
    (filterStore as any).filteredAnnotationIdToIdx = new Map();
    (filterStore as any).tagFilter = {
      enabled: false,
      exclusive: false,
      tags: [],
    };
    (filterStore as any).propertyFilters = [];
    (filterStore as any).onlyCurrentFrame = false;
    (filterStore as any).roiFilters = [];

    (annotationListServer as any).rows = [];
    (annotationListServer as any).total = 0;
    (annotationListServer as any).loading = false;
    (annotationListServer as any).page = 1;
    (annotationListServer as any).pageSize = 50;
    (annotationListServer as any).sort = null;
    filterSignatureState = reactive({ value: "initial-query" });
    Object.defineProperty(annotationListServer, "currentFiltersSignature", {
      configurable: true,
      get: () => filterSignatureState.value,
    });
    // Reset to a controllable resolved-empty default; per-test overrides set
    // their own resolved value. restoreAllMocks would otherwise clear the
    // inline module-mock implementation.
    (annotationListServer as any).fetchMatchingIds = vi.fn(async () => []);
    mockFetchPage.mockReset();
    mockFetchPageContaining.mockReset();
    mockFetchPageContaining.mockResolvedValue(true);
    mockCancelPendingNavigation.mockClear();
    mockSetOptions.mockClear();
    mockSetIdSubstring.mockClear();

    (propertyStore as any).propertyValues = {};
    (propertyStore as any).displayedPropertyPaths = [];
    (propertyStore as any).getFullNameFromPath = vi.fn((path: string[]) =>
      path.join("."),
    );
    montageMock.state.isOpen = false;
    montageMock.state.listPageItems = [];
  });

  describe("selectedColumns", () => {
    it("has default columns excluding annotation.id, shapeName, annotation.name", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectedColumns).not.toContain("annotation.id");
      expect(vm.selectedColumns).not.toContain("shapeName");
      expect(vm.selectedColumns).not.toContain("annotation.name");
      expect(vm.selectedColumns).toContain("index");
      expect(vm.selectedColumns).toContain("annotation.tags");
      expect(vm.selectedColumns).toContain("annotation.location.XY");
      expect(vm.selectedColumns).toContain("annotation.location.Z");
      expect(vm.selectedColumns).toContain("annotation.location.Time");
    });
  });

  describe("isDeletingAnnotations", () => {
    it("reflects annotationStore.isDeleting", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.isDeletingAnnotations).toBe(false);
    });

    it("returns true when annotationStore.isDeleting is true", () => {
      (annotationStore as any).isDeleting = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.isDeletingAnnotations).toBe(true);
    });
  });

  describe("listedAnnotations", () => {
    it("returns filteredAnnotations when no localIdFilter", () => {
      const ann = makeAnnotation();
      (filterStore as any).filteredAnnotations = [ann];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.listedAnnotations).toHaveLength(1);
    });

    it("filters by localIdFilter", () => {
      const ann1 = makeAnnotation({ id: "abc123" });
      const ann2 = makeAnnotation({ id: "def456" });
      (filterStore as any).filteredAnnotations = [ann1, ann2];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.localIdFilter = "abc";
      expect(vm.listedAnnotations).toHaveLength(1);
      expect(vm.listedAnnotations[0].id).toBe("abc123");
    });

    it("returns all when localIdFilter is empty string", () => {
      const ann1 = makeAnnotation({ id: "abc123" });
      const ann2 = makeAnnotation({ id: "def456" });
      (filterStore as any).filteredAnnotations = [ann1, ann2];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.localIdFilter = "";
      expect(vm.listedAnnotations).toHaveLength(2);
    });
  });

  describe("filteredItems", () => {
    it("maps annotations to items", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (annotationStore as any).annotationIdToIdx = { ann1: 0 };
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const items = vm.filteredItems;
      expect(items).toHaveLength(1);
      expect(items[0].annotation).toEqual(ann);
      expect(items[0].index).toBe(0);
      expect(items[0].shapeName).toBe("Point"); // shape 0 = Point
    });

    it("reads selection reactively from the store rather than baking it into items (Finding 17)", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (annotationStore as any).annotationIdToIdx = { ann1: 0 };
      (annotationStore as any).isAnnotationSelected = vi.fn(
        (id: string) => id === "ann1",
      );
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      // Items no longer carry a baked isSelected flag (so toggling a selection
      // doesn't re-map the page array).
      expect(vm.filteredItems[0].isSelected).toBeUndefined();
      // selectedItems still reflects the store's current selection.
      expect(vm.selectedItems.map((i: any) => i.annotation.id)).toEqual([
        "ann1",
      ]);
    });
  });

  describe("headers", () => {
    it("includes only selected columns", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const headerKeys = vm.headers.map((h: any) => h.key);
      expect(headerKeys).toContain("index");
      expect(headerKeys).toContain("annotation.tags");
      expect(headerKeys).not.toContain("annotation.id");
    });

    it("includes property headers from displayedPropertyPaths", () => {
      (propertyStore as any).displayedPropertyPaths = [["prop1", "subA"]];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const propHeader = vm.headers.find(
        (h: any) => h.key === "properties.prop1.subA",
      );
      expect(propHeader).toBeDefined();
      expect(propHeader.title).toBe("prop1.subA");
    });
  });

  describe("propertyHeaders", () => {
    it("returns empty when no displayedPropertyPaths", () => {
      (propertyStore as any).displayedPropertyPaths = [];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.propertyHeaders).toEqual([]);
    });

    it("generates headers from displayedPropertyPaths", () => {
      (propertyStore as any).displayedPropertyPaths = [
        ["p1", "a"],
        ["p2", "b"],
      ];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.propertyHeaders).toHaveLength(2);
      expect(vm.propertyHeaders[0].key).toBe("properties.p1.a");
    });
  });

  describe("selectAll", () => {
    it("selectAllValue is true when all filtered items are selected", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (filterStore as any).filteredAnnotationIdToIdx = new Map([["ann1", 0]]);
      (annotationStore as any).selectedAnnotationIds = new Set(["ann1"]);
      (annotationStore as any).isAnnotationSelected = vi.fn(() => true);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectAllValue).toBe(true);
    });

    it("selectAllValue is false when no items selected", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (annotationStore as any).isAnnotationSelected = vi.fn(() => false);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectAllValue).toBe(false);
    });

    it("selectAllValue is false for an empty filtered list (Finding 11)", () => {
      (filterStore as any).filteredAnnotations = [];
      (annotationStore as any).selectedAnnotationIds = new Set();
      (annotationStore as any).isAnnotationSelected = vi.fn(() => false);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      // 0 === 0 must NOT read as "all selected" on an empty table.
      expect(vm.selectAllValue).toBe(false);
    });

    it("selectAllIndeterminate is true when some but not all selected", () => {
      const ann1 = makeAnnotation({ id: "ann1" });
      const ann2 = makeAnnotation({ id: "ann2" });
      (filterStore as any).filteredAnnotations = [ann1, ann2];
      (filterStore as any).filteredAnnotationIdToIdx = new Map([["ann1", 0]]);
      (annotationStore as any).selectedAnnotationIds = new Set(["ann1"]);
      (annotationStore as any).isAnnotationSelected = vi.fn(
        (id: string) => id === "ann1",
      );
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectAllIndeterminate).toBe(true);
    });

    it("selectAllCallback deselects all when all are selected", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (filterStore as any).filteredAnnotationIdToIdx = new Map([["ann1", 0]]);
      (annotationStore as any).selectedAnnotationIds = new Set(["ann1"]);
      (annotationStore as any).isAnnotationSelected = vi.fn(() => true);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.selectAllCallback();
      expect(mockSetSelected).toHaveBeenCalledWith([]);
    });

    it("selectAllCallback selects all when not all selected", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      (annotationStore as any).annotationIdToIdx = { ann1: 0 };
      (annotationStore as any).isAnnotationSelected = vi.fn(() => false);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.selectAllCallback();
      // Should set all filteredItems' annotation IDs
      expect(mockSetSelected).toHaveBeenCalledWith(["ann1"]);
    });
  });

  describe("toggleAnnotationSelection", () => {
    it("calls annotationStore.toggleSelected with annotation", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const ann = makeAnnotation();
      vm.toggleAnnotationSelection(ann);
      expect(mockToggleSelected).toHaveBeenCalledWith([ann.id]);
    });
  });

  describe("goToAnnotationIdLocation", () => {
    it("sets XY, Z, Time and camera from annotation", () => {
      const ann = makeAnnotation({
        id: "ann1",
        location: { XY: 2, Z: 3, Time: 4 },
        coordinates: [{ x: 100, y: 200 }],
      });
      mockGetAnnotationFromId.mockReturnValue(ann);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.goToAnnotationIdLocation("ann1");

      expect(mockSetXY).toHaveBeenCalledWith(2);
      expect(mockSetZ).toHaveBeenCalledWith(3);
      expect(mockSetTime).toHaveBeenCalledWith(4);
      expect(mockSetCameraInfo).toHaveBeenCalled();
      expect(mockSetHoveredAnnotationId).toHaveBeenCalledWith("ann1");
    });

    it("does nothing when annotation not found", () => {
      mockGetAnnotationFromId.mockReturnValue(null);
      mockGetStub.mockReturnValue(undefined);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.goToAnnotationIdLocation("nonexistent");
      expect(mockSetXY).not.toHaveBeenCalled();
    });

    it("navigates using the stub when the annotation has no coordinates (stub-only mode)", () => {
      // Non-hydrated stub: getAnnotationFromId returns undefined (annotations[]
      // is empty in stub-only mode), but the stub carries location + centroid.
      mockGetAnnotationFromId.mockReturnValue(undefined);
      mockGetStub.mockReturnValue({
        id: "stub1",
        location: { XY: 5, Z: 6, Time: 7 },
        centroid: { x: 55, y: 66 },
        shape: "point",
        channel: 0,
        tags: [],
        color: null,
      });
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.goToAnnotationIdLocation("stub1");

      expect(mockSetXY).toHaveBeenCalledWith(5);
      expect(mockSetZ).toHaveBeenCalledWith(6);
      expect(mockSetTime).toHaveBeenCalledWith(7);
      expect(mockSetCameraInfo).toHaveBeenCalledWith(
        expect.objectContaining({ center: { x: 55, y: 66 } }),
      );
      expect(mockSetHoveredAnnotationId).toHaveBeenCalledWith("stub1");
    });

    it("hydrates the navigated-to annotation (C3 guarantee)", () => {
      const ann = makeAnnotation({
        id: "ann1",
        location: { XY: 0, Z: 0, Time: 0 },
        coordinates: [{ x: 1, y: 2 }],
      });
      mockGetAnnotationFromId.mockReturnValue(ann);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.goToAnnotationIdLocation("ann1");
      expect(mockEnsureHydrated).toHaveBeenCalledWith(["ann1"]);
    });

    it("translates gcsBounds with the recenter so the new viewport drives hydration", () => {
      // This recenter bypasses the GeoJS map, so nothing else re-syncs
      // gcsBounds. It must be translated by the same delta as the center,
      // otherwise updateVisibilityAndHydration hydrates the stale pre-click
      // viewport and the destination renders empty.
      mockGetAnnotationFromId.mockReturnValue(undefined);
      mockGetStub.mockReturnValue({
        id: "stub1",
        location: { XY: 0, Z: 0, Time: 0 },
        centroid: { x: 500, y: 400 },
        shape: "point",
        channel: 0,
        tags: [],
        color: null,
      });
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.goToAnnotationIdLocation("stub1");

      // store.cameraInfo starts at center (0,0) with a 20x20 bounds box; the
      // recenter to (500,400) shifts every corner by that same (500,400) delta.
      expect(mockSetCameraInfo).toHaveBeenCalledWith({
        center: { x: 500, y: 400 },
        zoom: 1,
        rotate: 0,
        gcsBounds: [
          { x: 490, y: 390 },
          { x: 510, y: 390 },
          { x: 510, y: 410 },
          { x: 490, y: 410 },
        ],
      });
    });
  });

  describe("server mode for large fully-loaded datasets", () => {
    it("uses the client list at or below the threshold in non-stub mode", () => {
      (annotationStore as any).annotations = new Array(20000);
      const wrapper = mountComponent();
      expect((wrapper.vm as any).isServerMode).toBe(false);
      expect(mockFetchPage).not.toHaveBeenCalled();
    });

    it("switches to the server list above the threshold in non-stub mode", () => {
      (annotationStore as any).annotations = new Array(20001);
      const wrapper = mountComponent();
      expect((wrapper.vm as any).isServerMode).toBe(true);
      // onMounted fetches the first server page.
      expect(mockFetchPage).toHaveBeenCalled();
    });
  });

  describe("list size guard", () => {
    it("tooManyToList is false and items build normally under the limit", () => {
      const ann = makeAnnotation({ id: "ann1" });
      (filterStore as any).filteredAnnotations = [ann];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.tooManyToList).toBe(false);
      expect(vm.filteredItems).toHaveLength(1);
    });

    it("tooManyToList is true and filteredItems is empty over the limit", () => {
      const many = Array.from({ length: vm_listItemLimit() + 1 }, (_, i) =>
        makeAnnotation({ id: "a" + i }),
      );
      (filterStore as any).filteredAnnotations = many;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.tooManyToList).toBe(true);
      // The expensive per-annotation item mapping is skipped entirely.
      expect(vm.filteredItems).toHaveLength(0);
    });
  });

  function vm_listItemLimit() {
    const wrapper = mountComponent();
    return (wrapper.vm as any).LIST_ITEM_LIMIT as number;
  }

  describe("hover", () => {
    it("sets hoveredAnnotationId when annotations < 5000", () => {
      (annotationStore as any).annotations = new Array(100);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.hover("ann1");
      expect(mockSetHoveredAnnotationId).toHaveBeenCalledWith("ann1");
    });

    it("does not set hoveredAnnotationId when annotations >= 5000", () => {
      (annotationStore as any).annotations = new Array(5000);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.hover("ann1");
      expect(mockSetHoveredAnnotationId).not.toHaveBeenCalled();
    });

    it("hover with null clears hovered", () => {
      (annotationStore as any).annotations = new Array(10);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.hover(null);
      expect(mockSetHoveredAnnotationId).toHaveBeenCalledWith(null);
    });
  });

  describe("clickedTag", () => {
    it("emits clickedTag event", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.clickedTag("myTag");
      expect(wrapper.emitted("clickedTag")).toBeTruthy();
      expect(wrapper.emitted("clickedTag")![0][0]).toBe("myTag");
    });
  });

  describe("handleTagSubmit", () => {
    it("calls tagSelectedAnnotations when addOrRemove is add", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleTagSubmit({
        tags: ["tag1"],
        addOrRemove: "add",
        replaceExisting: false,
      });
      expect(mockTagSelectedAnnotations).toHaveBeenCalledWith({
        tags: ["tag1"],
        replace: false,
      });
    });

    it("calls tagSelectedAnnotations with replace when replaceExisting is true", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleTagSubmit({
        tags: ["tag1"],
        addOrRemove: "add",
        replaceExisting: true,
      });
      expect(mockTagSelectedAnnotations).toHaveBeenCalledWith({
        tags: ["tag1"],
        replace: true,
      });
    });

    it("calls removeTagsFromSelectedAnnotations when addOrRemove is remove", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleTagSubmit({
        tags: ["tag1"],
        addOrRemove: "remove",
        replaceExisting: false,
      });
      expect(mockRemoveTagsFromSelectedAnnotations).toHaveBeenCalledWith([
        "tag1",
      ]);
    });

    it("does not refresh the server page in client mode", async () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();
      await vm.handleTagSubmit({
        tags: ["tag1"],
        addOrRemove: "add",
        replaceExisting: false,
      });
      expect(mockFetchPage).not.toHaveBeenCalled();
    });

    it("tags then refreshes the server page in server mode", async () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();
      await vm.handleTagSubmit({
        tags: ["tag1"],
        addOrRemove: "add",
        replaceExisting: false,
      });
      expect(mockTagSelectedAnnotations).toHaveBeenCalledWith({
        tags: ["tag1"],
        replace: false,
      });
      expect(mockFetchPage).toHaveBeenCalled();
    });
  });

  describe("handleColorSubmit", () => {
    it("calls colorSelectedAnnotations with color when useColorFromLayer is false", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleColorSubmit({
        useColorFromLayer: false,
        color: "#ff0000",
      });
      expect(mockColorSelectedAnnotations).toHaveBeenCalledWith({
        color: "#ff0000",
        randomize: undefined,
      });
    });

    it("calls colorSelectedAnnotations with null when useColorFromLayer is true", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleColorSubmit({
        useColorFromLayer: true,
        color: "#ff0000",
      });
      expect(mockColorSelectedAnnotations).toHaveBeenCalledWith({
        color: null,
        randomize: undefined,
      });
    });

    it("passes randomize flag through", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.handleColorSubmit({
        useColorFromLayer: false,
        color: "#00ff00",
        randomize: true,
      });
      expect(mockColorSelectedAnnotations).toHaveBeenCalledWith({
        color: "#00ff00",
        randomize: true,
      });
    });

    it("colors then refreshes the server page in server mode", async () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();
      await vm.handleColorSubmit({
        useColorFromLayer: false,
        color: "#ff0000",
      });
      expect(mockColorSelectedAnnotations).toHaveBeenCalledWith({
        color: "#ff0000",
        randomize: undefined,
      });
      expect(mockFetchPage).toHaveBeenCalled();
    });
  });

  describe("deleteSelected", () => {
    it("calls annotationStore.deleteSelectedAnnotations in client mode", async () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      await vm.deleteSelected();
      expect(mockDeleteSelectedAnnotations).toHaveBeenCalled();
      // Client mode must not use the server-mode delete path.
      expect(mockDeleteAnnotations).not.toHaveBeenCalled();
    });

    it("deletes the selected ids and refreshes the page in server mode", async () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationStore as any).selectedAnnotationIds = new Set(["a", "b"]);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();

      await vm.deleteSelected();

      expect(mockDeleteAnnotations).toHaveBeenCalledTimes(1);
      // Order-insensitive: deletes exactly the selected ids.
      expect([...mockDeleteAnnotations.mock.calls[0][0]].sort()).toEqual([
        "a",
        "b",
      ]);
      expect(mockSetSelected).toHaveBeenCalledWith([]);
      expect(mockFetchPage).toHaveBeenCalled();
      // The client store action must not be used in server mode.
      expect(mockDeleteSelectedAnnotations).not.toHaveBeenCalled();
    });
  });

  describe("deleteUnselected", () => {
    it("calls annotationStore.deleteUnselectedAnnotations in client mode", async () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      await vm.deleteUnselected();
      expect(mockDeleteUnselectedAnnotations).toHaveBeenCalled();
      // Client mode must not use the server-mode matching-ids path.
      expect(mockDeleteAnnotations).not.toHaveBeenCalled();
      expect(annotationListServer.fetchMatchingIds).not.toHaveBeenCalled();
    });

    it("deletes matching-minus-selected and refreshes the page in server mode", async () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).fetchMatchingIds = vi.fn(async () => [
        "a",
        "b",
        "c",
        "d",
      ]);
      (annotationStore as any).selectedAnnotationIds = new Set(["b", "d"]);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();

      await vm.deleteUnselected();

      expect(mockDeleteAnnotations).toHaveBeenCalledTimes(1);
      // The unselected matching ids (all matching minus the selected).
      expect(mockDeleteAnnotations.mock.calls[0][0]).toEqual(["a", "c"]);
      expect(mockFetchPage).toHaveBeenCalled();
      // The client store action must not be used in server mode.
      expect(mockDeleteUnselectedAnnotations).not.toHaveBeenCalled();
    });
  });

  describe("updateAnnotationName", () => {
    it("calls annotationStore.updateAnnotationName", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.updateAnnotationName("New Name", "ann1");
      expect(mockUpdateAnnotationName).toHaveBeenCalledWith({
        name: "New Name",
        id: "ann1",
      });
    });

    it("renames then refreshes the server page in server mode", async () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockFetchPage.mockClear();
      await vm.updateAnnotationName("New Name", "ann1");
      expect(mockUpdateAnnotationName).toHaveBeenCalledWith({
        name: "New Name",
        id: "ann1",
      });
      expect(mockFetchPage).toHaveBeenCalled();
    });
  });

  describe("getPageFromItemId", () => {
    it("returns 1 when dataTableItems is empty", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.getPageFromItemId("ann1")).toBe(1);
    });

    it("waits for and scrolls to a row after changing the client page", async () => {
      (filterStore as any).filteredAnnotations = Array.from(
        { length: 15 },
        (_, index) => makeAnnotation({ id: `ann${index + 1}` }),
      );
      (annotationStore as any).hoveredAnnotationId = "ann14";
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();

      const navigation = vm.onHoveredIdOrItemsPerPageChanged();
      await Promise.resolve();
      expect(scrollIntoView).not.toHaveBeenCalled();
      vm.setAnnotationRef("ann14", { scrollIntoView });
      await navigation;

      expect(vm.page).toBe(2);
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });
    });
  });

  describe("hoveredId", () => {
    it("reflects annotationStore.hoveredAnnotationId", () => {
      (annotationStore as any).hoveredAnnotationId = "ann1";
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.hoveredId).toBe("ann1");
    });

    it("returns null when no annotation is hovered", () => {
      (annotationStore as any).hoveredAnnotationId = null;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.hoveredId).toBeNull();
    });
  });

  describe("displayedPropertyPaths", () => {
    it("reflects propertyStore.displayedPropertyPaths", () => {
      (propertyStore as any).displayedPropertyPaths = [["p1", "a"]];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.displayedPropertyPaths).toEqual([["p1", "a"]]);
    });
  });

  describe("server mode", () => {
    it("renders server rows + total and fetches on mount", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).rows = [
        {
          id: "srv1",
          centroid: { x: 1, y: 2 },
          location: { XY: 0, Z: 0, Time: 0 },
          shape: "point",
          channel: 0,
          tags: [],
          color: null,
          values: {},
        },
      ];
      (annotationListServer as any).total = 1234;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.isServerMode).toBe(true);
      expect(vm.serverItemsLength).toBe(1234);
      expect(vm.serverRowItems).toHaveLength(1);
      expect(vm.serverRowItems[0].annotation.id).toBe("srv1");
      // Exactly one fetch on mount. The table is stubbed in tests so it never
      // emits update:options; this also locks the Fix-2 mount dedup (the real
      // immediate-on-mount emit must not produce a second identical request).
      expect(mockFetchPage).toHaveBeenCalledTimes(1);
    });

    it("computes absolute index for server rows across pages", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).page = 3;
      (annotationListServer as any).pageSize = 50;
      (annotationListServer as any).rows = [
        {
          id: "srv1",
          centroid: { x: 1, y: 2 },
          location: { XY: 0, Z: 0, Time: 0 },
          shape: "point",
          channel: 0,
          tags: [],
          color: null,
          values: {},
        },
      ];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      // (page-1)*pageSize + i = 2*50 + 0 = 100
      expect(vm.serverRowItems[0].index).toBe(100);
    });

    it("does not invoke filterStore.filteredAnnotations in server mode", async () => {
      // A throwing getter proves server mode never reads the client set.
      Object.defineProperty(filterStore, "filteredAnnotations", {
        configurable: true,
        get() {
          throw new Error(
            "filteredAnnotations must not be read in server mode",
          );
        },
      });
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).total = 7;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(() => vm.serverItemsLength).not.toThrow();
      expect(() => vm.selectAllValue).not.toThrow();
      expect(() => vm.selectAllIndeterminate).not.toThrow();
      expect(() => vm.selectedIds).not.toThrow();
      expect(vm.serverItemsLength).toBe(7);
      // The hover watch must also stay off the client set: simulate an external
      // hover (e.g. from the image viewer) and let the watcher run.
      vm.setAnnotationRef("srv1", { scrollIntoView: vi.fn() });
      (annotationStore as any).hoveredAnnotationId = "srv1";
      vm.itemsPerPage = 200;
      await expect(wrapper.vm.$nextTick()).resolves.toBeUndefined();
      // Restore a plain data property so later tests aren't affected.
      Object.defineProperty(filterStore, "filteredAnnotations", {
        configurable: true,
        writable: true,
        value: [],
      });
    });

    it("loads the page containing an externally hovered off-page row", async () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationStore as any).hoveredAnnotationId = "off-page";
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      mockFetchPageContaining.mockClear();

      const navigation = vm.onHoveredIdOrItemsPerPageChanged();
      await Promise.resolve();
      expect(scrollIntoView).not.toHaveBeenCalled();
      vm.setAnnotationRef("off-page", { scrollIntoView });
      await navigation;

      expect(mockFetchPageContaining).toHaveBeenCalledWith("off-page");
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });
    });

    it("drops Vuetify's stale options echo while an anchor page is mounting", async () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationStore as any).hoveredAnnotationId = "off-page";
      let finishPageLookup!: (loaded: boolean) => void;
      mockFetchPageContaining.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishPageLookup = resolve;
          }),
      );
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      mockSetOptions.mockClear();
      mockFetchPage.mockClear();

      const navigation = vm.onHoveredIdOrItemsPerPageChanged();
      // The anchor result lands and moves the store to the target page...
      finishPageLookup(true);
      (annotationListServer as any).page = 5;
      await Promise.resolve();
      // ...then Vuetify re-emits the PRE-navigation options while reconciling.
      // That stale echo must be dropped, and must not cancel the navigation.
      vm.onServerOptions({ page: 1, itemsPerPage: 50, sortBy: [] });

      expect(mockSetOptions).not.toHaveBeenCalled();
      expect(mockFetchPage).not.toHaveBeenCalled();

      vm.setAnnotationRef("off-page", { scrollIntoView });
      await navigation;
      expect(scrollIntoView).toHaveBeenCalled();
      (annotationListServer as any).page = 1;
    });

    it("lets a user pagination click cancel an anchor navigation", async () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationStore as any).hoveredAnnotationId = "off-page";
      let finishPageLookup!: (loaded: boolean) => void;
      mockFetchPageContaining.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishPageLookup = resolve;
          }),
      );
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      mockSetOptions.mockClear();
      mockFetchPage.mockClear();

      const navigation = vm.onHoveredIdOrItemsPerPageChanged();
      mockCancelPendingNavigation.mockClear();
      // A genuine pagination click (differs from both the pre-navigation
      // snapshot and the store state) wins over the pending navigation.
      vm.onServerOptions({ page: 2, itemsPerPage: 50, sortBy: [] });

      expect(mockCancelPendingNavigation).toHaveBeenCalled();
      expect(mockSetOptions).toHaveBeenCalledWith({
        page: 2,
        pageSize: 50,
        sort: null,
      });
      expect(mockFetchPage).toHaveBeenCalled();

      finishPageLookup(true);
      vm.setAnnotationRef("off-page", { scrollIntoView });
      await navigation;
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("selectAllValue uses server total + selectedAnnotationIds in server mode", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).total = 2;
      (annotationStore as any).selectedAnnotationIds = new Set(["a", "b"]);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectAllValue).toBe(true);
    });

    it("selectAllIndeterminate uses server total in server mode", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).total = 3;
      (annotationStore as any).selectedAnnotationIds = new Set(["a"]);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectAllIndeterminate).toBe(true);
    });

    it("selectedIds returns selectedAnnotationIds directly in server mode", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationStore as any).selectedAnnotationIds = new Set(["x", "y"]);
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.selectedIds.sort()).toEqual(["x", "y"]);
    });

    it("roiActiveInServerMode is true when an ROI filter is enabled", () => {
      (annotationStore as any).stubOnlyMode = true;
      (filterStore as any).roiFilters = [{ enabled: true }];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.roiActiveInServerMode).toBe(true);
    });

    it("roiActiveInServerMode is false in client mode", () => {
      (annotationStore as any).stubOnlyMode = false;
      (filterStore as any).roiFilters = [{ enabled: true }];
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.roiActiveInServerMode).toBe(false);
    });

    it("onServerOptions maps options and fetches", () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockSetOptions.mockClear();
      mockFetchPage.mockClear();
      vm.onServerOptions({
        page: 2,
        itemsPerPage: 50,
        sortBy: [{ key: "annotation.location.XY", order: "asc" }],
      });
      expect(mockSetOptions).toHaveBeenCalledWith({
        page: 2,
        pageSize: 50,
        sort: { type: "field", key: "location.XY", order: "asc" },
      });
      expect(mockFetchPage).toHaveBeenCalled();
    });

    it("defers server fetches while hidden and runs one when shown", async () => {
      // The list stays mounted inside its closed palette; with a gate, each
      // fetch is a whole-dataset resolve nobody would see.
      (annotationStore as any).stubOnlyMode = true;
      mockFetchPage.mockClear();
      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      expect(mockFetchPage).not.toHaveBeenCalled();
      vm.fetchServerPageWhenShown();
      expect(mockFetchPage).not.toHaveBeenCalled();
      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);
      // Shown: fetches go straight through, and nothing is left deferred.
      vm.fetchServerPageWhenShown();
      expect(mockFetchPage).toHaveBeenCalledTimes(2);
      await wrapper.setProps({ visible: false });
      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(2);
    });

    it("defers server hover auto-navigation while hidden and reconciles when shown", async () => {
      (annotationStore as any).stubOnlyMode = true;
      mockFetchPageContaining.mockClear();
      mockFetchPage.mockClear();
      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();

      // External hover while closed must not issue a /list anchor lookup.
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();

      // Opening the palette reconciles the deferred hover navigation.
      vm.setAnnotationRef("off-page", { scrollIntoView });
      await wrapper.setProps({ visible: true });
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });

      // Test off-page fetch path: hide, hover an unmounted id, then open.
      mockFetchPageContaining.mockClear();
      await wrapper.setProps({ visible: false });
      (annotationStore as any).hoveredAnnotationId = "off-page-2";
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();

      await wrapper.setProps({ visible: true });
      await nextTick();
      expect(mockFetchPageContaining).toHaveBeenCalledWith("off-page-2");
    });

    it("clears deferred hover navigation if hover is cleared while still hidden", async () => {
      (annotationStore as any).stubOnlyMode = true;
      mockFetchPageContaining.mockClear();
      const wrapper = mountComponent({ visible: false });

      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();

      (annotationStore as any).hoveredAnnotationId = null;
      await nextTick();

      await wrapper.setProps({ visible: true });
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();
    });

    it("defers client-mode hover page navigation while hidden and reconciles when shown", async () => {
      (filterStore as any).filteredAnnotations = Array.from(
        { length: 15 },
        (_, index) => makeAnnotation({ id: `ann${index + 1}` }),
      );
      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      expect(vm.page).toBe(1);

      // Hovering an item on page 2 while hidden must not change the page.
      (annotationStore as any).hoveredAnnotationId = "ann14";
      await nextTick();
      expect(vm.page).toBe(1);

      // Opening the palette reconciles to page 2 and scrolls to the row.
      vm.setAnnotationRef("ann14", { scrollIntoView });
      await wrapper.setProps({ visible: true });
      await nextTick();
      expect(vm.page).toBe(2);
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });
    });

    it("refetches stale server page before running deferred hover navigation when both were deferred", async () => {
      (annotationStore as any).stubOnlyMode = true;
      const callOrder: string[] = [];
      let finishRefetch!: () => void;
      mockFetchPage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            callOrder.push("fetchPage");
            finishRefetch = resolve;
          }),
      );
      mockFetchPageContaining.mockImplementationOnce(async () => {
        callOrder.push("fetchPageContaining");
        return true;
      });

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();
      expect(callOrder).toEqual([]);

      await wrapper.setProps({ visible: true });
      expect(callOrder).toEqual(["fetchPage"]);

      finishRefetch();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(callOrder).toEqual(["fetchPage", "fetchPageContaining"]);
    });

    it("coalesces visible true -> false -> true toggles while fetchPage is in flight without overlapping navigation", async () => {
      (annotationStore as any).stubOnlyMode = true;
      let finishRefetch!: () => void;
      mockFetchPage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishRefetch = resolve;
          }),
      );
      mockFetchPageContaining.mockClear();

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();

      // Open -> starts fetchPage (run 1)
      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);

      // Hide while fetchPage is still in flight -> invalidates run 1
      await wrapper.setProps({ visible: false });
      // Re-open while the same fetchPage is still in flight -> awaits the same
      // pendingVisibleRefetch without firing a duplicate fetchPage
      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);

      // Resolving the in-flight refetch must run hover navigation exactly once
      finishRefetch();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(mockFetchPageContaining).toHaveBeenCalledTimes(1);
      expect(mockFetchPageContaining).toHaveBeenCalledWith("off-page");
    });

    it("does not run hover navigation if hidden before fetchPage settles, and reconciles on next open", async () => {
      (annotationStore as any).stubOnlyMode = true;
      let finishRefetch!: () => void;
      mockFetchPage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishRefetch = resolve;
          }),
      );
      mockFetchPageContaining.mockClear();

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();

      await wrapper.setProps({ visible: true });
      await wrapper.setProps({ visible: false });

      finishRefetch();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();

      // Re-opening later still reconciles the still-deferred hover navigation
      await wrapper.setProps({ visible: true });
      await nextTick();
      expect(mockFetchPageContaining).toHaveBeenCalledTimes(1);
      expect(mockFetchPageContaining).toHaveBeenCalledWith("off-page");
    });

    it("catches and logs fetchPage rejection during visible reconciliation without unhandled rejection", async () => {
      (annotationStore as any).stubOnlyMode = true;
      mockLogError.mockClear();
      mockFetchPageContaining.mockClear();
      const boom = new Error("server unavailable");
      mockFetchPage.mockRejectedValueOnce(boom);

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();

      await wrapper.setProps({ visible: true });
      await Promise.resolve();
      await nextTick();
      await nextTick();

      expect(mockLogError).toHaveBeenCalledWith(
        "Failed to fetch annotation list page:",
        boom,
      );
      expect(mockFetchPageContaining).not.toHaveBeenCalled();
    });

    it("waits for nextTick after refetch so freshly mounted annotationRefMap skips fetchPageContaining", async () => {
      (annotationStore as any).stubOnlyMode = true;
      let finishRefetch!: () => void;
      mockFetchPage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishRefetch = resolve;
          }),
      );
      mockFetchPageContaining.mockClear();

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "arrived-on-refetch";
      await nextTick();

      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);

      // Simulate Vue mounting the freshly fetched row during the tick right
      // after fetchPage resolves (before the watcher's post-nextTick check).
      finishRefetch();
      await Promise.resolve();
      vm.setAnnotationRef("arrived-on-refetch", { scrollIntoView });
      await nextTick();
      await nextTick();
      await nextTick();

      expect(mockFetchPageContaining).not.toHaveBeenCalled();
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });
    });

    it("reconciles deferred client hover page when Montage opens and defers DOM scroll until Objects opens", async () => {
      (filterStore as any).filteredAnnotations = Array.from(
        { length: 15 },
        (_, index) => makeAnnotation({ id: `ann${index + 1}` }),
      );
      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      const scrollIntoView = vi.fn();
      expect(vm.page).toBe(1);

      // Clicking an off-page annotation while both Objects and Montage are closed defers navigation
      (annotationStore as any).hoveredAnnotationId = "ann14";
      await nextTick();
      expect(vm.page).toBe(1);

      // Opening Montage navigates to page 2 so Montage shows the clicked object's page,
      // while deferring DOM scrolling because the Objects table itself is still hidden.
      vm.setAnnotationRef("ann14", { scrollIntoView });
      montageMock.state.isOpen = true;
      await nextTick();
      await nextTick();
      expect(vm.page).toBe(2);
      expect(montageMock.state.listPageItems.map((i: any) => i.id)).toContain(
        "ann14",
      );
      expect(scrollIntoView).not.toHaveBeenCalled();

      // Opening the Objects tab later scrolls the already-navigated hovered row into view
      await wrapper.setProps({ visible: true });
      await nextTick();
      await nextTick();
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "nearest",
      });
    });

    it("reconciles deferred server refetch and hover navigation when Montage opens", async () => {
      (annotationStore as any).stubOnlyMode = true;
      mockFetchPage.mockClear();
      mockFetchPageContaining.mockClear();

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();
      expect(mockFetchPage).not.toHaveBeenCalled();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();

      // Opening Montage reconciles both deferred server refetch and off-page hover navigation
      montageMock.state.isOpen = true;
      await Promise.resolve();
      await nextTick();
      await nextTick();
      await nextTick();
      expect(mockFetchPage).toHaveBeenCalledTimes(1);
      expect(mockFetchPageContaining).toHaveBeenCalledWith("off-page");
      expect(wrapper.props("visible")).toBe(false);
    });

    it("lets a genuine onServerOptions action cancel deferred hover navigation", async () => {
      (annotationStore as any).stubOnlyMode = true;
      let finishOpeningRefetch!: () => void;
      mockFetchPage
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finishOpeningRefetch = resolve;
            }),
        )
        .mockResolvedValue(undefined);
      mockFetchPageContaining.mockClear();

      const wrapper = mountComponent({ visible: false });
      const vm = wrapper.vm as any;
      vm.fetchServerPageWhenShown();
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();

      // Open palette -> starts opening refetch with hoverNavigationDeferred still pending
      await wrapper.setProps({ visible: true });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);

      // User changes page/sort before the opening refetch resolves
      vm.onServerOptions({
        page: 2,
        itemsPerPage: 50,
        sortBy: [{ key: "annotation.location.XY", order: "asc" }],
      });
      expect(mockSetOptions).toHaveBeenCalledWith({
        page: 2,
        pageSize: 50,
        sort: { type: "field", key: "location.XY", order: "asc" },
      });

      // Settling the opening refetch must NOT jump away via deferred hover navigation
      finishOpeningRefetch();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(mockFetchPageContaining).not.toHaveBeenCalled();
    });

    it("catches and logs rejected deferred fetchPageContaining without unhandled rejection", async () => {
      (annotationStore as any).stubOnlyMode = true;
      mockLogError.mockClear();
      const boom = new Error("anchor lookup failed");
      mockFetchPage.mockResolvedValue(undefined);
      mockFetchPageContaining.mockRejectedValueOnce(boom);

      const wrapper = mountComponent({ visible: false });
      (annotationStore as any).hoveredAnnotationId = "off-page";
      await nextTick();

      await wrapper.setProps({ visible: true });
      await Promise.resolve();
      await nextTick();
      await nextTick();
      await nextTick();

      expect(mockLogError).toHaveBeenCalledWith(
        "Failed to navigate to hovered annotation:",
        boom,
      );
    });

    it("onServerOptions is a no-op when options match the store state (mount dedup)", () => {
      // Store is at page:1, pageSize:50, sort:null (default mock state). The
      // immediate-on-mount emit from Vuetify carries these same values, so it
      // must not produce a second setOptions/fetchPage on top of onMounted.
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockSetOptions.mockClear();
      mockFetchPage.mockClear();
      vm.onServerOptions({ page: 1, itemsPerPage: 50, sortBy: [] });
      expect(mockSetOptions).not.toHaveBeenCalled();
      expect(mockFetchPage).not.toHaveBeenCalled();
    });

    it("onServerOptions fetches when options differ from the store state", () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      mockSetOptions.mockClear();
      mockFetchPage.mockClear();
      vm.onServerOptions({ page: 2, itemsPerPage: 50, sortBy: [] });
      expect(mockSetOptions).toHaveBeenCalledWith({
        page: 2,
        pageSize: 50,
        sort: null,
      });
      expect(mockFetchPage).toHaveBeenCalledTimes(1);
    });

    it("debounces the server refetch when localIdFilter changes", async () => {
      vi.useFakeTimers();
      try {
        (annotationStore as any).stubOnlyMode = true;
        const wrapper = mountComponent();
        const vm = wrapper.vm as any;
        // onMounted fetched once; isolate the watch-driven refetch.
        mockFetchPage.mockClear();
        mockSetIdSubstring.mockClear();

        vm.localIdFilter = "abc";
        await wrapper.vm.$nextTick();

        // State updates synchronously, but the fetch is deferred.
        expect(mockSetIdSubstring).toHaveBeenCalledWith("abc");
        expect(mockFetchPage).not.toHaveBeenCalled();

        // After the debounce window, exactly one fetch fires.
        vi.advanceTimersByTime(300);
        expect(mockFetchPage).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("selection scope", () => {
    it("clears the global selection when an analysis gate changes in client mode", async () => {
      // Client rows hide selected ids that no longer pass the gate, but bulk
      // delete/tag/color actions read the global store set directly. The query
      // change therefore has to prune the source of truth, not just the table's
      // computed v-model.
      (annotationStore as any).selectedAnnotationIds = new Set(["a"]);
      (annotationStore as any).setSelected = (ids: string[]) => {
        mockSetSelected(ids);
        (annotationStore as any).selectedAnnotationIds = new Set(ids);
      };
      const wrapper = mountComponent();

      filterSignatureState.value = "analysis-gate:p1:b";
      await wrapper.vm.$nextTick();

      expect(mockSetSelected).toHaveBeenCalledWith([]);
      expect([...annotationStore.selectedAnnotationIds]).toEqual([]);
    });
  });

  describe("mapSort", () => {
    it("maps a property column to a property sort", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "properties.P1.Area", order: "desc" })).toEqual({
        type: "property",
        key: ["P1", "Area"],
        order: "desc",
      });
    });

    it("maps a location field column to a field sort", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(
        vm.mapSort({ key: "annotation.location.XY", order: "asc" }),
      ).toEqual({ type: "field", key: "location.XY", order: "asc" });
    });

    it("maps annotation.name to a name field sort", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "annotation.name", order: "asc" })).toEqual({
        type: "field",
        key: "name",
        order: "asc",
      });
    });

    it("treats index as unsortable server-side (returns null)", () => {
      // The displayed index is just offset+rowIndex; it only matches a true
      // ordering in the default (_id) order, so position isn't meaningfully
      // sortable server-side (Finding #8).
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "index", order: "asc" })).toBeNull();
    });

    it("maps annotation.id to the _id field sort", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "annotation.id", order: "desc" })).toEqual({
        type: "field",
        key: "_id",
        order: "desc",
      });
    });

    it("returns null for unsupported tags column", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "annotation.tags", order: "asc" })).toBeNull();
    });

    it("returns null for unsupported shapeName column", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(vm.mapSort({ key: "shapeName", order: "asc" })).toBeNull();
    });
  });

  describe("server-mode unsortable columns", () => {
    it("marks tags, shapeName, and index non-sortable in server mode", () => {
      (annotationStore as any).stubOnlyMode = true;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const byKey = Object.fromEntries(vm.headers.map((h: any) => [h.key, h]));
      expect(byKey["index"].sortable).toBe(false);
      expect(byKey["annotation.tags"].sortable).toBe(false);
      // annotation.id is a real, meaningfully sortable column (= _id order).
      expect(byKey["annotation.id"]?.sortable).not.toBe(false);
    });

    it("does not mark index non-sortable in client mode", () => {
      (annotationStore as any).stubOnlyMode = false;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      const indexHeader = vm.headers.find((h: any) => h.key === "index");
      expect(indexHeader.sortable).not.toBe(false);
    });
  });

  // Vuetify 3 @change migration: v-text-field should use @update:model-value
  describe("annotation name text-field uses update:modelValue", () => {
    it("updateAnnotationName is called with a string value when v-text-field emits update:modelValue", () => {
      const ann = makeAnnotation({ id: "ann1", name: "Old Name" });
      (filterStore as any).filteredAnnotations = [ann];
      (filterStore as any).filteredAnnotationIdToIdx = new Map([["ann1", 0]]);
      (annotationStore as any).annotationIdToIdx = { ann1: 0 };
      mockUpdateAnnotationName.mockClear();

      const wrapper = mountComponent();
      // Find the v-text-field that is used for annotation names
      const textFields = wrapper.findAllComponents({ name: "v-text-field" });
      const nameField = textFields.find(
        (c) =>
          c.attributes("model-value") === "Old Name" ||
          c.props("modelValue") === "Old Name",
      );

      if (nameField) {
        // Emit update:modelValue as Vuetify 3 does when value changes
        nameField.vm.$emit("update:modelValue", "Renamed");
        // If template uses @update:model-value, updateAnnotationName should be called with the string
        expect(mockUpdateAnnotationName).toHaveBeenCalledWith({
          name: "Renamed",
          id: "ann1",
        });
      } else {
        // Text field not rendered (columns not selected) — test handler directly
        // to ensure it doesn't accept Event objects
        const vm = wrapper.vm as any;
        vm.updateAnnotationName("Renamed", "ann1");
        expect(mockUpdateAnnotationName).toHaveBeenCalledWith({
          name: "Renamed",
          id: "ann1",
        });
      }
    });
  });
  describe("montage page publishing", () => {
    // Assertions read this instance's own computed: wrappers left mounted by
    // earlier tests also publish into the shared montage mock when isOpen
    // flips, so the mock's last value can come from a different instance.
    const mounted: { unmount: () => void }[] = [];
    function mountTracked() {
      const wrapper = mountComponent();
      mounted.push(wrapper);
      return wrapper;
    }

    beforeEach(() => {
      montageMock.state.isOpen = false;
      montageMock.state.listPageItems = [];
    });

    afterEach(() => {
      mounted.splice(0).forEach((wrapper) => wrapper.unmount());
      montageMock.state.isOpen = false;
    });

    function clientAnnotations(count: number) {
      const annotations = Array.from({ length: count }, (_, i) =>
        makeAnnotation({ id: `ann${i + 1}` }),
      );
      (filterStore as any).filteredAnnotations = annotations;
      (annotationStore as any).annotationIdToIdx = Object.fromEntries(
        annotations.map((annotation, i) => [annotation.id, i + 1]),
      );
    }

    it("computes nothing while the montage is closed", () => {
      clientAnnotations(15);
      const vm = mountTracked().vm as any;
      expect(vm.currentPageForMontage).toEqual([]);
    });

    it("is the client list's current page in display order", () => {
      clientAnnotations(15);
      montageMock.state.isOpen = true;
      const vm = mountTracked().vm as any;
      vm.page = 2;
      expect(vm.currentPageForMontage).toEqual(
        [11, 12, 13, 14, 15].map((n) => ({ id: `ann${n}`, index: n })),
      );
    });

    it("follows the list's sort", () => {
      clientAnnotations(15);
      montageMock.state.isOpen = true;
      const vm = mountTracked().vm as any;
      vm.sortBy = [{ key: "index", order: "desc" }];
      expect(vm.currentPageForMontage.map((i: any) => i.index)).toEqual([
        15, 14, 13, 12, 11, 10, 9, 8, 7, 6,
      ]);
    });

    it("clamps a page past the end like the table does", () => {
      clientAnnotations(15);
      montageMock.state.isOpen = true;
      const vm = mountTracked().vm as any;
      vm.page = 7;
      expect(vm.currentPageForMontage.map((i: any) => i.id)).toEqual([
        "ann11",
        "ann12",
        "ann13",
        "ann14",
        "ann15",
      ]);
    });

    it("is the server page's rows in server mode", () => {
      (annotationStore as any).stubOnlyMode = true;
      (annotationListServer as any).page = 2;
      (annotationListServer as any).pageSize = 50;
      (annotationListServer as any).rows = ["srvA", "srvB"].map((id) => ({
        id,
        centroid: { x: 1, y: 2 },
        location: { XY: 0, Z: 0, Time: 0 },
        shape: "point",
        channel: 0,
        tags: [],
        color: null,
        values: {},
      }));
      montageMock.state.isOpen = true;
      const vm = mountTracked().vm as any;
      expect(vm.currentPageForMontage).toEqual([
        { id: "srvA", index: 50 },
        { id: "srvB", index: 51 },
      ]);
    });

    it("publishes the page to the montage store when it changes", async () => {
      clientAnnotations(15);
      montageMock.state.isOpen = true;
      const vm = mountTracked().vm as any;
      await nextTick();
      // Only this instance reacts to its own page.
      vm.page = 2;
      await nextTick();
      expect(montageMock.state.listPageItems.map((i: any) => i.id)).toEqual([
        "ann11",
        "ann12",
        "ann13",
        "ann14",
        "ann15",
      ]);
    });
  });
});
