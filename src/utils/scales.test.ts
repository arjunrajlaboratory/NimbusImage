import { describe, expect, it } from "vitest";
import {
  describePixelSizeConflict,
  isKnownPixelSize,
  isSamePixelSize,
  isUnresolvedPixelSizeConflict,
  knownPixelSize,
  normalizeScales,
  pixelSizeFromTileInfo,
  resolveDatasetScales,
  resolvePixelSize,
  unknownPixelSize,
} from "./scales";
import type { IScales } from "@/store/model";

describe("isKnownPixelSize", () => {
  it("accepts a real calibration", () => {
    expect(isKnownPixelSize({ value: 0.65, unit: "µm" })).toBe(true);
    expect(isKnownPixelSize({ value: 0.00065, unit: "mm" })).toBe(true);
  });

  it("rejects the unknown marker, null, NaN, negatives and missing scales", () => {
    expect(isKnownPixelSize(unknownPixelSize())).toBe(false);
    expect(isKnownPixelSize({ value: null as any, unit: "mm" })).toBe(false);
    expect(isKnownPixelSize({ value: NaN, unit: "mm" })).toBe(false);
    expect(isKnownPixelSize({ value: Infinity, unit: "mm" })).toBe(false);
    expect(isKnownPixelSize({ value: -1, unit: "µm" })).toBe(false);
    expect(isKnownPixelSize(undefined)).toBe(false);
    expect(isKnownPixelSize(null)).toBe(false);
  });

  it("rejects the legacy 1 m placeholder but not 1 of a smaller unit", () => {
    expect(isKnownPixelSize({ value: 1, unit: "m" })).toBe(false);
    expect(isKnownPixelSize({ value: 1, unit: "µm" })).toBe(true);
  });
});

describe("pixelSizeFromTileInfo", () => {
  it("averages two calibrated axes", () => {
    const size = pixelSizeFromTileInfo(0.0002, 0.0004);
    expect(size.unit).toBe("mm");
    expect(size.value).toBeCloseTo(0.0003);
  });

  it("uses the one calibrated axis instead of halving it", () => {
    expect(pixelSizeFromTileInfo(0.0004, null)).toEqual({
      value: 0.0004,
      unit: "mm",
    });
    expect(pixelSizeFromTileInfo(undefined, 0.0004)).toEqual({
      value: 0.0004,
      unit: "mm",
    });
  });

  it("returns the unknown marker, never NaN, for an uncalibrated source", () => {
    expect(pixelSizeFromTileInfo(undefined, undefined)).toEqual(
      unknownPixelSize(),
    );
    expect(pixelSizeFromTileInfo(null, null)).toEqual(unknownPixelSize());
    expect(pixelSizeFromTileInfo(0, 0)).toEqual(unknownPixelSize());
    expect(pixelSizeFromTileInfo(NaN, -1)).toEqual(unknownPixelSize());
  });
});

describe("normalizeScales", () => {
  const rest = {
    zStep: { value: 2, unit: "µm" },
    tStep: { value: 10, unit: "s" },
  } as const;

  it("folds every unknown pixel size into the unknown marker", () => {
    for (const pixelSize of [
      { value: null as any, unit: "mm" },
      { value: 1, unit: "m" },
      { value: 0, unit: "furlong" },
      { value: -2, unit: "µm" },
    ]) {
      expect(
        normalizeScales({ ...rest, pixelSize } as IScales).pixelSize,
      ).toEqual(unknownPixelSize());
    }
  });

  it("returns known scales untouched and leaves other axes alone", () => {
    const scales = { ...rest, pixelSize: { value: 0.65, unit: "µm" } };
    expect(normalizeScales(scales as IScales)).toBe(scales);
    const normalized = normalizeScales({
      ...rest,
      pixelSize: { value: 1, unit: "m" },
    } as IScales);
    expect(normalized.zStep).toEqual(rest.zStep);
  });

  it("keeps the unit of a zero size so the unit selector does not snap back", () => {
    const scales = { ...rest, pixelSize: { value: 0, unit: "µm" } };
    expect(normalizeScales(scales as IScales)).toBe(scales);
  });

  it("does not invent a pixel size for a partial (view) scales object", () => {
    expect(normalizeScales({})).toEqual({});
  });
});

// Cat's collection: ND2s at 0.65 and 0.325 µm in one configuration, whose
// pixel size was seeded from whichever dataset created it.
const fileAt065 = { value: 0.00065, unit: "mm" } as const;
const collectionAt0325 = { value: 0.325, unit: "µm" } as const;

