import { ITileMeta } from "@/store/GirderAPI";
import {
  IGeoJSOsmLayer,
  IGeoJSQuad,
  IQuadInformation,
  ProgressType,
} from "@/store/model";
import progressStore from "@/store/progress";

export const MAX_CONCURRENT_QUAD_LOADS = 4;

interface IQuadLoadWaiter {
  resolve: (acquired: boolean) => void;
  isAborted: () => boolean;
}

// Shared concurrency limiter across all concurrent setFrameQuad calls so
// multi-channel warmup stays below the HTTP/1.1 per-origin connection cap
// and leaves connections free for foreground tiles and API calls.
let activeQuadLoads = 0;
const quadLoadWaiters: IQuadLoadWaiter[] = [];

// Track active cancel callbacks per layer so re-invoking setFrameQuad on a
// layer or tearing down the layer immediately aborts its queued/in-flight work.
const activeQuadCancels = new WeakMap<IGeoJSOsmLayer, () => void>();

function acquireQuadLoadSlot(isAborted: () => boolean): Promise<boolean> {
  if (isAborted()) {
    return Promise.resolve(false);
  }
  if (activeQuadLoads < MAX_CONCURRENT_QUAD_LOADS) {
    activeQuadLoads += 1;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    quadLoadWaiters.push({ resolve, isAborted });
  });
}

function releaseQuadLoadSlot(): void {
  while (quadLoadWaiters.length > 0) {
    const next = quadLoadWaiters.shift()!;
    if (next.isAborted()) {
      next.resolve(false);
      continue;
    }
    // Transfer the active slot directly to the next live waiter so
    // activeQuadLoads never drops below the cap while waiters are queued.
    next.resolve(true);
    return;
  }
  activeQuadLoads = Math.max(0, activeQuadLoads - 1);
}

function evictAbortedWaiters(): void {
  for (let i = quadLoadWaiters.length - 1; i >= 0; i -= 1) {
    if (quadLoadWaiters[i].isAborted()) {
      const [removed] = quadLoadWaiters.splice(i, 1);
      removed.resolve(false);
    }
  }
}

export function cancelFrameQuad(
  layer: IGeoJSOsmLayer | null | undefined,
): void {
  if (!layer) {
    return;
  }
  const cancel = activeQuadCancels.get(layer);
  if (cancel) {
    activeQuadCancels.delete(layer);
    cancel();
  }
}

export interface ISetQuadStatusOptions {
  progress: (status: ISetQuadStatus) => void;
  adjustMinLevel: boolean;
  crossOrigin: string;
  redrawOnFirstLoad: boolean;
}

export interface ISetQuadStatus {
  tileinfo: ITileMeta;
  options: ISetQuadStatusOptions;
  images: HTMLImageElement[];
  src: string[];
  quads: (IGeoJSQuad & { image?: HTMLImageElement })[];
  frames: number[];
  framesToIdx: { [frame: number]: number };
  loadedCount: number;
  totalToLoad: number;
  loaded: boolean;
  frame?: number;
  minLevel?: number;
}

/**
 * Given metadata on a tile source, a GeoJS tileLayer,  and a set of options,
 * add a function to the layer `setFrameQuad(<frame>)` that will, if possible,
 * set the baseQuad to a cropped section of an image that contains excerpts of
 * all frames.
 *
 * @param {object} tileinfo The metadata of the source image.  This expects
 *   ``sizeX`` and ``sizeY`` to be the width and height of the image and
 *   ``frames`` to contain a list of the frames of the image or be undefined if
 *   there is only one frame.
 * @param {geo.tileLayer} layer The GeoJS layer to add the function to.  This
 *   is also used to get a maximal texture size if the layer is a webGL
 *   layer.
 * @param {object} quadInformation Informations from
 *   ILayerStackImage["baseQuadOptions"]
 * @param {object} partialOptions Additional options for the function.
 * @param {number} [partialOptions.adjustMinLevel=true] If truthy, adjust the
 *   tile layer's minLevel after the quads are loaded.
 * @param {string} [partialOptions.crossOrigin="anonymous"] If specified, use
 *   this as the crossOrigin policy for images.
 * @param {string} [partialOptions.progress] If specified, a function to call
 *   whenever a texture image is loaded.
 * @param {boolean} [partialOptions.redrawOnFirstLoad=true] If truthy, redraw
 *   the layer after the base quad is first loaded if a frame value has been
 *   set.
 */
export default function setFrameQuad(
  tileinfo: ITileMeta,
  layer: IGeoJSOsmLayer,
  quadInformation: IQuadInformation,
  partialOptions: Partial<ISetQuadStatusOptions>,
) {
  if (!tileinfo || !tileinfo.sizeX || !tileinfo.sizeY) {
    return;
  }
  cancelFrameQuad(layer);
  // Recompute maxTextureSize in quadInformation.queryParameters
  const renderer = layer.renderer();
  const maxTextureSize = Math.min(
    ...([
      16384,
      quadInformation.queryParameters.maxTextureSize,
      renderer?._maxTextureSize,
      renderer?.constructor._maxTextureSize,
    ].filter((x) => x !== undefined) as number[]),
  );
  const maxTexQuadInformation: IQuadInformation = {
    ...quadInformation,
    queryParameters: { ...quadInformation.queryParameters, maxTextureSize },
  };
  // Default options
  const options: ISetQuadStatusOptions = {
    progress: () => {},
    adjustMinLevel: true,
    crossOrigin: "use-credentials",
    redrawOnFirstLoad: true,
    ...partialOptions,
  };
  const status: ISetQuadStatus = {
    tileinfo,
    options,
    images: [],
    src: [],
    quads: [],
    frames: [],
    framesToIdx: {},
    loadedCount: 0,
    totalToLoad: 0,
    loaded: false,
  };
  layer.setFrameQuad = function (frame) {
    const idx = status.framesToIdx[frame];
    if (idx !== undefined && status.loaded) {
      layer.baseQuad = { ...status.quads[idx] };
    }
    status.frame = frame;
  };
  layer.setFrameQuad.status = status;
  return loadImages(options, maxTexQuadInformation, status, layer);
}

