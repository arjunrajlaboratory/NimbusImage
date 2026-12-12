import { describe, it, expect, vi, beforeEach } from "vitest";
import { shallowMount } from "@vue/test-utils";

const route = vi.hoisted(() => ({ value: null as any }));
vi.mock("vue-router", async () => {
  const { reactive } = await import("vue");
  route.value = reactive({ name: "root" });
  return { useRoute: () => route.value };
});

// context.ts (useInViewer) reads "@/store", which resolves to the same module.
vi.mock("@/store", async () => await import("@/store/index"));

vi.mock("@/store/index", () => ({
  default: {
    dataset: { id: "ds1" },
    valueOnHover: true,
    setValueOnHover: vi.fn(),
    overview: true,
    setOverview: vi.fn(),
    showScalebar: true,
    setShowScalebar: vi.fn(),
    scalebarColor: "#ffffff",
    setScalebarColor: vi.fn(),
    scaleAnnotationsWithZoom: false,
    setScaleAnnotationsWithZoom: vi.fn(),
    annotationOpacity: 0.5,
    setAnnotationOpacity: vi.fn(),
    annotationsRadius: 4,
    setAnnotationsRadius: vi.fn(),
    compositionMode: "lighten",
    setCompositionMode: vi.fn(),
    backgroundColor: "black",
    setBackgroundColor: vi.fn(),
    displayTileEncoding: "auto",
    effectiveDisplayTileEncoding: "PNG",
    setDisplayTileEncoding: vi.fn(),
    showXYLabels: true,
    setShowXYLabels: vi.fn(),
    showZLabels: true,
    setShowZLabels: vi.fn(),
    showTimeLabels: true,
    setShowTimeLabels: vi.fn(),
    showPixelScalebar: true,
    setShowPixelScalebar: vi.fn(),
  },
}));

vi.mock("lodash", () => ({
  debounce: (fn: any) => fn,
}));

vi.mock("@/utils/compositionModes", () => ({
  compositionItems: [
    { text: "Lighten", value: "lighten", help: "Lighten mode" },
  ],
  advancedCompositionItems: [
    { text: "Difference", value: "difference", help: "Difference mode" },
  ],
}));

import ViewerSettings from "./ViewerSettings.vue";
import { enabledCommands } from "@/commands/registry";
import store from "@/store/index";

function mountComponent() {
  return shallowMount(ViewerSettings, {
    global: {
      stubs: {
        PixelScaleBarSetting: true,
        UserColorSettings: true,
        ColorPickerMenu: true,
      },
    },
  });
}

