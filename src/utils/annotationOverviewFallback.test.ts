import { describe, it, expect, vi } from "vitest";
import {
  attachAnnotationOverviewFallback,
  computeAncestorCropRect,
  geojsTileHash,
  type IFallbackCapableTileLayer,
} from "./annotationOverviewFallback";
import type { IGeoJSTile } from "@/store/model";

function makeFakeImage(width = 512, height = 512, complete = true) {
  return {
    width,
    height,
    naturalWidth: width,
    naturalHeight: height,
    complete,
  } as unknown as HTMLImageElement;
}

function makeFakeTile(
  level: number,
  x: number,
  y: number,
  options: { fetched?: boolean; image?: HTMLImageElement; size?: number } = {},
) {
  const size = options.size ?? 512;
  const fetched = options.fetched ?? true;
  const image = options.image ?? makeFakeImage(size, size);
  return {
    index: { level, x, y, reference: 0 },
    size: { x: size, y: size },
    fetched: () => fetched,
    image,
    toString: () => geojsTileHash(level, x, y, 0),
  } as unknown as IGeoJSTile & {
    fetched: () => boolean;
    image: HTMLImageElement;
  };
}

function createFakeTileLayer(options?: {
  rendererName?: "webgl" | "canvas";
  zoom?: number;
  maxLevel?: number;
  tileSize?: number;
  range?: { start: { x: number; y: number }; end: { x: number; y: number } };
  tilesAtZoom?: { x: number; y: number };
  tileCrop?: (
    tile: Pick<IGeoJSTile, "index" | "size">,
  ) => { x: number; y: number } | undefined;
}) {
  const tileSize = options?.tileSize ?? 512;
  const maxLevel = options?.maxLevel ?? 6;
  const rendererName = options?.rendererName ?? "webgl";
  let visibleState = true;
  let currentZoom = options?.zoom ?? 4;
  let currentRange = options?.range ?? {
    start: { x: 4, y: 4 },
    end: { x: 5, y: 5 },
  };
  let currentTilesAtZoom = options?.tilesAtZoom ?? { x: 16, y: 16 };

  const cacheMap = new Map<string, IGeoJSTile>();
  const activeTiles: Record<string, IGeoJSTile> = {};
  let featureData: any[] = [];
  const featureUpdate = vi.fn();
  const featureDraw = vi.fn();
  const quadFeature = {
    geoTrigger: "initial",
    gcs: vi.fn(),
    data: vi.fn((next?: any[]) => {
      if (next !== undefined) {
        featureData = next;
      }
      return quadFeature;
    }),
    _update: featureUpdate,
    draw: featureDraw,
  };

  const map = {
    gcs: () => "EPSG:3857",
    zoom: () => currentZoom,
    bounds: () => ({ left: 0, right: 1000, top: 0, bottom: 1000 }),
  };

  const layer: IFallbackCapableTileLayer = {
    _options: {
      minLevel: 0,
      maxLevel,
      tileWidth: tileSize,
      tileHeight: tileSize,
      tileRounding: Math.ceil,
    },
    _activeTiles: activeTiles,
    cache: {
      get: (hash: string) => cacheMap.get(hash),
    },
    reference: 0,
    createFeature: vi.fn(() => quadFeature),
    deleteFeature: vi.fn(),
    rendererName: () => rendererName,
    renderer: () => ({
      contextRenderer: () => ({ m_depthBits: 24 }),
    }),
    map: (() => map) as any,
    visible: ((val?: boolean) => {
      if (val === undefined) {
        return visibleState;
      }
      visibleState = val;
      return layer;
    }) as any,
    _getTileRange: () => currentRange,
    tilesAtZoom: () => currentTilesAtZoom,
    _tileOffset: () => ({ x: 0, y: 0 }),
    tileCropFromBounds: options?.tileCrop,
    fromLevel: (pt: { x: number; y: number }, level: number) => {
      const scale = Math.pow(2, maxLevel - level);
      return { x: pt.x * scale, y: pt.y * scale };
    },
    fromLocal: (pt: { x: number; y: number }) => ({ x: pt.x, y: -pt.y, z: 0 }),
    _update: vi.fn(),
    drawTile: vi.fn((tile: IGeoJSTile) => {
      activeTiles[tile.toString()] = tile;
    }),
    draw: vi.fn(),
    clear: vi.fn(() => {
      Object.keys(activeTiles).forEach((k) => delete activeTiles[k]);
    }),
    reset: vi.fn(() => {
      Object.keys(activeTiles).forEach((k) => delete activeTiles[k]);
      cacheMap.clear();
    }),
    _exit: vi.fn(),
    node: vi.fn() as any,
    url: vi.fn() as any,
    onIdle: vi.fn() as any,
    idle: true,
    opacity: vi.fn() as any,
  } as unknown as IFallbackCapableTileLayer;

  return {
    layer,
    cacheMap,
    activeTiles,
    quadFeature,
    getFeatureData: () => featureData,
    setZoom: (z: number) => {
      currentZoom = z;
    },
    setRange: (r: {
      start: { x: number; y: number };
      end: { x: number; y: number };
    }) => {
      currentRange = r;
    },
    setTilesAtZoom: (t: { x: number; y: number }) => {
      currentTilesAtZoom = t;
    },
  };
}