async function loadImages(
  options: ISetQuadStatusOptions,
  quadInformation: IQuadInformation,
  status: ISetQuadStatus,
  layer: IGeoJSOsmLayer,
) {
  let aborted = false;
  const cancel = () => {
    aborted = true;
    evictAbortedWaiters();
  };
  activeQuadCancels.set(layer, cancel);

  let progressId: string | null = null;
  try {
    // Get quad info and update status
    const data = await quadInformation.restRequest({
      type: "GET",
      url: `${quadInformation.restUrl}/tile_frames/quad_info`,
      data: quadInformation.queryParameters,
    });
    if (aborted) {
      return status;
    }
    status.quads = data.quads;
    status.frames = data.frames;
    status.framesToIdx = data.framesToIdx;
    status.totalToLoad = data.src.length;

    const firstFrame = status.frames?.[0];
    const channel =
      (firstFrame !== undefined
        ? status.tileinfo.frames?.[firstFrame]?.Channel
        : undefined) ?? "channel";
    progressId = await progressStore.create({
      type: ProgressType.QUADTILE_CACHE,
      title: `Optimizing ${channel}`,
    });
    if (aborted) {
      return status;
    }
    const activeProgressId = progressId;

    const loadSingleImage = async (idx: number) => {
      const acquired = await acquireQuadLoadSlot(() => aborted);
      if (!acquired) {
        return;
      }
      try {
        if (aborted) {
          return;
        }
        const img = new Image();

        // Set the created image in images array and quads array
        status.images[idx] = img;
        for (let qidx = 0; qidx < data.quads.length; qidx += 1) {
          if (data.quadsToIdx[qidx] === idx) {
            status.quads[qidx].image = img;
          }
        }

        // Cross origin option
        if (
          quadInformation.baseUrl.indexOf(":") >= 0 &&
          quadInformation.baseUrl.indexOf("/") ===
            quadInformation.baseUrl.indexOf(":") + 1
        ) {
          img.crossOrigin = options.crossOrigin;
        }

        // Compute the src and set the img's src
        const paramsObj: { [key: string]: number | boolean | string } =
          data.src[idx];
        const params = Object.entries(paramsObj)
          .map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v))
          .join("&");
        const src = `${quadInformation.baseUrl}/tile_frames?` + params;
        status.src[idx] = src;

        // Wait for the image to load
        await new Promise<void>((resolve) => {
          const finish = () => {
            img.onload = null;
            img.onerror = null;
            resolve();
          };
          img.onload = finish;
          img.onerror = finish;
          img.src = src;
        });
      } finally {
        releaseQuadLoadSlot();
      }
      if (aborted) {
        return;
      }
      status.loadedCount += 1;
      await progressStore.update({
        id: activeProgressId,
        progress: status.loadedCount,
        total: data.src.length,
      });
    };

    await progressStore.update({
      id: activeProgressId,
      progress: 0,
      total: data.src.length,
    });
    if (aborted) {
      return status;
    }

    // Load texture atlas images with bounded concurrency
    let nextIdx = 0;
    const runWorker = async () => {
      try {
        while (!aborted && nextIdx < data.src.length) {
          const idx = nextIdx;
          nextIdx += 1;
          await loadSingleImage(idx);
        }
      } catch (err) {
        aborted = true;
        evictAbortedWaiters();
        throw err;
      }
    };
    const workerCount = Math.min(MAX_CONCURRENT_QUAD_LOADS, data.src.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (aborted) {
      return status;
    }

    // Done loading all images
    status.loaded = true;
  } finally {
    if (activeQuadCancels.get(layer) === cancel) {
      activeQuadCancels.delete(layer);
    }
    if (progressId) {
      await progressStore.complete(progressId);
    }
  }

  if (aborted) {
    return status;
  }

  // Adjust min level of the layer
  if (
    options.adjustMinLevel &&
    layer._options?.minLevel !== undefined &&
    status.minLevel !== undefined &&
    status.minLevel > layer._options.minLevel
  ) {
    const layerMax = layer._options.maxLevel;
    layer._options.minLevel =
      layerMax !== undefined
        ? Math.min(layerMax, status.minLevel)
        : status.minLevel;
  }

  // Set frame quad if a call to setFrameQuad has been made while loading
  if (status.frame !== undefined) {
    layer.setFrameQuad?.(status.frame);
    if (options.redrawOnFirstLoad) {
      layer.draw();
    }
  }
  return status;
}
