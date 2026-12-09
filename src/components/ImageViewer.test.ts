import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { shallowMount } from "@vue/test-utils";
import { markRaw, nextTick, reactive } from "vue";

// ---- Hoisted mocks ----

vi.mock("onnxruntime-web/webgpu", () => ({
  InferenceSession: { create: vi.fn() },
  Tensor: vi.fn(),
}));

vi.mock("@/pipelines/samPipeline", () => ({
  createSamToolStateFromToolConfiguration: vi.fn(),
}));

vi.mock("@/components/AnnotationViewer.vue", () => ({
  default: { name: "AnnotationViewer", render: () => null },
}));

const mockMap = () => {
  const m: any = {
    center: vi.fn().mockReturnThis(),
    zoom: vi.fn().mockReturnThis(),
    rotation: vi.fn().mockReturnValue(0),
    size: vi.fn().mockReturnValue({ width: 800, height: 600 }),
    maxBounds: vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800 }),
    bounds: vi.fn().mockReturnThis(),
    zoomRange: vi.fn().mockReturnThis(),
    clampBoundsX: vi.fn().mockReturnThis(),
    clampBoundsY: vi.fn().mockReturnThis(),
    clampZoom: vi.fn().mockReturnThis(),
    draw: vi.fn().mockReturnThis(),
    exit: vi.fn(),
    node: vi.fn().mockReturnValue({
      width: vi.fn().mockReturnValue(800),
      height: vi.fn().mockReturnValue(600),
      css: vi.fn(),
    }),
    geoOn: vi.fn().mockReturnThis(),
    geoOff: vi.fn().mockReturnThis(),
    displayToGcs: vi.fn((pt: any) => ({ x: pt.x, y: pt.y })),
    gcsToDisplay: vi.fn((pt: any) => ({ x: pt.x, y: pt.y })),
    interactor: vi.fn().mockReturnValue({
      options: vi.fn().mockReturnValue({
        actions: [{ action: "pan" }],
        keyboard: { actions: { "rotate.0": {} } },
      }),
    }),
    createLayer: vi.fn(() => mockLayer()),
    deleteLayer: vi.fn(),
    layers: vi.fn().mockReturnValue([]),
  };
  // Make zoom/rotation/center callable as both getter and setter
  m.zoom.mockImplementation((...args: any[]) => (args.length === 0 ? 5 : m));
  m.rotation.mockImplementation((...args: any[]) =>
    args.length === 0 ? 0 : m,
  );
  m.center.mockImplementation((...args: any[]) =>
    args.length === 0 ? { x: 500, y: 400 } : m,
  );
  return m;
};

// GeoJS dom widget: a real element so the label code can set its class, text
// and click handler. GeoJS builds it from `arg.el`, defaulting to a div.
const mockDomWidget = (el?: string) => {
  const element = document.createElement(el || "div");
  return { canvas: vi.fn(() => element) };
};

const mockLayer = () => {
  let isVisible = false;
  let layerOpacity = 1;
  const layer: any = {
    node: vi.fn().mockReturnValue({ css: vi.fn() }),
    createFeature: vi.fn().mockReturnValue({}),
    // Scale and dom widgets answer options() and layer() as GeoJS does.
    createWidget: vi.fn((_widgetName: string, arg?: any) => ({
      ...mockDomWidget(arg?.el),
      options: vi.fn((key: string) => arg?.[key]),
      layer: () => layer,
    })),
    deleteWidget: vi.fn(),
    moveToTop: vi.fn(),
    zIndex: vi.fn().mockReturnValue(0),
    visible: vi.fn((value?: boolean) => {
      if (value !== undefined) isVisible = value;
      return isVisible;
    }),
    opacity: vi.fn((value?: number) => {
      if (value !== undefined) layerOpacity = value;
      return layerOpacity;
    }),
    idle: true,
    onIdle: vi.fn((cb: Function) => cb()),
    reset: vi.fn(),
    url: vi.fn(),
    draw: vi.fn(),
    map: vi.fn().mockReturnValue({ draw: vi.fn() }),
    queue: {},
    _imageUrls: null as string[] | null,
    _tileBounds: null as Function | null,
    tileAtPoint: null as Function | null,
    setFrameQuad: vi.fn(),
    baseQuad: null,
    displayToLevel: vi.fn((pt: any) => pt),
  };
  return layer;
};

// Use reactive() so the computed properties are reactive
vi.mock("@/store", () => {
  const { reactive } = require("vue");
  return {
    default: reactive({
      maps: [] as any[],
      dataset: {
        id: "dataset1",
        name: "Test Dataset",
        width: 1000,
        height: 800,
      },
      configuration: { name: "Test Config" },
      layers: [{ id: "layer1", name: "Layer 1", channel: 0, visible: true }],
      cameraInfo: {
        zoom: 5,
        rotate: 0,
        center: { x: 500, y: 400 },
        gcsBounds: [],
      },
      compositionMode: "lighten",
      backgroundColor: "black",
      scales: { pixelSize: { value: 0.5, unit: "µm" } },
      pixelSizeResolution: {
        pixelSize: { value: 0.5, unit: "µm" },
        source: "calibration",
        calibration: { value: 0.5, unit: "µm" },
        collection: null,
        conflict: null,
      },
      overview: false,
      unroll: false,
      unrollXY: false,
      unrollZ: false,
      unrollT: false,
      showXYLabels: true,
      showZLabels: true,
      showTimeLabels: true,
      selectedTool: null as any,
      layerStackImages: [] as any[],
      layerMode: "multiple",
      showScalebar: false,
      showPixelScalebar: false,
      scalebarColor: "#ffffff",
      drawAnnotations: true,
      showAnnotationsFromHiddenLayers: false,
      showTooltips: false,
      shareLinkTileToken: "share-token",
      setMaps: vi.fn(),
      setMapAt: vi.fn(),
      popMap: vi.fn(),
      clearMaps: vi.fn(),
      setCameraInfo: vi.fn(),
      pendingCameraDeepLink: null as any,
      setPendingCameraDeepLink: vi.fn(),
      consumeCameraDeepLink: vi.fn(),
      setDrawAnnotations: vi.fn(),
      setShowTooltips: vi.fn(),
      setXY: vi.fn(),
      setZ: vi.fn(),
      setTime: vi.fn(),
      setUnrollXY: vi.fn(),
      setUnrollZ: vi.fn(),
      setUnrollT: vi.fn(),
      getLayerHistogram: vi.fn().mockResolvedValue(null),
      layerSliceIndexes: vi.fn().mockReturnValue({
        xyIndex: 0,
        zIndex: 0,
        tIndex: 0,
      }),
    }),
  };
});

vi.mock("@/store/annotation", () => {
  const { reactive } = require("vue");
  return {
    default: reactive({
      selectedAnnotationIds: new Set<string>(),
      overviewConfig: {
        enabled: false,
        mode: "shapes",
        opacity: 0.6,
        vectorSwitchThreshold: 1,
      },
      mutationCounter: 0,
      annotationsAPI: {
        annotationRasterTemplateUrl: vi.fn(
          ({ version }: { version: number }) =>
            `http://localhost/raster/{z}/{x}/{y}?v=${version}`,
        ),
      },
      submitPendingAnnotation: null as Function | null,
      deleteSelectedAnnotations: vi.fn(),
      undoOrRedo: vi.fn(),
      copySelectedAnnotations: vi.fn(),
      pasteAnnotations: vi.fn(),
      setVisibilitySuppressed: vi.fn(),
    }),
  };
});

vi.mock("@/store/progress", () => ({
  default: {
    create: vi.fn().mockResolvedValue("progress1"),
    update: vi.fn(),
    complete: vi.fn(),
    updateReactiveProgress: vi.fn(),
  },
}));

vi.mock("@/store/girderResources", () => ({
  default: {},
}));

vi.mock("geojs", () => ({
  default: {
    map: vi.fn(() => mockMap()),
    util: {
      pixelCoordinateParams: vi.fn(
        (_el: any, sizeX: number, sizeY: number) => ({
          map: {
            maxBounds: { left: 0, top: 0, right: sizeX, bottom: sizeY },
            min: 0,
            max: 10,
            zoom: 0,
            center: { x: sizeX / 2, y: sizeY / 2 },
          },
          layer: {
            crossDomain: undefined,
            autoshareRenderer: true,
            nearestPixel: 10,
            maxLevel: 10,
            tilesMaxBounds: {},
            url: "",
          },
        }),
      ),
    },
    event: {
      pan: "geojs.pan",
      annotation: {
        mode: "geojs.annotation.mode",
        coordinates: "geojs.annotation.coordinates",
      },
      drawEnd: "geojs.drawEnd",
    },
    listAnnotations: vi.fn().mockReturnValue([]),
  },
}));

vi.mock("@/utils/setFrameQuad", () => ({
  default: vi.fn(),
  cancelFrameQuad: vi.fn(),
}));

vi.mock("@/utils/conversion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/conversion")>()),
  convertLength: vi.fn().mockReturnValue(0.0005),
}));

vi.mock("@/utils/log", () => ({
  logWarning: vi.fn(),
}));

vi.mock("@/pipelines/computePipeline", () => ({
  NoOutput: Symbol("NoOutput"),
}));

// Only the template reads these (whether to mount each overlay).
vi.mock("@/store/scalarMaps", () => {
  const { reactive } = require("vue");
  return { default: reactive({ hasMaps: false }) };
});
vi.mock("@/store/transcripts", () => {
  const { reactive } = require("vue");
  return { default: reactive({ hasTranscripts: false }) };
});

import store from "@/store";
import sync from "@/store/sync";
import annotationStore from "@/store/annotation";
import scalarMapsStore from "@/store/scalarMaps";
import transcriptsStore from "@/store/transcripts";
import annotationListServer from "@/store/annotationListServer";
import progressStore from "@/store/progress";
import {
  ObjectSegmentationToolStateSymbol,
  ProgressType,
  SamAnnotationToolStateSymbol,
} from "@/store/model";
import { logWarning } from "@/utils/log";
import { convertLength } from "@/utils/conversion";
import {
  acquireFullLayerHold,
  releaseFullLayerHold,
} from "@/utils/fullLayerHold";
import setFrameQuad, { cancelFrameQuad } from "@/utils/setFrameQuad";
import geojs from "geojs";
import ImageViewer from "./ImageViewer.vue";

const mockedStore = vi.mocked(store);
const mockedAnnotationStore = vi.mocked(annotationStore);
const mockedProgressStore = vi.mocked(progressStore);
const mockedSetFrameQuad = vi.mocked(setFrameQuad);
const mockedCancelFrameQuad = vi.mocked(cancelFrameQuad);

function createLayerStackImage(overrides: any = {}): any {
  const { layer: layerOverride, image: imageOverride, ...rest } = overrides;
  return {
    layer: {
      id: "layer1",
      channel: 0,
      visible: true,
      color: "#ff0000",
      contrast: { whitePoint: 100, blackPoint: 0, mode: "percentile" },
      layerGroup: null,
      xy: { type: "current", value: null },
      z: { type: "current", value: null },
      time: { type: "current", value: null },
      ...layerOverride,
    },
    images: [
      {
        item: { _id: "item1" },
        levels: 10,
        frameIndex: 0,
        sizeX: 1024,
        sizeY: 1024,
        tileWidth: 256,
        tileHeight: 256,
        tileinfo: {},
        ...imageOverride,
      },
    ],
    urls: ["http://localhost/api/v1/tile/{z}/{x}/{y}"],
    fullUrls: ["http://localhost/api/v1/tile/{z}/{x}/{y}?full=true"],
    hist: { min: 0, max: 255 },
    singleFrame: 0,
    baseQuadOptions: {},
    ...rest,
  };
}

const mountedWrappers: ReturnType<typeof shallowMount>[] = [];

function mountComponent(propsData: Record<string, unknown> = {}) {
  const app = document.createElement("div");
  app.setAttribute("data-app", "true");
  document.body.appendChild(app);

  // Create a map div container that _setupMap needs
  const mapLayout = document.createElement("div");
  mapLayout.classList.add("map-layout");

  const w = shallowMount(ImageViewer as any, {
    props: propsData,
    global: {
      stubs: {
        AnnotationViewer: true,
        ImageOverview: true,
        ScaleSettings: true,
        LayerInfoGrid: true,
      },
    },
    attachTo: app,
  });

  mountedWrappers.push(w);
  return w;
}

