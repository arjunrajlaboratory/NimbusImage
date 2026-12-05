import {
  unitLengthOptions,
  type IScaleInformation,
  type IScales,
  type TPixelSizePolicy,
  type TUnitLength,
} from "@/store/model";
import { convertLength } from "@/utils/conversion";
import { normalizeLengthUnit } from "@/utils/dimensionLabels";

// The single representation of "this dataset has no physical pixel size".
// Zero is what the scale bar, Snapshots, the neighborhood dialog, the
// spatial pixel-size adoption and the blob-metrics worker already read as
// unknown, and what the backend's build_scales port records. The old 1 m
// default instead drew a kilometer-long scale bar and fed workers a real
// (absurd) size.
export function unknownPixelSize(): IScaleInformation<TUnitLength> {
  return { value: 0, unit: "mm" };
}

/**
 * Whether a stored pixel size is a real physical calibration. Rejects the
 * unknown marker (0), what an uncalibrated source used to store (null from a
 * NaN), the legacy 1 m placeholder of configurations created without tile
 * metadata, and a unit no length conversion knows. Spellings such as "um",
 * which scripts may store, count: knownPixelSize gives the canonical unit.
 */
export function isKnownPixelSize(
  scale: IScaleInformation<TUnitLength> | null | undefined,
): scale is IScaleInformation<TUnitLength> {
  if (!scale) {
    return false;
  }
  const { value, unit } = scale;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    typeof unit === "string" &&
    normalizeLengthUnit(unit) !== null &&
    !(value === 1 && unit === "m")
  );
}

/**
 * The pixel size in the app's own unit spelling ("um" becomes "µm", which
 * the length conversions understand), or null when it is not known.
 */
export function knownPixelSize(
  scale: IScaleInformation<TUnitLength> | null | undefined,
): IScaleInformation<TUnitLength> | null {
  if (!isKnownPixelSize(scale)) {
    return null;
  }
  return { value: scale.value, unit: normalizeLengthUnit(scale.unit)! };
}

/**
 * Microscope pixel size from large_image's mm_x/mm_y, or the unknown marker
 * when neither axis is calibrated. An axis that is missing, zero or
 * non-finite is ignored rather than averaged in as 0, which halved the size.
 */
export function pixelSizeFromTileInfo(
  mmX: unknown,
  mmY: unknown,
): IScaleInformation<TUnitLength> {
  const axes = [mmX, mmY].filter(
    (mm): mm is number =>
      typeof mm === "number" && Number.isFinite(mm) && mm > 0,
  );
  if (axes.length === 0) {
    return unknownPixelSize();
  }
  return {
    value: axes.reduce((sum, mm) => sum + mm, 0) / axes.length,
    unit: "mm",
  };
}

/**
 * Scales with every unknown pixel-size representation folded to value 0, so
 * consumers (and the workers they forward scales to) only ever see a real
 * size or 0. A valid stored unit is kept: the scale editor writes {0, "µm"}
 * when the user picks a unit before typing a value, and replacing it would
 * snap the unit selector back. The legacy 1 m placeholder's unit is not a
 * choice anyone made, so it falls back to the default.
 */
export function normalizeScales<T extends Partial<IScales>>(scales: T): T {
  const { pixelSize } = scales;
  const isZeroWithValidUnit =
    pixelSize?.value === 0 && unitLengthOptions.includes(pixelSize.unit);
  if (!("pixelSize" in scales) || isZeroWithValidUnit) {
    return scales;
  }
  const known = knownPixelSize(pixelSize);
  if (known && known.unit === pixelSize!.unit) {
    return scales;
  }
  return { ...scales, pixelSize: known ?? unknownPixelSize() };
}

export type TPixelSizeSource = "view" | "calibration" | "collection";

/**
 * Why the scale bar deserves a warning:
 *  - viewOverridesCalibration: the image's view override differs from
 *    the file's calibration.
 *  - collectionOverridesCalibration: the collection is set to override every
 *    file, and its value differs from this one's calibration.
 *  - collectionIgnored: a configuration that predates the policy has a pixel
 *    size that differs from this file's calibration, which is used instead.
 */