describe("resolvePixelSize", () => {
  it("uses a calibrated file's own pixel size over a different collection value", () => {
    for (const policy of [undefined, "calibration"] as const) {
      const resolution = resolvePixelSize({
        calibration: fileAt065,
        collection: collectionAt0325,
        policy,
      });
      expect(resolution.pixelSize).toEqual(fileAt065);
      expect(resolution.source).toBe("calibration");
    }
  });

  it("flags a legacy collection value that disagrees with the file, but not an acknowledged one", () => {
    expect(
      resolvePixelSize({ calibration: fileAt065, collection: collectionAt0325 })
        .conflict,
    ).toBe("collectionIgnored");
    expect(
      resolvePixelSize({
        calibration: fileAt065,
        collection: collectionAt0325,
        policy: "calibration",
      }).conflict,
    ).toBeNull();
  });

  it("uses the collection value for every image when the collection overrides calibration", () => {
    const resolution = resolvePixelSize({
      calibration: fileAt065,
      collection: collectionAt0325,
      policy: "collection",
    });
    expect(resolution.pixelSize).toEqual(collectionAt0325);
    expect(resolution.source).toBe("collection");
    expect(resolution.conflict).toBe("collectionOverridesCalibration");
  });

  it("falls back to the collection value for an uncalibrated file, without a conflict", () => {
    const resolution = resolvePixelSize({
      calibration: null,
      collection: collectionAt0325,
    });
    expect(resolution.pixelSize).toEqual(collectionAt0325);
    expect(resolution.conflict).toBeNull();
  });

  it("lets a personal override win and flags it when it disagrees with the file", () => {
    const resolution = resolvePixelSize({
      view: collectionAt0325,
      calibration: fileAt065,
      collection: fileAt065,
      policy: "calibration",
    });
    expect(resolution.pixelSize).toEqual(collectionAt0325);
    expect(resolution.source).toBe("view");
    expect(resolution.conflict).toBe("viewOverridesCalibration");
  });

  it("treats sizes within 1% as the same, so a rounded hand-typed size is no conflict", () => {
    expect(
      isSamePixelSize(
        { value: 0.65, unit: "µm" },
        { value: 0.0006496, unit: "mm" },
      ),
    ).toBe(true);
    expect(
      resolvePixelSize({
        calibration: { value: 0.0006496, unit: "mm" },
        collection: { value: 0.65, unit: "µm" },
      }).conflict,
    ).toBeNull();
  });

  it("is unknown when neither the file nor the collection is calibrated", () => {
    const resolution = resolvePixelSize({
      calibration: null,
      collection: { value: 1, unit: "m" },
    });
    expect(isKnownPixelSize(resolution.pixelSize)).toBe(false);
    expect(resolution.conflict).toBeNull();
  });
});

describe("describePixelSizeConflict", () => {
  it("names both sizes when the collection value is ignored", () => {
    const message = describePixelSizeConflict(
      resolvePixelSize({
        calibration: fileAt065,
        collection: collectionAt0325,
      }),
    );
    expect(message).toContain("0.325 µm");
    expect(message).toContain("0.65 µm");
  });

  it("is null without a conflict", () => {
    expect(
      describePixelSizeConflict(resolvePixelSize({ calibration: fileAt065 })),
    ).toBeNull();
  });
});

describe("unit spellings", () => {
  it('reads a script\'s "um" as µm instead of an unconvertible unit', () => {
    const um = { value: 0.65, unit: "um" } as any;
    expect(knownPixelSize(um)).toEqual({ value: 0.65, unit: "µm" });
    expect(normalizeScales({ pixelSize: um }).pixelSize).toEqual({
      value: 0.65,
      unit: "µm",
    });
    expect(
      isSamePixelSize(knownPixelSize(um)!, { value: 0.00065, unit: "mm" }),
    ).toBe(true);
  });

  it("treats a unit no conversion knows as unknown", () => {
    expect(isKnownPixelSize({ value: 0.65, unit: "furlong" } as any)).toBe(
      false,
    );
  });
});

describe("view overrides that are not sizes", () => {
  it("does not let an unknown personal override hide the file's calibration", () => {
    for (const view of [
      { value: 0, unit: "µm" },
      { value: 1, unit: "m" },
    ] as const) {
      const resolution = resolvePixelSize({ view, calibration: fileAt065 });
      expect(resolution.pixelSize).toEqual(fileAt065);
      expect(resolution.source).toBe("calibration");
    }
  });

  it("keeps a unit picked before a value is typed when nothing is known", () => {
    expect(
      resolvePixelSize({
        view: { value: 0, unit: "µm" },
        collection: { value: 0, unit: "mm" },
      }).pixelSize,
    ).toEqual({ value: 0, unit: "µm" });
  });
});

describe("resolveDatasetScales", () => {
  it("combines the collection, the user's overrides and the file's pixel size", () => {
    const { scales } = resolveDatasetScales({
      configurationScales: {
        pixelSize: collectionAt0325,
        zStep: { value: 1, unit: "µm" },
        tStep: { value: 1, unit: "s" },
      },
      viewScales: { zStep: { value: 2, unit: "µm" } },
      calibration: fileAt065,
      policy: "calibration",
    });
    expect(scales).toEqual({
      pixelSize: fileAt065,
      zStep: { value: 2, unit: "µm" },
      tStep: { value: 1, unit: "s" },
    });
  });
});

describe("isUnresolvedPixelSizeConflict", () => {
  it("warns only about a conflict nobody chose", () => {
    const resolve = (policy?: "collection", view?: any) =>
      resolvePixelSize({
        view,
        calibration: fileAt065,
        collection: collectionAt0325,
        policy,
      });
    expect(isUnresolvedPixelSizeConflict(resolve())).toBe(true);
    expect(isUnresolvedPixelSizeConflict(resolve("collection"))).toBe(false);
    expect(
      isUnresolvedPixelSizeConflict(
        resolve(undefined, { value: 0.5, unit: "µm" }),
      ),
    ).toBe(false);
  });
});
