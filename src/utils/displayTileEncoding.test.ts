import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISPLAY_TILE_ENCODING_STORAGE_KEY,
  LARGE_IMAGE_JPEG_PIXEL_THRESHOLD,
  getDatasetDisplayDimensions,
  isDisplayTileEncodingSetting,
  loadDisplayTileEncodingSetting,
  resolveDisplayTileEncoding,
  saveDisplayTileEncodingSetting,
} from "./displayTileEncoding";

describe("displayTileEncoding", () => {
  beforeEach(() => {
    localStorage.removeItem(DISPLAY_TILE_ENCODING_STORAGE_KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(DISPLAY_TILE_ENCODING_STORAGE_KEY);
  });

  it("validates setting values strictly", () => {
    expect(isDisplayTileEncodingSetting("auto")).toBe(true);
    expect(isDisplayTileEncodingSetting("png")).toBe(true);
    expect(isDisplayTileEncodingSetting("jpeg")).toBe(true);
    expect(isDisplayTileEncodingSetting("PNG")).toBe(false);
    expect(isDisplayTileEncodingSetting("tiff")).toBe(false);
    expect(isDisplayTileEncodingSetting(null)).toBe(false);
  });

  it("defaults to auto and tolerates malformed localStorage entries", () => {
    expect(loadDisplayTileEncodingSetting()).toBe("auto");

    saveDisplayTileEncodingSetting("png");
    expect(loadDisplayTileEncodingSetting()).toBe("png");

    saveDisplayTileEncodingSetting("jpeg");
    expect(loadDisplayTileEncodingSetting()).toBe("jpeg");

    localStorage.setItem(DISPLAY_TILE_ENCODING_STORAGE_KEY, "{bad-json");
    expect(loadDisplayTileEncodingSetting()).toBe("auto");

    localStorage.setItem(
      DISPLAY_TILE_ENCODING_STORAGE_KEY,
      JSON.stringify("bogus"),
    );
    expect(loadDisplayTileEncodingSetting()).toBe("auto");

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(loadDisplayTileEncodingSetting()).toBe("auto");
    expect(() => saveDisplayTileEncodingSetting("jpeg")).not.toThrow();
  });

  it("treats unloaded 1x1 placeholder datasets as unknown dimensions", () => {
    expect(
      getDatasetDisplayDimensions({
        width: 1,
        height: 1,
        anyImage: () => null,
      }),
    ).toBeNull();

    expect(
      getDatasetDisplayDimensions({
        width: 1,
        height: 1,
        anyImage: () => ({ sizeX: 1, sizeY: 1 }) as any,
      }),
    ).toEqual({ width: 1, height: 1 });

    expect(
      getDatasetDisplayDimensions({
        anyImage: () => ({ sizeX: 10000, sizeY: 10000 }) as any,
      }),
    ).toEqual({ width: 10000, height: 10000 });
  });

  it("uses source-frame dimensions rather than unrolled grid dimensions", () => {
    // Four 4096×4096 slices unrolled into an 8192×8192 grid must stay PNG in Auto.
    const unrolledSmallDs = {
      width: 8192,
      height: 8192,
      anyImage: () => ({ sizeX: 4096, sizeY: 4096 }) as any,
    };
    expect(getDatasetDisplayDimensions(unrolledSmallDs)).toEqual({
      width: 4096,
      height: 4096,
    });
    expect(resolveDisplayTileEncoding("auto", unrolledSmallDs)).toBe("PNG");
  });

  it("resolves auto to PNG for smaller images and JPEG at or above 64 MiPx", () => {
    const smallDs = { width: 2048, height: 2048, anyImage: () => ({}) as any };
    const mediumDs = { width: 4096, height: 4096, anyImage: () => ({}) as any };
    const justBelowDs = {
      width: 8192,
      height: 8191,
      anyImage: () => ({}) as any,
    };
    const exactThresholdDs = {
      width: 8192,
      height: 8192,
      anyImage: () => ({}) as any,
    };
    const xeniumDs = {
      width: 39776,
      height: 34119,
      anyImage: () => ({}) as any,
    };

    expect(8192 * 8192).toBe(LARGE_IMAGE_JPEG_PIXEL_THRESHOLD);
    expect(resolveDisplayTileEncoding("auto", null)).toBe("PNG");
    expect(resolveDisplayTileEncoding("auto", smallDs)).toBe("PNG");
    expect(resolveDisplayTileEncoding("auto", mediumDs)).toBe("PNG");
    expect(resolveDisplayTileEncoding("auto", justBelowDs)).toBe("PNG");
    expect(resolveDisplayTileEncoding("auto", exactThresholdDs)).toBe("JPEG");
    expect(resolveDisplayTileEncoding("auto", xeniumDs)).toBe("JPEG");
  });

  it("honors explicit png and jpeg overrides regardless of dataset size", () => {
    const smallDs = { width: 2048, height: 2048, anyImage: () => ({}) as any };
    const largeDs = {
      width: 39776,
      height: 34119,
      anyImage: () => ({}) as any,
    };

    expect(resolveDisplayTileEncoding("png", largeDs)).toBe("PNG");
    expect(resolveDisplayTileEncoding("png", smallDs)).toBe("PNG");
    expect(resolveDisplayTileEncoding("jpeg", smallDs)).toBe("JPEG");
    expect(resolveDisplayTileEncoding("jpeg", largeDs)).toBe("JPEG");
  });
});