export type TPixelSizeConflict =
  | "viewOverridesCalibration"
  | "collectionOverridesCalibration"
  | "collectionIgnored";

export interface IPixelSizeResolution {
  pixelSize: IScaleInformation<TUnitLength>;
  source: TPixelSizeSource;
  // The file's calibration and the collection's value, when known.
  calibration: IScaleInformation<TUnitLength> | null;
  collection: IScaleInformation<TUnitLength> | null;
  conflict: TPixelSizeConflict | null;
}

// Pixel sizes within 1% draw the same scale bar; a hand-typed 0.65 µm for a
// file calibrated at 0.6496 µm is not a conflict.
const SAME_PIXEL_SIZE_TOLERANCE = 0.01;

export function isSamePixelSize(
  a: IScaleInformation<TUnitLength>,
  b: IScaleInformation<TUnitLength>,
): boolean {
  const aMeters = convertLength(a.value, a.unit, "m");
  const bMeters = convertLength(b.value, b.unit, "m");
  return (
    Math.abs(aMeters - bMeters) <=
    SAME_PIXEL_SIZE_TOLERANCE * Math.max(aMeters, bMeters)
  );
}

/**
 * The pixel size a dataset is drawn and measured with. A collection holds
 * datasets of different pixel sizes (binning, objectives, stitched
 * downsamples), so one collection-wide value cannot be right for all of
 * them: the file's own calibration wins unless the collection is set to
 * override it. A per-user view override wins over both.
 */
export function resolvePixelSize({
  view,
  calibration,
  collection,
  policy,
}: {
  view?: IScaleInformation<TUnitLength> | null;
  calibration?: IScaleInformation<TUnitLength> | null;
  collection?: IScaleInformation<TUnitLength> | null;
  policy?: TPixelSizePolicy;
}): IPixelSizeResolution {
  const knownCalibration = knownPixelSize(calibration);
  const knownCollection = knownPixelSize(collection);
  const knownView = knownPixelSize(view);
  const differsFromCalibration = (
    scale: IScaleInformation<TUnitLength> | null,
  ) =>
    !!knownCalibration && !!scale && !isSamePixelSize(scale, knownCalibration);
  const base = {
    calibration: knownCalibration,
    collection: knownCollection,
  };

  // A view override that is not a real size (a unit picked before a value
  // was typed, or the old 1 m placeholder) overrides nothing: it used to hide
  // a calibrated file's scale bar.
  if (knownView) {
    return {
      ...base,
      pixelSize: knownView,
      source: "view",
      conflict: differsFromCalibration(knownView)
        ? "viewOverridesCalibration"
        : null,
    };
  }
  if (knownCollection && (policy === "collection" || !knownCalibration)) {
    return {
      ...base,
      pixelSize: knownCollection,
      source: "collection",
      conflict: differsFromCalibration(knownCollection)
        ? "collectionOverridesCalibration"
        : null,
    };
  }
  if (knownCalibration) {
    return {
      ...base,
      pixelSize: knownCalibration,
      source: "calibration",
      conflict:
        policy === undefined && differsFromCalibration(knownCollection)
          ? "collectionIgnored"
          : null,
    };
  }
  // Nothing is known: keep a stored zero's unit (see normalizeScales), the
  // view's first, so a unit picked before typing a value stays picked.
  return {
    ...base,
    pixelSize: normalizeScales({
      pixelSize: view ?? collection ?? unknownPixelSize(),
    }).pixelSize,
    source: view ? "view" : "collection",
    conflict: null,
  };
}

/**
 * A dataset's scales as the app uses them: the collection's, the user's view
 * overrides over them, and the pixel size from resolvePixelSize. The open
 * dataset's come from the store's `scales` getter; jobs over other datasets
 * of a collection resolve each one's own here.
 */