describe("annotationOverviewFallback", () => {
  describe("geojsTileHash", () => {
    it("formats keys with y before x matching GeoJS tile.toString()", () => {
      expect(geojsTileHash(3, 5, 7, 0)).toBe("3_7_5_0");
    });
  });

  describe("computeAncestorCropRect", () => {
    it("maps child quadrant bottom-up in WebGL and top-down in Canvas", () => {
      // Child (4, 2, 0) is the top-left quadrant of ancestor (3, 1, 0).
      const webglTopLeft = computeAncestorCropRect({
        childLevel: 4,
        childX: 2,
        childY: 0,
        ancLevel: 3,
        ancX: 1,
        ancY: 0,
        tileWidth: 512,
        tileHeight: 512,
        ancImgWidth: 512,
        ancImgHeight: 512,
        isWebGL: true,
      });
      expect(webglTopLeft).toEqual({
        left: 0,
        top: 256,
        right: 256,
        bottom: 512,
      });

      const canvasTopLeft = computeAncestorCropRect({
        childLevel: 4,
        childX: 2,
        childY: 0,
        ancLevel: 3,
        ancX: 1,
        ancY: 0,
        tileWidth: 512,
        tileHeight: 512,
        ancImgWidth: 512,
        ancImgHeight: 512,
        isWebGL: false,
      });
      expect(canvasTopLeft).toEqual({
        left: 0,
        top: 0,
        right: 256,
        bottom: 256,
      });

      // Child (4, 3, 1) is the bottom-right quadrant of ancestor (3, 1, 0).
      const webglBottomRight = computeAncestorCropRect({
        childLevel: 4,
        childX: 3,
        childY: 1,
        ancLevel: 3,
        ancX: 1,
        ancY: 0,
        tileWidth: 512,
        tileHeight: 512,
        ancImgWidth: 512,
        ancImgHeight: 512,
        isWebGL: true,
      });
      expect(webglBottomRight).toEqual({
        left: 256,
        top: 0,
        right: 512,
        bottom: 256,
      });
    });

    it("clips partial edge tiles accurately against ancestor sub-rectangle", () => {
      // Child (4, 3, 1) has edge crop 256x128 inside a 512x512 tile.
      // In ancestor (3, 1, 0), full child covers x=[256..512], y=[256..512].
      // Cropped child covers x=[256..384], y=[256..320].
      const webgl = computeAncestorCropRect({
        childLevel: 4,
        childX: 3,
        childY: 1,
        ancLevel: 3,
        ancX: 1,
        ancY: 0,
        tileWidth: 512,
        tileHeight: 512,
        ancImgWidth: 512,
        ancImgHeight: 512,
        cropWidth: 256,
        cropHeight: 128,
        isWebGL: true,
      });
      expect(webgl).toEqual({
        left: 256,
        top: 512 - 320,
        right: 384,
        bottom: 512 - 256,
      });

      const canvas = computeAncestorCropRect({
        childLevel: 4,
        childX: 3,
        childY: 1,
        ancLevel: 3,
        ancX: 1,
        ancY: 0,
        tileWidth: 512,
        tileHeight: 512,
        ancImgWidth: 512,
        ancImgHeight: 512,
        cropWidth: 256,
        cropHeight: 128,
        isWebGL: false,
      });
      expect(canvas).toEqual({
        left: 256,
        top: 256,
        right: 384,
        bottom: 320,
      });
    });
  });

  describe("attachAnnotationOverviewFallback", () => {
    it("draws cropped fallback from cached ancestor when panning into uncached tiles and removes it on drawTile", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 5, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      // Tile (4, 4, 4) is already drawn; tile (4, 5, 4) is newly panned (pending).
      // Ancestor (3, 2, 2) is in cache (purged from _activeTiles after prior zoom).
      const loadedChild = makeFakeTile(4, 4, 4, { fetched: true });
      const pendingChild = makeFakeTile(4, 5, 4, { fetched: false });
      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.activeTiles[loadedChild.toString()] = loadedChild;
      ctx.cacheMap.set(loadedChild.toString(), loadedChild);
      ctx.cacheMap.set(pendingChild.toString(), pendingChild);
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);

      ctx.layer._update!();

      expect(ctx.getFeatureData()).toHaveLength(1);
      const quad = ctx.getFeatureData()[0];
      expect(quad.image).toBe(cachedParent.image);
      // (4, 5, 4) is the top-right quadrant of (3, 2, 2): WebGL bottom-up y=[256..512]
      expect(quad.crop).toEqual({
        left: 256,
        top: 256,
        right: 512,
        bottom: 512,
      });

      // Once (4, 5, 4) finishes loading and GeoJS calls drawTile, fallback is removed immediately.
      ctx.layer.drawTile!(makeFakeTile(4, 5, 4, { fetched: true }));
      expect(ctx.getFeatureData()).toHaveLength(0);
    });

    it("skips fallback when an ancestor tile is already drawn in _activeTiles (prevents double-blending during zoom)", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const activeParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.activeTiles[activeParent.toString()] = activeParent;
      ctx.cacheMap.set(activeParent.toString(), activeParent);

      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(0);
    });

    it("falls back to pinned coarse tiles even after LRU cache evicts them, and clears pinned tiles on reset()", () => {
      const ctx = createFakeTileLayer({
        zoom: 2,
        range: { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      // Draw coarse tile (2, 1, 1) so it gets pinned.
      const coarseTile = makeFakeTile(2, 1, 1, { fetched: true });
      ctx.layer.drawTile!(coarseTile);

      // Simulate zooming to z=4 and panning so both _activeTiles and LRU cache evicted (2, 1, 1).
      delete ctx.activeTiles[coarseTile.toString()];
      ctx.cacheMap.clear();
      ctx.setZoom(4);
      ctx.setRange({ start: { x: 4, y: 4 }, end: { x: 4, y: 4 } });

      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);
      expect(ctx.getFeatureData()[0].image).toBe(coarseTile.image);

      // Reset (e.g. template/filter/mutation change) clears both active fallbacks and pinned tiles.
      ctx.layer.reset!();
      expect(ctx.getFeatureData()).toHaveLength(0);
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(0);
    });

    it("clears fallback quads when panning away, hiding, clearing, or exiting", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);

      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);

      // Hide layer -> clears fallbacks.
      ctx.layer.visible(false);
      expect(ctx.getFeatureData()).toHaveLength(0);

      // Show layer again -> recomputes fallback on _update.
      ctx.layer.visible(true);
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);

      // clear() drops active fallbacks.
      ctx.layer.clear!();
      expect(ctx.getFeatureData()).toHaveLength(0);

      // Re-establish then _exit() deletes the fallback feature cleanly.
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);
      ctx.layer._exit!();
      expect(ctx.getFeatureData()).toHaveLength(0);
      expect(ctx.layer.deleteFeature).toHaveBeenCalledWith(ctx.quadFeature);
    });

    it("is a safe no-op on lightweight mock layers without GeoJS feature APIs", () => {
      const mockLayer = {
        visible: vi.fn(),
        draw: vi.fn(),
        reset: vi.fn(),
      } as any;
      expect(() => attachAnnotationOverviewFallback(mockLayer)).not.toThrow();
    });
  });
});
