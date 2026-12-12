import type { IDataset } from "@/store/model";
import Persister from "@/store/Persister";

export type TDisplayTileEncodingSetting = "auto" | "png" | "jpeg";
export type TTileEncoding = "PNG" | "JPEG";

/**
 * Pixel-count threshold (8192 × 8192 = 64 MiPx ≈ 67.1 MP) at or above which
 * `"auto"` switches interactive display tiles from lossless PNG to JPEG
 * (q=90, 4:4:4). Standard camera frames (e.g. 2048×2048, 4096×4096) stay
 * lossless PNG; large whole-slide / stitched / spatial-omics images use JPEG.
 */
export const LARGE_IMAGE_JPEG_PIXEL_THRESHOLD = 64 * 1024 * 1024;

export const DISPLAY_TILE_ENCODING_STORAGE_KEY = "displayTileEncoding";

export function isDisplayTileEncodingSetting(
  value: unknown,
): value is TDisplayTileEncodingSetting {
  return value === "auto" || value === "png" || value === "jpeg";
}

export function loadDisplayTileEncodingSetting(): TDisplayTileEncodingSetting {
  try {
    const stored = Persister.get<unknown>(
      DISPLAY_TILE_ENCODING_STORAGE_KEY,
      "auto",
    );
    return isDisplayTileEncodingSetting(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

export function saveDisplayTileEncodingSetting(
  value: TDisplayTileEncodingSetting,
): void {
  try {
    Persister.set(DISPLAY_TILE_ENCODING_STORAGE_KEY, value);
  } catch {
    // Ignore storage quota or restricted-storage errors; in-memory state still applies.
  }
}

export function getDatasetDisplayDimensions(
  dataset:
    | Partial<Pick<IDataset, "width" | "height" | "anyImage">>
    | null
    | undefined,
): { width: number; height: number } | null {
  if (!dataset) {
    return null;
  }
  // Prefer the source frame's own dimensions over `dataset.width`/`height`,
  // because `parseTiles` multiplies `width`/`height` by the unroll grid size
  // and unrolling small frames must not silently flip Auto to lossy JPEG.
  const image = dataset.anyImage?.();
  if (
    image &&
    Number.isFinite(image.sizeX) &&
    Number.isFinite(image.sizeY) &&
    image.sizeX > 0 &&
    image.sizeY > 0
  ) {
    return { width: image.sizeX, height: image.sizeY };
  }
  const width = dataset.width;
  const height = dataset.height;
  // `asDataset` initializes unloaded folders to a 1×1 placeholder with no
  // images (`anyImage() === null`). Treat that placeholder as unknown size.
  if (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    (width > 1 || height > 1 || Boolean(image))
  ) {
    return { width, height };
  }
  return null;
}

export function resolveDisplayTileEncoding(
  setting: TDisplayTileEncodingSetting,
  dataset:
    | Partial<Pick<IDataset, "width" | "height" | "anyImage">>
    | null
    | undefined,
): TTileEncoding {
  if (setting === "jpeg") {
    return "JPEG";
  }
  if (setting === "png") {
    return "PNG";
  }
  const dims = getDatasetDisplayDimensions(dataset);
  return dims && dims.width * dims.height >= LARGE_IMAGE_JPEG_PIXEL_THRESHOLD
    ? "JPEG"
    : "PNG";
}
