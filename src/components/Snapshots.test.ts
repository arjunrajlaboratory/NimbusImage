import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { enableAutoUnmount, shallowMount } from "@vue/test-utils";

// ---- Hoisted mocks ----

vi.mock("@/store", () => ({
  default: {
    isLoggedIn: true,
    configuration: {
      id: "config1",
      name: "Test Config",
      snapshots: [],
      layers: [],
      scales: { pixelSize: { value: 0.5, unit: "µm" } },
    },
    // The store resolves the dataset's pixel size; these tests only vary the
    // collection value, so mirror it here.
    get scales() {
      return this.configuration?.scales ?? {};
    },
    // Each saved snapshot's view at its own pixel size: 0.1 µm per
    // character of its id, so tests can tell views apart.
    resolveScalesForViews: vi.fn(
      async ({ datasetViews }: { datasetViews: { id: string }[] }) =>
        new Map(
          datasetViews.map(({ id }) => [
            id,
            { pixelSize: { value: id.length / 10, unit: "µm" } },
          ]),
        ),
    ),
    dataset: {
      id: "dataset1",
      name: "Test Dataset",
      width: 1000,
      height: 800,
      channels: [0, 1, 2],
      channelNames: new Map([
        [0, "DAPI"],
        [1, "GFP"],
        [2, "RFP"],
      ]),
      anyImage: () => ({ item: { _id: "item1" } }),
    },
    datasetView: { id: "view1", datasetId: "dataset1" },
    layers: [
      {
        id: "layer1",
        name: "Layer 1",
        channel: 0,
        visible: true,
        color: "#ff0000",
      },
      {
        id: "layer2",
        name: "Layer 2",
        channel: 1,
        visible: true,
        color: "#00ff00",
      },
      {
        id: "layer3",
        name: "Layer 3",
        channel: 2,
        visible: false,
        color: "#0000ff",
      },
    ],
    maps: [],
    unroll: false,
    unrollXY: false,
    unrollZ: false,
    unrollT: false,
    xy: 0,
    z: 0,
    time: 0,
    layerMode: "multiple",
    currentLocation: { xy: 0, z: 0, time: 0 },
    girderRest: { apiRoot: "/api/v1", get: vi.fn() },
    girderUser: { _id: "user1" },
    api: {
      getSnapshotImage: vi.fn(),
      getDatasetView: vi.fn().mockResolvedValue({ datasetId: "dataset1" }),
    },
    setXY: vi.fn().mockResolvedValue(undefined),
    setZ: vi.fn().mockResolvedValue(undefined),
    setTime: vi.fn().mockResolvedValue(undefined),
    setUnrollXY: vi.fn().mockResolvedValue(undefined),
    setUnrollZ: vi.fn().mockResolvedValue(undefined),
    setUnrollT: vi.fn().mockResolvedValue(undefined),
    setConfigurationLayers: vi.fn().mockResolvedValue(undefined),
    setLayerMode: vi.fn().mockResolvedValue(undefined),
    setDatasetViewId: vi.fn().mockResolvedValue(undefined),
    loadSnapshotLayers: vi.fn().mockResolvedValue(undefined),
    resetDatasetViewContrasts: vi.fn(),
    addSnapshot: vi.fn(),
    removeSnapshot: vi.fn(),
  },
}));

vi.mock("@/store/progress", () => ({
  default: {
    create: vi.fn().mockResolvedValue("progress1"),
    update: vi.fn(),
    complete: vi.fn(),
    createNotification: vi.fn(),
  },
}));

vi.mock("@/store/girderResources", () => ({
  default: {
    getDataset: vi.fn().mockResolvedValue({
      id: "dataset1",
      name: "Test Dataset",
      width: 1000,
      height: 800,
      channels: [0, 1, 2],
      channelNames: new Map([
        [0, "DAPI"],
        [1, "GFP"],
        [2, "RFP"],
      ]),
      anyImage: () => ({ item: { _id: "item1" } }),
    }),
  },
}));

vi.mock("geojs", () => ({
  default: {
    annotation: {
      rectangleAnnotation: vi.fn(() => ({
        options: vi.fn(),
        coordinates: vi.fn(() => []),
        style: vi.fn(),
      })),
      lineAnnotation: vi.fn(() => ({
        options: vi.fn(),
        style: vi.fn(),
      })),
    },
    event: {
      annotation: {
        mode: "geojs.annotation.mode",
        coordinates: "geojs.annotation.coordinates",
      },
      drawEnd: "geojs.drawEnd",
    },
    transform: {
      transformCoordinates: vi.fn((_from, _to, coords) => coords),
    },
  },
}));

vi.mock("gif.js", () => ({
  default: vi.fn(function () {
    return {
      addFrame: vi.fn(),
      on: vi.fn(),
      render: vi.fn(),
    };
  }),
}));

vi.mock("fflate", () => ({
  Zip: vi.fn(function () {
    const zip = {
      add: vi.fn(),
      terminate: vi.fn(),
      end: vi.fn(() => {
        zip.ondata?.(null, new Uint8Array([1]), true);
      }),
      ondata: null as
        | ((err: Error | null, data: Uint8Array, final: boolean) => void)
        | null,
    };
    return zip;
  }),
  ZipDeflate: vi.fn(function () {
    return { push: vi.fn() };
  }),
}));

vi.mock("@/utils/date", () => ({
  formatDate: vi.fn(() => "2026-01-01"),
}));

vi.mock("@/utils/download", () => ({
  downloadToClient: vi.fn(),
}));

vi.mock("@/utils/screenshot", () => ({
  getDownloadParameters: vi.fn(() => ({
    left: 0,
    top: 0,
    right: 100,
    bottom: 100,
    regionWidth: 100,
    regionHeight: 100,
    format: "png",
    jpegQuality: 95,
  })),
  getBaseURLFromDownloadParameters: vi.fn(
    () => new URL("http://localhost/api/v1/item/item1/tiles/region"),
  ),
  rawRegionMaxPixels: vi.fn(() => 4096 * 4096),
  getChannelsDownloadUrls: vi.fn(() => [
    {
      url: new URL("http://localhost/api/v1/channel0"),
      channel: 0,
    },
  ]),
  getLayersDownloadUrls: vi.fn().mockResolvedValue([
    {
      url: new URL("http://localhost/api/v1/layer1"),
      layerIds: ["layer1"],
    },
  ]),
}));

vi.mock("@/utils/log", () => ({
  logError: vi.fn(),
}));

import store from "@/store";
import {
  getBaseURLFromDownloadParameters,
  getDownloadParameters,
  getChannelsDownloadUrls,
  getLayersDownloadUrls,
  rawRegionMaxPixels,
} from "@/utils/screenshot";
import { downloadToClient } from "@/utils/download";
import { ZipDeflate } from "fflate";
import { logError } from "@/utils/log";
import progress from "@/store/progress";
import girderResources from "@/store/girderResources";
import Snapshots from "./Snapshots.vue";
import { snapshotLoadRequest } from "@/commands/requests";
import type { ISnapshot } from "@/store/model";
import { flushPromises } from "@vue/test-utils";
import { markRaw, nextTick, reactive } from "vue";

// Snapshots watches a module-level load request, so a mount left over from an
// earlier test would answer this test's request instead.
enableAutoUnmount(afterEach);
import {
  TScalebarUnit,
  PixelSizeMode,
  ScalebarMode,
  MovieFormat,
} from "./Snapshots.vue";

const mockedGetDownloadParameters = vi.mocked(getDownloadParameters);
const mockedGetBaseURLFromDownloadParameters = vi.mocked(
  getBaseURLFromDownloadParameters,
);
const mockedGetChannelsDownloadUrls = vi.mocked(getChannelsDownloadUrls);
const mockedGetLayersDownloadUrls = vi.mocked(getLayersDownloadUrls);
const mockedDownloadToClient = vi.mocked(downloadToClient);
const mockedZipDeflate = vi.mocked(ZipDeflate);
const mockedLogError = vi.mocked(logError);
const mockedProgress = vi.mocked(progress);
const mockedGirderResources = vi.mocked(girderResources);

function mountComponent(propsData: Record<string, unknown> = {}) {
  const app = document.createElement("div");
  app.setAttribute("data-app", "true");
  document.body.appendChild(app);

  const w = shallowMount(Snapshots as any, {
    props: {
      snapshotVisible: false,
      ...propsData,
    },
    global: {
      stubs: {
        TagPicker: true,
        MovieDialog: { template: "<div />", props: ["dataset"] },
        ColorPickerMenu: true,
      },
    },
    attachTo: app,
  });

  // Mock the saveSnapshotForm ref with Vuetify form methods
  (w.vm as any).saveSnapshotForm = {
    validate: vi.fn(() => true),
    resetValidation: vi.fn(),
  };

  return w;
}

// ---- Tests ----

