import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";

vi.mock("@/store/index", () => ({
  default: {
    configuration: {
      scales: {
        pixelSize: { value: 1, unit: "nm" },
        zStep: { value: 1, unit: "nm" },
        tStep: { value: 1, unit: "s" },
      },
    },
    configurationScales: {
      pixelSize: { value: 1, unit: "nm" },
      zStep: { value: 1, unit: "nm" },
      tStep: { value: 1, unit: "s" },
    },
    viewScales: {},
    dataset: null,
    scalebarColor: "#ffffff",
    setScalebarColor: vi.fn(),
    saveScaleInConfiguration: vi.fn(),
    saveScalesInView: vi.fn(),
    resetScalesInView: vi.fn(),
    showPixelScalebar: true,
    setShowPixelScalebar: vi.fn(),
  },
}));

vi.mock("@/store/GirderAPI", () => ({
  getDatasetScales: vi.fn().mockReturnValue({
    pixelSize: { value: 0.5, unit: "mm" },
    zStep: { value: 2, unit: "um" },
    tStep: { value: 10, unit: "s" },
  }),
}));

vi.mock("@/utils/conversion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/conversion")>()),
  convertLength: vi.fn().mockReturnValue(1000),
  convertTime: vi.fn().mockReturnValue(60),
}));

import { normalizeScales } from "@/utils/scales";
import ScaleSettings from "./ScaleSettings.vue";
import store from "@/store/index";
import { getDatasetScales } from "@/store/GirderAPI";
import { convertLength } from "@/utils/conversion";

function mountComponent(props = {}) {
  return mount(ScaleSettings, {
    props: {
      ...props,
    },
    global: {
      stubs: {
        PixelScaleBarSetting: true,
        ColorPickerMenu: true,
      },
    },
  });
}