describe("ViewerSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (store.setValueOnHover as any) = vi.fn();
    (store.setOverview as any) = vi.fn();
    (store.setShowScalebar as any) = vi.fn();
    (store.setScalebarColor as any) = vi.fn();
    (store.setScaleAnnotationsWithZoom as any) = vi.fn();
    (store.setAnnotationOpacity as any) = vi.fn();
    (store.setAnnotationsRadius as any) = vi.fn();
    (store.setCompositionMode as any) = vi.fn();
    (store.setBackgroundColor as any) = vi.fn();
    (store.setDisplayTileEncoding as any) = vi.fn();
    (store.setShowXYLabels as any) = vi.fn();
    (store.setShowZLabels as any) = vi.fn();
    (store.setShowTimeLabels as any) = vi.fn();
    (store as any).valueOnHover = true;
    (store as any).overview = true;
    (store as any).showScalebar = true;
    (store as any).scalebarColor = "#ffffff";
    (store as any).scaleAnnotationsWithZoom = false;
    (store as any).annotationOpacity = 0.5;
    (store as any).annotationsRadius = 4;
    (store as any).compositionMode = "lighten";
    (store as any).dataset = { id: "ds1" };
    (store as any).backgroundColor = "black";
    (store as any).displayTileEncoding = "auto";
    (store as any).effectiveDisplayTileEncoding = "PNG";
    (store as any).showXYLabels = true;
    (store as any).showZLabels = true;
    (store as any).showTimeLabels = true;
  });

  it("valueOnHover getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.valueOnHover).toBe(true);
  });

  it("valueOnHover setter calls setValueOnHover", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.valueOnHover = false;
    expect(store.setValueOnHover).toHaveBeenCalledWith(false);
  });

  it("overview getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.overview).toBe(true);
  });

  it("overview setter calls setOverview", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.overview = false;
    expect(store.setOverview).toHaveBeenCalledWith(false);
  });

  it("showScalebar getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.showScalebar).toBe(true);
  });

  it("showScalebar setter calls setShowScalebar", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.showScalebar = false;
    expect(store.setShowScalebar).toHaveBeenCalledWith(false);
  });

  it("scalebarColor getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.scalebarColor).toBe("#ffffff");
  });

  it("scalebarColor setter calls setScalebarColor", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.scalebarColor = "#000000";
    expect(store.setScalebarColor).toHaveBeenCalledWith("#000000");
  });

  it("scaleAnnotationsWithZoom getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.scaleAnnotationsWithZoom).toBe(false);
  });

  it("scaleAnnotationsWithZoom setter calls setScaleAnnotationsWithZoom", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.scaleAnnotationsWithZoom = true;
    expect(store.setScaleAnnotationsWithZoom).toHaveBeenCalledWith(true);
  });

  it("annotationOpacity setter calls setAnnotationOpacity", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.annotationOpacity = 0.8;
    expect(store.setAnnotationOpacity).toHaveBeenCalledWith(0.8);
  });

  it("annotationsRadius getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.annotationsRadius).toBe(4);
  });

  it("annotationsRadius setter calls setAnnotationsRadius", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.annotationsRadius = 10;
    expect(store.setAnnotationsRadius).toHaveBeenCalledWith(10);
  });

  it("compositionMode getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.compositionMode).toBe("lighten");
  });

  it("compositionMode setter calls setCompositionMode", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.compositionMode = "screen";
    expect(store.setCompositionMode).toHaveBeenCalledWith("screen");
  });

  it("backgroundColor getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.backgroundColor).toBe("black");
  });

  it("backgroundColor setter calls setBackgroundColor", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.backgroundColor = "white";
    expect(store.setBackgroundColor).toHaveBeenCalledWith("white");
  });

  it("displayTileEncoding getter/setter delegates to store", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.displayTileEncoding).toBe("auto");
    vm.displayTileEncoding = "png";
    expect(store.setDisplayTileEncoding).toHaveBeenCalledWith("png");
  });

  it("activeTileEncodingHint reflects dataset size and active format", () => {
    (store as any).dataset = {
      id: "ds1",
      width: 39776,
      height: 34119,
      anyImage: () => ({}),
    };
    (store as any).effectiveDisplayTileEncoding = "JPEG";
    const wrapperLarge = mountComponent();
    expect((wrapperLarge.vm as any).activeTileEncodingHint).toContain(
      "Active: JPEG",
    );
    expect((wrapperLarge.vm as any).activeTileEncodingHint).toContain(
      `${(39776).toLocaleString()} × ${(34119).toLocaleString()} px`,
    );

    (store as any).dataset = {
      id: "ds2",
      width: 2048,
      height: 2048,
      anyImage: () => ({}),
    };
    (store as any).effectiveDisplayTileEncoding = "PNG";
    const wrapperSmall = mountComponent();
    expect((wrapperSmall.vm as any).activeTileEncodingHint).toContain(
      "Active: lossless PNG",
    );
  });

  it("showXYLabels getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.showXYLabels).toBe(true);
  });

  it("showXYLabels setter calls setShowXYLabels", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.showXYLabels = false;
    expect(store.setShowXYLabels).toHaveBeenCalledWith(false);
  });

  it("showZLabels getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.showZLabels).toBe(true);
  });

  it("showZLabels setter calls setShowZLabels", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.showZLabels = false;
    expect(store.setShowZLabels).toHaveBeenCalledWith(false);
  });

  it("showTimeLabels getter returns store value", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.showTimeLabels).toBe(true);
  });

  it("showTimeLabels setter calls setShowTimeLabels", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.showTimeLabels = false;
    expect(store.setShowTimeLabels).toHaveBeenCalledWith(false);
  });

  it("offers its palette commands only on the viewer route", async () => {
    // The Settings palette stays mounted on every route (FloatingPalette uses
    // v-show), so registering here must not make these global.
    const wrapper = mountComponent();
    const settingsIds = () =>
      enabledCommands.value
        .map((command) => command.id)
        .filter((id) => id.startsWith("settings."));
    route.value.name = "root";
    expect(settingsIds()).toEqual([]);
    route.value.name = "datasetview";
    expect(settingsIds()).toContain("settings.scalebar");
    expect(settingsIds()).toContain("settings.backgroundColor");
    wrapper.unmount();
    route.value.name = "root";
  });

  it("names only the background color it will apply", async () => {
    const { rankCommands } = await import("@/commands/scorer");
    const wrapper = mountComponent();
    route.value.name = "datasetview";
    // The mocked background is black, so the command turns it white.
    const ids = (query: string) =>
      rankCommands(enabledCommands.value, query).map((command) => command.id);
    expect(ids("light background")).toContain("settings.backgroundColor");
    expect(ids("dark background")).not.toContain("settings.backgroundColor");
    wrapper.unmount();
    route.value.name = "root";
  });
});