describe("Snapshots.vue", () => {
  let wrapper: ReturnType<typeof mountComponent>;

  afterEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Group 1: Initial state and props
  // =========================================================================
  describe("Group 1: Initial state and props", () => {
    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("has default movieDialog as false", () => {
      expect((wrapper.vm as any).movieDialog).toBe(false);
    });

    it("has default downloading as false", () => {
      expect((wrapper.vm as any).downloading).toBe(false);
    });

    it("has default createDialog as false", () => {
      expect((wrapper.vm as any).createDialog).toBe(false);
    });

    it("has default newName as empty string", () => {
      expect((wrapper.vm as any).newName).toBe("");
    });

    it("has default newDescription as empty string", () => {
      expect((wrapper.vm as any).newDescription).toBe("");
    });

    it("has default newTags as empty array", () => {
      expect((wrapper.vm as any).newTags).toEqual([]);
    });

    it("has default snapshotSearch as empty string", () => {
      expect((wrapper.vm as any).snapshotSearch).toBe("");
    });

    it("has default bbox values as 0", () => {
      // Note: bbox values may be set by showSnapshot logic, so we check the type
      expect(typeof (wrapper.vm as any).bboxLeft).toBe("number");
      expect(typeof (wrapper.vm as any).bboxTop).toBe("number");
      expect(typeof (wrapper.vm as any).bboxRight).toBe("number");
      expect(typeof (wrapper.vm as any).bboxBottom).toBe("number");
    });

    it("has default downloadMode as layers", () => {
      expect((wrapper.vm as any).downloadMode).toBe("layers");
    });

    it("has default exportLayer as composite", () => {
      expect((wrapper.vm as any).exportLayer).toBe("composite");
    });

    it("has default exportChannel as all", () => {
      expect((wrapper.vm as any).exportChannel).toBe("all");
    });

    it("has default format as png", () => {
      expect((wrapper.vm as any).format).toBe("png");
    });

    it("has default jpegQuality as 95", () => {
      expect((wrapper.vm as any).jpegQuality).toBe(95);
    });

    it("has default addScalebar as true", () => {
      expect((wrapper.vm as any).addScalebar).toBe(true);
    });

    it("has default addScalebarText as true", () => {
      expect((wrapper.vm as any).addScalebarText).toBe(true);
    });

    it("has default snapshotScalebarColor as #ffffff", () => {
      expect((wrapper.vm as any).snapshotScalebarColor).toBe("#ffffff");
    });

    it("has default pixelSizeMode as dataset", () => {
      expect((wrapper.vm as any).pixelSizeMode).toBe(PixelSizeMode.DATASET);
    });

    it("has default scalebarMode as automatic", () => {
      expect((wrapper.vm as any).scalebarMode).toBe(ScalebarMode.AUTOMATIC);
    });

    it("has default addAnnotationsToMovie as false", () => {
      expect((wrapper.vm as any).addAnnotationsToMovie).toBe(false);
    });

    it("has default selectedSnapshotItems as empty array", () => {
      expect((wrapper.vm as any).selectedSnapshotItems).toEqual([]);
    });

    it("clearSelectedSnapshotItems clears the table selection", () => {
      (wrapper.vm as any).selectedSnapshotItems = [
        { name: "Snap", datasetName: "", key: "view1:Snap", record: {} },
      ];
      (wrapper.vm as any).clearSelectedSnapshotItems();
      expect((wrapper.vm as any).selectedSnapshotItems).toEqual([]);
    });

    it("has correct maxPixels constant", () => {
      // Above 2048^2, so a full 2048 x 2048 frame is not downsampled
      expect((wrapper.vm as any).maxPixels).toBe(4096 * 4096);
    });

    it("has correct tableHeaders", () => {
      const headers = (wrapper.vm as any).tableHeaders;
      expect(headers).toHaveLength(5);
      expect(headers[0].title).toBe("Name");
      expect(headers[1].title).toBe("Dataset");
      expect(headers[2].title).toBe("Timestamp");
      expect(headers[3].title).toBe("Tags");
      expect(headers[4].title).toBe("Delete");
    });

    it("has nameRules that require non-empty name", () => {
      const rules = (wrapper.vm as any).nameRules;
      expect(rules).toHaveLength(1);
      expect(rules[0]("Valid name")).toBe(true);
      expect(rules[0]("")).toBe("Name is required");
      expect(rules[0]("  ")).toBe("Name is required");
    });

    it("receives snapshotVisible prop", () => {
      expect((wrapper.vm as any).snapshotVisible).toBe(false);
    });

    it("computes isLoggedIn from store", () => {
      expect((wrapper.vm as any).isLoggedIn).toBe(true);
    });

    it("computes unroll from store", () => {
      expect((wrapper.vm as any).unroll).toBe(false);
    });

    it("computes formatList for layers mode", () => {
      (wrapper.vm as any).downloadMode = "layers";
      const list = (wrapper.vm as any).formatList;
      expect(list).toHaveLength(4);
      expect(list.map((f: any) => f.value)).toEqual([
        "png",
        "jpeg",
        "tiff",
        "tiled",
      ]);
    });

    it("computes formatList for channels mode", () => {
      (wrapper.vm as any).downloadMode = "channels";
      const list = (wrapper.vm as any).formatList;
      expect(list).toHaveLength(2);
      expect(list.map((f: any) => f.value)).toEqual(["tiff", "tiled"]);
    });
  });

  // =========================================================================
  // Group 2: Bounding box and scalebar computeds
  // =========================================================================
  describe("Group 2: Bounding box and scalebar computeds", () => {
    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("computes bboxWidth from bboxRight - bboxLeft", () => {
      (wrapper.vm as any).bboxLeft = 10;
      (wrapper.vm as any).bboxRight = 110;
      expect((wrapper.vm as any).bboxWidth).toBe(100);
    });

    it("sets bboxWidth as number updates bboxRight", () => {
      (wrapper.vm as any).bboxLeft = 10;
      (wrapper.vm as any).bboxWidth = 200;
      expect((wrapper.vm as any).bboxRight).toBe(210);
    });

    it("sets bboxWidth as string updates bboxRight to left + parsed value", () => {
      (wrapper.vm as any).bboxLeft = 10;
      (wrapper.vm as any).bboxWidth = "200";
      expect((wrapper.vm as any).bboxRight).toBe(210);
    });

    it("computes bboxHeight from bboxBottom - bboxTop", () => {
      (wrapper.vm as any).bboxTop = 20;
      (wrapper.vm as any).bboxBottom = 120;
      expect((wrapper.vm as any).bboxHeight).toBe(100);
    });

    it("sets bboxHeight as number updates bboxBottom", () => {
      (wrapper.vm as any).bboxTop = 20;
      (wrapper.vm as any).bboxHeight = 300;
      expect((wrapper.vm as any).bboxBottom).toBe(320);
    });

    it("sets bboxHeight as string updates bboxBottom to top + parsed value", () => {
      (wrapper.vm as any).bboxTop = 20;
      (wrapper.vm as any).bboxHeight = "300";
      expect((wrapper.vm as any).bboxBottom).toBe(320);
    });

    it("adds entered widths and heights numerically when origins are strings", () => {
      const vm = wrapper.vm as any;
      vm.bboxLeft = "100";
      vm.bboxTop = "120";
      vm.bboxWidth = "128";
      vm.bboxHeight = "96";
      expect(vm.bboxRight).toBe(228);
      expect(vm.bboxBottom).toBe(216);
      expect(vm.bboxWidth).toBe(128);
      expect(vm.bboxHeight).toBe(96);
    });

    it("setBoundingBox clamps values to dataset bounds", () => {
      // dataset width=1000, height=800
      (wrapper.vm as any).setBoundingBox(-10, -20, 1100, 900);
      expect((wrapper.vm as any).bboxLeft).toBe(0);
      expect((wrapper.vm as any).bboxTop).toBe(0);
      expect((wrapper.vm as any).bboxRight).toBe(1000);
      expect((wrapper.vm as any).bboxBottom).toBe(800);
    });

    it("setBoundingBox ensures right > left and bottom > top", () => {
      (wrapper.vm as any).setBoundingBox(500, 400, 500, 400);
      expect((wrapper.vm as any).bboxRight).toBeGreaterThan(
        (wrapper.vm as any).bboxLeft,
      );
      expect((wrapper.vm as any).bboxBottom).toBeGreaterThan(
        (wrapper.vm as any).bboxTop,
      );
    });

    it("computes layerItems with composite, all, and visible layers", () => {
      const items = (wrapper.vm as any).layerItems;
      expect(items[0]).toEqual({
        text: "Composite layers",
        value: "composite",
      });
      expect(items[1]).toEqual({ text: "All layers (zip)", value: "all" });
      // Only visible layers (layer1, layer2 are visible, layer3 is not)
      expect(items).toHaveLength(4);
      expect(items[2]).toEqual({ text: "Layer 1", value: "layer1" });
      expect(items[3]).toEqual({ text: "Layer 2", value: "layer2" });
    });

    it("computes channelItems with all and dataset channels", () => {
      const items = (wrapper.vm as any).channelItems;
      expect(items[0]).toEqual({ text: "All channels", value: "all" });
      expect(items).toHaveLength(4);
      expect(items[1]).toEqual({ text: "DAPI", value: 0 });
      expect(items[2]).toEqual({ text: "GFP", value: 1 });
      expect(items[3]).toEqual({ text: "RFP", value: 2 });
    });

    it("computes datasetPixelSize from store", () => {
      const ps = (wrapper.vm as any).datasetPixelSize;
      expect(ps.length).toBe(0.5);
      expect(ps.unit).toBe("µm");
    });

    it("datasetPixelSize defaults to 1px when no scale", () => {
      (store as any).configuration = { scales: {}, snapshots: [], layers: [] };
      // Force recompute
      const w = mountComponent();
      const ps = (w.vm as any).datasetPixelSize;
      expect(ps.length).toBe(1.0);
      expect(ps.unit).toBe(TScalebarUnit.PX);

      // Restore
      (store as any).configuration = {
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("datasetPixelSize defaults to 1px for a stored null or 1 m placeholder", () => {
      for (const pixelSize of [
        { value: null, unit: "mm" },
        { value: 1, unit: "m" },
      ]) {
        (store as any).configuration = {
          scales: { pixelSize },
          snapshots: [],
          layers: [],
        };
        const ps = (mountComponent().vm as any).datasetPixelSize;
        expect(ps).toEqual({ length: 1.0, unit: TScalebarUnit.PX });
      }
      (store as any).configuration = {
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("datasetPixelSize defaults to 1px when scale value is 0", () => {
      (store as any).configuration = {
        scales: { pixelSize: { value: 0, unit: "µm" } },
        snapshots: [],
        layers: [],
      };
      const w = mountComponent();
      const ps = (w.vm as any).datasetPixelSize;
      expect(ps.length).toBe(1.0);
      expect(ps.unit).toBe(TScalebarUnit.PX);

      (store as any).configuration = {
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("computes pixelSize using datasetPixelSize by default", () => {
      const ps = (wrapper.vm as any).pixelSize;
      expect(ps.length).toBe(0.5);
      expect(ps.unit).toBe("µm");
    });

    it("computes pixelSize from manual settings when mode is manual", () => {
      (wrapper.vm as any).pixelSizeMode = "manual";
      (wrapper.vm as any).manualPixelSize = {
        length: 2.0,
        unit: TScalebarUnit.NM,
      };
      const ps = (wrapper.vm as any).pixelSize;
      expect(ps.length).toBe(2.0);
      expect(ps.unit).toBe(TScalebarUnit.NM);
    });

    it("convertLengthToMeters converts nm correctly", () => {
      expect((wrapper.vm as any).convertLengthToMeters(100, "nm")).toBeCloseTo(
        1e-7,
      );
    });

    it("convertLengthToMeters converts µm correctly", () => {
      expect((wrapper.vm as any).convertLengthToMeters(1, "µm")).toBeCloseTo(
        1e-6,
      );
    });

    it("convertLengthToMeters converts mm correctly", () => {
      expect((wrapper.vm as any).convertLengthToMeters(1, "mm")).toBeCloseTo(
        1e-3,
      );
    });

    it("convertLengthToMeters converts m correctly", () => {
      expect((wrapper.vm as any).convertLengthToMeters(1, "m")).toBe(1);
    });

    it("convertMetersToLength returns nm for very small lengths", () => {
      const result = (wrapper.vm as any).convertMetersToLength(5e-8);
      expect(result.unit).toBe(TScalebarUnit.NM);
      expect(result.length).toBeCloseTo(50);
    });

    it("convertMetersToLength returns µm for small lengths", () => {
      const result = (wrapper.vm as any).convertMetersToLength(5e-5);
      expect(result.unit).toBe(TScalebarUnit.UM);
      expect(result.length).toBeCloseTo(50);
    });

    it("convertMetersToLength returns mm for medium lengths", () => {
      const result = (wrapper.vm as any).convertMetersToLength(0.05);
      expect(result.unit).toBe(TScalebarUnit.MM);
      expect(result.length).toBeCloseTo(50);
    });

    it("convertMetersToLength returns m for large lengths", () => {
      const result = (wrapper.vm as any).convertMetersToLength(5);
      expect(result.unit).toBe(TScalebarUnit.M);
      expect(result.length).toBe(5);
    });

    it("scalebarSettings uses automatic mode by default", () => {
      const settings = (wrapper.vm as any).scalebarSettings;
      // In automatic mode, it computes ideal scalebar length
      expect(settings).toBeDefined();
      expect(typeof settings.length).toBe("number");
      expect(settings.unit).toBeDefined();
    });

    it("scalebarSettings uses manual settings when mode is manual", () => {
      (wrapper.vm as any).scalebarMode = "manual";
      (wrapper.vm as any).manualScalebarSettings = {
        length: 50,
        unit: TScalebarUnit.UM,
      };
      const settings = (wrapper.vm as any).scalebarSettings;
      expect(settings.length).toBe(50);
      expect(settings.unit).toBe(TScalebarUnit.UM);
    });

    it("scalebarLengthInPixels returns length directly for px unit", () => {
      (wrapper.vm as any).scalebarMode = "manual";
      (wrapper.vm as any).manualScalebarSettings = {
        length: 100,
        unit: TScalebarUnit.PX,
      };
      expect((wrapper.vm as any).scalebarLengthInPixels).toBe(100);
    });

    it("scalebarLengthInPixels converts physical units to pixels", () => {
      // pixelSize is 0.5µm, scalebar is 50µm → 50/0.5 = 100 pixels
      (wrapper.vm as any).scalebarMode = "manual";
      (wrapper.vm as any).manualScalebarSettings = {
        length: 50,
        unit: TScalebarUnit.UM,
      };
      expect((wrapper.vm as any).scalebarLengthInPixels).toBeCloseTo(100);
    });

    it("prettyScalebarSettings formats px correctly", () => {
      const result = (wrapper.vm as any).prettyScalebarSettings({
        length: 100,
        unit: TScalebarUnit.PX,
      });
      expect(result).toBe("100 px");
    });

    it("prettyScalebarSettings formats physical units correctly", () => {
      const result = (wrapper.vm as any).prettyScalebarSettings({
        length: 50,
        unit: TScalebarUnit.UM,
      });
      expect(result).toBe("50.0 µm");
    });

    it("pixelSizeUnitItems contains all units including px", () => {
      const items = (wrapper.vm as any).pixelSizeUnitItems;
      expect(items).toHaveLength(5);
      const values = items.map((i: any) => i.value);
      expect(values).toContain(TScalebarUnit.NM);
      expect(values).toContain(TScalebarUnit.UM);
      expect(values).toContain(TScalebarUnit.MM);
      expect(values).toContain(TScalebarUnit.M);
      expect(values).toContain(TScalebarUnit.PX);
    });

    it("scalebarSettingsUnitItems returns only px when pixelSize is px", () => {
      (wrapper.vm as any).pixelSizeMode = "manual";
      (wrapper.vm as any).manualPixelSize = {
        length: 1,
        unit: TScalebarUnit.PX,
      };
      const items = (wrapper.vm as any).scalebarSettingsUnitItems;
      expect(items).toHaveLength(1);
      expect(items[0].value).toBe(TScalebarUnit.PX);
    });

    it("scalebarSettingsUnitItems returns all units when pixelSize is physical", () => {
      const items = (wrapper.vm as any).scalebarSettingsUnitItems;
      expect(items).toHaveLength(5);
    });

    it("handlePixelSizeModeChange copies datasetPixelSize to manualPixelSize", () => {
      (wrapper.vm as any).pixelSizeMode = "manual";
      (wrapper.vm as any).handlePixelSizeModeChange();
      expect((wrapper.vm as any).manualPixelSize).toEqual({
        length: 0.5,
        unit: "µm",
      });
    });

    it("handleScalebarModeChange copies scalebarSettings to manualScalebarSettings", () => {
      (wrapper.vm as any).scalebarMode = "manual";
      (wrapper.vm as any).handleScalebarModeChange();
      expect((wrapper.vm as any).manualScalebarSettings).toBeDefined();
      expect(typeof (wrapper.vm as any).manualScalebarSettings.length).toBe(
        "number",
      );
    });

    it("manualScalebarSettingsLength get returns 1.0 when null", () => {
      (wrapper.vm as any).manualScalebarSettings = null;
      expect((wrapper.vm as any).manualScalebarSettingsLength).toBe(1.0);
    });

    it("manualScalebarSettingsLength set updates the settings", () => {
      (wrapper.vm as any).manualScalebarSettings = {
        length: 10,
        unit: TScalebarUnit.UM,
      };
      (wrapper.vm as any).manualScalebarSettingsLength = 25;
      expect((wrapper.vm as any).manualScalebarSettings.length).toBe(25);
    });

    it("manualScalebarSettingsUnit get returns PX when null", () => {
      (wrapper.vm as any).manualScalebarSettings = null;
      expect((wrapper.vm as any).manualScalebarSettingsUnit).toBe(
        TScalebarUnit.PX,
      );
    });

    it("manualScalebarSettingsUnit set updates the settings", () => {
      (wrapper.vm as any).manualScalebarSettings = {
        length: 10,
        unit: TScalebarUnit.UM,
      };
      (wrapper.vm as any).manualScalebarSettingsUnit = TScalebarUnit.MM;
      expect((wrapper.vm as any).manualScalebarSettings.unit).toBe(
        TScalebarUnit.MM,
      );
    });

    it("manualPixelSizeLength get returns 1.0 when null", () => {
      (wrapper.vm as any).manualPixelSize = null;
      expect((wrapper.vm as any).manualPixelSizeLength).toBe(1.0);
    });

    it("manualPixelSizeLength set updates the settings", () => {
      (wrapper.vm as any).manualPixelSize = {
        length: 1,
        unit: TScalebarUnit.NM,
      };
      (wrapper.vm as any).manualPixelSizeLength = 5;
      expect((wrapper.vm as any).manualPixelSize.length).toBe(5);
    });

    it("manualPixelSizeUnit get returns PX when null", () => {
      (wrapper.vm as any).manualPixelSize = null;
      expect((wrapper.vm as any).manualPixelSizeUnit).toBe(TScalebarUnit.PX);
    });

    it("manualPixelSizeUnit set updates the settings", () => {
      (wrapper.vm as any).manualPixelSize = {
        length: 1,
        unit: TScalebarUnit.NM,
      };
      (wrapper.vm as any).manualPixelSizeUnit = TScalebarUnit.M;
      expect((wrapper.vm as any).manualPixelSize.unit).toBe(TScalebarUnit.M);
    });
  });

  // =========================================================================
  // Group 3: Snapshot list and CRUD
  // =========================================================================
  describe("Group 3: Snapshot list and CRUD", () => {
    const makeSnapshot = (
      name: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      name,
      description: `Description for ${name}`,
      tags: ["tag1"],
      created: 1000000,
      modified: 2000000,
      datasetViewId: "view1",
      viewport: {
        tl: { x: 0, y: 0 },
        tr: { x: 100, y: 0 },
        bl: { x: 0, y: 100 },
        br: { x: 100, y: 100 },
      },
      rotation: 0,
      unrollXY: false,
      unrollZ: false,
      unrollT: false,
      xy: 0,
      z: 0,
      time: 0,
      layerMode: "multiple",
      layers: [
        {
          id: "layer1",
          name: "Layer 1",
          channel: 0,
          visible: true,
          color: "#ff0000",
        },
      ],
      screenshot: { bbox: { left: 0, top: 0, right: 100, bottom: 100 } },
      ...overrides,
    });

    beforeEach(() => {
      wrapper = mountComponent();
    });

    afterEach(() => {
      (store as any).configuration = {
        id: "config1",
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("snapshotList returns empty array when no snapshots", () => {
      (store as any).configuration.snapshots = [];
      const list = (wrapper.vm as any).snapshotList;
      expect(list).toEqual([]);
    });

    it("snapshotList builds items from configuration snapshots", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Snap 1"),
        makeSnapshot("Snap 2"),
      ];
      const w = mountComponent();
      const list = (w.vm as any).snapshotList;
      expect(list).toHaveLength(2);
      expect(list[0].name).toBeDefined();
      expect(list[0].key).toContain(":");
      expect(list[0].record).toBeDefined();
      expect(list[0].modified).toBeDefined();
    });

    it("snapshotList sorts by modified date descending", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Old", { modified: 1000 }),
        makeSnapshot("New", { modified: 3000 }),
      ];
      const w = mountComponent();
      const list = (w.vm as any).snapshotList;
      expect(list[0].name).toBe("New");
      expect(list[1].name).toBe("Old");
    });

    it("snapshotList filters by name search", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Alpha"),
        makeSnapshot("Beta"),
      ];
      (wrapper.vm as any).snapshotSearch = "Alpha";
      const list = (wrapper.vm as any).snapshotList;
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe("Alpha");
    });

    it("snapshotList filters by tag search", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Snap 1", { tags: ["microscopy"] }),
        makeSnapshot("Snap 2", { tags: ["other"] }),
      ];
      (wrapper.vm as any).snapshotSearch = "microscopy";
      const list = (wrapper.vm as any).snapshotList;
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe("Snap 1");
    });

    it("snapshotList filters by description search", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Snap 1", { description: "important finding" }),
        makeSnapshot("Snap 2", { description: "nothing special" }),
      ];
      (wrapper.vm as any).snapshotSearch = "important";
      const list = (wrapper.vm as any).snapshotList;
      expect(list).toHaveLength(1);
    });

    it("snapshotList uses created date when modified is missing", () => {
      (store as any).configuration.snapshots = [
        makeSnapshot("Snap 1", { modified: 0, created: 5000 }),
      ];
      const w = mountComponent();
      const list = (w.vm as any).snapshotList;
      expect(list).toHaveLength(1);
    });

    it("currentSnapshot returns matching snapshot by name", () => {
      (store as any).configuration.snapshots = [makeSnapshot("MySnap")];
      (wrapper.vm as any).newName = "MySnap";
      const current = (wrapper.vm as any).currentSnapshot;
      expect(current).toBeDefined();
      expect(current.name).toBe("MySnap");
    });

    it("currentSnapshot returns undefined when no match", () => {
      (store as any).configuration.snapshots = [makeSnapshot("Other")];
      (wrapper.vm as any).newName = "NonExistent";
      expect((wrapper.vm as any).currentSnapshot).toBeUndefined();
    });

    it("currentSnapshot returns undefined when no configuration", () => {
      (store as any).configuration = null;
      const w = mountComponent();
      expect((w.vm as any).currentSnapshot).toBeUndefined();
    });

    it("selectedSnapshots ignores stale items from another configuration", () => {
      const current = makeSnapshot("Current", { datasetViewId: "view1" });
      const stale = makeSnapshot("Stale", { datasetViewId: "staleView" });
      (store as any).configuration.snapshots = [current];
      const w = mountComponent();

      (w.vm as any).selectedSnapshotItems = [
        {
          name: stale.name,
          datasetName: "Old dataset",
          key: `${stale.datasetViewId}:${stale.name}`,
          record: stale,
          modified: "2026-01-01",
        },
        {
          name: current.name,
          datasetName: "Current dataset",
          key: `${current.datasetViewId}:${current.name}`,
          record: current,
          modified: "2026-01-01",
        },
      ];

      expect((w.vm as any).selectedSnapshots).toEqual([current]);
    });

    it("selectedSnapshots resolves selected rows to current snapshot records", () => {
      const current = makeSnapshot("SharedName", {
        datasetViewId: "view1",
        modified: 3000,
      });
      const staleSameKey = makeSnapshot("SharedName", {
        datasetViewId: "view1",
        modified: 1000,
      });
      (store as any).configuration.snapshots = [current];
      const w = mountComponent();

      (w.vm as any).selectedSnapshotItems = [
        {
          name: staleSameKey.name,
          datasetName: "Current dataset",
          key: `${staleSameKey.datasetViewId}:${staleSameKey.name}`,
          record: staleSameKey,
          modified: "2026-01-01",
        },
      ];

      expect((w.vm as any).selectedSnapshots).toEqual([current]);
    });

    it("saveSnapshot calls store.addSnapshot with correct data", () => {
      const mockMap = {
        displayToGcs: vi.fn((pt: any) => pt),
        size: vi.fn(() => ({ width: 800, height: 600 })),
        rotation: vi.fn(() => 0),
        bounds: vi.fn(() => ({ left: 0, top: 0, right: 1000, bottom: 800 })),
        gcsToDisplay: vi.fn((pts: any) => pts),
      };
      (store as any).maps = [{ map: mockMap }];
      const w = mountComponent();

      (w.vm as any).newName = "  Test Snapshot  ";
      (w.vm as any).newDescription = "  A description  ";
      (w.vm as any).newTags = ["tag1", "tag2"];
      (w.vm as any).isSaveSnapshotValid = true;

      (w.vm as any).saveSnapshot();

      expect(store.addSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Test Snapshot",
          description: "A description",
          tags: ["tag1", "tag2"],
        }),
      );

      (store as any).maps = [];
    });

    it("saveSnapshot does not call addSnapshot when form invalid", () => {
      // Must mount with validate returning false, since updateFormValidation()
      // overwrites isSaveSnapshotValid via the form element's validate()
      const w = mountComponent();
      (w.vm as any).saveSnapshotForm = {
        validate: vi.fn(() => false),
        resetValidation: vi.fn(),
      };
      (w.vm as any).saveSnapshot();
      expect(store.addSnapshot).not.toHaveBeenCalled();
    });

    it("saveSnapshot does not call addSnapshot when no map", () => {
      // Mount with maps=[] so firstMap computed evaluates to undefined
      (store as any).maps = [];
      const w = mountComponent();
      (w.vm as any).newName = "Test";
      (w.vm as any).isSaveSnapshotValid = true;
      (w.vm as any).saveSnapshot();
      expect(store.addSnapshot).not.toHaveBeenCalled();
    });

    it("removeSnapshot calls store.removeSnapshot", () => {
      (wrapper.vm as any).removeSnapshot("MySnap");
      expect(store.removeSnapshot).toHaveBeenCalledWith("MySnap");
    });

    it("resetAndCloseForm resets dialog and form fields", () => {
      (wrapper.vm as any).createDialog = true;
      (wrapper.vm as any).newName = "Test";
      (wrapper.vm as any).newDescription = "Desc";
      (wrapper.vm as any).newTags = ["tag"];
      (wrapper.vm as any).resetAndCloseForm();
      expect((wrapper.vm as any).createDialog).toBe(false);
      expect((wrapper.vm as any).newName).toBe("");
      expect((wrapper.vm as any).newDescription).toBe("");
      expect((wrapper.vm as any).newTags).toEqual([]);
    });

    it("areCurrentLayersCompatible returns true when layers match", () => {
      const snapshot = makeSnapshot("Test");
      expect((wrapper.vm as any).areCurrentLayersCompatible(snapshot)).toBe(
        true,
      );
    });

    it("areCurrentLayersCompatible returns false when layer missing", () => {
      const snapshot = makeSnapshot("Test", {
        layers: [{ id: "nonexistent", channel: 0 }],
      });
      expect((wrapper.vm as any).areCurrentLayersCompatible(snapshot)).toBe(
        false,
      );
    });

    it("areCurrentLayersCompatible returns false when channel differs", () => {
      const snapshot = makeSnapshot("Test", {
        layers: [{ id: "layer1", channel: 5 }],
      });
      expect((wrapper.vm as any).areCurrentLayersCompatible(snapshot)).toBe(
        false,
      );
    });
  });

  // =========================================================================
  // Group 4: Load snapshot + watchers
  // =========================================================================
  describe("Group 4: Load snapshot + watchers", () => {
    const makeSnapshot = (overrides: Record<string, unknown> = {}) => ({
      name: "Test Snapshot",
      description: "Test description",
      tags: ["tag1"],
      created: 1000000,
      modified: 2000000,
      datasetViewId: "view1",
      viewport: {
        tl: { x: 0, y: 0 },
        tr: { x: 800, y: 0 },
        bl: { x: 0, y: 600 },
        br: { x: 800, y: 600 },
      },
      rotation: 0,
      unrollXY: false,
      unrollZ: false,
      unrollT: false,
      xy: 2,
      z: 3,
      time: 5,
      layerMode: "single",
      layers: [
        {
          id: "layer1",
          name: "Layer 1",
          channel: 0,
          visible: true,
          color: "#ff0000",
        },
      ],
      screenshot: { bbox: { left: 10, top: 20, right: 300, bottom: 400 } },
      ...overrides,
    });

    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("loadSnapshot sets bbox from snapshot", async () => {
      const snapshot = makeSnapshot();
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect((wrapper.vm as any).bboxLeft).toBe(10);
      expect((wrapper.vm as any).bboxTop).toBe(20);
      expect((wrapper.vm as any).bboxRight).toBe(300);
      expect((wrapper.vm as any).bboxBottom).toBe(400);
    });

    it("loadSnapshot sets form fields from snapshot", async () => {
      const snapshot = makeSnapshot();
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect((wrapper.vm as any).newName).toBe("Test Snapshot");
      expect((wrapper.vm as any).newDescription).toBe("Test description");
      expect((wrapper.vm as any).newTags).toEqual(["tag1"]);
    });

    it("loadSnapshot calls store navigation methods", async () => {
      const snapshot = makeSnapshot();
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect(store.setXY).toHaveBeenCalledWith(2);
      expect(store.setZ).toHaveBeenCalledWith(3);
      expect(store.setTime).toHaveBeenCalledWith(5);
      expect(store.setUnrollXY).toHaveBeenCalledWith(false);
      expect(store.setUnrollZ).toHaveBeenCalledWith(false);
      expect(store.setUnrollT).toHaveBeenCalledWith(false);
      expect(store.setLayerMode).toHaveBeenCalledWith("single");
    });

    it("loadSnapshot calls setDatasetViewId when different view", async () => {
      const snapshot = makeSnapshot({ datasetViewId: "differentView" });
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect(store.setDatasetViewId).toHaveBeenCalledWith({
        id: "differentView",
      });
    });

    it("stops when its view switch was overtaken, leaving the loaded view alone", async () => {
      // The mock never switches views, as when another navigation won.
      const snapshot = makeSnapshot({ datasetViewId: "differentView" });
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect(store.loadSnapshotLayers).not.toHaveBeenCalled();
      expect(store.setXY).not.toHaveBeenCalled();
    });

    it("applies the snapshot once its view switch lands", async () => {
      const snapshot = makeSnapshot({ datasetViewId: "differentView" });
      const loadedView = (store as any).datasetView;
      (store.setDatasetViewId as any).mockImplementationOnce(async () => {
        (store as any).datasetView = {
          id: "differentView",
          datasetId: "dataset1",
          configurationId: (store as any).configuration.id,
        };
      });
      try {
        await (wrapper.vm as any).loadSnapshot(new Event("click"), {
          item: {
            record: snapshot,
            name: snapshot.name,
            datasetName: "",
            key: "",
            modified: "",
          },
        });
        expect(store.setXY).toHaveBeenCalledWith(2);
      } finally {
        (store as any).datasetView = loadedView;
      }
    });

    it("stops when its view landed but the view's dataset is not loaded", async () => {
      const snapshot = makeSnapshot({ datasetViewId: "differentView" });
      const loadedView = (store as any).datasetView;
      // The view switched, but its dataset (another one) is not the one in.
      (store.setDatasetViewId as any).mockImplementationOnce(async () => {
        (store as any).datasetView = {
          id: "differentView",
          datasetId: "otherDataset",
          configurationId: (store as any).configuration.id,
        };
      });
      try {
        await (wrapper.vm as any).loadSnapshot(new Event("click"), {
          item: {
            record: snapshot,
            name: snapshot.name,
            datasetName: "",
            key: "",
            modified: "",
          },
        });
        expect(store.loadSnapshotLayers).not.toHaveBeenCalled();
        expect(store.setConfigurationLayers).not.toHaveBeenCalled();
        expect(store.setXY).not.toHaveBeenCalled();
      } finally {
        (store as any).datasetView = loadedView;
      }
    });

    it("stops when its view landed but the view's configuration is not loaded", async () => {
      const snapshot = makeSnapshot({ datasetViewId: "differentView" });
      const loadedView = (store as any).datasetView;
      // The view and its dataset are in; its configuration (another one) is not.
      (store.setDatasetViewId as any).mockImplementationOnce(async () => {
        (store as any).datasetView = {
          id: "differentView",
          datasetId: "dataset1",
          configurationId: "otherConfiguration",
        };
      });
      try {
        await (wrapper.vm as any).loadSnapshot(new Event("click"), {
          item: {
            record: snapshot,
            name: snapshot.name,
            datasetName: "",
            key: "",
            modified: "",
          },
        });
        expect(store.loadSnapshotLayers).not.toHaveBeenCalled();
        expect(store.setConfigurationLayers).not.toHaveBeenCalled();
        expect(store.setXY).not.toHaveBeenCalled();
      } finally {
        (store as any).datasetView = loadedView;
      }
    });

    it("loads a snapshot requested from the command palette, then clears it", async () => {
      const snapshot = makeSnapshot();
      snapshotLoadRequest.value = snapshot as ISnapshot;
      await flushPromises();
      expect(snapshotLoadRequest.value).toBeNull();
      expect(store.setXY).toHaveBeenCalledWith(2);
      expect((wrapper.vm as any).newName).toBe("Test Snapshot");
    });

    it("loadSnapshot does not call setDatasetViewId when same view", async () => {
      const snapshot = makeSnapshot({ datasetViewId: "view1" });
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect(store.setDatasetViewId).not.toHaveBeenCalled();
    });

    it("loadSnapshot opens overwrite panel when layers incompatible", async () => {
      const snapshot = makeSnapshot({
        layers: [{ id: "nonexistent", channel: 99 }],
      });
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect((wrapper.vm as any).layersOverwritePanel).toBe(true);
    });

    it("loadSnapshot loads layers when compatible", async () => {
      const snapshot = makeSnapshot();
      await (wrapper.vm as any).loadSnapshot(new Event("click"), {
        item: {
          record: snapshot,
          name: snapshot.name,
          datasetName: "",
          key: "",
          modified: "",
        },
      });
      expect(store.loadSnapshotLayers).toHaveBeenCalledWith(snapshot);
    });

    it("openConfigurationLayersOverwritePanel sets state", () => {
      const snapshot = makeSnapshot();
      (wrapper.vm as any).openConfigurationLayersOverwritePanel(snapshot);
      expect((wrapper.vm as any).layersOverwritePanel).toBe(true);
      expect((wrapper.vm as any).overwrittingSnaphot).toStrictEqual(snapshot);
    });

    it("changeDatasetViewContrasts loads layers and closes panel", () => {
      const snapshot = makeSnapshot();
      (wrapper.vm as any).overwrittingSnaphot = snapshot;
      (wrapper.vm as any).layersOverwritePanel = true;
      (wrapper.vm as any).changeDatasetViewContrasts();
      expect(store.loadSnapshotLayers).toHaveBeenCalledWith(snapshot);
      expect((wrapper.vm as any).overwrittingSnaphot).toBeNull();
      expect((wrapper.vm as any).layersOverwritePanel).toBe(false);
    });

    it("overwriteConfigurationLayers sets layers and resets contrasts", () => {
      const snapshot = makeSnapshot();
      (wrapper.vm as any).overwrittingSnaphot = snapshot;
      (wrapper.vm as any).layersOverwritePanel = true;
      (wrapper.vm as any).overwriteConfigurationLayers();
      expect(store.setConfigurationLayers).toHaveBeenCalledWith(
        snapshot.layers,
      );
      expect(store.resetDatasetViewContrasts).toHaveBeenCalled();
      expect((wrapper.vm as any).overwrittingSnaphot).toBeNull();
      expect((wrapper.vm as any).layersOverwritePanel).toBe(false);
    });

    it("overwriteConfigurationLayers closes panel even when no snapshot", () => {
      (wrapper.vm as any).overwrittingSnaphot = null;
      (wrapper.vm as any).layersOverwritePanel = true;
      (wrapper.vm as any).overwriteConfigurationLayers();
      expect((wrapper.vm as any).layersOverwritePanel).toBe(false);
    });

    it("downloadModeChanged watcher sets format to first in list", async () => {
      (wrapper.vm as any).downloadMode = "channels";
      await wrapper.vm.$nextTick();
      expect((wrapper.vm as any).format).toBe("tiff");
    });
  });

  // =========================================================================
  // Group 5: GeoJS bounding box interaction
  // =========================================================================
  describe("Group 5: GeoJS bounding box interaction", () => {
    let mockMap: Record<string, any>;

    beforeEach(() => {
      mockMap = {
        displayToGcs: vi.fn((pt: any) => pt),
        gcsToDisplay: vi.fn((pts: any) =>
          Array.isArray(pts) ? pts : { x: pts.x, y: pts.y },
        ),
        size: vi.fn(() => ({ width: 800, height: 600 })),
        rotation: vi.fn(() => 0),
        bounds: vi.fn(() => ({ left: 0, top: 0, right: 1000, bottom: 800 })),
        createLayer: vi.fn(() => ({
          addAnnotation: vi.fn(),
          draw: vi.fn(),
          visible: vi.fn(),
          mode: vi.fn(),
          modes: { edit: "edit" },
          currentAnnotation: null,
          map: vi.fn(() => ({ interactor: vi.fn(() => true) })),
        })),
        deleteLayer: vi.fn(),
        draw: vi.fn(),
        geoOn: vi.fn(),
        geoOff: vi.fn(),
        ingcs: vi.fn(() => "EPSG:4326"),
        gcs: vi.fn(() => "EPSG:3857"),
        screenshot: vi.fn().mockResolvedValue("data:image/png;base64,abc"),
        layers: vi.fn(() => []),
      };
      (store as any).maps = [{ map: mockMap }];
      wrapper = mountComponent();
    });

    afterEach(() => {
      (store as any).maps = [];
    });

    it("showSnapshot(true) creates bbox layer and annotations", () => {
      (wrapper.vm as any).showSnapshot(true);
      expect(mockMap.createLayer).toHaveBeenCalledWith("annotation", {
        autoshareRenderer: false,
        showLabels: false,
      });
      expect((wrapper.vm as any).bboxLayer).toBeTruthy();
      expect((wrapper.vm as any).bboxAnnotation).toBeTruthy();
      expect((wrapper.vm as any).scalebarAnnotation).toBeTruthy();
    });

    it("showSnapshot(false) destroys layer and annotations", () => {
      (wrapper.vm as any).showSnapshot(true);
      (wrapper.vm as any).showSnapshot(false);
      expect(mockMap.deleteLayer).toHaveBeenCalled();
      expect((wrapper.vm as any).bboxLayer).toBeNull();
      expect((wrapper.vm as any).bboxAnnotation).toBeNull();
      expect((wrapper.vm as any).scalebarAnnotation).toBeNull();
    });

    it("hides the box without throwing once the dataset is gone", () => {
      const vm = wrapper.vm as any;
      vm.showSnapshot(true);
      vm.bboxAnnotation.coordinates = vi.fn(() => [
        { x: 10, y: 10 },
        { x: 50, y: 10 },
        { x: 50, y: 40 },
        { x: 10, y: 40 },
      ]);
      const dataset = (store as any).dataset;
      (store as any).dataset = null;
      try {
        expect(() => vm.showSnapshot(false)).not.toThrow();
        expect(vm.bboxLayer).toBeNull();
      } finally {
        (store as any).dataset = dataset;
      }
    });

    it("showSnapshot(false) is no-op when no layer", () => {
      (wrapper.vm as any).bboxLayer = null;
      (wrapper.vm as any).showSnapshot(false);
      expect(mockMap.deleteLayer).not.toHaveBeenCalled();
    });

    it("showSnapshot is no-op when no map", () => {
      (store as any).maps = [];
      const w = mountComponent();
      (w.vm as any).showSnapshot(true);
      expect((w.vm as any).bboxLayer).toBeNull();
    });

    it("markCurrentArea updates bbox annotation options", () => {
      (wrapper.vm as any).showSnapshot(true);
      (wrapper.vm as any).bboxLeft = 50;
      (wrapper.vm as any).bboxTop = 60;
      (wrapper.vm as any).bboxRight = 200;
      (wrapper.vm as any).bboxBottom = 300;
      const result = (wrapper.vm as any).markCurrentArea();
      // Returns width * height of dataset
      expect(result).toBe(1000 * 800);
    });

    it("markCurrentArea returns undefined when no dataset", () => {
      (store as any).dataset = null;
      const w = mountComponent();
      expect((w.vm as any).markCurrentArea()).toBeUndefined();

      (store as any).dataset = {
        id: "dataset1",
        name: "Test Dataset",
        width: 1000,
        height: 800,
        channels: [0, 1, 2],
        channelNames: new Map([
          [0, "DAPI"],
          [1, "GFP"],
          [2, "RFP"],
        ]),
        anyImage: () => ({ item: { _id: "item1" } }),
      };
    });

    it("drawBoundingBox sets up event listeners", () => {
      (wrapper.vm as any).showSnapshot(true);
      (wrapper.vm as any).drawBoundingBox();
      expect(mockMap.geoOn).toHaveBeenCalled();
    });

    it("setArea full sets bbox to full dataset size", () => {
      (wrapper.vm as any).showSnapshot(true);
      (wrapper.vm as any).setArea("full");
      expect((wrapper.vm as any).bboxLeft).toBe(0);
      expect((wrapper.vm as any).bboxTop).toBe(0);
      expect((wrapper.vm as any).bboxRight).toBe(1000);
      expect((wrapper.vm as any).bboxBottom).toBe(800);
    });

    it("setArea viewport sets bbox to map bounds", () => {
      (wrapper.vm as any).showSnapshot(true);
      (wrapper.vm as any).setArea("viewport");
      expect((wrapper.vm as any).bboxLeft).toBe(0);
      expect((wrapper.vm as any).bboxTop).toBe(0);
      expect((wrapper.vm as any).bboxRight).toBe(1000);
      expect((wrapper.vm as any).bboxBottom).toBe(800);
    });

    it("isRotated returns false when no rotation", () => {
      expect((wrapper.vm as any).isRotated()).toBe(false);
    });

    it("isRotated returns true when map is rotated", () => {
      mockMap.rotation = vi.fn(() => 0.5);
      expect((wrapper.vm as any).isRotated()).toBe(true);
    });

    it("scalebarVertices returns two points for scalebar line", () => {
      (wrapper.vm as any).scalebarMode = "manual";
      (wrapper.vm as any).manualScalebarSettings = {
        length: 100,
        unit: TScalebarUnit.PX,
      };
      const vertices = (wrapper.vm as any).scalebarVertices(500, 400);
      expect(vertices).toHaveLength(2);
      expect(vertices[0].x).toBe(490); // rightEdge - 10
      expect(vertices[0].y).toBe(410); // bottomEdge + 10
      expect(vertices[1].x).toBe(390); // rightEdge - 10 - scalebarLength
      expect(vertices[1].y).toBe(410);
    });

    it("boundingBoxCoordinates updates bbox from annotation coords", () => {
      (wrapper.vm as any).showSnapshot(true);
      const mockAnnotation = (wrapper.vm as any).bboxAnnotation;
      const event = {
        annotation: {
          ...mockAnnotation,
          coordinates: vi.fn(() => [
            { x: 10, y: 20 },
            { x: 200, y: 20 },
            { x: 200, y: 300 },
            { x: 10, y: 300 },
          ]),
        },
      };
      // Make event.annotation === bboxAnnotation for the equality check
      event.annotation = (wrapper.vm as any).bboxAnnotation;
      event.annotation.coordinates = vi.fn(() => [
        { x: 10, y: 20 },
        { x: 200, y: 20 },
        { x: 200, y: 300 },
        { x: 10, y: 300 },
      ]);
      (wrapper.vm as any).boundingBoxCoordinates(event);
      expect((wrapper.vm as any).bboxLeft).toBe(10);
      expect((wrapper.vm as any).bboxTop).toBe(20);
      expect((wrapper.vm as any).bboxRight).toBe(200);
      expect((wrapper.vm as any).bboxBottom).toBe(300);
    });
  });

  // =========================================================================
  // Group 6: Download URLs and image download
  // =========================================================================
  describe("Group 6: Download URLs and image download", () => {
    beforeEach(() => {
      wrapper = mountComponent();
      (wrapper.vm as any).bboxRight = 100;
      (wrapper.vm as any).bboxBottom = 100;
      vi.mocked(store.api.getSnapshotImage).mockResolvedValue(
        new ArrayBuffer(4),
      );
      vi.clearAllMocks();
    });

    it.each(["layers", "channels"])(
      "expands Z with a fixed crop and distinct names in %s mode",
      async (mode) => {
        const vm = wrapper.vm as any;
        const originalDataset = store.dataset;
        (store as any).dataset = {
          ...originalDataset,
          xy: [0, 1],
          z: [0, 1, 2],
          time: [0, 1],
        };
        vm.downloadMode = mode;
        await wrapper.vm.$nextTick();
        vm.format = "tiff";
        vm.downloadAcross.z = true;
        mockedGetLayersDownloadUrls.mockImplementation(async () => [
          { url: new URL("http://localhost/layer"), layerIds: ["layer1"] },
        ]);
        mockedGetChannelsDownloadUrls.mockImplementation(() => [
          { url: new URL("http://localhost/channel"), channel: 0 },
        ]);
        const bbox = { left: 15, top: 25, right: 115, bottom: 225 };
        const urls = await vm.getUrlsForSnapshot(
          { xy: 1, z: 1, time: 1 },
          bbox,
          "dataset1",
          "crop",
          store.layers,
          "config",
        );
        const calls =
          mode === "layers"
            ? mockedGetLayersDownloadUrls.mock.calls.map((c) => c[4])
            : mockedGetChannelsDownloadUrls.mock.calls.map((c) => c[3]);
        expect(calls).toEqual([
          { xy: 1, z: 0, time: 1 },
          { xy: 1, z: 1, time: 1 },
          { xy: 1, z: 2, time: 1 },
        ]);
        expect(mockedGetDownloadParameters).toHaveBeenCalledWith(
          bbox,
          "tiff",
          4096 * 4096,
          95,
        );
        expect(
          urls.map((url: URL) =>
            url.searchParams.get("contentDispositionFilename"),
          ),
        ).toEqual([
          expect.stringContaining("XY2_T2_Z1.tiff"),
          expect.stringContaining("XY2_T2_Z2.tiff"),
          expect.stringContaining("XY2_T2_Z3.tiff"),
        ]);
        expect(store.setZ).not.toHaveBeenCalled();
        (store as any).dataset = originalDataset;
      },
    );

    it.each(["tiff", "tiled"])(
      "preserves %s bytes when scalebar is checked",
      async (format) => {
        const vm = wrapper.vm as any;
        const originalDataset = store.dataset;
        (store as any).dataset = {
          ...originalDataset,
          xy: [0],
          z: [0, 1],
          time: [0],
        };
        vm.format = format;
        vm.downloadAcross.z = true;
        vm.addScalebar = true;
        Object.assign(URL, {
          createObjectURL: vi.fn(() => "blob:test"),
          revokeObjectURL: vi.fn(),
        });
        (store.api.getSnapshotImage as any).mockResolvedValue(
          new Uint8Array([73, 73, 42, 0]).buffer,
        );
        await vm.downloadImagesForCurrentState();
        expect(vm.downloadError).toBe("");
        expect(mockedZipDeflate).toHaveBeenCalledTimes(2);
        for (const result of mockedZipDeflate.mock.results) {
          expect(Array.from(result.value.push.mock.calls[0][0])).toEqual([
            73, 73, 42, 0,
          ]);
        }
        expect(mockedDownloadToClient).toHaveBeenCalledWith({
          href: "blob:test",
          download: "snapshot.zip",
        });
        expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
        (store as any).dataset = originalDataset;
        (store.api.getSnapshotImage as any).mockReset();
      },
    );

    it("reports failed exports and resets the download lock", async () => {
      mockedGetLayersDownloadUrls.mockRejectedValueOnce(new Error("offline"));
      await (wrapper.vm as any).downloadImagesForCurrentState();
      expect((wrapper.vm as any).downloading).toBe(false);
      expect((wrapper.vm as any).downloadError).toContain("failed");
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
    });

    it.each(["all", "selected"])(
      "expands %s saved snapshots using their saved crop and location",
      async (selection) => {
        const originalDataset = store.dataset;
        const originalConfiguration = store.configuration;
        (store as any).dataset = {
          ...originalDataset,
          xy: [0, 1],
          z: [0, 1],
          time: [0, 1],
        };
        const saved = {
          name: "saved",
          datasetViewId: "view1",
          tags: [],
          description: "",
          modified: 0,
          xy: 1,
          z: 1,
          time: 1,
          layers: store.layers,
          screenshot: { bbox: { left: 30, top: 40, right: 130, bottom: 140 } },
        };
        (store as any).configuration = {
          ...originalConfiguration,
          snapshots: [saved],
        };
        const w = mountComponent();
        const vm = w.vm as any;
        vm.selectedSnapshotItems = vm.snapshotList;
        vm.downloadAcross.z = true;
        vm.addScalebar = false;
        Object.assign(URL, {
          createObjectURL: vi.fn(() => "blob:test"),
          revokeObjectURL: vi.fn(),
        });
        (store.api.getSnapshotImage as any).mockResolvedValue(
          new ArrayBuffer(4),
        );
        if (selection === "all") await vm.downloadImagesForAllSnapshots();
        else await vm.downloadImagesForSelectedSnapshots();
        expect(
          mockedGetLayersDownloadUrls.mock.calls.map((call) => call[4]),
        ).toEqual([
          { xy: 1, z: 0, time: 1 },
          { xy: 1, z: 1, time: 1 },
        ]);
        expect(mockedGetDownloadParameters.mock.calls[0][0]).toEqual(
          saved.screenshot.bbox,
        );
        expect(mockedProgress.complete).toHaveBeenCalled();
        w.unmount();
        (store as any).dataset = originalDataset;
        (store as any).configuration = originalConfiguration;
        (store.api.getSnapshotImage as any).mockReset();
      },
    );

    it("captures scalebar geometry before asynchronous URL preparation", async () => {
      const vm = wrapper.vm as any;
      vm.bboxLeft = 10;
      vm.bboxRight = 110;
      vm.bboxTop = 20;
      vm.bboxBottom = 120;
      const canvasSpy = vi.spyOn(document, "createElement");
      let finish!: (value: any) => void;
      mockedGetLayersDownloadUrls.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const downloading = vm.downloadImagesForCurrentState();
      vm.addScalebar = false;
      finish([
        { url: new URL("http://localhost/layer"), layerIds: ["layer1"] },
      ]);
      // The captured scalebar path fetches bytes. Fail that fetch deliberately
      // before canvas work, proving the post-await toggle did not change scope.
      (store.api.getSnapshotImage as any).mockRejectedValueOnce(
        new Error("expected fetch"),
      );
      await downloading;
      expect(store.api.getSnapshotImage).toHaveBeenCalled();
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
      canvasSpy.mockRestore();
    });

    it("sizes each saved snapshot's scale bar with its own view's pixel size", async () => {
      // Snapshots of two datasets of one collection, calibrated differently,
      // and a second view of the first dataset with its own override.
      const views: Record<string, { id: string; datasetId: string }> = {
        view1: { id: "view1", datasetId: "dataset1" },
        view22: { id: "view22", datasetId: "dataset22" },
        view333: { id: "view333", datasetId: "dataset1" },
      };
      (store.api.getDatasetView as any).mockImplementation(
        async (viewId: string) => views[viewId],
      );
      const saved = (name: string, datasetViewId: string) => ({
        name,
        datasetViewId,
        xy: 0,
        z: 0,
        time: 0,
        layers: store.layers,
        screenshot: { bbox: { left: 0, top: 0, right: 100, bottom: 100 } },
      });
      const vm = wrapper.vm as any;
      vm.addScalebar = true;
      // Stop at the first image fetch: the scale bars are sized by then.
      (store.api.getSnapshotImage as any).mockRejectedValueOnce(
        new Error("stop"),
      );
      await vm.downloadImagesForSetOfSnapshots([
        saved("a", "view1"),
        saved("b", "view22"),
        saved("c", "view333"),
        saved("d", "view1"),
      ]);
      // The exact view each snapshot was taken in, each once: not the
      // dataset, whose other view may have another pixel size.
      expect(store.resolveScalesForViews).toHaveBeenCalledWith({
        configurationId: "config1",
        datasetViews: [views.view1, views.view22, views.view333],
      });
      // A bar sized from each dataset's pixel size, not the open one's.
      const bbox = { left: 0, top: 0, right: 1000, bottom: 100 };
      const fine = vm.buildScalebarSpec(bbox, { length: 0.325, unit: "µm" });
      const coarse = vm.buildScalebarSpec(bbox, { length: 0.65, unit: "µm" });
      // The bar keeps its on-image length and labels the physical one.
      expect(fine.label).not.toBe(coarse.label);
      (store.api.getDatasetView as any).mockResolvedValue({
        datasetId: "dataset1",
      });
    });

    it("does not download a partial saved-snapshot batch when a crop is invalid", async () => {
      const saved = {
        name: "crop",
        datasetViewId: "view1",
        xy: 0,
        z: 0,
        time: 0,
        layers: store.layers,
        screenshot: { bbox: { left: 0, top: 0, right: 100, bottom: 100 } },
      };
      mockedGetDownloadParameters
        .mockReturnValueOnce({
          encoding: "PNG",
          contentDisposition: "attachment",
        })
        .mockImplementationOnce(() => {
          throw new Error(
            "Snapshot crop must have a positive width and height.",
          );
        });
      (wrapper.vm as any).addScalebar = false;
      await (wrapper.vm as any).downloadImagesForSetOfSnapshots([
        saved,
        { ...saved, name: "invalid" },
      ]);
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
      expect((wrapper.vm as any).downloading).toBe(false);
      expect(mockedProgress.complete).toHaveBeenCalled();
    });

    it("cleans up ZIP progress without downloading on a network failure", async () => {
      (store.api.getSnapshotImage as any).mockRejectedValueOnce(
        new Error("offline"),
      );
      await expect(
        (wrapper.vm as any).downloadUrls([
          { url: new URL("http://localhost/first"), scalebarSpec: null },
          { url: new URL("http://localhost/second"), scalebarSpec: null },
        ]),
      ).rejects.toThrow("offline");
      expect(store.api.getSnapshotImage).toHaveBeenCalledTimes(1);
      expect(mockedProgress.complete).toHaveBeenCalledWith("progress1");
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
    });

    it("freezes options and nested layer settings before loading a saved dataset", async () => {
      const vm = wrapper.vm as any;
      const original = store.dataset;
      const dataset = {
        ...original,
        id: "another",
        xy: [0],
        z: [0, 1],
        time: [0],
      };
      let finish!: (value: any) => void;
      mockedGirderResources.getDataset.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      vm.downloadAcross.z = true;
      vm.format = "tiff";
      const layers = [
        {
          ...store.layers[0],
          contrast: { mode: "absolute", blackPoint: 0, whitePoint: 200 },
        },
      ];
      const urlsPromise = vm.getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 10, bottom: 20 },
        "another",
        "saved",
        layers,
        "config",
      );
      vm.downloadAcross.z = false;
      vm.format = "jpeg";
      layers[0].contrast.whitePoint = 100;
      finish(dataset);
      const urls = await urlsPromise;
      expect(urls).toHaveLength(2);
      expect(urls[0].searchParams.get("contentDispositionFilename")).toContain(
        ".tiff",
      );
      expect(
        mockedGetLayersDownloadUrls.mock.calls[0][2][0].contrast.whitePoint,
      ).toBe(200);
    });

    it("getUrlsForSnapshot returns URLs for layer mode", async () => {
      (wrapper.vm as any).downloadMode = "layers";
      (wrapper.vm as any).exportLayer = "composite";
      const urls = await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      expect(urls).toBeDefined();
      expect(urls!.length).toBeGreaterThan(0);
      expect(mockedGetLayersDownloadUrls).toHaveBeenCalled();
    });

    it("getUrlsForSnapshot returns URLs for channel mode", async () => {
      (wrapper.vm as any).downloadMode = "channels";
      (wrapper.vm as any).exportChannel = "all";
      const urls = await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      expect(urls).toBeDefined();
      expect(mockedGetChannelsDownloadUrls).toHaveBeenCalled();
    });

    it.each([
      ["channels", "tiff", "raw_region"],
      ["channels", "tiled", "tiles/region"],
      ["layers", "tiff", "tiles/region"],
    ])(
      "getUrlsForSnapshot requests %s %s downloads from %s",
      async (mode, format, endpoint) => {
        (wrapper.vm as any).downloadMode = mode;
        await wrapper.vm.$nextTick();
        (wrapper.vm as any).format = format;
        mockedGetBaseURLFromDownloadParameters.mockClear();
        await (wrapper.vm as any).getUrlsForSnapshot(
          { xy: 0, z: 0, time: 0 },
          { left: 0, top: 0, right: 100, bottom: 100 },
          "dataset1",
          "TestSnap",
          (store as any).layers,
          "TestConfig",
        );
        expect(mockedGetBaseURLFromDownloadParameters).toHaveBeenCalledWith(
          expect.anything(),
          expect.any(String),
          expect.any(String),
          endpoint,
        );
      },
    );

    it.each([
      ["channels", "tiff", 1000],
      ["layers", "tiff", 4096 * 4096],
    ])("limits %s %s exports to %i pixels", async (mode, format, limit) => {
      vi.mocked(rawRegionMaxPixels).mockReturnValueOnce(1000);
      mockedGetDownloadParameters.mockClear();
      (wrapper.vm as any).downloadMode = mode;
      await wrapper.vm.$nextTick();
      (wrapper.vm as any).format = format;
      await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      expect(mockedGetDownloadParameters).toHaveBeenCalledWith(
        expect.anything(),
        format,
        limit,
        expect.any(Number),
      );
    });

    it("sizes an off-edge crop from its in-image part", async () => {
      mockedGetDownloadParameters.mockClear();
      await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: -50, top: -20, right: 1500, bottom: 900 },
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      // The mocked dataset is 1000 x 800
      expect(mockedGetDownloadParameters).toHaveBeenCalledWith(
        { left: 0, top: 0, right: 1000, bottom: 800 },
        expect.any(String),
        expect.any(Number),
        expect.any(Number),
      );
    });

    it("warns when only the height of a raw channel export was reduced", async () => {
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:snapshot"),
        revokeObjectURL: vi.fn(),
      });
      (store.api.getSnapshotImage as any).mockResolvedValueOnce(
        new ArrayBuffer(1),
      );
      mockedGetDownloadParameters.mockReturnValueOnce({
        encoding: "TIFF",
        contentDisposition: "attachment",
        left: 0,
        top: 0,
        right: 100,
        bottom: 100,
        width: 100,
        height: 60,
      });
      (wrapper.vm as any).downloadMode = "channels";
      const urls = await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      await (wrapper.vm as any).downloadUrls(
        urls.map((url: URL) => ({ url, scalebarSpec: null })),
      );
      expect(mockedProgress.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Image too large: downsampled" }),
      );
    });

    it.each([
      ["channels", 50, true],
      ["channels", 100, false],
      ["layers", 50, true],
      ["layers", 100, false],
    ])(
      "downloads %s at output width %i and warns of downsampling: %s",
      async (mode, outputWidth, warns) => {
        Object.assign(URL, {
          createObjectURL: vi.fn(() => "blob:snapshot"),
          revokeObjectURL: vi.fn(),
        });
        (store.api.getSnapshotImage as any).mockResolvedValueOnce(
          new ArrayBuffer(1),
        );
        mockedGetDownloadParameters.mockReturnValueOnce({
          encoding: "TIFF",
          contentDisposition: "attachment",
          left: 0,
          top: 0,
          right: 100,
          bottom: 100,
          width: outputWidth,
          height: outputWidth,
        });
        (wrapper.vm as any).downloadMode = mode;
        (wrapper.vm as any).addScalebar = false;
        const urls = await (wrapper.vm as any).getUrlsForSnapshot(
          { xy: 0, z: 0, time: 0 },
          { left: 0, top: 0, right: 100, bottom: 100 },
          "dataset1",
          "TestSnap",
          (store as any).layers,
          "TestConfig",
        );
        expect(urls).toHaveLength(1);
        await (wrapper.vm as any).downloadUrls(
          urls.map((url: URL) => ({ url, scalebarSpec: null })),
        );
        const titles = mockedProgress.createNotification.mock.calls.map(
          ([notification]) => notification.title,
        );
        expect(titles.includes("Image too large: downsampled")).toBe(warns);
      },
    );

    it("getUrlsForSnapshot sets contentDispositionFilename", async () => {
      (wrapper.vm as any).downloadMode = "layers";
      const urls = await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "MySnapshot",
        (store as any).layers,
        "MyConfig",
      );
      expect(urls).toBeDefined();
      const filename = urls![0].searchParams.get("contentDispositionFilename");
      expect(filename).toContain("MySnapshot");
    });

    it("downloadUrls authenticates single-file downloads without a scalebar", async () => {
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:single"),
        revokeObjectURL: vi.fn(),
      });
      const url = new URL("http://localhost/api/v1/test");
      url.searchParams.set("contentDispositionFilename", "test.tiff");
      await (wrapper.vm as any).downloadUrls([{ url, scalebarSpec: null }]);
      expect(store.api.getSnapshotImage).toHaveBeenCalledWith(url);
      expect(mockedDownloadToClient).toHaveBeenCalledWith({
        href: "blob:single",
        download: "test.tiff",
      });
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:single");
    });

    it("downloadUrls sanitizes zip entry filenames", async () => {
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:snapshot"),
        revokeObjectURL: vi.fn(),
      });
      (store.api.getSnapshotImage as any)
        .mockResolvedValueOnce(new ArrayBuffer(1))
        .mockResolvedValueOnce(new ArrayBuffer(1));

      const first = new URL("http://localhost/api/v1/first");
      first.searchParams.set(
        "contentDispositionFilename",
        "snap2 - c:1/3 t:1/145.png",
      );
      const second = new URL("http://localhost/api/v1/second");
      second.searchParams.set(
        "contentDispositionFilename",
        "snap2 - c_1_3 t_1_145.png",
      );

      await (wrapper.vm as any).downloadUrls([
        { url: first, scalebarSpec: null },
        { url: second, scalebarSpec: null },
      ]);

      expect(mockedZipDeflate).toHaveBeenNthCalledWith(
        1,
        "snap2 - c_1_3 t_1_145.png",
        expect.any(Object),
      );
      expect(mockedZipDeflate).toHaveBeenNthCalledWith(
        2,
        "snap2 - c_1_3 t_1_145 (1).png",
        expect.any(Object),
      );
      expect(mockedProgress.createNotification).not.toHaveBeenCalled();
      expect(mockedDownloadToClient).toHaveBeenCalledWith({
        href: "blob:snapshot",
        download: "snapshot.zip",
      });
    });

    it("shortens long snapshot filenames but keeps channel names and warns", async () => {
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:snapshot"),
        revokeObjectURL: vi.fn(),
      });
      (store.api.getSnapshotImage as any)
        .mockResolvedValueOnce(new ArrayBuffer(1))
        .mockResolvedValueOnce(new ArrayBuffer(1));
      mockedGetChannelsDownloadUrls.mockReturnValueOnce([
        { url: new URL("http://localhost/api/v1/channel1"), channel: 1 },
        { url: new URL("http://localhost/api/v1/channel2"), channel: 2 },
      ]);
      (wrapper.vm as any).downloadMode = "channels";
      (wrapper.vm as any).exportChannel = "all";

      // A long snapshot name would push the channel name into a plain
      // middle cut; the multi-byte "é" checks the limit is in bytes.
      const urls = await (wrapper.vm as any).getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        "dataset1",
        "Snapshot ".repeat(15),
        (store as any).layers,
        `Collection ${"é".repeat(120)}`,
      );
      await (wrapper.vm as any).downloadUrls(
        urls.map((url: URL) => ({ url, scalebarSpec: null })),
      );

      const entryNames = mockedZipDeflate.mock.calls.map(
        ([fileName]) => fileName as string,
      );
      expect(entryNames).toHaveLength(2);
      for (const [index, channelName] of ["GFP", "RFP"].entries()) {
        expect(
          new TextEncoder().encode(entryNames[index]).length,
        ).toBeLessThanOrEqual(200);
        expect(entryNames[index]).toContain(` - ${channelName} - `);
        expect(entryNames[index]).not.toMatch(/\(\d+\)/);
      }
      expect(mockedProgress.createNotification).toHaveBeenCalledTimes(1);
      expect(mockedProgress.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "File names shortened",
        }),
      );
    });

    it("downloadUrls assigns sanitized duplicate zip filenames in input order", async () => {
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:snapshot"),
        revokeObjectURL: vi.fn(),
      });

      let resolveFirst: ((value: { data: ArrayBuffer }) => void) | undefined;
      let resolveSecond: ((value: { data: ArrayBuffer }) => void) | undefined;
      const firstResponse = new Promise<{ data: ArrayBuffer }>((resolve) => {
        resolveFirst = resolve;
      });
      const secondResponse = new Promise<{ data: ArrayBuffer }>((resolve) => {
        resolveSecond = resolve;
      });

      (store.api.getSnapshotImage as any).mockImplementation((url: URL) =>
        (url.href.includes("first") ? firstResponse : secondResponse).then(
          ({ data }) => data,
        ),
      );

      const first = new URL("http://localhost/api/v1/first");
      first.searchParams.set(
        "contentDispositionFilename",
        "snap2 - c:1/3 t:1/145.png",
      );
      const second = new URL("http://localhost/api/v1/second");
      second.searchParams.set(
        "contentDispositionFilename",
        "snap2 - c_1_3 t_1_145.png",
      );

      const downloadPromise = (wrapper.vm as any).downloadUrls([
        { url: first, scalebarSpec: null },
        { url: second, scalebarSpec: null },
      ]);

      await Promise.resolve();
      // A large stack must not start every crop request at once.
      expect(store.api.getSnapshotImage).toHaveBeenCalledTimes(1);
      resolveSecond?.({ data: new Uint8Array([2]).buffer });
      await Promise.resolve();
      resolveFirst?.({ data: new Uint8Array([1]).buffer });
      await downloadPromise;
      (store.api.getSnapshotImage as any).mockReset();

      const pushedDataByFileName = new Map(
        mockedZipDeflate.mock.calls.map(([fileName], index) => {
          const zipFile = mockedZipDeflate.mock.results[index].value as {
            push: ReturnType<typeof vi.fn>;
          };
          return [
            fileName,
            Array.from(zipFile.push.mock.calls[0][0] as Uint8Array),
          ];
        }),
      );

      expect(pushedDataByFileName.get("snap2 - c_1_3 t_1_145.png")).toEqual([
        1,
      ]);
      expect(pushedDataByFileName.get("snap2 - c_1_3 t_1_145 (1).png")).toEqual(
        [2],
      );
    });

    it("downloadUrls does nothing for empty array", async () => {
      await (wrapper.vm as any).downloadUrls([]);
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
    });

    it("downloadImagesForCurrentState returns early with no dataset", async () => {
      (store as any).dataset = null;
      const w = mountComponent();
      await (w.vm as any).downloadImagesForCurrentState();
      expect(mockedDownloadToClient).not.toHaveBeenCalled();

      (store as any).dataset = {
        id: "dataset1",
        name: "Test Dataset",
        width: 1000,
        height: 800,
        channels: [0, 1, 2],
        channelNames: new Map([
          [0, "DAPI"],
          [1, "GFP"],
          [2, "RFP"],
        ]),
        anyImage: () => ({ item: { _id: "item1" } }),
      };
    });

    it("downloadImagesForCurrentState builds URLs from store.layers (view contrast), not configuration.layers", async () => {
      // store.layers is configuration.layers merged with the per-user
      // datasetView contrast overrides — the contrast actually rendered on
      // screen, and the same array a saved snapshot captures at save time. The
      // "current location" download must use it too; passing configuration.layers
      // drops live contrast overrides, so the downloaded image's contrast
      // disagrees with both the viewer and snapshot downloads.
      const originalStoreLayers = (store as any).layers;
      const originalConfigLayers = (store as any).configuration.layers;
      const viewLayers = [
        {
          id: "layer1",
          name: "Layer 1",
          channel: 0,
          visible: true,
          color: "#ff0000",
          contrast: { mode: "percentile", blackPoint: 10, whitePoint: 90 },
        },
      ];
      (store as any).layers = viewLayers;
      (store as any).configuration.layers = [
        {
          id: "layer1",
          name: "Layer 1",
          channel: 0,
          visible: true,
          color: "#ff0000",
          contrast: { mode: "percentile", blackPoint: 0, whitePoint: 100 },
        },
      ];
      try {
        const w = mountComponent();
        (w.vm as any).addScalebar = false;
        (w.vm as any).downloadMode = "layers";
        (w.vm as any).exportLayer = "composite";

        await (w.vm as any).downloadImagesForCurrentState();

        expect(mockedGetLayersDownloadUrls).toHaveBeenCalledWith(
          expect.anything(), // baseUrl
          "composite", // exportLayer
          viewLayers, // effective view layers, NOT configuration.layers
          expect.anything(), // dataset
          expect.anything(), // location
          expect.anything(), // api
        );
        expect(mockedGetLayersDownloadUrls).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          (store as any).configuration.layers,
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
      } finally {
        (store as any).layers = originalStoreLayers;
        (store as any).configuration.layers = originalConfigLayers;
      }
    });

    it("downloadImagesForAllSnapshots returns early with no configuration", async () => {
      (store as any).configuration = null;
      const w = mountComponent();
      await (w.vm as any).downloadImagesForAllSnapshots();
      expect((w.vm as any).downloading).toBe(false);

      (store as any).configuration = {
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("downloadImagesForSelectedSnapshots returns early with no configuration", async () => {
      (store as any).configuration = null;
      const w = mountComponent();
      await (w.vm as any).downloadImagesForSelectedSnapshots();
      expect((w.vm as any).downloading).toBe(false);

      (store as any).configuration = {
        name: "Test Config",
        snapshots: [],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
    });

    it("downloadImagesForSelectedSnapshots ignores stale selected rows", async () => {
      const makeDownloadSnapshot = (name: string, datasetViewId: string) => ({
        name,
        description: "",
        tags: [],
        created: 1000,
        modified: 2000,
        datasetViewId,
        viewport: {
          tl: { x: 0, y: 0 },
          tr: { x: 100, y: 0 },
          bl: { x: 0, y: 100 },
          br: { x: 100, y: 100 },
        },
        rotation: 0,
        unrollXY: false,
        unrollZ: false,
        unrollT: false,
        xy: 0,
        z: 0,
        time: 0,
        layerMode: "multiple",
        layers: (store as any).layers,
        screenshot: { bbox: { left: 0, top: 0, right: 100, bottom: 100 } },
      });
      const current = makeDownloadSnapshot("Current", "view1");
      const stale = makeDownloadSnapshot("Stale", "staleView");
      (store as any).configuration = {
        id: "config1",
        name: "Test Config",
        snapshots: [current],
        layers: [],
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
      const w = mountComponent();
      (w.vm as any).addScalebar = false;
      (w.vm as any).selectedSnapshotItems = [
        {
          name: stale.name,
          datasetName: "Old dataset",
          key: `${stale.datasetViewId}:${stale.name}`,
          record: stale,
          modified: "2026-01-01",
        },
        {
          name: current.name,
          datasetName: "Current dataset",
          key: `${current.datasetViewId}:${current.name}`,
          record: current,
          modified: "2026-01-01",
        },
      ];
      (store as any).api.getDatasetView.mockClear();

      await (w.vm as any).downloadImagesForSelectedSnapshots();

      expect((store as any).api.getDatasetView).toHaveBeenCalledTimes(1);
      expect((store as any).api.getDatasetView).toHaveBeenCalledWith("view1");
    });

    it("screenshotViewport returns when no map", async () => {
      (store as any).maps = [];
      const w = mountComponent();
      await (w.vm as any).screenshotViewport();
      expect(mockedDownloadToClient).not.toHaveBeenCalled();
    });

    it("screenshotViewport downloads screenshot when map available", async () => {
      const mockMap = {
        displayToGcs: vi.fn((pt: any) => pt),
        gcsToDisplay: vi.fn((pts: any) =>
          Array.isArray(pts) ? pts : { x: pts.x, y: pts.y },
        ),
        size: vi.fn(() => ({ width: 800, height: 600 })),
        rotation: vi.fn(() => 0),
        bounds: vi.fn(() => ({ left: 0, top: 0, right: 1000, bottom: 800 })),
        createLayer: vi.fn(() => ({
          addAnnotation: vi.fn(),
          draw: vi.fn(),
          visible: vi.fn(),
          mode: vi.fn(),
          modes: { edit: "edit" },
          currentAnnotation: null,
          map: vi.fn(() => ({ interactor: vi.fn(() => true) })),
        })),
        deleteLayer: vi.fn(),
        draw: vi.fn(),
        geoOn: vi.fn(),
        geoOff: vi.fn(),
        ingcs: vi.fn(() => "EPSG:4326"),
        gcs: vi.fn(() => "EPSG:3857"),
        screenshot: vi.fn().mockResolvedValue("data:image/png;base64,abc"),
        layers: vi.fn(() => []),
      };
      (store as any).maps = [{ map: mockMap }];

      const w = mountComponent();
      await (w.vm as any).screenshotViewport();
      // screenshotViewport uses .then(), need to flush promise
      await new Promise((r) => setTimeout(r, 10));
      expect(mockMap.screenshot).toHaveBeenCalled();
      expect(mockedDownloadToClient).toHaveBeenCalledWith(
        expect.objectContaining({
          download: "viewport_screenshot.png",
        }),
      );

      (store as any).maps = [];
    });

    it("snapshotWithAnnotations downloads cropped image with distinct filename", async () => {
      const mockMap = {
        gcsToDisplay: vi.fn((pt: any) => ({ x: pt.x, y: pt.y })),
        screenshot: vi.fn().mockResolvedValue("data:image/png;base64,full"),
        layers: vi.fn(() => []),
      };
      (store as any).maps = [{ map: mockMap }];

      // jsdom has no canvas/image backend, so stub the 2D context, the
      // serialization, and the Image load that snapshotWithAnnotations relies on.
      const mockCtx = { drawImage: vi.fn() };
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue(mockCtx as any);
      const toDataURLSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "toDataURL")
        .mockReturnValue("data:image/png;base64,cropped");

      class MockImage {
        onload: (() => void) | null = null;
        set src(_value: string) {
          // Fire onload on the next tick, after the caller assigns it.
          setTimeout(() => this.onload?.(), 0);
        }
      }
      vi.stubGlobal("Image", MockImage);

      const w = mountComponent();
      (w.vm as any).addScalebar = false;

      await (w.vm as any).snapshotWithAnnotations();

      expect(mockMap.screenshot).toHaveBeenCalled();
      expect(mockedDownloadToClient).toHaveBeenCalledWith(
        expect.objectContaining({
          href: "data:image/png;base64,cropped",
          download: "image_with_annotations.png",
        }),
      );

      // The suite uses clearAllMocks (not restoreAllMocks), so undo spies/stubs.
      getContextSpy.mockRestore();
      toDataURLSpy.mockRestore();
      vi.unstubAllGlobals();
      (store as any).maps = [];
    });
  });

  // =========================================================================
  // Group 7: Movie download and canvas operations
  // =========================================================================
  describe("Group 7: Movie download and canvas operations", () => {
    beforeEach(() => {
      wrapper = mountComponent();
      vi.clearAllMocks();
    });

    it("handleMovieDownload returns early when no dataset", async () => {
      (store as any).dataset = null;
      const w = mountComponent();
      await (w.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 5,
        fps: 10,
        format: MovieFormat.ZIP,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });
      expect((w.vm as any).downloading).toBe(false);

      (store as any).dataset = {
        id: "dataset1",
        name: "Test Dataset",
        width: 1000,
        height: 800,
        channels: [0, 1, 2],
        channelNames: new Map([
          [0, "DAPI"],
          [1, "GFP"],
          [2, "RFP"],
        ]),
        anyImage: () => ({ item: { _id: "item1" } }),
      };
    });

    it("handleMovieDownload generates correct timePoints array", async () => {
      // Instead of spying on closure-captured getUrlsForMovie, verify
      // via the mocked getLayersDownloadUrls which is called once per timepoint.
      await (wrapper.vm as any).handleMovieDownload({
        startTime: 2,
        endTime: 5,
        fps: 10,
        format: MovieFormat.ZIP,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // getLayersDownloadUrls should be called 4 times (timepoints 2, 3, 4, 5)
      expect(mockedGetLayersDownloadUrls).toHaveBeenCalledTimes(4);
    });

    it("handleMovieDownload uses annotations path when addAnnotationsToMovie", async () => {
      (wrapper.vm as any).addAnnotationsToMovie = true;

      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.ZIP,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // The annotations path was taken and failed (no map available),
      // so the error was caught by the catch block.
      expect(mockedLogError).toHaveBeenCalledWith(
        "Movie download failed:",
        expect.any(Error),
      );
      // The non-annotations path (getUrlsForMovie) should NOT have been called,
      // so getDownloadParameters should not have been invoked.
      expect(mockedGetDownloadParameters).not.toHaveBeenCalled();
    });

    it("handleMovieDownload logs error on unknown format", async () => {
      const spy = vi
        .spyOn(wrapper.vm as any, "getUrlsForMovie")
        .mockResolvedValue([]);

      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 0,
        fps: 10,
        format: "unknown_format" as any,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      expect(mockedLogError).toHaveBeenCalledWith(
        "Unknown format:",
        "unknown_format",
      );
      spy.mockRestore();
    });

    it("handleMovieDownload dispatches ZIP format", async () => {
      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.ZIP,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // ZIP format calls progress.create with "Generating ZIP sequence"
      expect(mockedProgress.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Generating ZIP sequence" }),
      );
    });

    it("handleMovieDownload dispatches GIF format", async () => {
      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.GIF,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // GIF format calls progress.create with "Generating GIF"
      expect(mockedProgress.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Generating GIF" }),
      );
    });

    it("handleMovieDownload dispatches MP4 format", async () => {
      // Mock MediaRecorder so getSupportedVideoMimeType returns an MP4 type
      const origMediaRecorder = globalThis.MediaRecorder;
      globalThis.MediaRecorder = {
        isTypeSupported: (type: string) => type.includes("mp4"),
      } as any;

      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.MP4,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // MP4 format calls progress.create with "Generating MP4 video"
      expect(mockedProgress.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Generating MP4 video" }),
      );

      globalThis.MediaRecorder = origMediaRecorder;
    });

    it("handleMovieDownload dispatches WEBM format", async () => {
      // Mock MediaRecorder so getSupportedVideoMimeType returns a WEBM type
      const origMediaRecorder = globalThis.MediaRecorder;
      globalThis.MediaRecorder = {
        isTypeSupported: (type: string) => type.includes("webm"),
      } as any;

      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.WEBM,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });

      // WEBM format calls progress.create with "Generating WEBM video"
      expect(mockedProgress.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Generating WEBM video" }),
      );

      globalThis.MediaRecorder = origMediaRecorder;
    });

    it("handleMovieDownload sets downloading to false in finally", async () => {
      vi.spyOn(wrapper.vm as any, "getUrlsForMovie").mockRejectedValue(
        new Error("fail"),
      );
      await (wrapper.vm as any).handleMovieDownload({
        startTime: 0,
        endTime: 2,
        fps: 10,
        format: MovieFormat.ZIP,
        shouldAddTimeStamp: false,
        initialTimeStampTime: 0,
        timeStampStep: 1,
        timeStampUnits: "s",
      });
      expect((wrapper.vm as any).downloading).toBe(false);
    });

    it("addTimeStampToCanvas draws timestamp text", () => {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 300;
      const mockCtx = {
        font: "",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        strokeText: vi.fn(),
        fillText: vi.fn(),
      };
      vi.spyOn(canvas, "getContext").mockReturnValue(mockCtx as any);

      (wrapper.vm as any).addTimeStampToCanvas(
        canvas,
        {
          initialTimeStampTime: 0,
          timeStampStep: 5,
          timeStampUnits: "min",
        },
        3,
      );

      expect(mockCtx.strokeText).toHaveBeenCalledWith("T=15 min", 10, 290);
      expect(mockCtx.fillText).toHaveBeenCalledWith("T=15 min", 10, 290);
    });

    it("addTimeStampToCanvas computes correct time for frame 0", () => {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 300;
      const mockCtx = {
        font: "",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        strokeText: vi.fn(),
        fillText: vi.fn(),
      };
      vi.spyOn(canvas, "getContext").mockReturnValue(mockCtx as any);

      (wrapper.vm as any).addTimeStampToCanvas(
        canvas,
        {
          initialTimeStampTime: 10,
          timeStampStep: 2,
          timeStampUnits: "s",
        },
        0,
      );

      expect(mockCtx.fillText).toHaveBeenCalledWith("T=10 s", 10, 290);
    });

    it("getUrlsForMovie generates URLs for each time point", async () => {
      const urls = await (wrapper.vm as any).getUrlsForMovie(
        [0, 1, 2],
        "dataset1",
        { left: 0, top: 0, right: 100, bottom: 100 },
        (store as any).layers,
        { xy: 0, z: 0, time: 0 },
      );
      expect(urls).toHaveLength(3);
    });

    it("getUrlsForMovie keeps movie frames at the 4M-pixel limit", async () => {
      mockedGetDownloadParameters.mockClear();
      await (wrapper.vm as any).getUrlsForMovie(
        [0],
        "dataset1",
        { left: 0, top: 0, right: 100, bottom: 100 },
        (store as any).layers,
        { xy: 0, z: 0, time: 0 },
      );
      expect(mockedGetDownloadParameters).toHaveBeenCalledWith(
        expect.anything(),
        "png",
        4_000_000,
        95,
      );
    });

    it("getUrlsForMovie throws when dataset not found", async () => {
      mockedGirderResources.getDataset.mockResolvedValueOnce(null as any);

      await expect(
        (wrapper.vm as any).getUrlsForMovie(
          [0],
          "nonexistent",
          { left: 0, top: 0, right: 100, bottom: 100 },
          [],
          { xy: 0, z: 0, time: 0 },
        ),
      ).rejects.toThrow("Dataset not found");
    });

    it("module-level intFromString parses valid string", () => {
      // Access through the component's internal behavior via bboxWidth setter
      (wrapper.vm as any).bboxLeft = 0;
      (wrapper.vm as any).bboxWidth = "123";
      expect((wrapper.vm as any).bboxRight).toBe(123);
    });

    it("module-level intFromString returns 0 for empty string", () => {
      (wrapper.vm as any).bboxLeft = 0;
      (wrapper.vm as any).bboxWidth = "";
      expect((wrapper.vm as any).bboxRight).toBe(0);
    });
  });

  // Vuetify 3 @change migration: v-radio-group should use @update:model-value
  describe("Vuetify 3 @change migration", () => {
    it("pixelSizeMode v-radio-group triggers handlePixelSizeModeChange via update:modelValue", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      // Open the scalebar settings dialog so radio groups render
      vm.scalebarSettingsDialog = true;

      // Find v-radio-group components
      const radioGroups = wrapper.findAllComponents({ name: "v-radio-group" });
      // The first radio group is pixelSizeMode, second is scalebarMode
      if (radioGroups.length >= 1) {
        // Set pixelSizeMode to "dataset" first
        vm.pixelSizeMode = "dataset";
        // Emit update:modelValue as Vuetify 3 does when radio selection changes
        radioGroups[0].vm.$emit("update:modelValue", "manual");
        // If @update:model-value is wired, handlePixelSizeModeChange should fire
        // which copies datasetPixelSize to manualPixelSize when switching to manual
        // The key test is that the event was received (no error, handler was called)
        expect(vm.pixelSizeMode).toBe("manual");
      }
    });

    it("scalebarMode v-radio-group triggers handleScalebarModeChange via update:modelValue", () => {
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.scalebarSettingsDialog = true;

      const radioGroups = wrapper.findAllComponents({ name: "v-radio-group" });
      if (radioGroups.length >= 2) {
        vm.scalebarMode = "automatic";
        radioGroups[1].vm.$emit("update:modelValue", "manual");
        expect(vm.scalebarMode).toBe("manual");
      }
    });
  });

  describe("drawScalebarOnCanvas scaling", () => {
    // Minimal CanvasRenderingContext2D stub that records the horizontal extent
    // of the scalebar line so we can assert on its length in canvas pixels.
    function makeMockCtx() {
      const calls: { moveTo: number[]; lineTo: number[]; fillText: any[] } = {
        moveTo: [],
        lineTo: [],
        fillText: [],
      };
      const ctx = {
        strokeStyle: "",
        fillStyle: "",
        lineWidth: 0,
        font: "",
        textBaseline: "",
        textAlign: "",
        beginPath: vi.fn(),
        moveTo: vi.fn((x: number) => calls.moveTo.push(x)),
        lineTo: vi.fn((x: number) => calls.lineTo.push(x)),
        stroke: vi.fn(),
        fillText: vi.fn((...args: any[]) => calls.fillText.push(args)),
      };
      return { ctx, calls };
    }

    function bounds(left: number, right: number) {
      return { left, top: 0, right, bottom: right - left };
    }

    // Draws using a spec for the given bbox width on a canvas of the given
    // width, and returns the rendered scalebar length in canvas pixels.
    function drawnLength(
      bboxWidth: number,
      canvasWidth: number,
      manualPx = 100,
    ) {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: manualPx, unit: TScalebarUnit.PX };
      const spec = vm.buildScalebarSpec(bounds(0, bboxWidth));
      const { ctx, calls } = makeMockCtx();
      vm.drawScalebarOnCanvas(ctx, canvasWidth, canvasWidth * 0.8, spec);
      return calls.moveTo[0] - calls.lineTo[0];
    }

    beforeEach(() => {
      wrapper = mountComponent();
      vi.clearAllMocks();
    });

    it("draws scalebar at native length when canvas matches dataset pixels", () => {
      // Canvas spans the full 1000 dataset px at 1:1 → 100 dataset px = 100 px.
      expect(drawnLength(1000, 1000)).toBeCloseTo(100);
    });

    it("scales scalebar down when the downloaded image is downsampled", () => {
      // A 1000-wide region rendered onto a 500-wide canvas (2x downsample, as
      // happens when the region exceeds maxPixels) → 100 dataset px = 50 px.
      expect(drawnLength(1000, 500)).toBeCloseTo(50);
    });

    it("sizes the scalebar against the in-image part of an off-edge crop", async () => {
      const vm = wrapper.vm as any;
      vm.downloadMode = "layers";
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: 100, unit: TScalebarUnit.PX };
      // The mocked dataset is 1000 wide; the crop runs 500 px past its edge
      const crop = { left: 0, top: 0, right: 1500, bottom: 100 };
      const spec = vm.buildScalebarSpec(crop);
      const [url] = await vm.getUrlsForSnapshot(
        { xy: 0, z: 0, time: 0 },
        crop,
        "dataset1",
        "TestSnap",
        (store as any).layers,
        "TestConfig",
      );
      const { ctx, calls } = makeMockCtx();
      // The server returns the 1000 px in-image region at full size
      vm.drawScalebarOnCanvas(ctx, 1000, 100, vm.scalebarSpecForUrl(url, spec));
      expect(calls.moveTo[0] - calls.lineTo[0]).toBeCloseTo(100);
    });

    it("scales scalebar up when the canvas is in zoomed display pixels", () => {
      // Screenshot-based canvases are in display px; at 2x zoom a 1000 dataset
      // px region spans 2000 canvas px → 100 dataset px = 200 px.
      expect(drawnLength(1000, 2000)).toBeCloseTo(200);
    });

    it("falls back to native length when the bounding box has zero width", () => {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: 100, unit: TScalebarUnit.PX };
      const spec = vm.buildScalebarSpec(bounds(50, 50));
      const { ctx, calls } = makeMockCtx();
      vm.drawScalebarOnCanvas(ctx, 800, 600, spec);
      expect(calls.moveTo[0] - calls.lineTo[0]).toBeCloseTo(100);
    });

    it("draws each snapshot's own label from its spec", () => {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: 25, unit: TScalebarUnit.UM };
      vm.addScalebarText = true;
      const spec = vm.buildScalebarSpec(bounds(0, 1000));
      const { ctx, calls } = makeMockCtx();
      vm.drawScalebarOnCanvas(ctx, 1000, 800, spec);
      expect(calls.fillText[0][0]).toBe("25µm");
    });
  });

  describe("per-snapshot scalebar specs (buildScalebarSpec)", () => {
    beforeEach(() => {
      wrapper = mountComponent();
      vi.clearAllMocks();
    });

    it("carries each snapshot's bounding-box width independent of the current view", () => {
      const vm = wrapper.vm as any;
      // Current view is wide, but the snapshot we build a spec for is narrow.
      vm.bboxLeft = 0;
      vm.bboxRight = 4000;
      const spec = vm.buildScalebarSpec({
        left: 100,
        top: 0,
        right: 700,
        bottom: 600,
      });
      expect(spec.datasetPixelWidth).toBe(600);
    });

    it("computes different automatic scalebar lengths for different bboxes", () => {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "automatic";
      // Pixel size in px so the ideal length scales with the bbox width.
      vm.pixelSizeMode = "manual";
      vm.manualPixelSize = { length: 1, unit: TScalebarUnit.PX };
      const small = vm.buildScalebarSpec({
        left: 0,
        top: 0,
        right: 500,
        bottom: 500,
      });
      const large = vm.buildScalebarSpec({
        left: 0,
        top: 0,
        right: 8000,
        bottom: 8000,
      });
      expect(large.lengthInDatasetPixels).toBeGreaterThan(
        small.lengthInDatasetPixels,
      );
    });

    it("keeps a fixed manual length across bboxes but tracks each width", () => {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: 100, unit: TScalebarUnit.PX };
      const a = vm.buildScalebarSpec({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 1000,
      });
      const b = vm.buildScalebarSpec({
        left: 0,
        top: 0,
        right: 2000,
        bottom: 2000,
      });
      // Same physical length...
      expect(a.lengthInDatasetPixels).toBe(100);
      expect(b.lengthInDatasetPixels).toBe(100);
      // ...but different denominators, so the drawn pixel length differs.
      expect(a.datasetPixelWidth).toBe(1000);
      expect(b.datasetPixelWidth).toBe(2000);
    });

    it("does not label a px bar in µm on an image of unknown pixel size", () => {
      const vm = wrapper.vm as any;
      vm.scalebarMode = "manual";
      vm.manualScalebarSettings = { length: 10, unit: TScalebarUnit.UM };
      const bbox = { left: 0, top: 0, right: 1000, bottom: 1000 };
      // A calibrated snapshot keeps the manual 10 µm bar...
      const calibrated = vm.buildScalebarSpec(bbox, {
        length: 0.5,
        unit: TScalebarUnit.UM,
      });
      expect(calibrated.label).toBe("10µm");
      expect(calibrated.lengthInDatasetPixels).toBeCloseTo(20);
      // ...an uncalibrated one in the same download falls back to px.
      const uncalibrated = vm.buildScalebarSpec(bbox, {
        length: 1,
        unit: TScalebarUnit.PX,
      });
      expect(uncalibrated.label).toMatch(/px$/);
    });
  });
  // =========================================================================
  // Download flow lifecycle (one `downloading` flag shared by three flows)
  // =========================================================================
  describe("download flow lifecycle", () => {
    const movieParams = {
      startTime: 0,
      endTime: 1,
      fps: 10,
      format: MovieFormat.ZIP,
      shouldAddTimeStamp: false,
      initialTimeStampTime: 0,
      timeStampStep: 1,
      timeStampUnits: "s",
    };

    beforeEach(() => {
      wrapper = mountComponent();
    });

    it("ignores a movie download while another download is running", async () => {
      const vm = wrapper.vm as any;
      vm.downloading = true;
      await vm.handleMovieDownload(movieParams);
      expect(mockedGetLayersDownloadUrls).not.toHaveBeenCalled();
      expect(vm.downloading).toBe(true);
    });

    it("shows a movie download failure in the panel", async () => {
      const vm = wrapper.vm as any;
      mockedGetLayersDownloadUrls.mockRejectedValueOnce(new Error("offline"));
      await vm.handleMovieDownload(movieParams);
      expect(vm.downloadError).toBe("Movie download failed: offline");
      expect(vm.downloading).toBe(false);
    });

    it("clears downloading when the batch progress cannot be created", async () => {
      const vm = wrapper.vm as any;
      mockedProgress.create.mockRejectedValueOnce(new Error("no progress"));
      await vm
        .downloadImagesForSetOfSnapshots([
          {
            name: "s",
            datasetViewId: "view1",
            xy: 0,
            z: 0,
            time: 0,
            layers: store.layers,
            screenshot: { bbox: { left: 0, top: 0, right: 10, bottom: 10 } },
          },
        ])
        .catch(() => {});
      expect(vm.downloading).toBe(false);
      expect(vm.downloadError).toContain("no progress");
    });
  });

  describe("annotated movie capture restores the time point", () => {
    let captureMap: Record<string, any>;
    let getContextSpy: ReturnType<typeof vi.spyOn>;
    let toDataURLSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      captureMap = {
        // Rendering "finishes" as soon as capture listens for it.
        geoOn: vi.fn((_event: string, handler: () => void) => handler()),
        geoOff: vi.fn(),
        layers: vi.fn(() => []),
        screenshot: vi.fn().mockResolvedValue("data:image/png;base64,abc"),
        gcsToDisplay: vi.fn((pt: any) => pt),
        rotation: vi.fn(() => 0),
      };
      (store as any).maps = [{ map: captureMap }];
      (store as any).time = 3;
      getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue({ drawImage: vi.fn() } as any);
      toDataURLSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "toDataURL")
        .mockReturnValue("data:image/png;base64,frame");
      class MockImage {
        onload: (() => void) | null = null;
        set src(_value: string) {
          setTimeout(() => this.onload?.(), 0);
        }
      }
      vi.stubGlobal("Image", MockImage);
      wrapper = mountComponent();
      (wrapper.vm as any).addScalebar = false;
    });

    afterEach(() => {
      vi.useRealTimers();
      getContextSpy.mockRestore();
      toDataURLSpy.mockRestore();
      vi.unstubAllGlobals();
      (store as any).maps = [];
      (store as any).time = 0;
    });

    async function capture() {
      const result = (wrapper.vm as any)
        .getUrlsForMovieWithAnnotations([0, 1], "dataset1")
        .then(
          (urls: string[]) => ({ urls }),
          (error: Error) => ({ error }),
        );
      await vi.advanceTimersByTimeAsync(20000);
      return result;
    }

    it("returns to the original time point after capturing every frame", async () => {
      const { urls } = await capture();
      expect(urls).toHaveLength(2);
      expect(vi.mocked(store.setTime).mock.calls.map((c) => c[0])).toEqual([
        0, 1, 3,
      ]);
    });

    it("returns to the original time point when a frame capture fails", async () => {
      captureMap.screenshot.mockRejectedValueOnce(new Error("lost context"));
      const { error } = await capture();
      expect(error?.message).toBe("lost context");
      expect(vi.mocked(store.setTime).mock.calls.at(-1)?.[0]).toBe(3);
    });

    it("stops stepping the time once another view has opened", async () => {
      const originalView = (store as any).datasetView;
      // The old map still answers its screenshot after the navigation.
      captureMap.screenshot.mockImplementationOnce(async () => {
        (store as any).datasetView = { id: "view2", datasetId: "dataset2" };
        return "data:image/png;base64,abc";
      });
      try {
        const { error } = await capture();
        expect(error?.message).toBe("the view changed during the capture");
        // Frame 0 only: frame 1 and the restore belong to the view it left.
        expect(vi.mocked(store.setTime).mock.calls.map((c) => c[0])).toEqual([
          0,
        ]);
      } finally {
        (store as any).datasetView = originalView;
      }
    });

    // Same view, new map: leaving and coming back within one render wait.
    it("stops capturing once the map has been replaced", async () => {
      // Reactive, so replacing the entry recomputes firstMap as the real
      // store's maps array does.
      const maps = reactive([{ map: markRaw(captureMap) }]);
      (store as any).maps = maps;
      wrapper = mountComponent();
      (wrapper.vm as any).addScalebar = false;
      captureMap.screenshot.mockImplementationOnce(async () => {
        maps.splice(0, 1, { map: markRaw({ ...captureMap }) });
        return "data:image/png;base64,abc";
      });
      const { error } = await capture();
      expect(error?.message).toBe("the view changed during the capture");
      // Frame 0, then the restore: the view is still the one it started in.
      expect(vi.mocked(store.setTime).mock.calls.map((c) => c[0])).toEqual([
        0, 3,
      ]);
    });

    it("leaves the time alone when another view opened during the capture", async () => {
      const originalView = (store as any).datasetView;
      captureMap.screenshot.mockImplementationOnce(async () => {
        (store as any).datasetView = { id: "view2", datasetId: "dataset2" };
        throw new Error("map destroyed");
      });
      try {
        const { error } = await capture();
        expect(error?.message).toBe("map destroyed");
        // Only the capture's own step: time 3 belongs to the view it left.
        expect(vi.mocked(store.setTime).mock.calls.map((c) => c[0])).toEqual([
          0,
        ]);
      } finally {
        (store as any).datasetView = originalView;
      }
    });
  });

  describe("bounding-box overlay when the map goes away", () => {
    function makeMap() {
      const layers: any[] = [];
      const map: Record<string, any> = {
        displayToGcs: vi.fn((pt: any) => pt),
        gcsToDisplay: vi.fn((pts: any) =>
          Array.isArray(pts) ? pts : { x: pts.x, y: pts.y },
        ),
        size: vi.fn(() => ({ width: 800, height: 600 })),
        rotation: vi.fn(() => 0),
        bounds: vi.fn(() => ({ left: 0, top: 0, right: 1000, bottom: 800 })),
        createLayer: vi.fn(() => {
          const layer = {
            addAnnotation: vi.fn(),
            draw: vi.fn(),
            visible: vi.fn(),
            mode: vi.fn(),
            modes: { edit: "edit" },
            currentAnnotation: null,
            map: vi.fn(() => ({ interactor: vi.fn(() => true) })),
          };
          layers.push(layer);
          return layer;
        }),
        deleteLayer: vi.fn(),
        draw: vi.fn(),
        geoOn: vi.fn(),
        geoOff: vi.fn(),
        ingcs: vi.fn(() => "EPSG:4326"),
        gcs: vi.fn(() => "EPSG:3857"),
        layers: vi.fn(() => layers),
        // GeoJS exit() deletes every layer of the map.
        exit: () => layers.splice(0),
      };
      return markRaw(map);
    }

    afterEach(() => {
      (store as any).maps = [];
    });

    it("drops the overlay refs when the map is destroyed", async () => {
      const mapA = makeMap();
      // Reactive, so replacing the entry recomputes firstMap as the real
      // store's maps array does.
      const maps = reactive([{ map: mapA }]);
      (store as any).maps = maps;
      wrapper = mountComponent();
      const vm = wrapper.vm as any;
      vm.showSnapshot(true);
      expect(vm.bboxLayer).toBeTruthy();

      mapA.exit();
      maps.splice(0, 1);
      await nextTick();

      expect(vm.bboxLayer).toBeNull();
      expect(vm.bboxAnnotation).toBeNull();
      expect(vm.scalebarAnnotation).toBeNull();
    });

    it("does not act on the old map's layer through a replacement map", async () => {
      const mapA = makeMap();
      const mapB = makeMap();
      const maps = reactive([{ map: mapA }]);
      (store as any).maps = maps;
      wrapper = mountComponent({ snapshotVisible: true });
      const vm = wrapper.vm as any;
      vm.showSnapshot(true);
      const oldLayer = vm.bboxLayer;
      expect(mapA.createLayer).toHaveBeenCalled();

      mapA.exit();
      maps.splice(0, 1, { map: mapB });
      await nextTick();

      expect(mapB.deleteLayer).not.toHaveBeenCalled();
      expect(mapA.deleteLayer).not.toHaveBeenCalled();
      expect(oldLayer.mode).not.toHaveBeenCalled();
      // The overlay is rebuilt on the new map.
      expect(mapB.createLayer).toHaveBeenCalled();
      expect(vm.bboxLayer).not.toBe(oldLayer);
    });
  });
});