describe("ScaleSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (store.setScalebarColor as any) = vi.fn();
    (store.saveScaleInConfiguration as any) = vi.fn();
    (store.saveScalesInView as any) = vi.fn();
    (store.resetScalesInView as any) = vi.fn();
    (store as any).dataset = null;
    (store as any).viewScales = {};
    (store as any).configurationScales = {
      pixelSize: { value: 1, unit: "nm" },
      zStep: { value: 1, unit: "nm" },
      tStep: { value: 1, unit: "s" },
    };
    // Mirrors the real getter: view over configuration, normalized.
    Object.defineProperty(store, "scales", {
      configurable: true,
      get: () =>
        normalizeScales({
          ...(store as any).configurationScales,
          ...(store as any).viewScales,
        }),
    });
    // Tests that compare sizes swap in the real conversion; put the
    // constant back (clearAllMocks keeps implementations).
    (convertLength as any).mockReturnValue(1000);
    (store as any).scalebarColor = "#ffffff";
    (store as any).pixelSizeResolution = undefined;
    (store as any).canEditDatasetView = true;
    (store as any).canEditConfiguration = true;
    (store as any).savePixelSizePolicy = vi.fn();
    (store as any).saveCollectionPixelSize = vi.fn();
    (store as any).configuration = { scales: {} };
    (getDatasetScales as any).mockReturnValue({
      pixelSize: { value: 0.5, unit: "mm" },
      zStep: { value: 2, unit: "um" },
      tStep: { value: 10, unit: "s" },
    });
  });

  it("scaleItems returns 3 items (pixelSize, zStep, tStep)", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    const items = vm.scaleItems;
    expect(items).toHaveLength(3);
    expect(items[0].key).toBe("pixelSize");
    expect(items[0].text).toBe("Pixel size");
    expect(items[1].key).toBe("zStep");
    expect(items[1].text).toBe("Z step");
    expect(items[2].key).toBe("tStep");
    expect(items[2].text).toBe("Time step");
  });

  it("scales merges configurationScales and viewScales when not configurationOnly", () => {
    (store as any).viewScales = {
      pixelSize: { value: 99, unit: "um" },
    };
    const wrapper = mountComponent({ configurationOnly: false });
    const vm = wrapper.vm as any;
    const scales = vm.scales;
    // viewScales should override configurationScales for pixelSize, in
    // the app's own spelling of the unit ("um" reads as µm).
    expect(scales.pixelSize.value).toBe(99);
    expect(scales.pixelSize.unit).toBe("µm");
    // zStep should come from configurationScales
    expect(scales.zStep.value).toBe(1);
  });

  it("scales returns only configurationScales when configurationOnly is true", () => {
    (store as any).viewScales = {
      pixelSize: { value: 99, unit: "um" },
    };
    const wrapper = mountComponent({ configurationOnly: true });
    const vm = wrapper.vm as any;
    const scales = vm.scales;
    // Should use configurationScales, not merged with viewScales
    expect(scales.pixelSize.value).toBe(1);
    expect(scales.pixelSize.unit).toBe("nm");
  });

  it("scalebarColor get/set proxies store", () => {
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    expect(vm.scalebarColor).toBe("#ffffff");
    vm.scalebarColor = "#000000";
    expect(store.setScalebarColor).toHaveBeenCalledWith("#000000");
  });

  it("resetFromDataset calls getDatasetScales and defaultSaveScale", () => {
    const mockDataset = { anyImage: () => null };
    (store as any).dataset = mockDataset;
    const wrapper = mountComponent({ configurationOnly: false });
    const vm = wrapper.vm as any;
    vm.resetFromDataset("pixelSize");
    expect(getDatasetScales).toHaveBeenCalledWith(mockDataset);
    expect(store.saveScalesInView).toHaveBeenCalledWith({
      itemId: "pixelSize",
      scale: { value: 0.5, unit: "mm" },
    });
  });

  it("resetFromDataset is no-op when no dataset", () => {
    (store as any).dataset = null;
    const wrapper = mountComponent();
    const vm = wrapper.vm as any;
    vm.resetFromDataset("pixelSize");
    expect(getDatasetScales).not.toHaveBeenCalled();
  });

  it("hints that the pixel size is unknown only when it is", () => {
    (store as any).configurationScales = {
      pixelSize: { value: 0, unit: "mm" },
      zStep: { value: 1, unit: "nm" },
      tStep: { value: 1, unit: "s" },
    };
    const unknown = mountComponent();
    expect((unknown.vm as any).pixelSizeKnown).toBe(false);
    expect(unknown.find(".unknown-pixel-size-hint").exists()).toBe(true);
    expect(unknown.find(".unknown-pixel-size-hint").text()).toContain(
      "Reset from dataset",
    );
    // The collection-only editor has no Reset from dataset button.
    expect(
      mountComponent({ configurationOnly: true })
        .find(".unknown-pixel-size-hint")
        .text(),
    ).not.toContain("Reset from dataset");

    (store as any).configurationScales = {
      pixelSize: { value: 0.65, unit: "µm" },
      zStep: { value: 1, unit: "nm" },
      tStep: { value: 1, unit: "s" },
    };
    const known = mountComponent();
    expect((known.vm as any).pixelSizeKnown).toBe(true);
    expect(known.find(".unknown-pixel-size-hint").exists()).toBe(false);
  });

  it("keeps a unit picked for an unknown pixel size in the collection editor", async () => {
    // The real getter, not the mock: normalization used to replace
    // {0, "µm"} with {0, "mm"}, snapping the unit selector back.
    const { normalizeScales } = await import("@/utils/scales");
    (store as any).configurationScales = normalizeScales({
      pixelSize: { value: 0, unit: "µm" },
      zStep: { value: 1, unit: "nm" },
      tStep: { value: 1, unit: "s" },
    });
    const vm = mountComponent({ configurationOnly: true }).vm as any;
    expect(vm.scales.pixelSize).toEqual({ value: 0, unit: "µm" });
    expect(vm.pixelSizeKnown).toBe(false);
  });

  it("edits a legacy 1 m view override as unknown instead of converting it", () => {
    (store as any).viewScales = { pixelSize: { value: 1, unit: "m" } };
    const vm = mountComponent().vm as any;
    expect(vm.scales.pixelSize).toEqual({ value: 0, unit: "mm" });
    expect(vm.pixelSizeKnown).toBe(false);

    // Picking µm used to convert (and persist) the placeholder's 1 m as a
    // real 1,000,000 µm; now it converts the unknown marker's 0.
    // (convertLength is mocked, so assert its input, not its output.)
    vm.setUnitValueForItem(vm.scaleItems[0], "µm");
    expect(convertLength).toHaveBeenCalledWith(0, "mm", "µm");
  });

  describe("pixel size conflicts", () => {
    // Cat's case: a 0.65 µm file in a collection seeded at 0.325 µm.
    const legacyConflict = {
      pixelSize: { value: 0.00065, unit: "mm" },
      source: "calibration",
      calibration: { value: 0.00065, unit: "mm" },
      collection: { value: 0.325, unit: "µm" },
      conflict: "collectionIgnored",
    };

    function optionIds(vm: any) {
      return vm.conflictOptions.map((option: any) => option.id);
    }

    // The file mocks convertLength to a constant, which makes every size
    // "the same" to isSamePixelSize; tests that compare sizes need the real
    // one.
    async function useRealConversion() {
      const actual =
        await vi.importActual<typeof import("@/utils/conversion")>(
          "@/utils/conversion",
        );
      (convertLength as any).mockImplementation(actual.convertLength);
    }

    it("explains a collection pixel size that disagrees with the file and offers every choice", () => {
      (store as any).pixelSizeResolution = legacyConflict;
      const wrapper = mountComponent();
      const vm = wrapper.vm as any;
      expect(wrapper.find(".pixel-size-conflict-alert").exists()).toBe(true);
      // (convertLength is mocked here; scales.test.ts checks the sizes.)
      expect(vm.pixelSizeConflictMessage).toContain("file is calibrated at");
      expect(optionIds(vm)).toEqual([
        "use-calibration",
        "collection-for-all",
        "collection-for-me",
      ]);
    });

    it("applies each choice through the store", () => {
      (store as any).pixelSizeResolution = legacyConflict;
      const vm = mountComponent().vm as any;
      const byId = (id: string) =>
        vm.conflictOptions.find((option: any) => option.id === id);

      byId("use-calibration").apply();
      expect(store.savePixelSizePolicy).toHaveBeenLastCalledWith("calibration");
      byId("collection-for-all").apply();
      expect(store.savePixelSizePolicy).toHaveBeenLastCalledWith("collection");
      byId("collection-for-me").apply();
      expect(store.saveScalesInView).toHaveBeenCalledWith({
        itemId: "pixelSize",
        scale: { value: 0.325, unit: "µm" },
      });
    });

    it("offers to drop a personal override that disagrees with the file", () => {
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        source: "view",
        pixelSize: { value: 0.325, unit: "µm" },
        conflict: "viewOverridesCalibration",
      };
      const vm = mountComponent().vm as any;
      expect(optionIds(vm)).toEqual(["remove-override"]);
      vm.conflictOptions[0].apply();
      expect(store.resetScalesInView).toHaveBeenCalledWith("pixelSize");
    });

    it("tells a viewer who cannot edit the view that their pixel size is not saved", () => {
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        source: "view",
        pixelSize: { value: 0.325, unit: "µm" },
        conflict: "viewOverridesCalibration",
      };
      expect((mountComponent().vm as any).pixelSizeSourceText).toContain(
        "Anyone who opens it",
      );
      (store as any).canEditDatasetView = false;
      const text = (mountComponent().vm as any).pixelSizeSourceText;
      expect(text).toContain("not saved");
      expect(text).not.toContain("Anyone who opens it");
    });

    it("shows no notice without a conflict, but says where the pixel size comes from", () => {
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        conflict: null,
      };
      const wrapper = mountComponent();
      expect(wrapper.find(".pixel-size-conflict-alert").exists()).toBe(false);
      expect((wrapper.vm as any).pixelSizeSourceText).toContain(
        "file calibration",
      );
    });

    it("shows no notice in the collection-only editor, which has no dataset", () => {
      (store as any).pixelSizeResolution = legacyConflict;
      const wrapper = mountComponent({ configurationOnly: true });
      expect(wrapper.find(".pixel-size-conflict-alert").exists()).toBe(false);
    });

    it("tells the collection editor which images its pixel size reaches", () => {
      (store as any).canEditConfiguration = true;
      (store as any).configuration = { scales: {}, pixelSizePolicy: undefined };
      const wrapper = mountComponent({ configurationOnly: true });
      expect((wrapper.vm as any).pixelSizeSourceText).toContain(
        "Calibrated images use their own pixel size",
      );
      (store as any).configuration = {
        scales: {},
        pixelSizePolicy: "collection",
      };
      expect(
        (mountComponent({ configurationOnly: true }).vm as any)
          .pixelSizeSourceText,
      ).toContain("every image");
    });

    it("uses the file's size under a collection override by setting it for this user", () => {
      // Dropping the personal setting would give the collection's value.
      (store as any).configuration = {
        scales: {},
        pixelSizePolicy: "collection",
      };
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        source: "view",
        pixelSize: { value: 0.5, unit: "µm" },
        conflict: "viewOverridesCalibration",
      };
      const vm = mountComponent().vm as any;
      vm.conflictOptions[0].apply();
      expect(store.saveScalesInView).toHaveBeenCalledWith({
        itemId: "pixelSize",
        scale: legacyConflict.calibration,
      });
      expect(store.resetScalesInView).not.toHaveBeenCalled();
    });

    it("resets the pixel size to what each button names", async () => {
      await useRealConversion();
      // Each image's calibration wins: dropping the personal setting gives
      // the file's size, so Reset from collection must set the collection's.
      (store as any).configuration = {
        scales: {},
        pixelSizePolicy: "calibration",
      };
      (store as any).dataset = { anyImage: () => null };
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        conflict: null,
      };
      const vm = mountComponent().vm as any;
      expect(vm.canResetFromCollection("pixelSize")).toBe(true);
      vm.resetFromCollection("pixelSize");
      expect(store.saveScalesInView).toHaveBeenCalledWith({
        itemId: "pixelSize",
        scale: legacyConflict.collection,
      });
      vm.resetFromDataset("pixelSize");
      expect(store.resetScalesInView).toHaveBeenCalledWith("pixelSize");
    });

    it("saves a pixel size for every image and keeps the personal one if that fails", async () => {
      await useRealConversion();
      (store as any).viewScales = { pixelSize: { value: 0.5, unit: "µm" } };
      (store as any).configuration = {
        scales: {},
        pixelSizePolicy: "calibration",
      };
      (store as any).pixelSizeResolution = {
        ...legacyConflict,
        source: "view",
        pixelSize: { value: 0.5, unit: "µm" },
        conflict: "viewOverridesCalibration",
      };
      const vm = mountComponent().vm as any;
      expect(vm.saveInCollectionLabel("pixelSize")).toBe(
        "Save for every image",
      );
      await vm.saveInCollection("pixelSize");
      expect(store.saveCollectionPixelSize).toHaveBeenCalledWith({
        pixelSize: { value: 0.5, unit: "µm" },
        throwOnError: true,
      });
      expect(store.resetScalesInView).toHaveBeenCalledWith("pixelSize");

      (store.resetScalesInView as any).mockClear();
      (store as any).saveCollectionPixelSize = vi.fn(async () => {
        throw new Error("Write access denied");
      });
      await vm.saveInCollection("pixelSize");
      expect(store.resetScalesInView).not.toHaveBeenCalled();
    });

    it("keeps an override set or opened while the collection save was pending", async () => {
      (store as any).datasetView = {
        id: "v",
        scales: { pixelSize: { value: 0.5, unit: "µm" } },
      };
      const vm = mountComponent().vm as any;
      // A newer edit lands before the save finishes: it is not the one saved.
      (store as any).saveCollectionPixelSize = vi.fn(async () => {
        (store as any).datasetView.scales.pixelSize = {
          value: 0.7,
          unit: "µm",
        };
      });
      await vm.saveInCollection("pixelSize");
      expect(store.resetScalesInView).not.toHaveBeenCalled();
      // Another dataset opened meanwhile: its override is not touched.
      (store as any).saveCollectionPixelSize = vi.fn(async () => {
        (store as any).datasetView = {
          id: "other",
          scales: { pixelSize: { value: 0.7, unit: "µm" } },
        };
      });
      await vm.saveInCollection("pixelSize");
      expect(store.resetScalesInView).not.toHaveBeenCalled();
      // Unchanged: the saved override is dropped.
      (store as any).saveCollectionPixelSize = vi.fn(async () => undefined);
      await vm.saveInCollection("pixelSize");
      expect(store.resetScalesInView).toHaveBeenCalledWith("pixelSize");
      (store as any).datasetView = undefined;
    });

    it("does not offer collection changes to a user who cannot edit the collection", () => {
      (store as any).canEditConfiguration = false;
      (store as any).pixelSizeResolution = legacyConflict;
      const wrapper = mountComponent();
      expect(
        wrapper.find(".pixel-size-option-use-calibration").attributes(),
      ).toHaveProperty("disabled");
      // A personal choice needs no collection access.
      expect(
        wrapper.find(".pixel-size-option-collection-for-me").attributes(),
      ).not.toHaveProperty("disabled");
    });

    it("reads a configuration without a policy as using each file's calibration", () => {
      expect((mountComponent().vm as any).pixelSizePolicy).toBe("calibration");
      (store as any).configuration = {
        scales: {},
        pixelSizePolicy: "collection",
      };
      expect((mountComponent().vm as any).pixelSizePolicy).toBe("collection");
    });
  });
});