export function resolveDatasetScales({
  configurationScales,
  viewScales,
  calibration,
  policy,
}: {
  configurationScales: IScales;
  viewScales: Partial<IScales>;
  calibration: IScaleInformation<TUnitLength> | null;
  policy?: TPixelSizePolicy;
}): { scales: IScales; resolution: IPixelSizeResolution } {
  const resolution = resolvePixelSize({
    view: viewScales.pixelSize,
    calibration,
    collection: configurationScales.pixelSize,
    policy,
  });
  return {
    resolution,
    scales: normalizeScales({
      ...configurationScales,
      ...viewScales,
      pixelSize: resolution.pixelSize,
    }),
  };
}

/**
 * A dataset's scales in a collection, from the batch calibration answer
 * (`getPixelCalibrations`) and the view it is opened with. Undefined when its
 * file could not be read: its pixel size is unknown, and the collection's may
 * be wrong for it, so the caller fails that dataset alone (see
 * requireDatasetScales).
 */
export function resolveCalibratedScales({
  configuration,
  calibration,
  view,
}: {
  configuration: { scales: IScales; pixelSizePolicy?: TPixelSizePolicy };
  calibration: IScaleInformation<TUnitLength> | null | "unreadable" | undefined;
  view?: { scales?: Partial<IScales> };
}): IScales | undefined {
  if (calibration === "unreadable") {
    return undefined;
  }
  return resolveDatasetScales({
    configurationScales: configuration.scales,
    viewScales: view?.scales ?? {},
    calibration: calibration ?? null,
    policy: configuration.pixelSizePolicy,
  }).scales;
}

/**
 * Whether the scale bar shows its warning icon. Only a conflict nobody has
 * decided about does: a configuration from before the choice existed whose
 * pixel size disagrees with the file. A collection set to override every
 * image, or a personal override, was chosen on purpose; Scale settings still
 * explain those.
 */
export function isUnresolvedPixelSizeConflict(
  resolution: IPixelSizeResolution,
): boolean {
  return resolution.conflict === "collectionIgnored";
}

// Pixel sizes read in µm in microscopy ("0.65 µm", not "650 nm").
export function formatPixelSize(scale: IScaleInformation<TUnitLength>): string {
  const microns = convertLength(scale.value, scale.unit, "µm");
  return `${Number(microns.toPrecision(3))} µm`;
}

/**
 * One-paragraph explanation of a pixel-size conflict, shared by the scale
 * bar's warning and the scale settings so they say the same thing. Null
 * when there is no conflict.
 */
export function describePixelSizeConflict(
  resolution: IPixelSizeResolution,
): string | null {
  const { conflict, calibration, collection, pixelSize } = resolution;
  if (!conflict || !calibration) {
    return null;
  }
  const file = formatPixelSize(calibration);
  switch (conflict) {
    case "viewOverridesCalibration":
      return (
        `The scale bar uses a pixel size set for this image of ` +
        `${formatPixelSize(pixelSize)}, but this image's file is ` +
        `calibrated at ${file}.`
      );
    case "collectionOverridesCalibration":
      return (
        `The scale bar uses the collection's pixel size of ` +
        `${formatPixelSize(collection!)}, because the collection is set to ` +
        `override every image's calibration, but this image's file is ` +
        `calibrated at ${file}.`
      );
    case "collectionIgnored":
      return (
        `This collection's pixel size is ${formatPixelSize(collection!)}, ` +
        `but this image's file is calibrated at ${file}. Images in one ` +
        `collection can have different pixel sizes, so the scale bar now ` +
        `uses the image's own calibration. Choose which one to use.`
      );
  }
}

/**
 * A dataset's scales from resolveScalesForDatasets' map. That map leaves out
 * a dataset whose image file could not be read: throws for it, so the job
 * fails for that dataset alone instead of running with a pixel size that
 * may be wrong for it.
 */
export function requireDatasetScales(
  scalesByDataset: Map<string, IScales>,
  datasetId: string,
): IScales {
  const scales = scalesByDataset.get(datasetId);
  if (!scales) {
    throw new Error(
      "This dataset's image file could not be read, so its pixel size is " +
        "unknown.",
    );
  }
  return scales;
}