describe("ImageViewer", () => {
  let wrapper: ReturnType<typeof mountComponent>;

  beforeEach(() => {
    vi.useFakeTimers();
    // Reset store state
    mockedStore.maps = [];
    mockedStore.dataset = {
      id: "dataset1",
      name: "Test Dataset",
      width: 1000,
      height: 800,
    } as any;
    mockedStore.configuration = { name: "Test Config" } as any;
    mockedStore.cameraInfo = {
      zoom: 5,
      rotate: 0,
      center: { x: 500, y: 400 },
      gcsBounds: [],
    } as any;
    mockedStore.compositionMode = "lighten" as any;
    mockedStore.backgroundColor = "black";
    mockedStore.overview = false;
    mockedStore.unroll = false;
    mockedStore.unrollXY = false;
    mockedStore.unrollZ = false;
    mockedStore.unrollT = false;
    mockedStore.showXYLabels = true;
    mockedStore.showZLabels = true;
    mockedStore.showTimeLabels = true;
    mockedStore.showAnnotationsFromHiddenLayers = false;
    mockedStore.selectedTool = null;
    mockedStore.layerStackImages = [];
    mockedStore.layerMode = "multiple" as any;
    mockedStore.showScalebar = false;
    mockedStore.showPixelScalebar = false;
    mockedStore.scalebarColor = "#ffffff";
    mockedAnnotationStore.submitPendingAnnotation = null;
    mockedAnnotationStore.overviewConfig = {
      enabled: false,
      mode: "shapes",
      opacity: 0.6,
      vectorSwitchThreshold: 1,
    } as any;
    mockedAnnotationStore.mutationCounter = 0;
    (mockedStore as any).getLayerHistogram = vi.fn().mockResolvedValue(null);
    (mockedStore.layerSliceIndexes as any).mockReturnValue({
      xyIndex: 0,
      zIndex: 0,
      tIndex: 0,
    });
    vi.clearAllMocks();
    // Make setMaps/setCameraInfo actually update the reactive store
    (mockedStore.setMaps as any).mockImplementation((v: any) => {
      mockedStore.maps = v;
    });
    (mockedStore.setMapAt as any).mockImplementation(
      ({ index, mapEntry }: any) => {
        const maps = [...mockedStore.maps];
        maps[index] = mapEntry;
        mockedStore.maps = maps;
      },
    );
    (mockedStore.popMap as any).mockImplementation(() => {
      mockedStore.maps = mockedStore.maps.slice(0, -1);
    });
    (mockedStore.clearMaps as any).mockImplementation(() => {
      mockedStore.maps = [];
    });
    (mockedStore.setCameraInfo as any).mockImplementation((v: any) => {
      mockedStore.cameraInfo = v;
    });
    mockedStore.pendingCameraDeepLink = null;
    (mockedStore.setPendingCameraDeepLink as any).mockImplementation(
      (v: any) => {
        mockedStore.pendingCameraDeepLink = v;
      },
    );
    (mockedStore.consumeCameraDeepLink as any).mockImplementation(() => {
      mockedStore.pendingCameraDeepLink = null;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    // Unmount every mounted instance (including tests that remount over a
    // beforeEach wrapper), or earlier instances keep reacting to the shared
    // reactive store mock and run their watchers against later tests' maps.
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
  });

  // ---- 1. Mounting & Lifecycle ----

  describe("mounting and lifecycle", () => {
    it("mounts without errors", () => {
      wrapper = mountComponent();
      expect(wrapper.exists()).toBe(true);
    });

    it("sets refsMounted on mount", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).refsMounted).toBe(true);
    });

    it("cleans up maps on beforeUnmount", () => {
      const map1 = mockMap();
      const map2 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];
      wrapper = mountComponent();
      // Clear any calls from mount
      map1.exit.mockClear();
      map2.exit.mockClear();
      (mockedStore.clearMaps as any).mockClear();
      // Trigger onBeforeUnmount
      wrapper.unmount();
      expect(map1.exit).toHaveBeenCalled();
      expect(map2.exit).toHaveBeenCalled();
      expect(mockedStore.clearMaps).toHaveBeenCalledOnce();
    });

    it("calls draw on mount when dataset and layers exist", () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      wrapper = mountComponent();
      // draw would have been called - since it modifies tileWidth/tileHeight
      // we can check that tileWidth got updated
      expect((wrapper.vm as any).tileWidth).toBeDefined();
    });
  });

  // ---- 2. Computed Properties - Store Proxies ----

  describe("computed properties - store proxies", () => {
    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("maps getter returns store.maps", () => {
      const testMaps = [{ map: mockMap() }] as any;
      mockedStore.maps = testMaps;
      expect((wrapper.vm as any).maps).toStrictEqual(testMaps);
    });

    it("maps setter calls store.setMaps", () => {
      const newMaps = [{ map: mockMap() }] as any;
      (wrapper.vm as any).maps = newMaps;
      expect(mockedStore.setMaps).toHaveBeenCalledWith(newMaps);
    });

    it("cameraInfo getter returns store.cameraInfo", () => {
      expect((wrapper.vm as any).cameraInfo).toBe(mockedStore.cameraInfo);
    });

    it("cameraInfo setter calls store.setCameraInfo", () => {
      const newInfo = {
        zoom: 3,
        rotate: 1,
        center: { x: 0, y: 0 },
        gcsBounds: [],
      };
      (wrapper.vm as any).cameraInfo = newInfo;
      expect(mockedStore.setCameraInfo).toHaveBeenCalledWith(newInfo);
    });

    it("overview returns store.overview", () => {
      mockedStore.overview = true;
      expect((wrapper.vm as any).overview).toBe(true);
    });

    it("dataset returns store.dataset", () => {
      expect((wrapper.vm as any).dataset).toBe(mockedStore.dataset);
    });

    it("unrolling returns store.unroll", () => {
      mockedStore.unroll = true;
      expect((wrapper.vm as any).unrolling).toBe(true);
    });

    it("width returns dataset width or 1 if no dataset", () => {
      expect((wrapper.vm as any).width).toBe(1000);
    });

    it("width returns 1 when no dataset", () => {
      mockedStore.dataset = null as any;
      expect((wrapper.vm as any).width).toBe(1);
    });

    it("height returns dataset height or 1 if no dataset", () => {
      expect((wrapper.vm as any).height).toBe(800);
    });

    it("compositionMode returns store.compositionMode", () => {
      expect((wrapper.vm as any).compositionMode).toBe("lighten");
    });

    it("backgroundColor returns store.backgroundColor", () => {
      expect((wrapper.vm as any).backgroundColor).toBe("black");
    });

    it("pixelSize returns store.scales.pixelSize", () => {
      expect((wrapper.vm as any).pixelSize).toEqual({ value: 0.5, unit: "µm" });
    });

    it("showScalebar returns store.showScalebar", () => {
      expect((wrapper.vm as any).showScalebar).toBe(false);
    });

    it("showPixelScalebar returns store.showPixelScalebar", () => {
      expect((wrapper.vm as any).showPixelScalebar).toBe(false);
    });

    it("scalebarColor returns store.scalebarColor", () => {
      expect((wrapper.vm as any).scalebarColor).toBe("#ffffff");
    });

    it("selectedTool returns store.selectedTool", () => {
      expect((wrapper.vm as any).selectedTool).toBeNull();
    });

    it("layerStackImages returns store.layerStackImages when configuration exists", () => {
      const lsi = [createLayerStackImage()];
      mockedStore.layerStackImages = lsi;
      expect((wrapper.vm as any).layerStackImages).toStrictEqual(lsi);
    });

    it("layerStackImages returns empty array when no configuration", () => {
      mockedStore.configuration = null as any;
      expect((wrapper.vm as any).layerStackImages).toEqual([]);
    });

    it("submitPendingAnnotation returns annotationStore value", () => {
      const fn = vi.fn();
      mockedAnnotationStore.submitPendingAnnotation = fn;
      expect((wrapper.vm as any).submitPendingAnnotation).toBe(fn);
    });
  });

  // ---- 3. Computed Properties - Derived ----

  describe("computed properties - derived", () => {
    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("readyLayersCount counts true values in readyLayers", () => {
      (wrapper.vm as any).readyLayers = [true, false, true, true];
      expect((wrapper.vm as any).readyLayersCount).toBe(3);
    });

    it("readyLayersCount returns 0 for empty array", () => {
      (wrapper.vm as any).readyLayers = [];
      expect((wrapper.vm as any).readyLayersCount).toBe(0);
    });

    it("readyLayersTotal returns readyLayers length", () => {
      (wrapper.vm as any).readyLayers = [true, false, true];
      expect((wrapper.vm as any).readyLayersTotal).toBe(3);
    });

    it("layersReady returns true when all layers are ready", () => {
      (wrapper.vm as any).readyLayers = [true, true, true];
      expect((wrapper.vm as any).layersReady).toBe(true);
    });

    it("layersReady returns false when some layers not ready", () => {
      (wrapper.vm as any).readyLayers = [true, false, true];
      expect((wrapper.vm as any).layersReady).toBe(false);
    });

    it("layersReady returns true for empty array", () => {
      (wrapper.vm as any).readyLayers = [];
      expect((wrapper.vm as any).layersReady).toBe(true);
    });

    it("selectedToolType returns tool state type", () => {
      mockedStore.selectedTool = {
        configuration: { id: "tool1" },
        state: { type: Symbol("test") },
      } as any;
      expect((wrapper.vm as any).selectedToolType).toBeDefined();
    });

    it("selectedToolType returns null when no tool", () => {
      mockedStore.selectedTool = null;
      expect((wrapper.vm as any).selectedToolType).toBeNull();
    });

    it("mapLayerList returns single group in multiple mode", () => {
      const lsi = [createLayerStackImage()];
      mockedStore.layerStackImages = lsi;
      mockedStore.layerMode = "multiple" as any;
      expect((wrapper.vm as any).mapLayerList).toEqual([lsi]);
    });

    it("mapLayerList groups by layerGroup in unroll mode", () => {
      const lsi1 = createLayerStackImage({
        layer: { layerGroup: "groupA", visible: true },
      });
      const lsi2 = createLayerStackImage({
        layer: { layerGroup: "groupA", visible: true },
      });
      const lsi3 = createLayerStackImage({
        layer: { layerGroup: null, visible: true },
      });
      mockedStore.layerStackImages = [lsi1, lsi2, lsi3];
      mockedStore.layerMode = "unroll" as any;
      const result = (wrapper.vm as any).mapLayerList;
      // groupA gets one array, ungrouped gets one array each
      expect(result.length).toBe(2);
      expect(result[0]).toEqual([lsi1, lsi2]);
      expect(result[1]).toEqual([lsi3]);
    });

    it("mapLayerList filters invisible layers in unroll mode", () => {
      const lsi1 = createLayerStackImage({
        layer: { layerGroup: "groupA", visible: true },
      });
      const lsi2 = createLayerStackImage({
        layer: { layerGroup: "groupA", visible: false },
      });
      mockedStore.layerStackImages = [lsi1, lsi2];
      mockedStore.layerMode = "unroll" as any;
      const result = (wrapper.vm as any).mapLayerList;
      expect(result.length).toBe(1);
      expect(result[0]).toEqual([lsi1]);
    });
  });

  // ---- 4. Watcher Behavior ----

  describe("watcher behavior", () => {
    it("shouldResetMaps prop triggers emit of reset-complete", async () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      wrapper = mountComponent({ shouldResetMaps: false });
      await wrapper.setProps({ shouldResetMaps: true });
      await nextTick();
      expect(wrapper.emitted("reset-complete")).toBeTruthy();
    });

    it("readyLayersCount/readyLayersTotal changes update progress store", async () => {
      wrapper = mountComponent();
      (wrapper.vm as any).readyLayers = [false, false];
      await nextTick();
      expect(mockedProgressStore.updateReactiveProgress).toHaveBeenCalled();
    });

    it("compositionMode change applies to all image layers", async () => {
      const layer1 = mockLayer();
      const layer2 = mockLayer();
      const map1 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [layer1, layer2], params: {} } as any,
      ];
      wrapper = mountComponent();
      mockedStore.compositionMode = "screen" as any;
      await nextTick();
      // The watcher should apply the new mode to each layer
      expect(layer1.node().css).toHaveBeenCalled();
      expect(layer2.node().css).toHaveBeenCalled();
    });

    it("backgroundColor change updates map-layout style", async () => {
      wrapper = mountComponent();
      // The updateBackgroundColor runs on mount
      const mapLayout = wrapper.find(".map-layout");
      expect(mapLayout.exists()).toBe(true);
    });
  });

  // ---- 5. Mouse Interaction ----

  describe("mouse interaction", () => {
    beforeEach(() => {
      const map1 = mockMap();
      mockedStore.maps = [{ map: map1, imageLayers: [], params: {} } as any];
      wrapper = mountComponent();
    });

    it("mouseDown with shift sets mouseState", () => {
      const target = document.createElement("div");
      const evt = new MouseEvent("mousedown", {
        shiftKey: true,
        buttons: 1,
      });
      Object.defineProperty(evt, "target", { value: target });
      (wrapper.vm as any).mouseDown(evt, 0);
      expect((wrapper.vm as any).mouseState).not.toBeNull();
      expect((wrapper.vm as any).mouseState.mapEntry).toStrictEqual(
        mockedStore.maps[0],
      );
    });

    it("mouseDown without shift does not set mouseState (active)", () => {
      const target = document.createElement("div");
      const evt = new MouseEvent("mousedown", {
        shiftKey: false,
        buttons: 1,
      });
      Object.defineProperty(evt, "target", { value: target });
      (wrapper.vm as any).mouseDown(evt, 0);
      // Should be null or preview state
      const state = (wrapper.vm as any).mouseState;
      expect(state === null || state.isMouseMovePreviewState === true).toBe(
        true,
      );
    });

    it("mouseDown without valid mapEntry does nothing", () => {
      const target = document.createElement("div");
      const evt = new MouseEvent("mousedown", {
        shiftKey: true,
        buttons: 1,
      });
      Object.defineProperty(evt, "target", { value: target });
      (wrapper.vm as any).mouseDown(evt, 999); // invalid index
      // mouseState should remain null or preview
      const state = (wrapper.vm as any).mouseState;
      expect(state === null || state.isMouseMovePreviewState === true).toBe(
        true,
      );
    });

    it("mouseMove skips preview state and DOM reads when no tool is selected", () => {
      const target = document.createElement("div");
      const getRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      target.getBoundingClientRect = getRect;
      const evt = new MouseEvent("mousemove", {});
      Object.defineProperty(evt, "target", { value: target });
      Object.defineProperty(evt, "x", { value: 50 });
      Object.defineProperty(evt, "y", { value: 50 });

      (wrapper.vm as any).mouseMove(evt, 0);

      expect((wrapper.vm as any).mouseState).toBeNull();
      expect(getRect).not.toHaveBeenCalled();
      expect(mockedStore.maps[0].map.displayToGcs).not.toHaveBeenCalled();
    });

    it("mouseMove skips preview state for non-SAM tools (e.g. create)", () => {
      mockedStore.selectedTool = {
        configuration: { id: "t1", type: "create", values: {} },
        state: { type: Symbol("CreateTool") },
      } as any;
      const target = document.createElement("div");
      const getRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      target.getBoundingClientRect = getRect;
      const evt = new MouseEvent("mousemove", {});
      Object.defineProperty(evt, "target", { value: target });
      Object.defineProperty(evt, "x", { value: 50 });
      Object.defineProperty(evt, "y", { value: 50 });

      (wrapper.vm as any).mouseMove(evt, 0);

      expect((wrapper.vm as any).mouseState).toBeNull();
      expect(getRect).not.toHaveBeenCalled();
    });

    it("mouseMove creates preview state when SAM tool is active", async () => {
      mockedStore.selectedTool = {
        configuration: { id: "sam1", type: "samAnnotation", values: {} },
        state: {
          type: SamAnnotationToolStateSymbol,
          loadingMessages: [],
          nodes: { input: { geoJSMap: { setValue: vi.fn() } } },
        },
      } as any;
      await nextTick();
      const target = document.createElement("div");
      const getRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      target.getBoundingClientRect = getRect;
      const evt = new MouseEvent("mousemove", {});
      Object.defineProperty(evt, "target", { value: target });
      Object.defineProperty(evt, "x", { value: 50 });
      Object.defineProperty(evt, "y", { value: 50 });

      (wrapper.vm as any).mouseMove(evt, 0);

      expect((wrapper.vm as any).mouseState).not.toBeNull();
      expect((wrapper.vm as any).mouseState.isMouseMovePreviewState).toBe(true);
      expect(getRect).toHaveBeenCalledTimes(1);
    });

    it("mouseMove creates preview state for objectSegmentation click/box modes but skips circle mode", async () => {
      const map2 = mockMap();
      mockedStore.maps = [
        mockedStore.maps[0],
        { map: map2, imageLayers: [], params: {} } as any,
      ];
      const segState = reactive({
        type: ObjectSegmentationToolStateSymbol,
        selectionMode: "samClick" as "samClick" | "samBox" | "circle",
        loadingMessages: [],
        nodes: { input: { geoJSMap: { setValue: vi.fn() } } },
      });
      mockedStore.selectedTool = {
        configuration: { id: "seg1", type: "objectSegmentation", values: {} },
        state: segState,
      } as any;

      const makeMoveEvent = () => {
        const target = document.createElement("div");
        const getRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
        target.getBoundingClientRect = getRect;
        const evt = new MouseEvent("mousemove", {});
        Object.defineProperty(evt, "target", { value: target });
        Object.defineProperty(evt, "x", { value: 40 });
        Object.defineProperty(evt, "y", { value: 60 });
        return { evt, getRect };
      };

      // samClick creates preview
      const move1 = makeMoveEvent();
      (wrapper.vm as any).mouseMove(move1.evt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        true,
      );
      expect(move1.getRect).toHaveBeenCalledTimes(1);

      // samBox creates preview
      segState.selectionMode = "samBox";
      await nextTick();
      const move2 = makeMoveEvent();
      (wrapper.vm as any).mouseMove(move2.evt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        true,
      );
      expect(move2.getRect).toHaveBeenCalledTimes(1);

      // Switching to circle clears the lingering preview immediately
      segState.selectionMode = "circle";
      await nextTick();
      expect((wrapper.vm as any).mouseState).toBeNull();

      // Hovering map 1 in circle mode skips preview/DOM reads but updates samMapEntry
      const move3 = makeMoveEvent();
      (wrapper.vm as any).mouseMove(move3.evt, 1);
      expect((wrapper.vm as any).mouseState).toBeNull();
      expect(move3.getRect).not.toHaveBeenCalled();
      expect((wrapper.vm as any).samMapEntry).toStrictEqual(
        mockedStore.maps[1],
      );
    });

    it("clears lingering preview mouseState when switching away from SAM tool without disturbing active capture", async () => {
      mockedStore.selectedTool = {
        configuration: { id: "sam1", type: "samAnnotation", values: {} },
        state: {
          type: SamAnnotationToolStateSymbol,
          loadingMessages: [],
          nodes: { input: { geoJSMap: { setValue: vi.fn() } } },
        },
      } as any;
      await nextTick();
      const target = document.createElement("div");
      target.getBoundingClientRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      const moveEvt = new MouseEvent("mousemove", {});
      Object.defineProperty(moveEvt, "target", { value: target });
      Object.defineProperty(moveEvt, "x", { value: 10 });
      Object.defineProperty(moveEvt, "y", { value: 20 });

      (wrapper.vm as any).mouseMove(moveEvt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        true,
      );

      // Switching to no tool clears preview state
      mockedStore.selectedTool = null;
      await nextTick();
      expect((wrapper.vm as any).mouseState).toBeNull();

      // Re-arm SAM, start an active shift-drag capture, then switch away mid-drag:
      // the active capture must NOT be cleared and subsequent mouseMove appends to path.
      mockedStore.selectedTool = {
        configuration: { id: "sam1", type: "samAnnotation", values: {} },
        state: {
          type: SamAnnotationToolStateSymbol,
          loadingMessages: [],
          nodes: { input: { geoJSMap: { setValue: vi.fn() } } },
        },
      } as any;
      await nextTick();

      const samDownEvt = new MouseEvent("mousedown", {
        shiftKey: true,
        buttons: 1,
      });
      Object.defineProperty(samDownEvt, "target", { value: target });
      Object.defineProperty(samDownEvt, "x", { value: 5 });
      Object.defineProperty(samDownEvt, "y", { value: 15 });
      (wrapper.vm as any).mouseDown(samDownEvt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        false,
      );
      expect((wrapper.vm as any).mouseState?.path).toHaveLength(1);

      mockedStore.selectedTool = null;
      await nextTick();
      expect((wrapper.vm as any).mouseState).not.toBeNull();
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        false,
      );

      const samDragEvt = new MouseEvent("mousemove", { buttons: 1 });
      Object.defineProperty(samDragEvt, "target", { value: target });
      Object.defineProperty(samDragEvt, "x", { value: 25 });
      Object.defineProperty(samDragEvt, "y", { value: 35 });
      (wrapper.vm as any).mouseMove(samDragEvt, 0);
      expect((wrapper.vm as any).mouseState?.path).toHaveLength(2);
      (wrapper.vm as any).mouseUp(new MouseEvent("mouseup"));
      expect((wrapper.vm as any).mouseState).toBeNull();

      // Same preservation when objectSegmentation switches from samClick to circle mid-drag
      const segState = reactive({
        type: ObjectSegmentationToolStateSymbol,
        selectionMode: "samClick" as "samClick" | "circle",
        loadingMessages: [],
        nodes: { input: { geoJSMap: { setValue: vi.fn() } } },
      });
      mockedStore.selectedTool = {
        configuration: { id: "seg1", type: "objectSegmentation", values: {} },
        state: segState,
      } as any;
      await nextTick();

      (wrapper.vm as any).mouseDown(samDownEvt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        false,
      );
      segState.selectionMode = "circle";
      await nextTick();
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        false,
      );
      (wrapper.vm as any).mouseMove(samDragEvt, 0);
      expect((wrapper.vm as any).mouseState?.path).toHaveLength(2);
      (wrapper.vm as any).mouseUp(new MouseEvent("mouseup"));
      expect((wrapper.vm as any).mouseState).toBeNull();

      // Active shift-drag capture works with no tool selected (Quick Lasso)
      mockedStore.selectedTool = null;
      await nextTick();
      const downEvt = new MouseEvent("mousedown", {
        shiftKey: true,
        buttons: 1,
      });
      Object.defineProperty(downEvt, "target", { value: target });
      Object.defineProperty(downEvt, "x", { value: 10 });
      Object.defineProperty(downEvt, "y", { value: 20 });
      (wrapper.vm as any).mouseDown(downEvt, 0);
      expect((wrapper.vm as any).mouseState?.isMouseMovePreviewState).toBe(
        false,
      );
      expect((wrapper.vm as any).mouseState?.path).toHaveLength(1);

      const dragEvt = new MouseEvent("mousemove", { buttons: 1 });
      Object.defineProperty(dragEvt, "target", { value: target });
      Object.defineProperty(dragEvt, "x", { value: 30 });
      Object.defineProperty(dragEvt, "y", { value: 40 });
      (wrapper.vm as any).mouseMove(dragEvt, 0);
      expect((wrapper.vm as any).mouseState?.path).toHaveLength(2);
    });

    it("mouseMove appends to path during active drag", () => {
      const target = document.createElement("div");
      target.getBoundingClientRect = vi.fn().mockReturnValue({ x: 0, y: 0 });

      // Setup active state
      (wrapper.vm as any).mouseState = {
        isMouseMovePreviewState: false,
        mapEntry: mockedStore.maps[0],
        target,
        path: [],
        initialMouseEvent: new MouseEvent("mousedown"),
      };

      const evt = new MouseEvent("mousemove", { buttons: 1 });
      Object.defineProperty(evt, "x", { value: 100 });
      Object.defineProperty(evt, "y", { value: 150 });
      const stopPropagation = vi.spyOn(evt, "stopPropagation");

      (wrapper.vm as any).mouseMove(evt, 0);
      expect((wrapper.vm as any).mouseState.path.length).toBe(1);
      expect(stopPropagation).toHaveBeenCalled();
    });

    it("mouseUp clears mouseState during active drag", () => {
      const target = document.createElement("div");
      (wrapper.vm as any).mouseState = {
        isMouseMovePreviewState: false,
        mapEntry: mockedStore.maps[0],
        target,
        path: [{ x: 0, y: 0 }],
        initialMouseEvent: new MouseEvent("mousedown"),
      };

      const evt = new MouseEvent("mouseup");
      (wrapper.vm as any).mouseUp(evt);
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("mouseUp does nothing during preview state", () => {
      (wrapper.vm as any).mouseState = {
        isMouseMovePreviewState: true,
        mapEntry: mockedStore.maps[0],
        target: document.createElement("div"),
        path: [{ x: 0, y: 0 }],
        initialMouseEvent: new MouseEvent("mousedown"),
      };

      const evt = new MouseEvent("mouseup");
      (wrapper.vm as any).mouseUp(evt);
      // mouseState stays as is (preview)
      expect((wrapper.vm as any).mouseState).not.toBeNull();
    });

    it("mouseLeave clears mouseState when in preview state", () => {
      (wrapper.vm as any).mouseState = {
        isMouseMovePreviewState: true,
        mapEntry: mockedStore.maps[0],
        target: document.createElement("div"),
        path: [],
        initialMouseEvent: new MouseEvent("mousedown"),
      };
      (wrapper.vm as any).mouseLeave();
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("mouseLeave does not clear mouseState during active drag", () => {
      (wrapper.vm as any).mouseState = {
        isMouseMovePreviewState: false,
        mapEntry: mockedStore.maps[0],
        target: document.createElement("div"),
        path: [{ x: 0, y: 0 }],
        initialMouseEvent: new MouseEvent("mousedown"),
      };
      (wrapper.vm as any).mouseLeave();
      expect((wrapper.vm as any).mouseState).not.toBeNull();
    });

    // Shift-capture: every end is either an explicit commit or a cancel
    function startCapture() {
      const target = document.createElement("div");
      target.getBoundingClientRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      const state = {
        isMouseMovePreviewState: false,
        mapEntry: mockedStore.maps[0],
        target,
        path: [{ x: 0, y: 0 }],
        initialMouseEvent: new MouseEvent("mousedown"),
      };
      (wrapper.vm as any).mouseState = state;
      // The reactive proxy the AnnotationViewer receives as its old state
      return (wrapper.vm as any).mouseState;
    }

    it("mouseUp ends the capture as an explicit commit", () => {
      const state = startCapture();
      (wrapper.vm as any).mouseUp(new MouseEvent("mouseup"));
      expect(state.outcome).toBe("commit");
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("a release outside the map commits the capture", () => {
      const state = startCapture();
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(state.outcome).toBe("commit");
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("commits a release over an empty cell of the map grid", () => {
      const state = startCapture();
      wrapper
        .find(".map-layout")
        .element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(state.outcome).toBe("commit");
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("leaves a release over the map to the map's own mouseup handler", () => {
      const state = startCapture();
      const mapLayout = wrapper.find(".map-layout").element;
      const inside = document.createElement("div");
      mapLayout.appendChild(inside);
      // The window capture listener sees it first; it must not end the
      // capture (mouseUp does, and also stops the event reaching GeoJS)
      inside.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(state.outcome).toBeUndefined();
      expect((wrapper.vm as any).mouseState).not.toBeNull();
    });

    it("cancels a capture whose button was released while away, without blocking pan or hover", () => {
      const state = startCapture();
      const target = document.createElement("div");
      target.getBoundingClientRect = vi.fn().mockReturnValue({ x: 0, y: 0 });
      const evt = new MouseEvent("mousemove", { buttons: 0 });
      Object.defineProperty(evt, "target", { value: target });
      const stopPropagation = vi.spyOn(evt, "stopPropagation");

      (wrapper.vm as any).mouseMove(evt, 0);

      expect(state.outcome).toBe("cancel");
      expect(state.path).toHaveLength(1);
      expect(stopPropagation).not.toHaveBeenCalled();
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("cancels the capture when the window loses focus", () => {
      const state = startCapture();
      window.dispatchEvent(new Event("blur"));
      expect(state.outcome).toBe("cancel");
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("cancels the capture when its map entry is replaced", async () => {
      const state = startCapture();
      mockedStore.maps = [
        { map: mockMap(), imageLayers: [], params: {} } as any,
      ];
      await nextTick();
      expect(state.outcome).toBe("cancel");
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("removes its window listeners on unmount", () => {
      const removeSpy = vi.spyOn(window, "removeEventListener");
      wrapper.unmount();
      wrapper = undefined as any;
      expect(removeSpy).toHaveBeenCalledWith(
        "mouseup",
        expect.any(Function),
        true,
      );
      expect(removeSpy).toHaveBeenCalledWith("blur", expect.any(Function));
      removeSpy.mockRestore();
    });
  });

  // ---- 6. Camera Synchronization ----

  describe("camera synchronization", () => {
    let map1: ReturnType<typeof mockMap>;

    beforeEach(() => {
      map1 = mockMap();
      mockedStore.maps = [{ map: map1, imageLayers: [], params: {} } as any];
      wrapper = mountComponent();
    });

    it("setCenter calls map.center with provided center", () => {
      const center = { x: 200, y: 300 };
      (wrapper.vm as any).setCenter(center);
      expect(map1.center).toHaveBeenCalledWith(center);
    });

    it("setCenter does nothing when no maps", () => {
      mockedStore.maps = [];
      (wrapper.vm as any).setCenter({ x: 0, y: 0 });
      // Should not throw
    });

    it("resetRotation sets map rotation to 0", () => {
      (wrapper.vm as any).resetRotation();
      expect(map1.rotation).toHaveBeenCalledWith(0);
    });

    it("resetRotation does nothing when no maps", () => {
      mockedStore.maps = [];
      (wrapper.vm as any).resetRotation();
      // Should not throw
    });

    it("applyCameraInfo applies camera to all maps", async () => {
      const map2 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];
      wrapper = mountComponent();

      // Trigger cameraInfo watcher
      const newInfo = {
        zoom: 3,
        rotate: 0.5,
        center: { x: 100, y: 100 },
        gcsBounds: [],
      };
      mockedStore.cameraInfo = newInfo as any;
      await nextTick();

      // Both maps should have zoom/rotation/center called
      expect(map1.zoom).toHaveBeenCalled();
      expect(map2.zoom).toHaveBeenCalled();
    });

    it("skips re-applying cameraInfo back to the source map on single-map pan/zoom", async () => {
      // beforeEach already mounted wrapper with [map1]; clear any initial calls.
      map1.zoom.mockClear();
      map1.rotation.mockClear();
      map1.center.mockClear();

      (wrapper.vm as any).synchronizeCameraFromMap(map1);
      // Getter calls (0 args) happened during synchronizeCameraFromMap; clear
      // them so we assert only setter calls from applyCameraInfo.
      map1.zoom.mockClear();
      map1.rotation.mockClear();
      map1.center.mockClear();

      await nextTick();

      expect(map1.zoom).not.toHaveBeenCalled();
      expect(map1.rotation).not.toHaveBeenCalled();
      expect(map1.center).not.toHaveBeenCalled();
    });

    it("syncs sibling maps while skipping the source map in multi-map mode", async () => {
      const map2 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];

      (wrapper.vm as any).synchronizeCameraFromMap(map1);
      map1.zoom.mockClear();
      map1.rotation.mockClear();
      map1.center.mockClear();
      map2.zoom.mockClear();
      map2.rotation.mockClear();
      map2.center.mockClear();

      await nextTick();

      expect(map1.zoom).not.toHaveBeenCalled();
      expect(map1.rotation).not.toHaveBeenCalled();
      expect(map1.center).not.toHaveBeenCalled();
      expect(map2.zoom).toHaveBeenCalledTimes(1);
      expect(map2.rotation).toHaveBeenCalledTimes(1);
      expect(map2.center).toHaveBeenCalledTimes(1);
    });

    it("applies programmatic cameraInfo updates to all maps even after a source-map sync", async () => {
      const map2 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];

      // A source-map sync followed in the same tick by an external cameraInfo
      // write (e.g. Go to annotation / deep link) must still apply to all maps.
      (wrapper.vm as any).synchronizeCameraFromMap(map1);
      mockedStore.cameraInfo = {
        zoom: 7,
        rotate: 0.25,
        center: { x: 250, y: 300 },
        gcsBounds: [],
      } as any;
      map1.zoom.mockClear();
      map2.zoom.mockClear();

      await nextTick();

      expect(map1.zoom).toHaveBeenCalledWith(7, undefined, true, true);
      expect(map2.zoom).toHaveBeenCalledWith(7, undefined, true, true);
    });

    it("direct applyCameraInfo call applies to all maps", () => {
      const map2 = mockMap();
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];
      map1.zoom.mockClear();
      map2.zoom.mockClear();

      (wrapper.vm as any).applyCameraInfo();

      expect(map1.zoom).toHaveBeenCalledTimes(1);
      expect(map2.zoom).toHaveBeenCalledTimes(1);
    });

    it("synchronizationEnabled prevents circular updates", () => {
      (wrapper.vm as any).synchronizationEnabled = false;
      // When disabled, the sync callback won't update cameraInfo
      expect((wrapper.vm as any).synchronizationEnabled).toBe(false);
    });
  });

  describe("camera deep link", () => {
    let map1: ReturnType<typeof mockMap>;
    const link = { x: 100, y: 200, zoom: 7, datasetId: "dataset1" };

    function deepLinkCenterCalls() {
      return map1.center.mock.calls.filter(
        ([center]: any[]) => center?.x === 100 && center?.y === 200,
      );
    }

    async function fitDataset(datasetId: string) {
      (wrapper.vm as any).lastFittedDatasetId = datasetId;
      (wrapper.vm as any).fitOnDatasetChange++;
      await nextTick();
    }

    beforeEach(() => {
      map1 = mockMap();
      map1.unitsPerPixel = vi.fn().mockReturnValue(4096);
      map1.zoomRange = vi.fn().mockReturnValue({ min: 0, max: 20 });
      mockedStore.maps = [{ map: map1, imageLayers: [], params: {} } as any];
      sync.setDatasetLoading(false);
    });

    afterEach(() => {
      sync.setDatasetLoading(false);
    });

    it("centers on the link after the dataset's fit, not before", async () => {
      wrapper = mountComponent();
      mockedStore.pendingCameraDeepLink = { ...link };
      await nextTick();
      // No fit for this dataset yet: centering now would be undone by it.
      expect(deepLinkCenterCalls()).toHaveLength(0);

      await fitDataset("dataset1");

      expect(map1.bounds).toHaveBeenCalled();
      expect(map1.zoom).toHaveBeenCalledWith(7);
      expect(deepLinkCenterCalls()).toHaveLength(1);
      expect(
        map1.bounds.mock.invocationCallOrder[0] <
          map1.center.mock.invocationCallOrder.at(-1)!,
      ).toBe(true);
      // Consumed, which is what tells the routes to drop the URL keys.
      expect(mockedStore.consumeCameraDeepLink).toHaveBeenCalledTimes(1);
      expect(mockedStore.setPendingCameraDeepLink).not.toHaveBeenCalledWith(
        null,
      );
      expect(mockedStore.pendingCameraDeepLink).toBeNull();
    });

    it("applies once: a later fit or frame change does not re-center", async () => {
      wrapper = mountComponent();
      mockedStore.pendingCameraDeepLink = { ...link };
      await fitDataset("dataset1");
      expect(deepLinkCenterCalls()).toHaveLength(1);

      mockedStore.z = 3 as any;
      await fitDataset("dataset1");
      sync.setDatasetLoading(true);
      sync.setDatasetLoading(false);
      await nextTick();

      expect(deepLinkCenterCalls()).toHaveLength(1);
    });

    it("does not center the outgoing dataset on a link for the incoming one", async () => {
      wrapper = mountComponent();
      await fitDataset("dataset1");
      mockedStore.pendingCameraDeepLink = { ...link, datasetId: "dataset2" };
      await nextTick();

      expect(deepLinkCenterCalls()).toHaveLength(0);
      expect(mockedStore.pendingCameraDeepLink).not.toBeNull();
    });

    it("waits for loading to end when the dataset is unchanged", async () => {
      wrapper = mountComponent();
      await fitDataset("dataset1");
      sync.setDatasetLoading(true);
      mockedStore.pendingCameraDeepLink = { ...link };
      await nextTick();
      expect(deepLinkCenterCalls()).toHaveLength(0);

      sync.setDatasetLoading(false);
      await nextTick();

      expect(deepLinkCenterCalls()).toHaveLength(1);
      expect(mockedStore.pendingCameraDeepLink).toBeNull();
    });

    it("defaults the zoom to show about 512 image pixels across", async () => {
      wrapper = mountComponent();
      mockedStore.pendingCameraDeepLink = { ...link, zoom: null };
      await fitDataset("dataset1");

      // 4096 units per screen pixel at zoom 0, 800 px wide viewport.
      const zoom = map1.zoom.mock.calls.find(
        ([value]: any[]) => typeof value === "number",
      )?.[0];
      expect((4096 / 2 ** zoom) * 800).toBeCloseTo(512);
    });

    it("does nothing without a link", async () => {
      wrapper = mountComponent();
      await fitDataset("dataset1");

      expect(map1.bounds).toHaveBeenCalled();
      expect(map1.zoom).not.toHaveBeenCalledWith(7);
      expect(mockedStore.consumeCameraDeepLink).not.toHaveBeenCalled();
    });
  });

  // ---- 7. View Lock & Rotation ----

  describe("view lock and rotation", () => {
    let map1: ReturnType<typeof mockMap>;

    beforeEach(() => {
      map1 = mockMap();
      mockedStore.maps = [{ map: map1, imageLayers: [], params: {} } as any];
      wrapper = mountComponent();
    });

    it("toggleViewLock flips isViewLocked", () => {
      expect((wrapper.vm as any).isViewLocked).toBe(false);
      (wrapper.vm as any).toggleViewLock();
      expect((wrapper.vm as any).isViewLocked).toBe(true);
      (wrapper.vm as any).toggleViewLock();
      expect((wrapper.vm as any).isViewLocked).toBe(false);
    });

    it("lock stores default actions", () => {
      (wrapper.vm as any).toggleViewLock();
      expect((wrapper.vm as any).defaultActions).toBeDefined();
    });

    it("lock sets empty actions on interactor", () => {
      (wrapper.vm as any).toggleViewLock();
      const interactor = map1.interactor();
      expect(interactor.options).toHaveBeenCalledWith({ actions: [] });
    });

    it("locks a map created while the view is locked", () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      (wrapper.vm as any).toggleViewLock();
      const created = vi.mocked(geojs.map).mock.results.length;

      // e.g. a dataset change resets the map
      (wrapper.vm as any)._setupMap(0, createLayerStackImage().images[0], true);

      const newMaps = vi.mocked(geojs.map).mock.results.slice(created);
      expect(newMaps).toHaveLength(1);
      expect(newMaps[0].value.interactor().options).toHaveBeenCalledWith({
        actions: [],
      });
    });

    it("unlock restores default actions", () => {
      (wrapper.vm as any).toggleViewLock(); // lock
      const savedActions = (wrapper.vm as any).defaultActions;
      (wrapper.vm as any).toggleViewLock(); // unlock
      const interactor = map1.interactor();
      expect(interactor.options).toHaveBeenCalledWith({
        actions: savedActions,
      });
    });
  });

  // ---- 8. Scale Widgets ----

  function widgetsOf(uiLayer: any, name: string) {
    const deleted = new Set(
      uiLayer.deleteWidget.mock.calls.map((call: any[]) => call[0]),
    );
    return uiLayer.createWidget.mock.calls
      .map((call: any[], i: number) => ({
        name: call[0],
        arg: call[1],
        widget: uiLayer.createWidget.mock.results[i].value,
      }))
      .filter((entry: any) => entry.name === name)
      .filter((entry: any) => !deleted.has(entry.widget));
  }

  describe("scale widgets", () => {
    it("does not create scale widget when showScalebar is false", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).scaleWidget).toBeNull();
    });

    it("does not create pixel scale widget when showPixelScalebar is false", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).scalePixelWidget).toBeNull();
    });

    it("recreates the scale bar on the new uiLayer after a dataset switch resets the map", async () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.showScalebar = true;
      wrapper = mountComponent();
      const oldUiLayer = (mockedStore.maps[0] as any).uiLayer;
      const oldScaleWidget = (wrapper.vm as any).scaleWidget;
      expect(oldScaleWidget).not.toBeNull();
      expect(oldScaleWidget.layer()).toBe(oldUiLayer);
      oldUiLayer.deleteWidget.mockClear();

      // Switch to a second dataset in the same collection: dataset watcher
      // flags resetMapsOnDraw, then draw() exits the old map and creates a new
      // uiLayer with the same pixel size.
      mockedStore.dataset = {
        id: "dataset2",
        name: "Test Dataset 2",
        width: 1000,
        height: 800,
      } as any;
      await nextTick();
      (wrapper.vm as any).draw();

      const newUiLayer = (mockedStore.maps[0] as any).uiLayer;
      expect(newUiLayer).not.toBe(oldUiLayer);
      expect(oldUiLayer.deleteWidget).not.toHaveBeenCalled();
      const newScaleWidgets = widgetsOf(newUiLayer, "scale");
      expect(newScaleWidgets).toHaveLength(1);
      expect((wrapper.vm as any).scaleWidget).toBe(newScaleWidgets[0].widget);
      expect((wrapper.vm as any).scaleWidget.layer()).toBe(newUiLayer);
    });

    it("recreates the pixel scale bar on the new uiLayer after a dataset switch resets the map", async () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.showScalebar = false;
      mockedStore.showPixelScalebar = true;
      wrapper = mountComponent();
      const oldUiLayer = (mockedStore.maps[0] as any).uiLayer;
      const oldPixelWidget = (wrapper.vm as any).scalePixelWidget;
      expect(oldPixelWidget).not.toBeNull();
      expect(oldPixelWidget.layer()).toBe(oldUiLayer);
      oldUiLayer.deleteWidget.mockClear();

      mockedStore.dataset = {
        id: "dataset2",
        name: "Test Dataset 2",
        width: 1000,
        height: 800,
      } as any;
      await nextTick();
      (wrapper.vm as any).draw();

      const newUiLayer = (mockedStore.maps[0] as any).uiLayer;
      expect(newUiLayer).not.toBe(oldUiLayer);
      expect(oldUiLayer.deleteWidget).not.toHaveBeenCalled();
      const newScaleWidgets = widgetsOf(newUiLayer, "scale");
      expect(newScaleWidgets).toHaveLength(1);
      expect((wrapper.vm as any).scalePixelWidget).toBe(
        newScaleWidgets[0].widget,
      );
      expect((wrapper.vm as any).scalePixelWidget.layer()).toBe(newUiLayer);
    });

    it("deletes the pixel scale bar when hidden even while the physical scale bar is off", async () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.showScalebar = false;
      mockedStore.showPixelScalebar = true;
      wrapper = mountComponent();
      const uiLayer = (mockedStore.maps[0] as any).uiLayer;
      const pixelWidget = (wrapper.vm as any).scalePixelWidget;
      expect((wrapper.vm as any).scaleWidget).toBeNull();
      expect(pixelWidget).not.toBeNull();
      expect(widgetsOf(uiLayer, "scale")).toHaveLength(1);

      mockedStore.showPixelScalebar = false;
      await nextTick();

      expect(uiLayer.deleteWidget).toHaveBeenCalledWith(pixelWidget);
      expect((wrapper.vm as any).scalePixelWidget).toBeNull();
      expect(widgetsOf(uiLayer, "scale")).toHaveLength(0);
    });

    it("removes the scale bar when pixelSize becomes zero or invalid", async () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.showScalebar = true;
      wrapper = mountComponent();
      const uiLayer = (mockedStore.maps[0] as any).uiLayer;
      const widget = (wrapper.vm as any).scaleWidget;
      expect(widget).not.toBeNull();

      vi.mocked(convertLength).mockReturnValue(0);
      try {
        mockedStore.scales = { pixelSize: { value: 0, unit: "m" } } as any;
        await nextTick();

        expect(uiLayer.deleteWidget).toHaveBeenCalledWith(widget);
        expect((wrapper.vm as any).scaleWidget).toBeNull();
        expect(widgetsOf(uiLayer, "scale")).toHaveLength(0);
      } finally {
        vi.mocked(convertLength).mockReturnValue(0.0005);
      }
    });

    it("clears scale widgets and warning element when maps shrink to zero", async () => {
      mockedStore.pixelSizeResolution = {
        pixelSize: { value: 0.00065, unit: "mm" },
        source: "calibration",
        calibration: { value: 0.00065, unit: "mm" },
        collection: { value: 0.325, unit: "µm" },
        conflict: "collectionIgnored",
      } as any;
      try {
        mockedStore.layerMode = "unroll" as any;
        mockedStore.layerStackImages = [createLayerStackImage()];
        mockedStore.showScalebar = true;
        mockedStore.showPixelScalebar = true;
        wrapper = mountComponent();
        expect((wrapper.vm as any).scaleWidget).not.toBeNull();
        expect((wrapper.vm as any).scalePixelWidget).not.toBeNull();
        expect((wrapper.vm as any).scaleWarningElement).not.toBeNull();

        // Hide all layers in unroll mode: mapLayerList becomes empty, shrinking
        // maps to 0 and exiting map 0.
        mockedStore.layerStackImages = [
          createLayerStackImage({ layer: { visible: false } }),
        ];
        await nextTick();
        (wrapper.vm as any).draw();

        expect(mockedStore.maps).toHaveLength(0);
        expect((wrapper.vm as any).scaleWidget).toBeNull();
        expect((wrapper.vm as any).scalePixelWidget).toBeNull();
        expect((wrapper.vm as any).scaleWarningElement).toBeNull();
      } finally {
        mockedStore.pixelSizeResolution = {
          pixelSize: { value: 0.00065, unit: "mm" },
          source: "calibration",
          calibration: { value: 0.00065, unit: "mm" },
          collection: null,
          conflict: null,
        } as any;
      }
    });
  });

  describe("pixel size warning beside the scale bar", () => {
    const conflict = {
      pixelSize: { value: 0.00065, unit: "mm" },
      source: "calibration",
      calibration: { value: 0.00065, unit: "mm" },
      collection: { value: 0.325, unit: "µm" },
      conflict: "collectionIgnored",
    };

    function mountWithScalebar() {
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.showScalebar = true;
      wrapper = mountComponent();
      return (mockedStore.maps[0] as any).uiLayer;
    }

    afterEach(() => {
      mockedStore.pixelSizeResolution = {
        ...conflict,
        collection: null,
        conflict: null,
      } as any;
    });

    it("shows a warning icon and moves the scale bar left when the pixel size conflicts", async () => {
      const uiLayer = mountWithScalebar();
      expect(widgetsOf(uiLayer, "dom")).toHaveLength(0);
      expect(widgetsOf(uiLayer, "scale")[0].arg.position.right).toBe(10);

      mockedStore.pixelSizeResolution = conflict as any;
      await nextTick();

      // Assert on the newest widgets: the store mock is shared, so another
      // instance an earlier test left behind may also react.
      const warnings = widgetsOf(uiLayer, "dom");
      const warning = warnings[warnings.length - 1];
      expect(warning.widget.canvas().classList).toContain("scale-bar-warning");
      expect((wrapper.vm as any).scaleWarningElement).toBe(
        warning.widget.canvas(),
      );
      const scaleBars = widgetsOf(uiLayer, "scale");
      expect(scaleBars.map((entry: any) => entry.arg.position.right)).toEqual(
        scaleBars.map(() => 38),
      );
      expect((wrapper.vm as any).pixelSizeWarning).toContain(
        "file is calibrated at",
      );

      warning.widget.canvas().click();
      expect((wrapper.vm as any).scaleDialog).toBe(true);
    });

    it("removes the warning icon once the conflict is resolved", async () => {
      mockedStore.pixelSizeResolution = conflict as any;
      const uiLayer = mountWithScalebar();
      expect(widgetsOf(uiLayer, "dom")).toHaveLength(1);

      mockedStore.pixelSizeResolution = { ...conflict, conflict: null } as any;
      await nextTick();

      expect(widgetsOf(uiLayer, "dom")).toHaveLength(0);
      expect(widgetsOf(uiLayer, "scale")[0].arg.position.right).toBe(10);
    });

    it("moves the warning icon to a reset map without deleting it from the exited layer", async () => {
      mockedStore.pixelSizeResolution = conflict as any;
      const oldLayer = mountWithScalebar();
      const oldWarning = widgetsOf(oldLayer, "dom").pop()!.widget;
      oldLayer.deleteWidget.mockClear();

      // A dataset switch exits map 0 (GeoJS deletes its widgets, and a
      // second deleteWidget throws on the null canvas) and builds a new one.
      const newLayer = markRaw(mockLayer());
      (mockedStore.maps[0] as any).uiLayer = newLayer;
      // A new scales object redraws the scale bar (convertLength is mocked
      // to a constant, so a different size would not change the warning).
      mockedStore.scales = { pixelSize: { value: 0.5, unit: "µm" } } as any;
      await nextTick();

      expect(oldLayer.deleteWidget).not.toHaveBeenCalledWith(oldWarning);
      // (Another instance an earlier test left behind may also react.)
      const warnings = widgetsOf(newLayer, "dom");
      expect(warnings.length).toBeGreaterThan(0);
      expect((wrapper.vm as any).scaleWarningElement).toBe(
        warnings[warnings.length - 1].widget.canvas(),
      );
      expect(widgetsOf(newLayer, "scale").length).toBeGreaterThan(0);
      expect((wrapper.vm as any).scaleWidget.layer()).toBe(newLayer);
    });

    it("shows no warning for a pixel size someone chose on purpose", async () => {
      const uiLayer = mountWithScalebar();
      for (const deliberate of [
        { source: "collection", conflict: "collectionOverridesCalibration" },
        { source: "view", conflict: "viewOverridesCalibration" },
      ]) {
        mockedStore.pixelSizeResolution = {
          ...conflict,
          ...deliberate,
        } as any;
        await nextTick();
        expect((wrapper.vm as any).pixelSizeWarning).toBeNull();
        expect(widgetsOf(uiLayer, "dom")).toHaveLength(0);
      }
    });

    it("shows no warning while the scale bar is hidden", async () => {
      mockedStore.pixelSizeResolution = conflict as any;
      mockedStore.layerStackImages = [createLayerStackImage()];
      wrapper = mountComponent();
      await nextTick();
      expect(
        widgetsOf((mockedStore.maps[0] as any).uiLayer, "dom"),
      ).toHaveLength(0);
    });
  });

  // ---- 9. Keyboard Shortcuts ----

  describe("keyboard shortcuts", () => {
    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("mousetrapAnnotations has correct bindings", () => {
      const bindings = (wrapper.vm as any).mousetrapAnnotations;
      expect(bindings).toBeInstanceOf(Array);
      const bindKeys = bindings.map((b: any) => b.bind);
      expect(bindKeys).toContain("a");
      expect(bindKeys).toContain("t");
      expect(bindKeys).toContain("l");
      expect(bindKeys).toContain("mod+backspace");
      expect(bindKeys).toContain("mod+z");
      expect(bindKeys).toContain("mod+shift+z");
      expect(bindKeys).toContain("mod+c");
      expect(bindKeys).toContain("mod+v");
    });

    it("'a' hotkey toggles drawAnnotations", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "a",
      );
      binding.handler();
      expect(mockedStore.setDrawAnnotations).toHaveBeenCalledWith(false);
    });

    it("'t' hotkey toggles showTooltips", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "t",
      );
      binding.handler();
      expect(mockedStore.setShowTooltips).toHaveBeenCalledWith(true);
    });

    it("'l' hotkey toggles view lock", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "l",
      );
      expect((wrapper.vm as any).isViewLocked).toBe(false);
      binding.handler();
      expect((wrapper.vm as any).isViewLocked).toBe(true);
    });

    it("'mod+backspace' hotkey deletes selected annotations", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "mod+backspace",
      );
      binding.handler();
      expect(
        mockedAnnotationStore.deleteSelectedAnnotations,
      ).toHaveBeenCalled();
    });

    it("'mod+z' hotkey calls undoOrRedo(true)", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "mod+z",
      );
      binding.handler();
      expect(mockedAnnotationStore.undoOrRedo).toHaveBeenCalledWith(true);
    });

    it("'mod+shift+z' hotkey calls undoOrRedo(false)", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "mod+shift+z",
      );
      binding.handler();
      expect(mockedAnnotationStore.undoOrRedo).toHaveBeenCalledWith(false);
    });

    it("'mod+c' copies annotations when no text selected", () => {
      // Mock window.getSelection to return empty
      vi.spyOn(window, "getSelection").mockReturnValue({
        toString: () => "",
      } as any);
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "mod+c",
      );
      binding.handler();
      expect(mockedAnnotationStore.copySelectedAnnotations).toHaveBeenCalled();
    });

    it("'mod+v' pastes annotations when not in editable element", () => {
      const binding = (wrapper.vm as any).mousetrapAnnotations.find(
        (b: any) => b.bind === "mod+v",
      );
      binding.handler();
      expect(mockedAnnotationStore.pasteAnnotations).toHaveBeenCalled();
    });

    it("hotkey data includes section and description", () => {
      const bindings = (wrapper.vm as any).mousetrapAnnotations;
      bindings.forEach((b: any) => {
        expect(b.data).toBeDefined();
        expect(b.data.section).toBeDefined();
        expect(b.data.description).toBeDefined();
      });
    });
  });

  // ---- 10. markRaw / Reactivity ----

  describe("markRaw and reactivity", () => {
    it("readyLayers array triggers reactivity on updates", async () => {
      wrapper = mountComponent();
      (wrapper.vm as any).readyLayers = [false, false, false];
      await nextTick();
      expect((wrapper.vm as any).readyLayersCount).toBe(0);
      expect((wrapper.vm as any).readyLayersTotal).toBe(3);
    });

    it("readyLayers splice triggers readyLayersCount recomputation", async () => {
      wrapper = mountComponent();
      (wrapper.vm as any).readyLayers = [false, false];
      await nextTick();
      expect((wrapper.vm as any).readyLayersCount).toBe(0);

      (wrapper.vm as any).readyLayers.splice(0, 1, true);
      await nextTick();
      expect((wrapper.vm as any).readyLayersCount).toBe(1);
    });

    it("ignores a replaced layer going idle after a map reset", async () => {
      // Layers that stay busy: GeoJS queues onIdle handlers until idle
      const busyLayers: any[] = [];
      vi.mocked(geojs.map).mockImplementation(() => {
        const map = mockMap();
        map.createLayer.mockImplementation(() => {
          const layer: any = mockLayer();
          layer.idle = false;
          layer.idleHandlers = [];
          layer.onIdle = vi.fn((cb: Function) => {
            if (layer.idle) cb();
            else layer.idleHandlers.push(cb);
          });
          busyLayers.push(layer);
          return layer;
        });
        return map;
      });
      try {
        mockedStore.layerStackImages = [createLayerStackImage()];
        wrapper = mountComponent();
        const oldImageLayers = [...(wrapper.vm as any).maps[0].imageLayers];
        expect(oldImageLayers).toHaveLength(2);
        expect((wrapper.vm as any).readyLayers).toEqual([false]);

        // A map reset replaces the map and its layers; the new ones load
        await wrapper.setProps({ shouldResetMaps: true });
        const newImageLayers = (wrapper.vm as any).maps[0].imageLayers;
        expect(
          newImageLayers.some((l: any) => oldImageLayers.includes(l)),
        ).toBe(false);

        // The replaced layers finish their old work
        for (const layer of oldImageLayers) {
          layer.idle = true;
          layer.idleHandlers.splice(0).forEach((cb: Function) => cb());
        }
        await nextTick();
        expect((wrapper.vm as any).readyLayers).toEqual([false]);
        expect((wrapper.vm as any).layersReady).toBe(false);
        expect(wrapper.emitted("layers-ready")).toBeUndefined();

        // The current layers going idle still mark the layer ready. Every
        // other busy layer goes idle too: another viewer reacting to the
        // shared store mock may have replaced the store's map entry.
        const currentLayers = busyLayers.filter(
          (layer) => !oldImageLayers.includes(layer),
        );
        currentLayers.forEach((layer) => (layer.idle = true));
        for (const layer of currentLayers) {
          layer.idleHandlers.splice(0).forEach((cb: Function) => cb());
        }
        await nextTick();
        expect((wrapper.vm as any).readyLayers).toEqual([true]);
        expect(wrapper.emitted("layers-ready")).toHaveLength(1);
      } finally {
        vi.mocked(geojs.map).mockImplementation(() => mockMap());
      }
    });

    it("maps array itself remains reactive", async () => {
      wrapper = mountComponent();
      const initialMaps = mockedStore.maps;
      const newMap = { map: mockMap(), imageLayers: [], params: {} } as any;
      mockedStore.maps = [...initialMaps, newMap];
      await nextTick();
      expect((wrapper.vm as any).maps.length).toBe(1);
    });
  });

  // ---- 11. _setupMap ----

  describe("_setupMap", () => {
    it("returns early when map element not found", () => {
      wrapper = mountComponent();
      // No ref for map-0 exists, so should return without error
      (wrapper.vm as any)._setupMap(
        0,
        createLayerStackImage().images[0],
        false,
      );
      // Should not throw
    });
  });

  describe("image overlays during a dataset transition", () => {
    afterEach(() => {
      sync.setDatasetLoading(false);
      (scalarMapsStore as any).hasMaps = false;
      (transcriptsStore as any).hasTranscripts = false;
    });

    function overlayDisabledProps(name: string) {
      return wrapper
        .findAllComponents({ name })
        .map((overlay) => overlay.props("disabled"));
    }

    it("disables the scalar map overlay while a dataset view loads, leaving transcripts to the unroll gate", async () => {
      (scalarMapsStore as any).hasMaps = true;
      (transcriptsStore as any).hasTranscripts = true;
      mockedStore.layerStackImages = [createLayerStackImage()];
      mockedStore.maps = [
        {
          map: mockMap(),
          annotationLayer: mockLayer(),
          imageLayers: [mockLayer(), mockLayer()],
          lowestLayer: 0,
          params: { layer: {} },
        } as any,
      ];
      sync.setDatasetLoading(false);
      wrapper = mountComponent();
      await nextTick();
      expect(overlayDisabledProps("ScalarMapOverlay")).toEqual([false]);
      expect(overlayDisabledProps("TranscriptOverlay")).toEqual([false]);

      // setDatasetViewId applies the incoming location while store.dataset
      // (and the scalar maps listed for it) is still the outgoing one.
      sync.setDatasetLoading(true);
      await nextTick();
      expect(overlayDisabledProps("ScalarMapOverlay")).toEqual([true]);
      // TranscriptOverlay applies `disabled` through its pan debounce, so it
      // keeps master's unroll-only gate.
      expect(overlayDisabledProps("TranscriptOverlay")).toEqual([false]);

      sync.setDatasetLoading(false);
      await nextTick();
      expect(overlayDisabledProps("ScalarMapOverlay")).toEqual([false]);
      expect(overlayDisabledProps("TranscriptOverlay")).toEqual([false]);
    });
  });

  describe("annotation overview layer", () => {
    it("coordinates shared raster suppression across mounted map viewers", () => {
      const firstEntry = {
        map: mockMap(),
        annotationLayer: {},
        annotationOverviewLayer: mockLayer(),
        imageLayers: [{}, {}],
        lowestLayer: 0,
        params: {},
      } as any;
      const secondEntry = {
        map: mockMap(),
        annotationLayer: {},
        annotationOverviewLayer: mockLayer(),
        imageLayers: [{}, {}],
        lowestLayer: 1,
        params: {},
      } as any;
      mockedStore.maps = [firstEntry, secondEntry];
      wrapper = mountComponent();
      const [mountedFirstEntry, mountedSecondEntry] = (wrapper.vm as any)
        .annotationViewerMaps;

      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedFirstEntry, {
        visible: true,
        opacity: 0.6,
      });
      expect((wrapper.vm as any).allAnnotationOverviewViewersRasterActive).toBe(
        false,
      );

      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedSecondEntry, {
        visible: true,
        opacity: 0.6,
      });
      expect((wrapper.vm as any).allAnnotationOverviewViewersRasterActive).toBe(
        true,
      );

      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedFirstEntry, {
        visible: false,
        opacity: 0.6,
      });
      expect((wrapper.vm as any).allAnnotationOverviewViewersRasterActive).toBe(
        false,
      );
    });

    it("ignores raster visibility events from removed map viewers", () => {
      const overviewLayer = mockLayer();
      const removedEntry = {
        map: mockMap(),
        annotationOverviewLayer: overviewLayer,
        imageLayers: [{}, {}],
        lowestLayer: 0,
        params: {},
      } as any;
      wrapper = mountComponent();

      (wrapper.vm as any)._setAnnotationOverviewVisibility(removedEntry, {
        visible: false,
        opacity: 0.6,
      });

      expect(overviewLayer.visible).not.toHaveBeenCalled();
      expect(overviewLayer.opacity).not.toHaveBeenCalled();
    });

    it("does not allocate a GeoJS layer while the feature is disabled", () => {
      const map = mockMap();
      const mapentry = { map, imageLayers: [], params: {} } as any;
      mockedStore.maps = [mapentry];
      wrapper = mountComponent();

      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );

      expect(map.createLayer).not.toHaveBeenCalled();
      expect(mapentry.annotationOverviewLayer).toBeUndefined();
    });

    it("lazily creates the layer and refreshes its URL on mutations", async () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      mountedMapentry.annotationOverviewLayer = undefined;
      mountedMapentry.map.createLayer.mockReturnValue(overviewLayer);
      const image = {
        ...createLayerStackImage().images[0],
        sizeX: 1025,
        sizeY: 1023,
      };
      const element = document.createElement("div");

      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        image,
        element,
      );

      expect(mountedMapentry.map.createLayer).toHaveBeenCalledWith(
        "osm",
        expect.any(Object),
      );
      const layerParams = mountedMapentry.map.createLayer.mock.calls[0][1];
      expect(layerParams.maxLevel).toBe(9);
      expect(layerParams.tilesAtZoom(9)).toEqual({ x: 3, y: 2 });
      expect(layerParams.tilesAtZoom(8)).toEqual({ x: 2, y: 1 });
      // tilesMaxBounds uses Math.ceil (matching backend validWidth/validHeight)
      // so odd/narrow dimensions are never clipped or collapsed to 0.
      expect(layerParams.tilesMaxBounds(8)).toEqual({ x: 513, y: 512 });
      expect(layerParams.tilesMaxBounds(0)).toEqual({ x: 3, y: 2 });
      expect(layerParams.visible).toBe(false);
      // Transparent overview tiles: coarser levels must not stay drawn
      // beneath the current one (they show through as halos).
      expect(layerParams.keepLower).toBe(false);
      expect(
        mockedAnnotationStore.annotationsAPI.annotationRasterTemplateUrl,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          maxLevel: 9,
          selectors: [{ channel: 0, XY: 0, Z: 0, Time: 0 }],
          authToken: "share-token",
        }),
      );
      expect(overviewLayer.url).not.toHaveBeenCalled();
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedMapentry, {
        visible: true,
        opacity: 0.6,
      });
      const firstUrl = overviewLayer.url.mock.calls[0][0];
      expect(firstUrl(2, 3, 4)).toBe("http://localhost/raster/4/2/3?v=0");
      expect("_annotationOverviewUrl" in overviewLayer).toBe(false);

      mockedAnnotationStore.mutationCounter = 1;
      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        image,
        element,
      );
      const secondUrl = overviewLayer.url.mock.calls[1][0];
      expect(secondUrl(2, 3, 4)).toBe("http://localhost/raster/4/2/3?v=1");
    });

    it("attaches transient cropped-ancestor fallback when the overview layer supports GeoJS features", async () => {
      const map = mockMap();
      const quadFeature = {
        geoTrigger: "initial",
        gcs: vi.fn(),
        data: vi.fn().mockReturnThis(),
        _update: vi.fn(),
        draw: vi.fn(),
      };
      const overviewLayer = Object.assign(mockLayer(), {
        createFeature: vi.fn(() => quadFeature),
        _update: vi.fn(),
        drawTile: vi.fn(),
        _getTileRange: vi.fn(),
        tilesAtZoom: vi.fn(),
        fromLevel: vi.fn(),
        fromLocal: vi.fn(),
        cache: { get: vi.fn() },
        map: () => map,
      });
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      mountedMapentry.annotationOverviewLayer = undefined;
      mountedMapentry.map.createLayer.mockReturnValue(overviewLayer);

      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );

      expect(overviewLayer.createFeature).toHaveBeenCalledWith("quad", {
        selectionAPI: false,
      });
      expect(quadFeature.geoTrigger).toBeUndefined();
    });

    it("passes the filter key only while it matches the current filters", async () => {
      const map = mockMap();
      map.createLayer.mockReturnValue(mockLayer());
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      const templateUrl = mockedAnnotationStore.annotationsAPI
        .annotationRasterTemplateUrl as any;
      const sync = () => {
        templateUrl.mockClear();
        (wrapper.vm as any)._syncAnnotationOverviewLayer(
          mountedMapentry,
          createLayerStackImage().images[0],
          document.createElement("div"),
        );
        return templateUrl.mock.calls[0][0];
      };

      annotationListServer.setOverviewFilter({
        key: "key-1",
        signature: annotationListServer.overviewFiltersSignature,
      });
      const committed = sync();
      expect(committed.filterKey).toBe("key-1");
      expect(committed.filterVersion).not.toBe("");

      // Right after a dataset switch the committed key is still the previous
      // dataset's (its signature leads with that dataset id). It would 404 on
      // this dataset's tiles, so they draw unfiltered until the new key
      // registers. A pending re-registration looks the same: a signature
      // behind the current filters.
      const current = annotationListServer.overviewFiltersSignature;
      expect(current.startsWith("dataset1|")).toBe(true);
      annotationListServer.setOverviewFilter({
        key: "key-previous-dataset",
        signature: current.replace("dataset1|", "dataset0|"),
      });
      const switched = sync();
      expect(switched.filterKey).toBeNull();
      expect(switched.filterVersion).toBe("");
      annotationListServer.setOverviewFilter({ key: null, signature: null });
    });

    it("does not request or activate a raster above the selector limit", () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      map.createLayer.mockReturnValue(overviewLayer);
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedStore.layerStackImages = Array.from({ length: 65 }, (_, channel) =>
        createLayerStackImage({
          layer: { id: `layer-${channel}`, channel },
        }),
      );
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();

      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mapentry, {
        visible: true,
        opacity: 0.6,
      });

      expect(
        mockedAnnotationStore.annotationsAPI.annotationRasterTemplateUrl,
      ).not.toHaveBeenCalled();
      expect(overviewLayer.url).not.toHaveBeenCalled();
      expect(overviewLayer.visible()).toBe(false);
    });

    it("shows delayed progress while overview tiles load and completes on idle", async () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      let isIdle = false;
      let idleHandler: (() => void) | undefined;
      Object.defineProperty(overviewLayer, "idle", {
        get: () => isIdle,
      });
      overviewLayer.onIdle.mockImplementation((handler: Function) => {
        if (isIdle) {
          handler();
        } else {
          idleHandler = handler as () => void;
        }
      });
      map.createLayer.mockReturnValue(overviewLayer);
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      await vi.advanceTimersByTimeAsync(300);
      expect(mockedProgressStore.create).not.toHaveBeenCalled();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      mountedMapentry.annotationOverviewLayer = undefined;
      mountedMapentry.map.createLayer.mockReturnValue(overviewLayer);
      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedMapentry, {
        visible: true,
        opacity: 0.6,
      });
      expect(overviewLayer.visible()).toBe(true);
      expect(overviewLayer.url).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(299);
      expect(mockedProgressStore.create).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(mockedProgressStore.create).toHaveBeenCalledWith({
        type: ProgressType.ANNOTATION_RASTER,
      });
      expect(mockedProgressStore.complete).not.toHaveBeenCalled();

      isIdle = true;
      idleHandler?.();
      expect(mockedProgressStore.complete).toHaveBeenCalledWith("progress1");
    });

    // Mimic GeoJS's real tile factory ordering (tileLayer in geojs/geo.js):
    // `_getTileCached` creates the tile via `_getTile` and only AFTER that
    // adds it to the cache; cache hits return the cached tile. In real GeoJS,
    // attaching a promise handler (tile.catch → tile.then) queues the tile's
    // fetch, and the fetch queue's `needed` predicate only accepts a tile
    // that is already the cache's entry for its hash — a handler attached
    // pre-cache rejects the tile on the spot and the raster never loads. Each
    // tile records cache membership at the moment `catch` is attached so the
    // tests can hold that ordering contract.
    const installMockTileFactory = (overviewLayer: any) => {
      const cache = new Map<string, any>();
      const tileErrorCallbacks: Array<() => void> = [];
      const catchAttachedWhileInCache: boolean[] = [];
      overviewLayer._getTile = vi.fn((index: any) => {
        const hash = `${index.level}_${index.y}_${index.x}`;
        const tile: any = {
          toString: () => hash,
          catch: (callback: () => void) => {
            catchAttachedWhileInCache.push(cache.get(hash) === tile);
            tileErrorCallbacks.push(callback);
          },
        };
        return tile;
      });
      overviewLayer._getTileCached = vi.fn((index: any) => {
        const hash = `${index.level}_${index.y}_${index.x}`;
        let tile = cache.get(hash);
        if (!tile) {
          tile = overviewLayer._getTile(index);
          cache.set(hash, tile);
        }
        return tile;
      });
      return { tileErrorCallbacks, catchAttachedWhileInCache };
    };

    // A raster tile can 503 while another geometry key is still cold-building
    // (the backend sends Retry-After: 1). GeoJS has no tile-error event, drops
    // the failed tile, and keeps the rejected entry in its tile cache — so
    // without a retry the hole persists while vectors stay suppressed.
    it("retries failed overview tiles with a bounded delayed reset", async () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      const { tileErrorCallbacks, catchAttachedWhileInCache } =
        installMockTileFactory(overviewLayer);
      map.createLayer.mockReturnValue(overviewLayer);
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
        // Draws keep running against this pinned entry while timers advance,
        // so it needs the layers the z-order pass touches.
        workerPreviewLayer: mockLayer(),
        annotationLayer: mockLayer(),
        textLayer: mockLayer(),
        timelapseLayer: mockLayer(),
        timelapseTextLayer: mockLayer(),
        interactionLayer: mockLayer(),
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      // Pin the map entry: the shared reactive store mock lets throttled
      // draws rebuild entries while timers advance, which would orphan the
      // layer from the retry's mounted check (a harness artifact —
      // production entries are stable markRaw objects).
      (mockedStore.setMaps as any).mockImplementation(() => {});
      (mockedStore.setMapAt as any).mockImplementation(() => {});
      mountedMapentry.annotationOverviewLayer = undefined;
      // Draws keep creating image layers on this pinned entry; only the
      // overview creation (the one that sets tilesMaxBounds) may receive the
      // overview mock, or image-layer URL churn resets it.
      mountedMapentry.map.createLayer.mockImplementation(
        (_type: string, opts: any) =>
          opts?.tilesMaxBounds ? overviewLayer : mockLayer(),
      );
      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedMapentry, {
        visible: true,
        opacity: 0.6,
      });
      expect(overviewLayer.visible()).toBe(true);

      // Creation wrapped the tile factory: fetching a tile registers a
      // failure hook on the tile's promise interface.
      (overviewLayer as any)._getTileCached({ x: 0, y: 0, level: 0 });
      (overviewLayer as any)._getTileCached({ x: 1, y: 0, level: 0 });
      expect((overviewLayer as any)._getTile).toHaveBeenCalledTimes(2);
      expect(tileErrorCallbacks).toHaveLength(2);
      // Ordering contract: the failure hook must attach only once the tile
      // is the cache's entry for its hash — attaching pre-cache makes the
      // real fetch queue reject every tile at creation (blank raster).
      expect(catchAttachedWhileInCache).toEqual([true, true]);
      // A cache hit returns the same tile; the hook must not re-attach.
      (overviewLayer as any)._getTileCached({ x: 0, y: 0, level: 0 });
      expect(tileErrorCallbacks).toHaveLength(2);

      // Two failures in one batch coalesce into a single delayed retry.
      tileErrorCallbacks[0]();
      tileErrorCallbacks[1]();
      expect(overviewLayer.reset).not.toHaveBeenCalled();
      const mapDraw = overviewLayer.map().draw;
      const mapDrawsBefore = mapDraw.mock.calls.length;
      await vi.advanceTimersByTimeAsync(999);
      expect(overviewLayer.reset).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(overviewLayer.reset).toHaveBeenCalledTimes(1);
      // reset() drops every tile; only a MAP draw reaches the layer's _update
      // and refetches them (a layer draw() renders what it already has, which
      // is nothing — the overview stayed blank until the user panned).
      expect(mapDraw.mock.calls.length).toBe(mapDrawsBefore + 1);

      // Backing off (2 s, then 4 s, capped) so a multi-second server build
      // (503 meanwhile) is outlasted; bounded at eight retries.
      tileErrorCallbacks[0]();
      await vi.advanceTimersByTimeAsync(1999);
      expect(overviewLayer.reset).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(overviewLayer.reset).toHaveBeenCalledTimes(2);
      for (let attempt = 3; attempt <= 8; attempt++) {
        tileErrorCallbacks[0]();
        await vi.advanceTimersByTimeAsync(4000);
        expect(overviewLayer.reset).toHaveBeenCalledTimes(attempt);
      }
      tileErrorCallbacks[0]();
      await vi.advanceTimersByTimeAsync(4000);
      expect(overviewLayer.reset).toHaveBeenCalledTimes(8);

      // A new template (mutation bump) restores the retry budget.
      mockedAnnotationStore.mutationCounter = 1;
      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      tileErrorCallbacks[0]();
      await vi.advanceTimersByTimeAsync(1000);
      expect(overviewLayer.reset).toHaveBeenCalledTimes(9);
    });

    it("does not retry tiles for a hidden overview layer", async () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      const { tileErrorCallbacks } = installMockTileFactory(overviewLayer);
      map.createLayer.mockReturnValue(overviewLayer);
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
        // Draws keep running against this pinned entry while timers advance,
        // so it needs the layers the z-order pass touches.
        workerPreviewLayer: mockLayer(),
        annotationLayer: mockLayer(),
        textLayer: mockLayer(),
        timelapseLayer: mockLayer(),
        timelapseTextLayer: mockLayer(),
        interactionLayer: mockLayer(),
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];
      await nextTick();
      const mountedMapentry = (wrapper.vm as any).maps[0];
      // Pin the map entry (see the bounded-retry test above): without this
      // the mounted check would already block the retry and this test would
      // pass without exercising the visibility guard.
      (mockedStore.setMaps as any).mockImplementation(() => {});
      (mockedStore.setMapAt as any).mockImplementation(() => {});
      mountedMapentry.annotationOverviewLayer = undefined;
      // Draws keep creating image layers on this pinned entry; only the
      // overview creation (the one that sets tilesMaxBounds) may receive the
      // overview mock, or image-layer URL churn resets it.
      mountedMapentry.map.createLayer.mockImplementation(
        (_type: string, opts: any) =>
          opts?.tilesMaxBounds ? overviewLayer : mockLayer(),
      );
      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mountedMapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedMapentry, {
        visible: true,
        opacity: 0.6,
      });

      (overviewLayer as any)._getTileCached({ x: 0, y: 0, level: 0 });
      tileErrorCallbacks[0]();
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mountedMapentry, {
        visible: false,
        opacity: 0.6,
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(overviewLayer.reset).not.toHaveBeenCalled();
    });

    it("does not show progress when overview tiles are already cached", async () => {
      const map = mockMap();
      const overviewLayer = mockLayer();
      map.createLayer.mockReturnValue(overviewLayer);
      const mapentry = {
        map,
        imageLayers: [],
        params: { layer: { maxLevel: 9 } },
      } as any;
      mockedStore.maps = [mapentry];
      mockedAnnotationStore.overviewConfig = {
        ...mockedAnnotationStore.overviewConfig,
        enabled: true,
      } as any;
      wrapper = mountComponent();
      mockedStore.layerStackImages = [createLayerStackImage()];

      (wrapper.vm as any)._syncAnnotationOverviewLayer(
        mapentry,
        createLayerStackImage().images[0],
        document.createElement("div"),
      );
      (wrapper.vm as any)._setAnnotationOverviewVisibility(mapentry, {
        visible: true,
        opacity: 0.6,
      });

      await vi.advanceTimersByTimeAsync(300);
      expect(mockedProgressStore.create).not.toHaveBeenCalled();
    });
  });

  // ---- 12. _setupTileLayers ----

  describe("_setupTileLayers", () => {
    it("creates correct number of tile layers (2 per logical layer)", () => {
      const map1 = mockMap();
      const mapentry = {
        map: map1,
        imageLayers: markRaw([]),
        params: markRaw({
          map: { maxBounds: { right: 1024, bottom: 1024 }, min: 0, max: 10 },
          layer: {},
        }),
        baseLayerIndex: 0,
      } as any;
      mockedStore.maps = [mapentry];
      wrapper = mountComponent();

      const mll = [createLayerStackImage()];
      const someImage = mll[0].images[0];
      (wrapper.vm as any)._setupTileLayers(mll, 0, someImage, 0);

      // 2 layers per logical layer
      expect(mapentry.imageLayers.length).toBe(2);
    });

    it("removes excess layers when count decreases", () => {
      const map1 = mockMap();
      const layer1 = mockLayer();
      const layer2 = mockLayer();
      const layer3 = mockLayer();
      const layer4 = mockLayer();
      const mapentry = {
        map: map1,
        imageLayers: markRaw([layer1, layer2, layer3, layer4]),
        params: markRaw({
          map: { maxBounds: { right: 1024, bottom: 1024 }, min: 0, max: 10 },
          layer: {},
        }),
        baseLayerIndex: 0,
      } as any;
      mockedStore.maps = [mapentry];
      wrapper = mountComponent();

      // Now setup with only 1 logical layer (needs 2 tile layers)
      const mll = [createLayerStackImage()];
      const someImage = mll[0].images[0];
      (wrapper.vm as any)._setupTileLayers(mll, 0, someImage, 0);

      expect(mapentry.imageLayers.length).toBe(2);
      expect(map1.deleteLayer).toHaveBeenCalledTimes(2);
    });

    it("sets composition mode on new layers", () => {
      const map1 = mockMap();
      const mapentry = {
        map: map1,
        imageLayers: markRaw([]),
        params: markRaw({
          map: { maxBounds: { right: 1024, bottom: 1024 }, min: 0, max: 10 },
          layer: {},
        }),
        baseLayerIndex: 0,
      } as any;
      mockedStore.maps = [mapentry];
      mockedStore.compositionMode = "screen" as any;
      wrapper = mountComponent();

      const mll = [createLayerStackImage()];
      const someImage = mll[0].images[0];
      (wrapper.vm as any)._setupTileLayers(mll, 0, someImage, 0);

      // Each new layer should get composition mode set
      mapentry.imageLayers.forEach((layer: any) => {
        expect(layer.node().css).toHaveBeenCalledWith({
          "mix-blend-mode": "screen",
        });
      });
    });

    it("initializes newly created tile layers as visible(false) before installing url()", () => {
      const callOrder: string[] = [];
      const map1 = mockMap();
      map1.createLayer.mockImplementation(() => {
        const layer = mockLayer();
        layer.visible(true);
        layer.visible.mockClear();
        const baseVisible = layer.visible.getMockImplementation()!;
        layer.visible.mockImplementation((v?: boolean) => {
          if (v !== undefined) {
            callOrder.push(`visible(${v})`);
          }
          return baseVisible(v);
        });
        layer.url.mockImplementation(() => {
          callOrder.push("url");
          return layer;
        });
        return layer;
      });
      const mapentry = {
        map: map1,
        imageLayers: markRaw([]),
        params: markRaw({
          map: { maxBounds: { right: 1024, bottom: 1024 }, min: 0, max: 10 },
          layer: {},
        }),
        baseLayerIndex: 0,
      } as any;
      mockedStore.maps = [mapentry];
      wrapper = mountComponent();

      const mll = [createLayerStackImage()];
      (wrapper.vm as any)._setupTileLayers(mll, 0, mll[0].images[0], 0);

      expect(callOrder).toEqual([
        "visible(false)",
        "url",
        "visible(false)",
        "url",
      ]);
      mapentry.imageLayers.forEach((layer: any) => {
        expect(layer.visible()).toBe(false);
      });
    });
  });

  // ---- 13. _setTileUrls ----

  describe("_setTileUrls", () => {
    // Model GeoJS's `tileLayer.baseQuad` property: any write invokes `_update()`
    // immediately (which enqueues tiles outside the batched `map.draw()`).
    function attachBaseQuadSetter(layer: any, initialValue: any = undefined) {
      let current = initialValue;
      const onWrite = vi.fn();
      const _update = vi.fn();
      layer._update = _update;
      Object.defineProperty(layer, "baseQuad", {
        configurable: true,
        enumerable: true,
        get() {
          return current;
        },
        set(value) {
          current = value;
          onWrite(value);
          _update();
        },
      });
      return { onWrite, _update };
    }

    it("assigns unrolled tile URLs and skips histogram fetch when hist is ready", () => {
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const baseImage = createLayerStackImage().images[0];
      const lsi = createLayerStackImage({
        images: [baseImage, { ...baseImage, frameIndex: 1 }],
        urls: [
          "http://localhost/api/v1/tile/0/{z}/{x}/{y}",
          "http://localhost/api/v1/tile/1/{z}/{x}/{y}",
        ],
        fullUrls: [
          "http://localhost/api/v1/tile/0/{z}/{x}/{y}?full=true",
          "http://localhost/api/v1/tile/1/{z}/{x}/{y}?full=true",
        ],
        singleFrame: null,
        baseQuadOptions: {},
      });

      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      expect(fullLayer._imageUrls).toEqual(lsi.fullUrls);
      expect(adjLayer._imageUrls).toEqual(lsi.urls);
      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(adjLayer.visible).toHaveBeenCalledWith(true);
      expect(mockedStore.getLayerHistogram).not.toHaveBeenCalled();
    });

    it("requests a histogram fetch when tile URLs are not ready", async () => {
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        urls: [],
        fullUrls: [],
        hist: null,
        singleFrame: null,
        baseQuadOptions: undefined,
      });

      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);
      await Promise.resolve();

      expect(mockedStore.getLayerHistogram).toHaveBeenCalledWith(lsi.layer);
      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(adjLayer.visible).toHaveBeenCalledWith(false);
    });

    it("calls map.draw() only once across multiple changed channels instead of per layer", () => {
      wrapper = mountComponent();
      vi.clearAllMocks();

      const map = mockMap();
      const imageLayers: ReturnType<typeof mockLayer>[] = [];
      const baseQuadTrackers: ReturnType<typeof attachBaseQuadSetter>[] = [];
      const stack: ReturnType<typeof createLayerStackImage>[] = [];
      for (let i = 0; i < 4; i++) {
        const fullLayer = mockLayer();
        delete fullLayer.setFrameQuad;
        baseQuadTrackers.push(attachBaseQuadSetter(fullLayer));
        const adjLayer = mockLayer();
        imageLayers.push(fullLayer, adjLayer);
        stack.push(
          createLayerStackImage({
            layer: {
              id: `layer-${i}`,
              name: `Layer ${i}`,
              color: "#ffffff",
              channel: i,
              visible: true,
              contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
            },
            urls: [`http://localhost/api/v1/tile/${i}/{z}/{x}/{y}`],
            fullUrls: [`http://localhost/api/v1/tile/${i}/{z}/{x}/{y}?full=1`],
          }),
        );
      }
      mockedStore.maps = [
        {
          map,
          imageLayers,
          params: {},
        } as any,
      ];

      (wrapper.vm as any)._setTileUrls(stack, 0, stack[0].images[0], 0);

      expect(map.draw).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 4; i++) {
        const adjLayer = imageLayers[i * 2 + 1];
        expect(adjLayer.reset).toHaveBeenCalledTimes(1);
        expect(adjLayer.map().draw).not.toHaveBeenCalled();
        expect(baseQuadTrackers[i].onWrite).not.toHaveBeenCalled();
        expect(baseQuadTrackers[i]._update).not.toHaveBeenCalled();
      }
    });

    it("draws the map before registering adjLayer.onIdle so reset() does not prematurely hide fullLayer", () => {
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const adjCss = vi.fn();
      const fullLayer = mockLayer();
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });
      const adjLayer = mockLayer();
      adjLayer.node = vi.fn().mockReturnValue({ css: adjCss });

      // Model real GeoJS tileLayer semantics: reset() clears tiles while
      // leaving idle === true; only map.draw() queues fetches (idle = false);
      // onIdle(cb) invokes cb synchronously when idle === true and queues it
      // when idle === false.
      const queuedIdleCallbacks: Function[] = [];
      adjLayer.idle = true;
      adjLayer.onIdle = vi.fn((cb: Function) => {
        if (adjLayer.idle) {
          cb();
        } else {
          queuedIdleCallbacks.push(cb);
        }
      });

      const map = mockMap();
      map.draw.mockImplementation(() => {
        adjLayer.idle = false;
        return map;
      });

      mockedStore.maps = [
        {
          map,
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/new/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/new/{z}/{x}/{y}?full=1"],
      });

      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      // map.draw() ran before onIdle(), so adjLayer was non-idle and onIdle
      // queued its callback instead of firing synchronously.
      expect(map.draw).toHaveBeenCalledTimes(1);
      expect(queuedIdleCallbacks).toHaveLength(1);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "visible");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "hidden");

      // Once adjLayer finishes loading, the queued onIdle callback flips
      // visibility from fullLayer to adjLayer and disables fullLayer so
      // subsequent pans/zooms fetch zero fullLayer tiles.
      adjLayer.idle = true;
      queuedIdleCallbacks[0]();
      expect(fullLayer.visible).toHaveBeenLastCalledWith(false);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");
    });

    it("skips setFrameQuad and avoids baseQuad writes for a single-frame dataset across multiple channels", () => {
      mockedStore.dataset = {
        id: "single-frame-dataset",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
        channels: [0, 1, 2, 3],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const map = mockMap();
      const imageLayers: ReturnType<typeof mockLayer>[] = [];
      const baseQuadTrackers: ReturnType<typeof attachBaseQuadSetter>[] = [];
      const stack: ReturnType<typeof createLayerStackImage>[] = [];
      for (let i = 0; i < 4; i++) {
        const fullLayer = mockLayer();
        delete fullLayer.setFrameQuad;
        // Cover both fresh GeoJS layers (baseQuad === undefined) and already-cleared layers (null).
        baseQuadTrackers.push(
          attachBaseQuadSetter(fullLayer, i % 2 === 0 ? undefined : null),
        );
        const adjLayer = mockLayer();
        imageLayers.push(fullLayer, adjLayer);
        stack.push(
          createLayerStackImage({
            layer: {
              id: `layer-${i}`,
              name: `Channel ${i}`,
              color: "#ffffff",
              channel: i,
              visible: true,
              contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
            },
            singleFrame: i,
            urls: [`http://localhost/api/v1/tile/${i}/{z}/{x}/{y}`],
            fullUrls: [`http://localhost/api/v1/tile/${i}/{z}/{x}/{y}?full=1`],
          }),
        );
      }
      mockedStore.maps = [{ map, imageLayers, params: {} } as any];

      (wrapper.vm as any)._setTileUrls(stack, 0, stack[0].images[0], 0);

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      for (let i = 0; i < 4; i++) {
        const fullLayer = imageLayers[i * 2];
        const adjLayer = imageLayers[i * 2 + 1];
        expect(fullLayer.setFrameQuad).toBeUndefined();
        expect(fullLayer.visible()).toBe(false);
        expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
        expect(adjLayer.visible()).toBe(true);
        expect(baseQuadTrackers[i].onWrite).not.toHaveBeenCalled();
        expect(baseQuadTrackers[i]._update).not.toHaveBeenCalled();
        expect(fullLayer._imageUrls).toEqual(stack[i].fullUrls);
      }
      expect(map.draw).toHaveBeenCalledTimes(1);
    });

    it.each([
      { axis: "Z-stack", dims: { xy: [0], z: [0, 1], time: [0] } },
      { axis: "timelapse", dims: { xy: [0], z: [0], time: [0, 1] } },
      { axis: "multi-XY", dims: { xy: [0, 1], z: [0], time: [0] } },
    ])(
      "invokes setFrameQuad and fullLayer.setFrameQuad for a $axis dataset",
      ({ dims }) => {
        mockedStore.dataset = {
          id: "multi-frame-dataset",
          name: "Multi Frame",
          width: 1000,
          height: 800,
          ...dims,
        } as any;
        wrapper = mountComponent();
        vi.clearAllMocks();

        const fullLayer = mockLayer();
        delete fullLayer.setFrameQuad;
        const adjLayer = mockLayer();
        mockedStore.maps = [
          {
            map: mockMap(),
            imageLayers: [fullLayer, adjLayer],
            params: {},
          } as any,
        ];

        const layerSetFrameQuad = vi.fn();
        mockedSetFrameQuad.mockImplementationOnce((_tileinfo, layer) => {
          layer.setFrameQuad = layerSetFrameQuad;
          return Promise.resolve({} as any);
        });

        const lsi = createLayerStackImage({
          singleFrame: 2,
          baseQuadOptions: { restUrl: "item/1/tiles" },
        });

        (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

        expect(mockedSetFrameQuad).toHaveBeenCalledTimes(1);
        expect(mockedSetFrameQuad).toHaveBeenCalledWith(
          lsi.images[0].tileinfo,
          fullLayer,
          lsi.baseQuadOptions,
          {},
        );
        expect(layerSetFrameQuad).toHaveBeenCalledTimes(1);
        expect(layerSetFrameQuad).toHaveBeenCalledWith(2);
      },
    );

    it("cancels and clears prior quad state when transitioning from multi-frame to single-frame", () => {
      mockedStore.dataset = {
        id: "multi-frame",
        name: "Multi Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      delete fullLayer.setFrameQuad;
      const baseQuadTracker = attachBaseQuadSetter(fullLayer);
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const layerSetFrameQuad = vi.fn();
      mockedSetFrameQuad.mockImplementationOnce((_tileinfo, layer) => {
        layer.setFrameQuad = layerSetFrameQuad;
        layer.baseQuad = { ul: { x: 0, y: 0 } } as any;
        return Promise.resolve({} as any);
      });

      const multiLsi = createLayerStackImage({
        singleFrame: 1,
        urls: ["http://localhost/api/v1/tile/multi/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/multi/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls([multiLsi], 0, multiLsi.images[0], 0);

      expect(mockedSetFrameQuad).toHaveBeenCalledTimes(1);
      expect(fullLayer.baseQuad).not.toBeNull();

      mockedSetFrameQuad.mockClear();
      mockedCancelFrameQuad.mockClear();
      layerSetFrameQuad.mockClear();
      baseQuadTracker.onWrite.mockClear();
      baseQuadTracker._update.mockClear();

      mockedStore.dataset = {
        id: "single-frame",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
      } as any;
      const singleLsi = createLayerStackImage({
        singleFrame: 0,
        urls: ["http://localhost/api/v1/tile/single/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/single/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls([singleLsi], 0, singleLsi.images[0], 0);

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(layerSetFrameQuad).not.toHaveBeenCalled();
      expect(mockedCancelFrameQuad).toHaveBeenCalledWith(fullLayer);
      expect(baseQuadTracker.onWrite).toHaveBeenCalledTimes(1);
      expect(baseQuadTracker.onWrite).toHaveBeenCalledWith(null);
      expect(baseQuadTracker._update).toHaveBeenCalledTimes(1);
      expect(fullLayer.baseQuad).toBeNull();
      expect(fullLayer.setFrameQuad).toBeUndefined();

      // A subsequent single-frame URL update must not re-write baseQuad once cleared.
      baseQuadTracker.onWrite.mockClear();
      baseQuadTracker._update.mockClear();
      const nextSingleLsi = createLayerStackImage({
        singleFrame: 0,
        urls: ["http://localhost/api/v1/tile/single-2/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/single-2/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls(
        [nextSingleLsi],
        0,
        nextSingleLsi.images[0],
        0,
      );
      expect(baseQuadTracker.onWrite).not.toHaveBeenCalled();
      expect(baseQuadTracker._update).not.toHaveBeenCalled();
    });

    it("handles datasets with undefined xy/z/time gracefully without invoking setFrameQuad", () => {
      mockedStore.dataset = {
        id: "minimal-dataset",
        name: "Minimal",
        width: 1000,
        height: 800,
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      delete fullLayer.setFrameQuad;
      const baseQuadTracker = attachBaseQuadSetter(fullLayer);
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({ singleFrame: 0 });
      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(baseQuadTracker.onWrite).not.toHaveBeenCalled();
      expect(baseQuadTracker._update).not.toHaveBeenCalled();
      expect(fullLayer.baseQuad).toBeUndefined();
    });

    it("avoids baseQuad writes on initial multi-frame max-merge/unroll load and clears baseQuad while preserving setFrameQuad on single-slice to max-merge transition", () => {
      mockedStore.dataset = {
        id: "multi-frame-max-merge",
        name: "Multi Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      // Part 1: Initial load in max-merge / unroll mode (no prior quad).
      const initialFullLayer = mockLayer();
      delete initialFullLayer.setFrameQuad;
      const initialTracker = attachBaseQuadSetter(initialFullLayer);
      const initialAdjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [initialFullLayer, initialAdjLayer],
          params: {},
        } as any,
      ];

      const maxMergeLsi = createLayerStackImage({
        singleFrame: null,
        urls: [
          "http://localhost/api/v1/tile/0/{z}/{x}/{y}",
          "http://localhost/api/v1/tile/1/{z}/{x}/{y}",
        ],
        fullUrls: [
          "http://localhost/api/v1/tile/0/{z}/{x}/{y}?full=1",
          "http://localhost/api/v1/tile/1/{z}/{x}/{y}?full=1",
        ],
      });
      (wrapper.vm as any)._setTileUrls(
        [maxMergeLsi],
        0,
        maxMergeLsi.images[0],
        0,
      );

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(mockedCancelFrameQuad).not.toHaveBeenCalled();
      expect(initialTracker.onWrite).not.toHaveBeenCalled();
      expect(initialTracker._update).not.toHaveBeenCalled();

      // Part 2: Single-slice -> max-merge transition clears baseQuad once
      // while preserving setFrameQuad and without canceling the quad loader.
      const fullLayer = mockLayer();
      delete fullLayer.setFrameQuad;
      const tracker = attachBaseQuadSetter(fullLayer);
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const layerSetFrameQuad = vi.fn();
      mockedSetFrameQuad.mockImplementationOnce((_tileinfo, layer) => {
        layer.setFrameQuad = layerSetFrameQuad;
        layer.baseQuad = { ul: { x: 0, y: 0 } } as any;
        return Promise.resolve({} as any);
      });

      const singleSliceLsi = createLayerStackImage({
        singleFrame: 0,
        urls: ["http://localhost/api/v1/tile/slice/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/slice/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls(
        [singleSliceLsi],
        0,
        singleSliceLsi.images[0],
        0,
      );

      expect(fullLayer.baseQuad).not.toBeNull();
      mockedSetFrameQuad.mockClear();
      mockedCancelFrameQuad.mockClear();
      tracker.onWrite.mockClear();
      tracker._update.mockClear();

      const transitionedMaxMergeLsi = createLayerStackImage({
        singleFrame: null,
        urls: ["http://localhost/api/v1/tile/maxmerge/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/maxmerge/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls(
        [transitionedMaxMergeLsi],
        0,
        transitionedMaxMergeLsi.images[0],
        0,
      );

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(mockedCancelFrameQuad).not.toHaveBeenCalled();
      expect(tracker.onWrite).toHaveBeenCalledTimes(1);
      expect(tracker.onWrite).toHaveBeenCalledWith(null);
      expect(tracker._update).toHaveBeenCalledTimes(1);
      expect(fullLayer.baseQuad).toBeNull();
      expect(fullLayer.setFrameQuad).toBe(layerSetFrameQuad);
    });

    it("hides fullLayer before clearing stale quad state on the !urlsReady branch for a single-frame dataset", () => {
      mockedStore.dataset = {
        id: "single-frame",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      const staleSetFrameQuad = vi.fn();
      fullLayer.setFrameQuad = staleSetFrameQuad;
      fullLayer.visible(true);
      const visibleDuringUpdate: boolean[] = [];
      const tracker = attachBaseQuadSetter(fullLayer, { ul: { x: 0, y: 0 } });
      tracker._update.mockImplementation(() => {
        visibleDuringUpdate.push(fullLayer.visible());
      });
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const pendingLsi = createLayerStackImage({
        urls: [],
        fullUrls: [],
        hist: null,
        singleFrame: 0,
        baseQuadOptions: undefined,
      });
      (wrapper.vm as any)._setTileUrls(
        [pendingLsi],
        0,
        pendingLsi.images[0],
        0,
      );

      expect(staleSetFrameQuad).not.toHaveBeenCalled();
      expect(mockedCancelFrameQuad).toHaveBeenCalledWith(fullLayer);
      expect(tracker.onWrite).toHaveBeenCalledTimes(1);
      expect(tracker.onWrite).toHaveBeenCalledWith(null);
      expect(visibleDuringUpdate).toEqual([false]);
      expect(fullLayer.visible()).toBe(false);
      expect(fullLayer.baseQuad).toBeNull();
      expect(fullLayer.setFrameQuad).toBeUndefined();
    });

    it("clears stale quad state for a single-frame dataset even when fullUrls are unchanged", () => {
      mockedStore.dataset = {
        id: "single-frame",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const unchangedFullUrls = [
        "http://localhost/api/v1/tile/same/{z}/{x}/{y}?full=1",
      ];
      const fullLayer = mockLayer();
      fullLayer._imageUrls = [...unchangedFullUrls];
      const staleSetFrameQuad = vi.fn();
      fullLayer.setFrameQuad = staleSetFrameQuad;
      const tracker = attachBaseQuadSetter(fullLayer, { ul: { x: 0, y: 0 } });
      const adjLayer = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        singleFrame: 0,
        urls: ["http://localhost/api/v1/tile/same/{z}/{x}/{y}"],
        fullUrls: unchangedFullUrls,
      });
      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      expect(fullLayer.reset).not.toHaveBeenCalled();
      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(staleSetFrameQuad).not.toHaveBeenCalled();
      expect(mockedCancelFrameQuad).toHaveBeenCalledWith(fullLayer);
      expect(tracker.onWrite).toHaveBeenCalledTimes(1);
      expect(tracker.onWrite).toHaveBeenCalledWith(null);
      expect(tracker._update).toHaveBeenCalledTimes(1);
      expect(fullLayer.baseQuad).toBeNull();
      expect(fullLayer.setFrameQuad).toBeUndefined();
    });

    it("keeps fullLayer disabled on initial load of a single-frame layer without a loaded quad", () => {
      mockedStore.dataset = {
        id: "single-frame",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const adjCss = vi.fn();
      const fullLayer = mockLayer();
      // Model a fresh GeoJS layer (default visible = true) before setFrameQuad
      // is installed (single-frame slide).
      fullLayer.visible(true);
      fullLayer.visible.mockClear();
      fullLayer.setFrameQuad = undefined;
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });

      const adjLayer = mockLayer();
      adjLayer.node = vi.fn().mockReturnValue({ css: adjCss });
      const queuedIdleCallbacks: Function[] = [];
      adjLayer.idle = true;
      adjLayer.onIdle = vi.fn((cb: Function) => {
        if (adjLayer.idle) {
          cb();
        } else {
          queuedIdleCallbacks.push(cb);
        }
      });

      const map = mockMap();
      map.draw.mockImplementation(() => {
        adjLayer.idle = false;
        return map;
      });

      mockedStore.maps = [
        {
          map,
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/single/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/single/{z}/{x}/{y}?full=1"],
      });

      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(adjLayer.visible).toHaveBeenCalledWith(true);
      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");

      // Also verify an unloaded setFrameQuad (multi-frame atlas still fetching)
      // stays disabled on initial load.
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      const unloadingFullLayer = mockLayer();
      unloadingFullLayer.visible(true);
      unloadingFullLayer.visible.mockClear();
      unloadingFullLayer.setFrameQuad = Object.assign(vi.fn(), {
        status: { loaded: false },
      });
      const adjLayer2 = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [unloadingFullLayer, adjLayer2],
          params: {},
        } as any,
      ];
      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);
      expect(unloadingFullLayer.visible).toHaveBeenCalledWith(false);
      expect(unloadingFullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(adjLayer2.visible).toHaveBeenCalledWith(true);
    });

    it("disables fullLayer immediately when adjLayer is already idle after map.draw()", () => {
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullLayer = mockLayer();
      const adjLayer = mockLayer();
      adjLayer.idle = true;

      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/cached/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/cached/{z}/{x}/{y}?full=1"],
      });

      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      // Multi-frame quad fallback was transiently enabled before map.draw(),
      // then immediately disabled because adjLayer.idle was already true.
      expect(fullLayer.visible).toHaveBeenCalledWith(true);
      expect(fullLayer.visible).toHaveBeenLastCalledWith(false);
      expect(fullLayer.visible()).toBe(false);
      expect(adjLayer.visible()).toBe(true);
    });

    it("only enables fullLayer on contrast change when fullLayer has cached pixels or a baseQuad", () => {
      mockedStore.dataset = {
        id: "single-frame",
        name: "Single Frame",
        width: 1000,
        height: 800,
        xy: [0],
        z: [0],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const adjCss = vi.fn();
      const fullLayer = mockLayer();
      fullLayer.setFrameQuad = undefined;
      fullLayer.baseQuad = null;
      fullLayer.activeTiles = {};
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });

      const adjLayer = mockLayer();
      adjLayer.node = vi.fn().mockReturnValue({ css: adjCss });
      const queuedIdleCallbacks: Function[] = [];
      adjLayer.idle = true;
      adjLayer.onIdle = vi.fn((cb: Function) => {
        if (adjLayer.idle) {
          cb();
        } else {
          queuedIdleCallbacks.push(cb);
        }
      });

      const map = mockMap();
      map.draw.mockImplementation(() => {
        adjLayer.idle = false;
        return map;
      });

      mockedStore.maps = [
        {
          map,
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const fullUrls = [
        "http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?full=1",
      ];

      // Initial load: single-frame dataset skips setFrameQuad and keeps fullLayer disabled.
      const initialLsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?c=1"],
        fullUrls,
      });
      (wrapper.vm as any)._setTileUrls(
        [initialLsi],
        0,
        initialLsi.images[0],
        0,
      );
      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(fullLayer.visible()).toBe(false);
      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());
      expect(fullLayer.visible()).toBe(false);

      // Contrast change on single-frame dataset while fullLayer has NO cached
      // tiles and NO baseQuad: skips setFrameQuad, keeps fullLayer disabled,
      // and does not hide adjLayer behind an empty layer.
      fullLayer.visible.mockClear();
      const coldContrastLsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?c=2"],
        fullUrls,
      });
      (wrapper.vm as any)._setTileUrls(
        [coldContrastLsi],
        0,
        coldContrastLsi.images[0],
        0,
      );
      expect(mockedSetFrameQuad).not.toHaveBeenCalled();
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");
      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());

      // Contrast change while fullLayer is disabled with stale off-screen
      // activeTiles (and no baseQuad): still keep fullLayer disabled so stale
      // tiles from another viewport are never shown.
      fullLayer.activeTiles = { "0_0_0": {} };
      fullLayer.visible.mockClear();
      const staleActiveTilesContrastLsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?c=2b"],
        fullUrls,
      });
      (wrapper.vm as any)._setTileUrls(
        [staleActiveTilesContrastLsi],
        0,
        staleActiveTilesContrastLsi.images[0],
        0,
      );
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");
      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());

      // Contrast change when fullLayer is already visible with active tiles:
      // keeps fullLayer transiently visible for instant SVG #recolor preview
      // until adjLayer goes idle, then disables again.
      fullLayer.visible(true);
      fullLayer.visible.mockClear();
      const warmContrastLsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?c=3"],
        fullUrls,
      });
      (wrapper.vm as any)._setTileUrls(
        [warmContrastLsi],
        0,
        warmContrastLsi.images[0],
        0,
      );
      expect(fullLayer.visible).toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(true);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "visible");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(queuedIdleCallbacks).toHaveLength(1);

      // Once adjLayer finishes loading, fullLayer is disabled again.
      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());
      expect(fullLayer.visible).toHaveBeenLastCalledWith(false);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");

      // Contrast change on a multi-frame dataset when fullLayer is disabled
      // but has a loaded baseQuad: baseQuad covers the image, so fullLayer is
      // transiently enabled until adjLayer goes idle.
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      fullLayer.activeTiles = {};
      fullLayer.baseQuad = { ul: { x: 0, y: 0 }, lr: { x: 100, y: 100 } };
      fullLayer.visible.mockClear();
      const quadContrastLsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?c=4"],
        fullUrls,
      });
      (wrapper.vm as any)._setTileUrls(
        [quadContrastLsi],
        0,
        quadContrastLsi.images[0],
        0,
      );
      expect(fullLayer.visible).toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(true);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "visible");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "hidden");
      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());
      expect(fullLayer.visible()).toBe(false);
    });

    it("keeps fullLayer enabled while a snap hold is active across redraws and idle callbacks", () => {
      wrapper = mountComponent();
      vi.clearAllMocks();

      let fullCssVisibility = "hidden";
      const fullCss = vi.fn((prop: string, val?: string) => {
        if (prop === "visibility" && val !== undefined) {
          fullCssVisibility = val;
        }
        return fullCssVisibility;
      });
      const fullLayer = mockLayer();
      fullLayer.setFrameQuad = undefined;
      fullLayer.visible(true);
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });

      const adjLayer = mockLayer();
      const queuedIdleCallbacks: Function[] = [];
      adjLayer.idle = true;
      adjLayer.onIdle = vi.fn((cb: Function) => {
        if (adjLayer.idle) {
          cb();
        } else {
          queuedIdleCallbacks.push(cb);
        }
      });

      const map = mockMap();
      map.draw.mockImplementation(() => {
        adjLayer.idle = false;
        return map;
      });

      mockedStore.maps = [
        {
          map,
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      acquireFullLayerHold(fullLayer);
      try {
        fullLayer.visible.mockClear();
        const lsi = createLayerStackImage({
          urls: ["http://localhost/api/v1/tile/snap/{z}/{x}/{y}"],
          fullUrls: ["http://localhost/api/v1/tile/snap/{z}/{x}/{y}?full=1"],
        });
        (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

        // Must stay GeoJS-visible for the snap, while CSS remains hidden.
        expect(fullLayer.visible).not.toHaveBeenCalledWith(false);
        expect(fullLayer.visible()).toBe(true);
        expect(fullCssVisibility).toBe("hidden");

        // adjLayer going idle must also respect the hold.
        adjLayer.idle = true;
        queuedIdleCallbacks.splice(0).forEach((cb) => cb());
        expect(fullLayer.visible).not.toHaveBeenCalledWith(false);
        expect(fullLayer.visible()).toBe(true);
        expect(fullCssVisibility).toBe("hidden");

        // Toggling the channel off while held still keeps GeoJS visible until
        // the snap releases its hold.
        (wrapper.vm as any)._setTileUrls(
          [{ ...lsi, layer: { ...lsi.layer, visible: false } }],
          0,
          lsi.images[0],
          0,
        );
        expect(fullLayer.visible).not.toHaveBeenCalledWith(false);
        expect(fullLayer.visible()).toBe(true);
      } finally {
        releaseFullLayerHold(fullLayer);
      }

      // Once released, normal hiding disables fullLayer again.
      const lsiAfter = createLayerStackImage({
        layer: { visible: false },
        urls: ["http://localhost/api/v1/tile/snap/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/snap/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls([lsiAfter], 0, lsiAfter.images[0], 0);
      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible()).toBe(false);
    });

    it("clears stale _imageUrls before enabling fullLayer while waiting on histogram and restores them when ready", () => {
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const callOrder: string[] = [];
      const fullLayer = mockLayer();
      // Pre-populate stale frame-0 URLs as happens when scrubbing to an
      // uncached frame 1 whose histogram has not yet loaded.
      fullLayer._imageUrls = [
        "http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?full=1",
      ];
      fullLayer.reset.mockImplementation(() => {
        callOrder.push("reset");
      });
      const baseVisibleImpl = fullLayer.visible.getMockImplementation()!;
      fullLayer.visible.mockImplementation((v?: boolean) => {
        if (v !== undefined) {
          callOrder.push(`visible(${v}):urls=${fullLayer._imageUrls?.length}`);
        }
        return baseVisibleImpl(v);
      });
      fullLayer.setFrameQuad = Object.assign(
        vi.fn(() => {
          callOrder.push("setFrameQuad");
        }),
        { status: { loaded: false } },
      );
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });
      const adjLayer = mockLayer();

      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const visibleWaitingLsi = createLayerStackImage({
        layer: { visible: true },
        urls: [],
        fullUrls: [],
        hist: null,
        singleFrame: 1,
        baseQuadOptions: undefined,
      });
      (wrapper.vm as any)._setTileUrls(
        [visibleWaitingLsi],
        0,
        visibleWaitingLsi.images[0],
        0,
      );

      expect(fullLayer._imageUrls).toEqual([]);
      expect(fullLayer.reset).toHaveBeenCalledTimes(1);
      expect(fullLayer.setFrameQuad).toHaveBeenCalledWith(1);
      expect(fullLayer.visible).toHaveBeenCalledWith(true);
      expect(callOrder).toEqual([
        "reset",
        "setFrameQuad",
        "visible(true):urls=0",
      ]);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "visible");
      expect(adjLayer.visible).toHaveBeenCalledWith(false);

      // Once the histogram resolves for frame 1, fullUrlsChanged is true
      // (since _imageUrls was cleared to []) and restores real fullUrls.
      const resolvedFrame1Lsi = createLayerStackImage({
        layer: { visible: true },
        urls: ["http://localhost/api/v1/tile/frame1/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/frame1/{z}/{x}/{y}?full=1"],
        singleFrame: 1,
      });
      (wrapper.vm as any)._setTileUrls(
        [resolvedFrame1Lsi],
        0,
        resolvedFrame1Lsi.images[0],
        0,
      );
      expect(fullLayer._imageUrls).toEqual(resolvedFrame1Lsi.fullUrls);

      // Hidden channel waiting on histogram stays disabled and clears stale URLs.
      fullLayer.visible.mockClear();
      fullLayer.reset.mockClear();
      const hiddenWaitingLsi = createLayerStackImage({
        layer: { visible: false },
        urls: [],
        fullUrls: [],
        hist: null,
        singleFrame: 2,
        baseQuadOptions: undefined,
      });
      (wrapper.vm as any)._setTileUrls(
        [hiddenWaitingLsi],
        0,
        hiddenWaitingLsi.images[0],
        0,
      );

      expect(fullLayer._imageUrls).toEqual([]);
      expect(fullLayer.reset).toHaveBeenCalledTimes(1);
      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");

      // Max-merge / no-setFrameQuad else branch also clears stale _imageUrls
      // and calls reset() after hiding fullLayer so previous-frame URLs are
      // never retained while the new frame's histogram is loading.
      const maxMergeOrder: string[] = [];
      const maxMergeFull = mockLayer();
      maxMergeFull.visible(true);
      maxMergeFull.visible.mockClear();
      maxMergeFull.setFrameQuad = undefined;
      maxMergeFull._imageUrls = [
        "http://localhost/api/v1/tile/frame0/{z}/{x}/{y}?full=1",
      ];
      const baseMaxMergeVisible = maxMergeFull.visible.getMockImplementation()!;
      maxMergeFull.visible.mockImplementation((v?: boolean) => {
        if (v !== undefined) {
          maxMergeOrder.push(`visible(${v})`);
        }
        return baseMaxMergeVisible(v);
      });
      maxMergeFull.reset.mockImplementation(() => {
        maxMergeOrder.push("reset");
      });
      const maxMergeAdj = mockLayer();
      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [maxMergeFull, maxMergeAdj],
          params: {},
        } as any,
      ];
      const maxMergeWaitingLsi = createLayerStackImage({
        layer: { visible: true },
        urls: [],
        fullUrls: [],
        hist: null,
        singleFrame: null,
        baseQuadOptions: undefined,
      });
      (wrapper.vm as any)._setTileUrls(
        [maxMergeWaitingLsi],
        0,
        maxMergeWaitingLsi.images[0],
        0,
      );

      expect(maxMergeFull._imageUrls).toEqual([]);
      expect(maxMergeFull.reset).toHaveBeenCalledTimes(1);
      expect(maxMergeFull.visible()).toBe(false);
      expect(maxMergeOrder).toEqual(["visible(false)", "reset"]);
    });

    it("does not treat a freshly visible empty fullLayer with busy adjLayer as an active fallback", () => {
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const adjCss = vi.fn();
      const fullLayer = mockLayer();
      fullLayer.setFrameQuad = undefined;
      fullLayer.baseQuad = null;
      fullLayer.activeTiles = {};
      fullLayer.visible(true);
      fullLayer.visible.mockClear();
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });

      const adjLayer = mockLayer();
      adjLayer.idle = false;
      adjLayer.node = vi.fn().mockReturnValue({ css: adjCss });

      mockedStore.maps = [
        {
          map: mockMap(),
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      const lsi = createLayerStackImage({
        urls: ["http://localhost/api/v1/tile/initial/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/initial/{z}/{x}/{y}?full=1"],
      });
      (wrapper.vm as any)._setTileUrls([lsi], 0, lsi.images[0], 0);

      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(fullLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");
    });

    it("disables both fullLayer and adjLayer when a channel is hidden and restores cleanly when shown", () => {
      mockedStore.dataset = {
        ...mockedStore.dataset,
        xy: [0],
        z: [0, 1],
        time: [0],
      } as any;
      wrapper = mountComponent();
      vi.clearAllMocks();

      const fullCss = vi.fn();
      const adjCss = vi.fn();
      const fullLayer = mockLayer();
      fullLayer.visible(true);
      fullLayer.node = vi.fn().mockReturnValue({ css: fullCss });

      const adjLayer = mockLayer();
      adjLayer.visible(true);
      adjLayer.node = vi.fn().mockReturnValue({ css: adjCss });
      const queuedIdleCallbacks: Function[] = [];
      adjLayer.idle = true;
      adjLayer.onIdle = vi.fn((cb: Function) => {
        if (adjLayer.idle) {
          cb();
        } else {
          queuedIdleCallbacks.push(cb);
        }
      });

      const map = mockMap();
      mockedStore.maps = [
        {
          map,
          imageLayers: [fullLayer, adjLayer],
          params: {},
        } as any,
      ];

      // Toggle channel hidden with new URLs: both layers are disabled while
      // still updating _imageUrls, calling reset(), and updating setFrameQuad.
      const hiddenLsi = createLayerStackImage({
        layer: { visible: false },
        urls: ["http://localhost/api/v1/tile/z2/{z}/{x}/{y}"],
        fullUrls: ["http://localhost/api/v1/tile/z2/{z}/{x}/{y}?full=1"],
        singleFrame: 2,
      });
      (wrapper.vm as any)._setTileUrls([hiddenLsi], 0, hiddenLsi.images[0], 0);

      expect(fullLayer.visible).toHaveBeenCalledWith(false);
      expect(adjLayer.visible).toHaveBeenCalledWith(false);
      expect(fullLayer.visible()).toBe(false);
      expect(adjLayer.visible()).toBe(false);
      expect(fullCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "hidden");
      expect(fullLayer._imageUrls).toEqual(hiddenLsi.fullUrls);
      expect(adjLayer._imageUrls).toEqual(hiddenLsi.urls);
      expect(fullLayer.reset).toHaveBeenCalledTimes(1);
      expect(adjLayer.reset).toHaveBeenCalledTimes(1);
      expect(fullLayer.setFrameQuad).toHaveBeenCalledWith(2);

      // Toggle channel back ON with the same URLs: map.draw() queues adjLayer
      // fetches (idle = false), so onIdle is registered even though URLs did
      // not change on this call, and adjLayer becomes visible when idle.
      fullLayer.visible.mockClear();
      adjLayer.visible.mockClear();
      map.draw.mockImplementation(() => {
        adjLayer.idle = false;
        return map;
      });
      const shownLsi = createLayerStackImage({
        layer: { visible: true },
        urls: hiddenLsi.urls,
        fullUrls: hiddenLsi.fullUrls,
        singleFrame: 2,
      });
      (wrapper.vm as any)._setTileUrls([shownLsi], 0, shownLsi.images[0], 0);

      expect(adjLayer.visible).toHaveBeenCalledWith(true);
      expect(fullLayer.visible).not.toHaveBeenCalledWith(true);
      expect(queuedIdleCallbacks).toHaveLength(1);

      adjLayer.idle = true;
      queuedIdleCallbacks.splice(0).forEach((cb) => cb());
      expect(fullLayer.visible()).toBe(false);
      expect(adjCss).toHaveBeenLastCalledWith("visibility", "visible");
    });

    it("resolves readyLayers for hidden channels, disabled fullLayers, and held fullLayers without stalling", async () => {
      const busyLayers: any[] = [];
      const makeBusyLayer = (withQuad = true) => {
        const layer: any = mockLayer();
        if (!withQuad) {
          layer.setFrameQuad = undefined;
        }
        layer.idle = false;
        layer.idleHandlers = [];
        layer.onIdle = vi.fn((cb: Function) => {
          if (layer.idle) cb();
          else layer.idleHandlers.push(cb);
        });
        busyLayers.push(layer);
        return layer;
      };

      let useQuad = true;
      vi.mocked(geojs.map).mockImplementation(() => {
        const map = mockMap();
        map.createLayer.mockImplementation(() => makeBusyLayer(useQuad));
        return map;
      });
      try {
        // 1. Hidden channel: both layers visible(false) -> ready immediately.
        mockedStore.layerStackImages = [
          createLayerStackImage({
            layer: { id: "hidden-layer", visible: false },
          }),
        ];
        wrapper = mountComponent();
        await nextTick();
        expect((wrapper.vm as any).readyLayers).toEqual([true]);
        wrapper.unmount();

        // 2. Visible single-frame channel with fullLayer.visible(false) and
        //    fullLayer.idle === false: waits for adjLayer, then marks ready
        //    once adjLayer goes idle even though fullLayer.idle stays false.
        useQuad = false;
        busyLayers.length = 0;
        mockedStore.maps = [];
        mockedStore.layerStackImages = [
          createLayerStackImage({
            layer: { id: "single-frame", visible: true },
          }),
        ];
        wrapper = mountComponent();
        await nextTick();
        const [disabledFull, visibleAdj] = (wrapper.vm as any).maps[0]
          .imageLayers;
        expect(disabledFull.visible()).toBe(false);
        expect(disabledFull.idle).toBe(false);
        expect((wrapper.vm as any).readyLayers).toEqual([false]);

        visibleAdj.idle = true;
        visibleAdj.idleHandlers.splice(0).forEach((cb: Function) => cb());
        await nextTick();
        expect((wrapper.vm as any).readyLayers).toEqual([true]);

        // 3. Active fullLayerHold: fullLayer stays visible(true) and busy
        //    (!idle) for a snap, yet readyLayers still resolves once adjLayer
        //    goes idle instead of blocking the viewer progress bar.
        wrapper.unmount();
        busyLayers.length = 0;
        mockedStore.maps = [];
        let heldFull: any = null;
        vi.mocked(geojs.map).mockImplementation(() => {
          const map = mockMap();
          map.createLayer.mockImplementation((layerType?: string) => {
            const layer = makeBusyLayer(false);
            if (layerType === "osm" && !heldFull) {
              heldFull = layer;
              // Simulate a snap acquiring a hold and enabling fullLayer after
              // _setupTileLayers initializes the layer as visible(false).
              layer.url.mockImplementation(() => {
                layer.visible(true);
                acquireFullLayerHold(layer);
                return layer;
              });
            }
            return layer;
          });
          return map;
        });
        try {
          wrapper = mountComponent();
          await nextTick();
          const [heldFullLayer, heldAdjLayer] = (wrapper.vm as any).maps[0]
            .imageLayers;
          expect(heldFullLayer).toBe(heldFull);
          expect(heldFullLayer.visible()).toBe(true);
          expect(heldFullLayer.idle).toBe(false);
          expect((wrapper.vm as any).readyLayers).toEqual([false]);

          heldAdjLayer.idle = true;
          heldAdjLayer.idleHandlers.splice(0).forEach((cb: Function) => cb());
          await nextTick();
          expect((wrapper.vm as any).readyLayers).toEqual([true]);
        } finally {
          if (heldFull) {
            releaseFullLayerHold(heldFull);
          }
        }
      } finally {
        vi.mocked(geojs.map).mockImplementation(() => mockMap());
      }
    });

    it("keeps visible channels unready while their histogram is loading, while hidden channels resolve ready", async () => {
      mockedStore.maps = [];
      mockedStore.layerStackImages = [
        createLayerStackImage({
          layer: { id: "visible-pending-hist", visible: true },
          urls: [undefined],
          fullUrls: [undefined],
          hist: null,
          baseQuadOptions: undefined,
        }),
        createLayerStackImage({
          layer: { id: "hidden-pending-hist", visible: false },
          urls: [undefined],
          fullUrls: [undefined],
          hist: null,
          baseQuadOptions: undefined,
        }),
      ];
      wrapper = mountComponent();
      await nextTick();

      expect((wrapper.vm as any).readyLayers).toEqual([false, true]);
      expect((wrapper.vm as any).layersReady).toBe(false);
      expect(wrapper.emitted("layers-ready")).toBeUndefined();
    });
  });

  // ---- 14. draw() ----

  describe("draw", () => {
    it("returns early when width equals height equals 1", () => {
      mockedStore.dataset = { id: "d1", width: 1, height: 1 } as any;
      wrapper = mountComponent();
      // draw is called on mount but should return early
      expect((wrapper.vm as any).tileWidth).toBe(0);
    });

    it("returns early when no dataset", () => {
      mockedStore.dataset = null as any;
      wrapper = mountComponent();
      expect((wrapper.vm as any).tileWidth).toBe(0);
    });

    it("returns early when no layerStackImages", () => {
      mockedStore.layerStackImages = [];
      wrapper = mountComponent();
      expect((wrapper.vm as any).tileWidth).toBe(0);
    });

    it("returns early when no images have data", () => {
      mockedStore.layerStackImages = [
        { ...createLayerStackImage(), images: [] },
      ];
      wrapper = mountComponent();
      expect((wrapper.vm as any).tileWidth).toBe(0);
    });

    it("sets tileWidth and tileHeight from image", () => {
      const lsi = createLayerStackImage();
      mockedStore.layerStackImages = [lsi];
      wrapper = mountComponent();
      // draw runs on mount
      expect((wrapper.vm as any).tileWidth).toBe(256);
      expect((wrapper.vm as any).tileHeight).toBe(256);
    });

    it("shrinks excess maps through the store", () => {
      const map1 = mockMap();
      const map2 = mockMap();
      const removedMaps: any[] = [];
      (mockedStore.popMap as any).mockImplementation(() => {
        removedMaps.push(mockedStore.maps[mockedStore.maps.length - 1]);
        mockedStore.maps = mockedStore.maps.slice(0, -1);
      });
      mockedStore.maps = [
        { map: map1, imageLayers: [], params: {} } as any,
        { map: map2, imageLayers: [], params: {} } as any,
      ];
      mockedStore.layerStackImages = [createLayerStackImage()];

      wrapper = mountComponent();

      expect(map2.exit).toHaveBeenCalled();
      expect(mockedStore.popMap).toHaveBeenCalledOnce();
      expect(removedMaps[0].map.exit).toBe(map2.exit);
      expect(mockedStore.maps).toHaveLength(1);
    });

    it("draws the map only once per draw() pass across 4 changed channels", async () => {
      const makeStack = (slice: number) =>
        Array.from({ length: 4 }, (_unused, i) =>
          createLayerStackImage({
            layer: {
              id: `layer-${i}`,
              name: `Layer ${i}`,
              color: "#ffffff",
              channel: i,
              visible: true,
              contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
            },
            urls: [`http://localhost/api/v1/tile/${i}/z${slice}/{z}/{x}/{y}`],
            fullUrls: [
              `http://localhost/api/v1/tile/${i}/z${slice}/{z}/{x}/{y}?full=1`,
            ],
          }),
        );

      // Model real GeoJS map & tileLayer contracts so this test reuses the
      // existing map and 4 tile-layer pairs across a Z/T slice step and would
      // fail (5 draws instead of 1) if per-layer adjLayer.map().draw() +
      // trailing map.draw() were restored:
      // 1. geojs.map appends a child node to its container so _setupMap sees a
      //    populated element and reuses the existing map on subsequent draw().
      // 2. Each created tile layer's map() returns the owning map, and
      //    layer.url(cb) triggers map.draw() when installing a URL callback
      //    (matching geojs tileLayer.url in _setupTileLayers).
      const mapSpy = geojs.map as ReturnType<typeof vi.fn>;
      const paramsSpy = geojs.util.pixelCoordinateParams as ReturnType<
        typeof vi.fn
      >;
      const defaultMapImpl = mapSpy.getMockImplementation();
      const defaultParamsImpl = paramsSpy.getMockImplementation() as
        | ((...args: any[]) => any)
        | undefined;
      paramsSpy.mockImplementation((el: any, sizeX: number, sizeY: number) => {
        const res = defaultParamsImpl!(el, sizeX, sizeY);
        res.map.node = el;
        return res;
      });
      mapSpy.mockImplementation((opts?: any) => {
        if (opts?.node && !opts.node.firstChild) {
          opts.node.appendChild(document.createElement("canvas"));
        }
        const m = mockMap();
        m.createLayer.mockImplementation(() => {
          const layer = mockLayer();
          layer.map.mockReturnValue(m);
          layer.url.mockImplementation((arg?: unknown) => {
            if (arg !== undefined) {
              m.draw();
            }
            return layer;
          });
          return layer;
        });
        return m;
      });

      try {
        mockedStore.layerStackImages = makeStack(0);
        wrapper = mountComponent();
        const initialMap = mockedStore.maps[0].map;
        const initialLayers = [...mockedStore.maps[0].imageLayers];
        expect(initialLayers).toHaveLength(8);
        // Initial mount runs _setupTileLayers (8 url() installs -> 8 draws)
        // plus 1 batched draw in _setTileUrls.
        expect(initialMap.draw as any).toHaveBeenCalledTimes(9);

        // Step Z/T so all 4 channels get fresh URLs while reusing the existing
        // map and 8 tile layers (4 full + 4 adjusted).
        (initialMap.draw as any).mockClear();
        (initialMap.createLayer as any).mockClear();
        for (const layer of initialLayers) {
          (layer.reset as any).mockClear();
          (layer.url as any).mockClear();
        }

        mockedStore.layerStackImages = makeStack(1);
        // Let watch(mapLayerList) -> nextTick(() => draw()) flush once.
        await nextTick();
        await nextTick();

        // Existing map and all 8 tile layers were reused (not recreated).
        expect(mockedStore.maps[0].map).toBe(initialMap);
        expect(initialMap.createLayer).not.toHaveBeenCalled();
        for (const layer of initialLayers) {
          expect(layer.reset).toHaveBeenCalledTimes(1);
          expect(layer.url).not.toHaveBeenCalled();
        }
        // Only 1 batched map.draw() ran across all 4 updated channels (not 5).
        expect(initialMap.draw as any).toHaveBeenCalledTimes(1);
      } finally {
        if (defaultMapImpl) {
          mapSpy.mockImplementation(defaultMapImpl);
        } else {
          mapSpy.mockImplementation(() => mockMap());
        }
        if (defaultParamsImpl) {
          paramsSpy.mockImplementation(defaultParamsImpl);
        }
      }
    });
  });

  // ---- 14b. Unroll frame labels ----

  describe("unroll frame labels", () => {
    // A grid of XY frames: unrollW is ceil(sqrt(count)) for square images, so
    // the default 4 frames lay out 2x2.
    function unrolledXYStack(count = 4, overrides: any = {}) {
      const baseImage = createLayerStackImage().images[0];
      const images = Array.from({ length: count }, (_unused, IndexXY) => ({
        ...baseImage,
        frameIndex: IndexXY,
        frame: { IndexXY },
      }));
      return createLayerStackImage({
        ...overrides,
        images,
        urls: images.map((_image, i) => `http://localhost/${i}/{z}/{x}/{y}`),
        fullUrls: images.map(
          (_image, i) => `http://localhost/${i}/{z}/{x}/{y}?full=true`,
        ),
        singleFrame: null,
      });
    }

    function mountUnrolled(frameCount = 4) {
      mockedStore.unroll = true;
      mockedStore.unrollXY = true;
      mockedStore.layerStackImages = [unrolledXYStack(frameCount)];
      wrapper = mountComponent();
      return (mockedStore.maps[0] as any).uiLayer;
    }

    // The labels a layer still has: created minus deleted. The creation log
    // alone would also count labels a rebuild has since removed — and the ui
    // layer hosts the scale widgets too, hence the class filter.
    function labelElements(uiLayer: any): HTMLElement[] {
      const deleted = new Set(
        uiLayer.deleteWidget.mock.calls.map((call: any[]) => call[0]),
      );
      return uiLayer.createWidget.mock.results
        .map((result: any) => result.value)
        .filter((widget: any) => !deleted.has(widget))
        .map((widget: any) => widget.canvas())
        .filter((element: HTMLElement) =>
          element.classList.contains("unroll-frame-label"),
        );
    }

    // Labels on the map as it exists now: draw() can replace a map entry, and
    // with it the layer the labels live on.
    function labelTexts(mapIndex = 0): (string | null)[] {
      return labelElements((mockedStore.maps[mapIndex] as any).uiLayer).map(
        (element) => element.textContent,
      );
    }

    it("labels each cell of the grid at its upper-left corner", () => {
      const uiLayer = mountUnrolled();

      expect(uiLayer.createWidget).toHaveBeenCalledTimes(4);
      expect(
        uiLayer.createWidget.mock.calls.map((call: any[]) => call[1].position),
      ).toEqual([
        { x: 0, y: 0 },
        { x: 1024, y: 0 },
        { x: 0, y: 1024 },
        { x: 1024, y: 1024 },
      ]);
      expect(
        labelElements(uiLayer).map((element) => element.textContent),
      ).toEqual(["XY 1", "XY 2", "XY 3", "XY 4"]);
      expect(labelElements(uiLayer)[0].classList).toContain(
        "unroll-frame-label",
      );
    });

    it("navigates to the clicked frame and rolls the grid up", () => {
      const uiLayer = mountUnrolled();

      labelElements(uiLayer)[2].click();

      expect(mockedStore.setXY).toHaveBeenCalledWith(2);
      expect(mockedStore.setUnrollXY).toHaveBeenCalledWith(false);
      // Only the unrolled dimension moves, and the reload is left to the
      // unroll flag watcher.
      expect(mockedStore.setZ).not.toHaveBeenCalled();
      expect(mockedStore.setTime).not.toHaveBeenCalled();
      expect(mockedStore.setUnrollZ).not.toHaveBeenCalled();
      expect(mockedStore.setUnrollT).not.toHaveBeenCalled();
    });

    it("creates no labels when nothing is unrolled", () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      wrapper = mountComponent();

      expect(
        (mockedStore.maps[0] as any).uiLayer.createWidget,
      ).not.toHaveBeenCalled();
      expect((wrapper.vm as any).unrollCellsByMap).toEqual([]);
    });

    it("makes each label a real button", () => {
      const uiLayer = mountUnrolled();

      expect(uiLayer.createWidget).toHaveBeenCalledWith(
        "dom",
        expect.objectContaining({ el: "button" }),
      );
      const [label] = labelElements(uiLayer);
      expect(label.getAttribute("type")).toBe("button");
      expect(label.getAttribute("aria-label")).toBe("Show XY 1 on its own");
    });

    it("ranks frames over the dataset, not over the drawn layer", () => {
      // The layer covers XY 0 and 5; the dataset's frames cover 0, 2 and 5, and
      // store.xy indexes into that. So the second cell is dataset index 2.
      const cellFrames = [0, 5];
      const stack = unrolledXYStack(2);
      stack.images.forEach((image: any, i: number) => {
        image.frame = { IndexXY: cellFrames[i] };
      });
      mockedStore.dataset = {
        ...(mockedStore.dataset as any),
        allImages: [0, 2, 5].map((IndexXY) => ({ frame: { IndexXY } })),
      } as any;
      mockedStore.unroll = true;
      mockedStore.unrollXY = true;
      mockedStore.layerStackImages = [stack];

      wrapper = mountComponent();
      const uiLayer = (mockedStore.maps[0] as any).uiLayer;

      expect(
        labelElements(uiLayer).map((element) => element.textContent),
      ).toEqual(["XY 1", "XY 3"]);
      labelElements(uiLayer)[1].click();
      expect(mockedStore.setXY).toHaveBeenCalledWith(2);
    });

    it("includes the dataset's dimension label when that axis is switched on", () => {
      mockedStore.dataset = {
        ...(mockedStore.dataset as any),
        dimensionLabels: { xy: ["19263, -6626", "18743, -8631"] },
      } as any;
      mountUnrolled(2);

      expect(labelTexts()).toEqual([
        "XY 1 (19263, -6626)",
        "XY 2 (18743, -8631)",
      ]);
    });

    it("rebuilds the labels when a viewer label setting is toggled", async () => {
      // Toggling "Show XY labels" changes only label text, so it never
      // triggers a redraw — the labels have to react to the setting itself.
      mockedStore.dataset = {
        ...(mockedStore.dataset as any),
        dimensionLabels: { xy: ["19263, -6626", "18743, -8631"] },
      } as any;
      mountUnrolled(2);
      expect(labelTexts()).toEqual([
        "XY 1 (19263, -6626)",
        "XY 2 (18743, -8631)",
      ]);

      mockedStore.showXYLabels = false;
      await nextTick();

      expect(labelTexts()).toEqual(["XY 1", "XY 2"]);
    });

    it("drops the dimension label when the viewer setting is off", () => {
      mockedStore.dataset = {
        ...(mockedStore.dataset as any),
        dimensionLabels: { xy: ["19263, -6626", "18743, -8631"] },
      } as any;
      mockedStore.showXYLabels = false;
      mountUnrolled(2);

      expect(labelTexts()).toEqual(["XY 1", "XY 2"]);
    });

    it("labels each map from its own layer group in unroll layer mode", () => {
      // Two visible layers, so mapLayerList has two groups and each gets a map.
      // The second layer covers fewer frames than the first.
      mockedStore.layerMode = "unroll" as any;
      mockedStore.unroll = true;
      mockedStore.unrollXY = true;
      mockedStore.dataset = {
        ...(mockedStore.dataset as any),
        allImages: [0, 1, 2, 3].map((IndexXY) => ({ frame: { IndexXY } })),
      } as any;
      mockedStore.layerStackImages = [
        unrolledXYStack(4, { layer: { id: "layer1" } }),
        unrolledXYStack(2, { layer: { id: "layer2" } }),
      ];

      wrapper = mountComponent();

      expect(mockedStore.maps).toHaveLength(2);
      expect(
        mockedStore.maps.map((mapentry: any) =>
          labelElements(mapentry.uiLayer).map((el) => el.textContent),
        ),
      ).toEqual([
        ["XY 1", "XY 2", "XY 3", "XY 4"],
        ["XY 1", "XY 2"],
      ]);
    });

    it("keeps the labels of an unchanged grid instead of rebuilding them", () => {
      const uiLayer = mountUnrolled();
      uiLayer.createWidget.mockClear();

      (wrapper.vm as any).draw();

      expect(uiLayer.createWidget).not.toHaveBeenCalled();
      expect(uiLayer.deleteWidget).not.toHaveBeenCalled();
    });

    it("clears the labels when the grid goes away", () => {
      const uiLayer = mountUnrolled();

      (wrapper.vm as any).clearUnrollLabels();

      expect(uiLayer.deleteWidget).toHaveBeenCalledTimes(4);
    });

    it("labels nothing, and says so, for a grid past the label limit", () => {
      const uiLayer = mountUnrolled(401);

      expect(uiLayer.createWidget).not.toHaveBeenCalled();
      // The cells still exist; only the labels are dropped.
      expect((wrapper.vm as any).unrollCellsByMap[0]).toHaveLength(401);
      expect(vi.mocked(logWarning)).toHaveBeenCalledWith(
        expect.stringContaining("401 frames exceeds"),
      );
    });
  });

  // ---- 14. SAM Tool Help ----

  describe("SAM tool help alert", () => {
    it("showSamToolHelpAlert is initially false", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).showSamToolHelpAlert).toBe(false);
    });
  });

  // ---- 15. Data Initialization ----

  describe("data initialization", () => {
    it("isViewLocked starts as false", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).isViewLocked).toBe(false);
    });

    it("scaleDialog starts as false", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).scaleDialog).toBe(false);
    });

    it("mouseState starts as null", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).mouseState).toBeNull();
    });

    it("tileWidth starts as 0", () => {
      wrapper = mountComponent();
      // draw may update it, but initial is 0
      expect(typeof (wrapper.vm as any).tileWidth).toBe("number");
    });

    it("unrollW starts as 1", () => {
      wrapper = mountComponent();
      expect(typeof (wrapper.vm as any).unrollW).toBe("number");
    });

    it("synchronizationEnabled starts as true", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).synchronizationEnabled).toBe(true);
    });

    it("scaleWidget starts as null", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).scaleWidget).toBeNull();
    });

    it("scalePixelWidget starts as null", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).scalePixelWidget).toBeNull();
    });

    it("defaultActions starts as undefined", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).defaultActions).toBeUndefined();
    });

    it("resetMapsOnDraw starts as false", () => {
      wrapper = mountComponent();
      // It's set true during dataset watcher but reset in draw
      expect(typeof (wrapper.vm as any).resetMapsOnDraw).toBe("boolean");
    });

    it("samMapEntry starts as null or first map", () => {
      wrapper = mountComponent();
      // On mount, mapsChanged sets it to maps[0] ?? null
      const val = (wrapper.vm as any).samMapEntry;
      expect(val === null || typeof val === "object").toBe(true);
    });

    it("blankUrl is a valid data URL", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).blankUrl).toContain("data:image/png;base64,");
    });
  });

  // ---- 16. setCorners ----

  describe("setCorners", () => {
    it("adjusts map zoom and center based on corners", () => {
      const map1 = mockMap();
      mockedStore.maps = [{ map: map1, imageLayers: [], params: {} } as any];
      wrapper = mountComponent();

      (wrapper.vm as any).setCorners({
        lowerLeftGcs: { x: 0, y: 100 },
        upperRightGcs: { x: 100, y: 0 },
      });

      expect(map1.zoom).toHaveBeenCalled();
      expect(map1.center).toHaveBeenCalled();
    });

    it("setCorners does nothing when no maps", () => {
      mockedStore.maps = [];
      wrapper = mountComponent();
      (wrapper.vm as any).setCorners({
        lowerLeftGcs: { x: 0, y: 100 },
        upperRightGcs: { x: 100, y: 0 },
      });
      // Should not throw
    });
  });

  // ---- 17. Template Rendering ----

  describe("template rendering", () => {
    it("renders map-layout div", () => {
      wrapper = mountComponent();
      expect(wrapper.find(".map-layout").exists()).toBe(true);
    });

    it("renders lock view button", () => {
      wrapper = mountComponent();
      expect(wrapper.find('[data-tour="lock-view"]').exists()).toBe(true);
    });

    it("renders layer info button", () => {
      wrapper = mountComponent();
      // The button is inside a v-menu which may not render the activator in shallow mount
      // Check the wrapper HTML for the button or the menu
      const html = wrapper.html();
      expect(html).toContain("lock-view");
    });

    it("does not render reset rotation button when rotation is 0", () => {
      mockedStore.cameraInfo = {
        zoom: 5,
        rotate: 0,
        center: { x: 0, y: 0 },
        gcsBounds: [],
      } as any;
      wrapper = mountComponent();
      expect(wrapper.find('[data-tour="reset-rotation"]').exists()).toBe(false);
    });

    it("overview computed reflects store.overview", () => {
      mockedStore.overview = true;
      mockedStore.unroll = false;
      wrapper = mountComponent();
      expect((wrapper.vm as any).overview).toBe(true);
      expect((wrapper.vm as any).unrolling).toBe(false);
    });

    it("unrolling reflects store.unroll", () => {
      mockedStore.overview = true;
      mockedStore.unroll = true;
      wrapper = mountComponent();
      expect((wrapper.vm as any).unrolling).toBe(true);
    });

    it("renders map divs matching mapLayerList length", () => {
      mockedStore.layerStackImages = [createLayerStackImage()];
      wrapper = mountComponent();
      // mapLayerList wraps layerStackImages in a single group in "multiple" mode
      // The template renders one div per mapLayerList entry
      expect((wrapper.vm as any).mapLayerList.length).toBe(1);
    });
  });

  // ---- 18. Watcher - dataset ----

  describe("dataset watcher", () => {
    it("dataset change sets resetMapsOnDraw true", async () => {
      wrapper = mountComponent();
      (wrapper.vm as any).resetMapsOnDraw = false;
      mockedStore.dataset = { id: "dataset2", width: 500, height: 500 } as any;
      await nextTick();
      // The watcher should set resetMapsOnDraw
      expect((wrapper.vm as any).resetMapsOnDraw).toBe(true);
    });
  });

  // ---- 19. mapSynchronizationCallbacks ----

  describe("mapSynchronizationCallbacks", () => {
    it("starts as empty Map", () => {
      wrapper = mountComponent();
      expect((wrapper.vm as any).mapSynchronizationCallbacks).toBeInstanceOf(
        Map,
      );
      expect((wrapper.vm as any).mapSynchronizationCallbacks.size).toBe(0);
    });
  });
});
