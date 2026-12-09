import { describe, it, expect, vi } from "vitest";
import {
  attachAnnotationOverviewFallback,
  computeAncestorCropRect,
  geojsTileHash,
  tilesOverlap,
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
    bounds: () => ({
      left: x * size,
      top: y * size,
      right: (x + 1) * size,
      bottom: (y + 1) * size,
    }),
    toString: () => geojsTileHash(level, x, y, 0),
  } as unknown as IGeoJSTile & {
    fetched: () => boolean;
    image: HTMLImageElement;
    bounds: () => { left: number; top: number; right: number; bottom: number };
  };
}

function createFakeTileLayer(options?: {
  rendererName?: "webgl" | "canvas";
  zoom?: number;
  maxLevel?: number;
  tileSize?: number;
  range?: { start: { x: number; y: number }; end: { x: number; y: number } };
  tilesAtZoom?: { x: number; y: number };
  tilesMaxBounds?: (level: number) => { x: number; y: number } | null;
  tileCrop?: (tile: IGeoJSTile) => { x: number; y: number } | undefined;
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

  const cacheGetSpy = vi.fn<
    (hash: string, noMove?: boolean) => IGeoJSTile | undefined
  >((hash) => cacheMap.get(hash));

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
      get: cacheGetSpy,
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
    tilesMaxBounds: options?.tilesMaxBounds,
    _tileOffset: () => ({ x: 0, y: 0 }),
    tileCropFromBounds: options?.tileCrop,
    fromLevel: (pt: { x: number; y: number }, level: number) => {
      const scale = Math.pow(2, maxLevel - level);
      return { x: pt.x * scale, y: pt.y * scale };
    },
    fromLocal: (pt: { x: number; y: number }) => ({ x: pt.x, y: -pt.y, z: 0 }),
    _update: vi.fn(),
    _purge: vi.fn((zoom?: number) => {
      // Simulate GeoJS keepLower:false purge removing non-current-level tiles.
      for (const key of Object.keys(activeTiles)) {
        if ((activeTiles[key].index?.level ?? 0) !== zoom) {
          delete activeTiles[key];
        }
      }
    }),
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
    cacheGetSpy,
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

    it("works with real GeoJS tileCropFromBounds calling tile.bounds() and falls back to tilesMaxBounds when target tile is absent", () => {
      // Mirrors GeoJS tileLayer.tileCropFromBounds: calls tile.bounds()!
      const realStyleTileCrop = vi.fn((tile: any) => {
        const b = tile.bounds();
        const maxX = 2816; // 5.5 tiles at 512px -> x=5 crops to 256px
        const maxY = 2688; // 5.25 tiles at 512px -> y=5 crops to 128px
        if (b.right > maxX || b.bottom > maxY) {
          return {
            x: Math.max(0, Math.min(maxX, b.right) - b.left),
            y: Math.max(0, Math.min(maxY, b.bottom) - b.top),
          };
        }
        return undefined;
      });
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 5, y: 5 }, end: { x: 5, y: 5 } },
        tilesMaxBounds: () => ({ x: 2816, y: 2688 }),
        tileCrop: realStyleTileCrop,
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);

      // Case 1: target tile not yet in cache -> uses tilesMaxBounds without calling tileCropFromBounds on a fake object.
      ctx.layer._update!();
      expect(realStyleTileCrop).not.toHaveBeenCalled();
      expect(ctx.getFeatureData()).toHaveLength(1);
      expect(ctx.getFeatureData()[0].crop).toEqual({
        left: 256,
        top: 512 - 320,
        right: 384,
        bottom: 512 - 256,
      });

      // Case 2: real pending GeoJS tile in cache (with .bounds()) -> delegates cleanly to tileCropFromBounds.
      ctx.layer.clear!();
      const pendingTarget = makeFakeTile(4, 5, 5, { fetched: false });
      ctx.cacheMap.set(pendingTarget.toString(), pendingTarget);
      ctx.layer._update!();
      expect(realStyleTileCrop).toHaveBeenCalledWith(pendingTarget);
      expect(ctx.getFeatureData()).toHaveLength(1);
    });

    it("retires overlapping fallbacks when a coarser real tile draws and skips creating fallbacks over finer active tiles", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 5, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedGrandparent = makeFakeTile(2, 1, 1, { fetched: true });
      ctx.cacheMap.set(cachedGrandparent.toString(), cachedGrandparent);

      // Create two z=4 fallbacks inside (3, 2, 2).
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(2);

      // A previously requested z=3 tile (3, 2, 2) finishes and draws over both z=4 footprints -> both fallbacks retire immediately.
      ctx.layer.drawTile!(makeFakeTile(3, 2, 2, { fetched: true }));
      expect(ctx.getFeatureData()).toHaveLength(0);

      // Zoom-out case: finer z=4 active tile is still on screen while z=3 is pending -> do not draw a z=3 fallback over it.
      delete ctx.activeTiles[geojsTileHash(3, 2, 2, 0)];
      const activeChild = makeFakeTile(4, 4, 4, { fetched: true });
      ctx.activeTiles[activeChild.toString()] = activeChild;
      ctx.setZoom(3);
      ctx.setRange({ start: { x: 2, y: 2 }, end: { x: 2, y: 2 } });
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(0);
    });

    it("peeks tile cache with noMove=true so fallback checks never perturb LRU order", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);

      ctx.layer._update!();
      expect(ctx.cacheGetSpy).toHaveBeenCalled();
      for (const call of ctx.cacheGetSpy.mock.calls) {
        expect(call[1]).toBe(true);
      }
      expect(
        tilesOverlap({ level: 4, x: 4, y: 4 }, { level: 3, x: 2, y: 2 }),
      ).toBe(true);
      expect(
        tilesOverlap({ level: 4, x: 4, y: 4 }, { level: 3, x: 3, y: 2 }),
      ).toBe(false);
    });

    it("restores fallbacks and redraws when _purge removes an overlapping ancestor while target tiles are still loading", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      // Ancestor (3, 2, 2) is both cached and active during a rapid zoom to z=4.
      const parentTile = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(parentTile.toString(), parentTile);
      ctx.activeTiles[parentTile.toString()] = parentTile;

      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(0);

      // Earlier batch's `.done()` runs `_purge(4, true)`, removing (3, 2, 2)
      // from `_activeTiles` while (4, 4, 4) is still pending.
      ctx.layer._purge!(4, true);
      expect(ctx.getFeatureData()).toHaveLength(1);
      expect(ctx.getFeatureData()[0].image).toBe(parentTile.image);
      expect(ctx.layer.draw).toHaveBeenCalled();
    });

    it("redraws when clear() removes fallback quads with empty _activeTiles", () => {
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);
      (ctx.layer.draw as any).mockClear();

      // `_activeTiles` is empty, so clear() must force a layer.draw().
      ctx.layer.clear!();
      expect(ctx.getFeatureData()).toHaveLength(0);
      expect(ctx.layer.draw).toHaveBeenCalledTimes(1);
    });

    it("ignores broken HTMLImageElements with naturalWidth=0 and handles null createFeature safely", () => {
      // Null createFeature (GeoJS null-renderer fallback) must not throw.
      const nullCtx = createFakeTileLayer();
      nullCtx.layer.createFeature = vi.fn(() => null);
      expect(() =>
        attachAnnotationOverviewFallback(nullCtx.layer),
      ).not.toThrow();

      // Broken GeoJS Image(512, 512) has complete=true, width=512, naturalWidth=0.
      const ctx = createFakeTileLayer({
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);
      const brokenImg = {
        width: 512,
        height: 512,
        naturalWidth: 0,
        naturalHeight: 0,
        complete: true,
      } as unknown as HTMLImageElement;
      const brokenParent = makeFakeTile(3, 2, 2, {
        fetched: true,
        image: brokenImg,
      });
      ctx.cacheMap.set(brokenParent.toString(), brokenParent);

      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(0);
    });

    it("renders top-down crop and ancestor z on Canvas renderer, skips zoom/rotate events, and prioritizes lower levels in coarse pin eviction", () => {
      const ctx = createFakeTileLayer({
        rendererName: "canvas",
        zoom: 4,
        range: { start: { x: 4, y: 4 }, end: { x: 4, y: 4 } },
      });
      attachAnnotationOverviewFallback(ctx.layer);

      const cachedParent = makeFakeTile(3, 2, 2, { fetched: true });
      ctx.cacheMap.set(cachedParent.toString(), cachedParent);

      // geo_zoom / geo_rotate are ignored before the follow-up pan.
      ctx.layer._update!({ event: { event: "geo_zoom" } });
      expect(ctx.getFeatureData()).toHaveLength(0);

      // Normal update produces top-down Canvas crop and z = ancLevel (no zOffset).
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);
      const quad = ctx.getFeatureData()[0];
      expect(quad.crop).toEqual({
        left: 0,
        top: 0,
        right: 256,
        bottom: 256,
      });
      expect(quad.ul.z).toBe(3);
      expect(quad.zOffset).toBeUndefined();

      // Fill all 40 pinned coarse slots with z=2 tiles, then draw z=0 (0,0)
      // and verify z=0 evicts the first z=2 tile (2,0,0) and serves as the
      // fallback for child (4,0,0) once the LRU cache clears.
      for (let i = 0; i < 40; i += 1) {
        ctx.layer.drawTile!(makeFakeTile(2, i % 8, Math.floor(i / 8)));
      }
      const rootTile = makeFakeTile(0, 0, 0, { fetched: true });
      ctx.layer.drawTile!(rootTile);
      ctx.cacheMap.clear();
      Object.keys(ctx.activeTiles).forEach((k) => delete ctx.activeTiles[k]);
      ctx.setRange({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 } });
      ctx.layer._update!();
      expect(ctx.getFeatureData()).toHaveLength(1);
      expect(ctx.getFeatureData()[0].image).toBe(rootTile.image);
    });
  });
});
