import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setFrameQuad, {
  cancelFrameQuad,
  ISetQuadStatusOptions,
  MAX_CONCURRENT_QUAD_LOADS,
} from "./setFrameQuad";
import { IGeoJSOsmLayer, IQuadInformation, ProgressType } from "@/store/model";
import { ITileMeta } from "@/store/GirderAPI";

const mockProgressCreate = vi.fn();
const mockProgressUpdate = vi.fn();
const mockProgressComplete = vi.fn();

vi.mock("@/store/progress", () => ({
  default: {
    create: (...args: unknown[]) => mockProgressCreate(...args),
    update: (...args: unknown[]) => mockProgressUpdate(...args),
    complete: (...args: unknown[]) => mockProgressComplete(...args),
  },
}));

class FakeImage {
  static instances: FakeImage[] = [];
  static inFlight = 0;
  static maxInFlight = 0;

  crossOrigin: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  handlersAttachedBeforeSrc = false;
  private _src = "";
  private settled = false;

  constructor() {
    FakeImage.instances.push(this);
  }

  get src() {
    return this._src;
  }

  set src(value: string) {
    this.handlersAttachedBeforeSrc =
      typeof this.onload === "function" && typeof this.onerror === "function";
    this._src = value;
    FakeImage.inFlight += 1;
    if (FakeImage.inFlight > FakeImage.maxInFlight) {
      FakeImage.maxInFlight = FakeImage.inFlight;
    }
  }

  triggerLoad() {
    if (!this.settled) {
      this.settled = true;
      FakeImage.inFlight -= 1;
    }
    this.onload?.();
  }

  triggerError() {
    if (!this.settled) {
      this.settled = true;
      FakeImage.inFlight -= 1;
    }
    this.onerror?.();
  }

  static reset() {
    FakeImage.instances = [];
    FakeImage.inFlight = 0;
    FakeImage.maxInFlight = 0;
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeTileInfo(channelName = "DAPI", frameCount = 12): ITileMeta {
  return {
    sizeX: 1024,
    sizeY: 1024,
    tileWidth: 256,
    tileHeight: 256,
    levels: 4,
    magnification: 20,
    mm_x: 0.001,
    mm_y: 0.001,
    IndexRange: {},
    omeinfo: {} as ITileMeta["omeinfo"],
    channels: [channelName],
    frames: Array.from({ length: frameCount }, (_, i) => ({
      Frame: i,
      Channel: channelName,
    })) as unknown as ITileMeta["frames"],
  };
}

function makeLayer(
  overrides: Partial<IGeoJSOsmLayer> = {},
): IGeoJSOsmLayer & { draw: ReturnType<typeof vi.fn> } {
  const draw = vi.fn();
  return {
    renderer: () => ({
      _maxTextureSize: 8192,
      constructor: { _maxTextureSize: 8192 },
    }),
    draw,
    _options: { minLevel: 0, maxLevel: 5 },
    ...overrides,
  } as unknown as IGeoJSOsmLayer & { draw: ReturnType<typeof vi.fn> };
}

function makeQuadData(srcCount: number, quadsPerSrc = 1) {
  const src = Array.from({ length: srcCount }, (_, idx) => ({
    frames: `${idx * quadsPerSrc}`,
    cache: true,
    label: `atlas ${idx}`,
  }));
  const totalQuads = srcCount * quadsPerSrc;
  const quads = Array.from({ length: totalQuads }, (_, qidx) => ({
    ul: { x: 0, y: 0 },
    lr: { x: 1024, y: 1024 },
    crop: { x: qidx, y: 0, left: 0, right: 1, top: 0, bottom: 1 },
  }));
  const quadsToIdx = Array.from({ length: totalQuads }, (_, qidx) =>
    Math.floor(qidx / quadsPerSrc),
  );
  const frames = Array.from({ length: Math.max(totalQuads, 1) }, (_, i) => i);
  const framesToIdx: Record<number, number> = {};
  for (let qidx = 0; qidx < totalQuads; qidx += 1) {
    framesToIdx[qidx] = qidx;
  }
  return { src, quads, quadsToIdx, frames, framesToIdx };
}

function makeQuadInfo(
  data: ReturnType<typeof makeQuadData>,
  overrides: Partial<IQuadInformation> = {},
): IQuadInformation {
  return {
    baseUrl: "http://localhost:8080/api/v1/item/item1/tiles",
    restUrl: "item/item1/tiles",
    restRequest: vi.fn().mockResolvedValue(data),
    queryParameters: {
      maxTextures: 32,
      maxTextureSize: 4096,
    },
    ...overrides,
  };
}

describe("setFrameQuad", () => {
  beforeEach(() => {
    FakeImage.reset();
    vi.stubGlobal("Image", FakeImage);
    mockProgressCreate.mockReset().mockResolvedValue("progress-1");
    mockProgressUpdate.mockReset().mockResolvedValue(undefined);
    mockProgressComplete.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    // Drain any unsettled images so a failed test never leaves shared semaphore slots held
    mockProgressUpdate.mockResolvedValue(undefined);
    let safety = 0;
    while (FakeImage.inFlight > 0 && safety < 50) {
      safety += 1;
      for (const img of [...FakeImage.instances]) {
        if (img.onload) {
          img.triggerLoad();
        }
      }
      await flushMicrotasks();
    }
    vi.unstubAllGlobals();
  });

  it("loads atlas images with bounded concurrency up to MAX_CONCURRENT_QUAD_LOADS", async () => {
    const data = makeQuadData(8);
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    setFrameQuad(makeTileInfo(), layer, quadInfo, {});
    await flushMicrotasks();

    // First batch of MAX_CONCURRENT_QUAD_LOADS starts concurrently before any resolves
    expect(MAX_CONCURRENT_QUAD_LOADS).toBe(4);
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(layer.setFrameQuad!.status!.loaded).toBe(false);

    // Resolve images one by one and verify pool stays bounded at MAX_CONCURRENT_QUAD_LOADS
    for (let i = 0; i < 4; i += 1) {
      FakeImage.instances[i].triggerLoad();
      await flushMicrotasks();
      expect(FakeImage.instances).toHaveLength(
        MAX_CONCURRENT_QUAD_LOADS + i + 1,
      );
      expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
      expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    }

    // Drain remaining 4 images
    for (let i = 4; i < 8; i += 1) {
      FakeImage.instances[i].triggerLoad();
      await flushMicrotasks();
    }

    expect(FakeImage.instances).toHaveLength(8);
    expect(FakeImage.inFlight).toBe(0);
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(layer.setFrameQuad!.status!.loaded).toBe(true);
    expect(layer.setFrameQuad!.status!.loadedCount).toBe(8);
  });

  it("preserves indices, quad assignments, progress order, and deferred frame draw under out-of-order completion", async () => {
    const data = makeQuadData(6, 2); // 6 atlas images, 12 quads (2 per image)
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    const callOrder: string[] = [];
    mockProgressCreate.mockImplementation(async () => {
      callOrder.push("create");
      return "progress-42";
    });
    mockProgressUpdate.mockImplementation(
      async (payload: { progress: number; total: number }) => {
        callOrder.push(`update:${payload.progress}/${payload.total}`);
      },
    );
    mockProgressComplete.mockImplementation(async () => {
      callOrder.push("complete");
    });

    setFrameQuad(makeTileInfo("GFP", 12), layer, quadInfo, {});
    // Select frame 9 (which belongs to atlas idx 4) before loading finishes
    layer.setFrameQuad!(9);
    expect(layer.baseQuad).toBeUndefined();
    expect(layer.draw).not.toHaveBeenCalled();

    await flushMicrotasks();
    const status = layer.setFrameQuad!.status!;

    expect(mockProgressCreate).toHaveBeenCalledWith({
      type: ProgressType.QUADTILE_CACHE,
      title: "Optimizing GFP",
    });

    // Resolve the first 4 out of order: 3, 1 -> starts 4 and 5
    status.images[3].onload!({} as Event);
    await flushMicrotasks();
    expect(status.loadedCount).toBe(1);
    expect(status.loaded).toBe(false);
    expect(layer.draw).not.toHaveBeenCalled();

    status.images[1].onload!({} as Event);
    await flushMicrotasks();
    expect(status.loadedCount).toBe(2);
    expect(FakeImage.instances).toHaveLength(6);

    // Resolve remaining out of order: 5, 0, 4, 2
    status.images[5].onload!({} as Event);
    await flushMicrotasks();
    status.images[0].onload!({} as Event);
    await flushMicrotasks();
    status.images[4].onload!({} as Event);
    await flushMicrotasks();
    expect(status.loadedCount).toBe(5);
    expect(status.loaded).toBe(false);
    expect(mockProgressComplete).not.toHaveBeenCalled();
    expect(layer.baseQuad).toBeUndefined();

    // Final image completes
    status.images[2].onload!({} as Event);
    await flushMicrotasks();

    expect(status.loaded).toBe(true);
    expect(status.loadedCount).toBe(6);
    expect(status.totalToLoad).toBe(6);

    // Verify exact index mapping for status.images, status.src, and status.quads[qidx].image
    for (let idx = 0; idx < 6; idx += 1) {
      const expectedSrc =
        `http://localhost:8080/api/v1/item/item1/tiles/tile_frames?` +
        `frames=${idx * 2}&cache=true&label=atlas%20${idx}`;
      expect(status.src[idx]).toBe(expectedSrc);
      expect(status.images[idx].src).toBe(expectedSrc);
      expect(status.quads[idx * 2].image).toBe(status.images[idx]);
      expect(status.quads[idx * 2 + 1].image).toBe(status.images[idx]);
    }

    // Verify progressStore.complete runs strictly after all updates
    expect(callOrder).toEqual([
      "create",
      "update:0/6",
      "update:1/6",
      "update:2/6",
      "update:3/6",
      "update:4/6",
      "update:5/6",
      "update:6/6",
      "complete",
    ]);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-42");

    // Deferred setFrameQuad(9) and layer.draw() ran once all images finished
    expect(layer.baseQuad).toEqual(status.quads[9]);
    expect((layer.baseQuad as { image?: HTMLImageElement }).image).toBe(
      status.images[4],
    );
    expect(layer.draw).toHaveBeenCalledTimes(1);
  });

  it("does not hang remaining images when onerror fires on one or more images", async () => {
    const data = makeQuadData(6);
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    setFrameQuad(makeTileInfo(), layer, quadInfo, {});
    layer.setFrameQuad!(0);
    await flushMicrotasks();

    const status = layer.setFrameQuad!.status!;

    // Trigger onerror on idx 1, onload on idx 0, 2, 3
    (status.images[1] as unknown as FakeImage).triggerError();
    await flushMicrotasks();
    expect(FakeImage.instances).toHaveLength(5);

    (status.images[0] as unknown as FakeImage).triggerLoad();
    (status.images[2] as unknown as FakeImage).triggerLoad();
    (status.images[3] as unknown as FakeImage).triggerLoad();
    await flushMicrotasks();
    expect(FakeImage.instances).toHaveLength(6);

    // Trigger onerror on idx 4, onload on idx 5
    (status.images[4] as unknown as FakeImage).triggerError();
    (status.images[5] as unknown as FakeImage).triggerLoad();
    await flushMicrotasks();

    expect(status.loadedCount).toBe(6);
    expect(status.loaded).toBe(true);
    expect(mockProgressComplete).toHaveBeenCalledTimes(1);
    expect(layer.baseQuad).toEqual(status.quads[0]);
    expect(layer.draw).toHaveBeenCalledTimes(1);

    // Every image attached handlers before src and cleared them after load/error settled
    for (const fakeImg of FakeImage.instances) {
      expect(fakeImg.handlersAttachedBeforeSrc).toBe(true);
      expect(fakeImg.onload).toBeNull();
      expect(fakeImg.onerror).toBeNull();
    }
  });

  it("applies crossOrigin only when baseUrl has a scheme with colon-slash", async () => {
    const absData = makeQuadData(2);
    const absLayer = makeLayer();
    const absPromise = setFrameQuad(
      makeTileInfo(),
      absLayer,
      makeQuadInfo(absData),
      {
        crossOrigin: "anonymous",
      },
    );
    await flushMicrotasks();

    expect(absLayer.setFrameQuad!.status!.images[0].crossOrigin).toBe(
      "anonymous",
    );
    expect(absLayer.setFrameQuad!.status!.images[1].crossOrigin).toBe(
      "anonymous",
    );
    FakeImage.instances.forEach((img) => img.triggerLoad());
    await absPromise;

    FakeImage.reset();
    const relData = makeQuadData(2);
    const relLayer = makeLayer();
    const relPromise = setFrameQuad(
      makeTileInfo(),
      relLayer,
      makeQuadInfo(relData, { baseUrl: "/api/v1/item/item1/tiles" }),
      {},
    );
    await flushMicrotasks();

    expect(relLayer.setFrameQuad!.status!.images[0].crossOrigin).toBeNull();
    expect(relLayer.setFrameQuad!.status!.images[1].crossOrigin).toBeNull();
    FakeImage.instances.forEach((img) => img.triggerLoad());
    await relPromise;
  });

  it("waits for all progressStore.update calls to settle before calling progressStore.complete", async () => {
    const data = makeQuadData(2);
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    const pendingUpdates: Array<() => void> = [];
    mockProgressUpdate.mockImplementation(
      (payload: { progress: number }) =>
        new Promise<void>((resolve) => {
          if (payload.progress === 0) {
            resolve();
          } else {
            pendingUpdates.push(resolve);
          }
        }),
    );

    setFrameQuad(makeTileInfo(), layer, quadInfo, {});
    await flushMicrotasks();

    FakeImage.instances[0].triggerLoad();
    FakeImage.instances[1].triggerLoad();
    await flushMicrotasks();

    expect(pendingUpdates).toHaveLength(2);
    expect(mockProgressComplete).not.toHaveBeenCalled();
    expect(layer.setFrameQuad!.status!.loaded).toBe(false);

    // Resolve first update — still waiting for second
    pendingUpdates[0]();
    await flushMicrotasks();
    expect(mockProgressComplete).not.toHaveBeenCalled();

    // Resolve second update — now complete runs
    pendingUpdates[1]();
    await flushMicrotasks();
    expect(layer.setFrameQuad!.status!.loaded).toBe(true);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-1");
  });

  it("completes progress in finally and leaves loaded false if an error occurs while loading", async () => {
    const data = makeQuadData(2);
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    mockProgressUpdate.mockRejectedValueOnce(new Error("store failure"));

    await expect(
      setFrameQuad(makeTileInfo(), layer, quadInfo, {}),
    ).rejects.toThrow("store failure");

    expect(layer.setFrameQuad!.status!.loaded).toBe(false);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-1");
  });

  it("aborts remaining workers without mutating progress when a worker fails mid-load", async () => {
    const data = makeQuadData(6);
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(data);

    mockProgressUpdate
      .mockResolvedValueOnce(undefined) // progress: 0
      .mockRejectedValueOnce(new Error("mid-load update failure")); // progress: 1

    const loadPromise = setFrameQuad(makeTileInfo(), layer, quadInfo, {});
    // Attach rejection handler immediately so it never becomes unhandled
    const rejectionAssertion = expect(loadPromise).rejects.toThrow(
      "mid-load update failure",
    );
    await flushMicrotasks();

    // First batch of 4 workers is in flight
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);

    // First image finishes -> progress: 1 rejects -> aborts pool and completes progress
    FakeImage.instances[0].triggerLoad();
    await rejectionAssertion;

    const status = layer.setFrameQuad!.status!;
    expect(status.loaded).toBe(false);
    expect(status.loadedCount).toBe(1);
    expect(mockProgressComplete).toHaveBeenCalledTimes(1);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-1");
    expect(mockProgressUpdate).toHaveBeenCalledTimes(2);

    // Settle the remaining 3 in-flight sibling images after abort
    FakeImage.instances[1].triggerLoad();
    FakeImage.instances[2].triggerError();
    FakeImage.instances[3].triggerLoad();
    await flushMicrotasks();

    // No new images started, loadedCount unchanged, and no further progress updates
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);
    expect(status.loadedCount).toBe(1);
    expect(status.loaded).toBe(false);
    expect(mockProgressUpdate).toHaveBeenCalledTimes(2);
    expect(mockProgressComplete).toHaveBeenCalledTimes(1);
  });

  it("falls back to default channel title when data.frames is empty or tileinfo.frames is undefined", async () => {
    // Case 1: data.frames is empty
    const emptyFramesData = { ...makeQuadData(0), frames: [] };
    const layer1 = makeLayer();
    await setFrameQuad(
      makeTileInfo("DAPI"),
      layer1,
      makeQuadInfo(emptyFramesData),
      {},
    );
    expect(mockProgressCreate).toHaveBeenLastCalledWith({
      type: ProgressType.QUADTILE_CACHE,
      title: "Optimizing channel",
    });
    expect(layer1.setFrameQuad!.status!.loaded).toBe(true);

    // Case 2: tileinfo.frames is undefined
    const layer2 = makeLayer();
    const tileinfoWithoutFrames = {
      ...makeTileInfo("DAPI"),
      frames: undefined as unknown as ITileMeta["frames"],
    };
    await setFrameQuad(
      tileinfoWithoutFrames,
      layer2,
      makeQuadInfo(makeQuadData(0)),
      {},
    );
    expect(mockProgressCreate).toHaveBeenLastCalledWith({
      type: ProgressType.QUADTILE_CACHE,
      title: "Optimizing channel",
    });
    expect(layer2.setFrameQuad!.status!.loaded).toBe(true);
  });

  it("shares MAX_CONCURRENT_QUAD_LOADS across concurrent setFrameQuad calls", async () => {
    mockProgressCreate
      .mockResolvedValueOnce("progress-A")
      .mockResolvedValueOnce("progress-B");

    const layerA = makeLayer();
    const layerB = makeLayer();
    const promiseA = setFrameQuad(
      makeTileInfo("DAPI"),
      layerA,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemA/tiles",
      }),
      {},
    );
    const promiseB = setFrameQuad(
      makeTileInfo("GFP"),
      layerB,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemB/tiles",
      }),
      {},
    );
    layerA.setFrameQuad!(0);
    layerB.setFrameQuad!(1);
    await flushMicrotasks();

    // Across both concurrent calls, total in-flight images must stay capped at MAX_CONCURRENT_QUAD_LOADS
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);

    // Drain images one at a time and verify peak concurrency never exceeds MAX_CONCURRENT_QUAD_LOADS
    let nextToSettle = 0;
    let sawLayerBStartBeforeLayerAFinished = false;
    while (nextToSettle < 12) {
      expect(FakeImage.inFlight).toBeLessThanOrEqual(MAX_CONCURRENT_QUAD_LOADS);
      expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
      FakeImage.instances[nextToSettle].triggerLoad();
      nextToSettle += 1;
      await flushMicrotasks();
      if (
        !layerA.setFrameQuad!.status!.loaded &&
        layerB.setFrameQuad!.status!.images.length > 0
      ) {
        sawLayerBStartBeforeLayerAFinished = true;
      }
    }

    await Promise.all([promiseA, promiseB]);

    expect(sawLayerBStartBeforeLayerAFinished).toBe(true);
    expect(FakeImage.instances).toHaveLength(12);
    expect(FakeImage.inFlight).toBe(0);
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(layerA.setFrameQuad!.status!.loaded).toBe(true);
    expect(layerA.setFrameQuad!.status!.loadedCount).toBe(6);
    expect(layerB.setFrameQuad!.status!.loaded).toBe(true);
    expect(layerB.setFrameQuad!.status!.loadedCount).toBe(6);
    expect(layerA.draw).toHaveBeenCalledTimes(1);
    expect(layerB.draw).toHaveBeenCalledTimes(1);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-A");
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-B");
  });

  it("releases shared slots without stalling another concurrent call when one call aborts", async () => {
    mockProgressCreate
      .mockResolvedValueOnce("progress-A")
      .mockResolvedValueOnce("progress-B");
    mockProgressUpdate.mockImplementation(
      async (payload: { id: string; progress: number }) => {
        if (payload.id === "progress-A" && payload.progress === 1) {
          throw new Error("layer A update failed");
        }
      },
    );

    const layerA = makeLayer();
    const layerB = makeLayer();
    const promiseA = setFrameQuad(
      makeTileInfo("DAPI"),
      layerA,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemA/tiles",
      }),
      {},
    );
    const rejectionA = expect(promiseA).rejects.toThrow(
      "layer A update failed",
    );
    const promiseB = setFrameQuad(
      makeTileInfo("GFP"),
      layerB,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemB/tiles",
      }),
      {},
    );
    await flushMicrotasks();

    // Layer A holds all 4 slots initially; Layer B's 4 workers are queued
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);

    // Layer A's first image settles -> releases 1 slot to Layer B, then progress: 1 rejects and aborts Layer A
    FakeImage.instances[0].triggerLoad();
    await rejectionA;
    await flushMicrotasks();

    expect(layerA.setFrameQuad!.status!.loaded).toBe(false);
    expect(layerA.setFrameQuad!.status!.loadedCount).toBe(1);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-A");

    // Settle Layer A's remaining 3 in-flight images -> all 4 slots must be freed for Layer B
    FakeImage.instances[1].triggerLoad();
    FakeImage.instances[2].triggerError();
    FakeImage.instances[3].triggerLoad();
    await flushMicrotasks();

    // Layer A did not start any more images (only 4 created), while Layer B now occupies all 4 shared slots
    expect(layerA.setFrameQuad!.status!.loadedCount).toBe(1);
    expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(FakeImage.instances).toHaveLength(4 + MAX_CONCURRENT_QUAD_LOADS);

    // Drain Layer B's 6 images
    for (let i = 4; i < 10; i += 1) {
      FakeImage.instances[i].triggerLoad();
      await flushMicrotasks();
    }
    await promiseB;

    expect(FakeImage.instances).toHaveLength(10); // 4 from A + 6 from B
    expect(FakeImage.inFlight).toBe(0);
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(layerB.setFrameQuad!.status!.loaded).toBe(true);
    expect(layerB.setFrameQuad!.status!.loadedCount).toBe(6);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-B");
  });

  it("evicts a canceled queued layer immediately so a newer layer proceeds first through the shared semaphore", async () => {
    mockProgressCreate
      .mockResolvedValueOnce("progress-blocker")
      .mockResolvedValueOnce("progress-A")
      .mockResolvedValueOnce("progress-B");

    const layerBlocker = makeLayer();
    const layerA = makeLayer();
    const layerB = makeLayer();

    const promiseBlocker = setFrameQuad(
      makeTileInfo("CH0"),
      layerBlocker,
      makeQuadInfo(makeQuadData(4), {
        baseUrl: "http://localhost:8080/api/v1/item/blocker/tiles",
      }),
      {},
    );
    const promiseA = setFrameQuad(
      makeTileInfo("DAPI"),
      layerA,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemA/tiles",
      }),
      {},
    );
    const promiseB = setFrameQuad(
      makeTileInfo("GFP"),
      layerB,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemB/tiles",
      }),
      {},
    );
    layerA.setFrameQuad!(0);
    layerB.setFrameQuad!(0);
    await flushMicrotasks();

    // Blocker holds all 4 slots; Layer A is queued ahead of Layer B
    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);
    expect(layerA.setFrameQuad!.status!.images).toHaveLength(0);
    expect(layerB.setFrameQuad!.status!.images).toHaveLength(0);

    // Cancel queued Layer A -> evicted immediately and progress cleaned up without waiting for blocker
    cancelFrameQuad(layerA);
    await promiseA;

    expect(layerA.setFrameQuad!.status!.loaded).toBe(false);
    expect(layerA.setFrameQuad!.status!.loadedCount).toBe(0);
    expect(layerA.setFrameQuad!.status!.images).toHaveLength(0);
    expect(layerA.draw).not.toHaveBeenCalled();
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-A");

    // Settle blocker's 4 images -> all 4 freed slots go straight to Layer B (0 images started for Layer A)
    for (let i = 0; i < 4; i += 1) {
      FakeImage.instances[i].triggerLoad();
    }
    await promiseBlocker;
    await flushMicrotasks();

    expect(layerA.setFrameQuad!.status!.images).toHaveLength(0);
    expect(layerB.setFrameQuad!.status!.images).toHaveLength(
      MAX_CONCURRENT_QUAD_LOADS,
    );
    expect(FakeImage.inFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);

    // Drain Layer B's 6 images
    for (let i = 4; i < 10; i += 1) {
      FakeImage.instances[i].triggerLoad();
      await flushMicrotasks();
    }
    await promiseB;

    expect(FakeImage.instances).toHaveLength(10); // 4 blocker + 6 Layer B, 0 Layer A
    expect(FakeImage.maxInFlight).toBe(MAX_CONCURRENT_QUAD_LOADS);
    expect(layerB.setFrameQuad!.status!.loaded).toBe(true);
    expect(layerB.setFrameQuad!.status!.loadedCount).toBe(6);
    expect(layerB.draw).toHaveBeenCalledTimes(1);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-B");
  });

  it("stops remaining images on a layer canceled mid-load and hands freed slots to a waiting layer", async () => {
    mockProgressCreate
      .mockResolvedValueOnce("progress-A")
      .mockResolvedValueOnce("progress-B");

    const layerA = makeLayer();
    const layerB = makeLayer();

    const promiseA = setFrameQuad(
      makeTileInfo("DAPI"),
      layerA,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/itemA/tiles",
      }),
      {},
    );
    const promiseB = setFrameQuad(
      makeTileInfo("GFP"),
      layerB,
      makeQuadInfo(makeQuadData(4), {
        baseUrl: "http://localhost:8080/api/v1/item/itemB/tiles",
      }),
      {},
    );
    layerA.setFrameQuad!(0);
    layerB.setFrameQuad!(0);
    await flushMicrotasks();

    expect(FakeImage.instances).toHaveLength(MAX_CONCURRENT_QUAD_LOADS);

    // Cancel Layer A while its first 4 images are in flight
    cancelFrameQuad(layerA);

    // Settle Layer A's 4 in-flight images -> remaining 2 never start, slots go straight to Layer B
    for (let i = 0; i < 4; i += 1) {
      FakeImage.instances[i].triggerLoad();
    }
    await promiseA;
    await flushMicrotasks();

    expect(layerA.setFrameQuad!.status!.loaded).toBe(false);
    expect(layerA.setFrameQuad!.status!.loadedCount).toBe(0);
    expect(layerA.draw).not.toHaveBeenCalled();
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-A");
    expect(FakeImage.instances).toHaveLength(8); // 4 in-flight from A + 4 from B
    expect(FakeImage.inFlight).toBe(4);

    // Drain Layer B's 4 images
    for (let i = 4; i < 8; i += 1) {
      FakeImage.instances[i].triggerLoad();
    }
    await promiseB;

    expect(layerB.setFrameQuad!.status!.loaded).toBe(true);
    expect(layerB.setFrameQuad!.status!.loadedCount).toBe(4);
    expect(layerB.draw).toHaveBeenCalledTimes(1);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-B");
  });

  it("automatically cancels a previous quad load when setFrameQuad is re-invoked on the same layer", async () => {
    mockProgressCreate
      .mockResolvedValueOnce("progress-1")
      .mockResolvedValueOnce("progress-2");

    const layer = makeLayer();
    const firstPromise = setFrameQuad(
      makeTileInfo("DAPI"),
      layer,
      makeQuadInfo(makeQuadData(6), {
        baseUrl: "http://localhost:8080/api/v1/item/old/tiles",
      }),
      {},
    );
    const firstStatus = layer.setFrameQuad!.status!;
    layer.setFrameQuad!(0);
    await flushMicrotasks();

    expect(FakeImage.instances).toHaveLength(4);

    // Re-invoke setFrameQuad on the same layer -> cancels first load
    const secondPromise = setFrameQuad(
      makeTileInfo("GFP"),
      layer,
      makeQuadInfo(makeQuadData(4), {
        baseUrl: "http://localhost:8080/api/v1/item/new/tiles",
      }),
      {},
    );
    const secondStatus = layer.setFrameQuad!.status!;
    layer.setFrameQuad!(0);
    await flushMicrotasks();

    // Settle the 4 already-in-flight images from the first load
    for (let i = 0; i < 4; i += 1) {
      FakeImage.instances[i].triggerLoad();
    }
    await firstPromise;
    await flushMicrotasks();

    expect(firstStatus.loaded).toBe(false);
    expect(firstStatus.loadedCount).toBe(0);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-1");
    expect(layer.draw).not.toHaveBeenCalled();

    // Freed slots start the second load's 4 images (first load's remaining 2 never start)
    expect(FakeImage.instances).toHaveLength(8);
    expect(secondStatus.images).toHaveLength(4);

    for (let i = 4; i < 8; i += 1) {
      FakeImage.instances[i].triggerLoad();
    }
    await secondPromise;

    expect(secondStatus.loaded).toBe(true);
    expect(secondStatus.loadedCount).toBe(4);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-2");
    expect(layer.draw).toHaveBeenCalledTimes(1);
  });

  it("cancels cleanly before restRequest resolves without creating progress or images", async () => {
    let resolveRest!: (value: ReturnType<typeof makeQuadData>) => void;
    const restRequest = vi.fn(
      () =>
        new Promise<ReturnType<typeof makeQuadData>>((resolve) => {
          resolveRest = resolve;
        }),
    );
    const layer = makeLayer();
    const promise = setFrameQuad(
      makeTileInfo("DAPI"),
      layer,
      makeQuadInfo(makeQuadData(4), { restRequest }),
      {},
    );
    layer.setFrameQuad!(0);

    // Cancel synchronously while quad_info request is still pending
    cancelFrameQuad(layer);
    resolveRest(makeQuadData(4));
    await promise;

    expect(mockProgressCreate).not.toHaveBeenCalled();
    expect(FakeImage.instances).toHaveLength(0);
    expect(layer.setFrameQuad!.status!.loaded).toBe(false);
    expect(layer.draw).not.toHaveBeenCalled();
  });

  it("handles empty src list and respects redrawOnFirstLoad=false and adjustMinLevel", async () => {
    const data = makeQuadData(0);
    const layer = makeLayer({ _options: { minLevel: 1, maxLevel: 4 } });
    const quadInfo = makeQuadInfo(data);
    const options: Partial<ISetQuadStatusOptions> = {
      redrawOnFirstLoad: false,
      adjustMinLevel: true,
    };

    setFrameQuad(makeTileInfo(), layer, quadInfo, options);
    const status = layer.setFrameQuad!.status!;
    status.minLevel = 3;
    layer.setFrameQuad!(0);
    await flushMicrotasks();

    expect(status.loaded).toBe(true);
    expect(status.loadedCount).toBe(0);
    expect(mockProgressComplete).toHaveBeenCalledWith("progress-1");
    expect(layer._options!.minLevel).toBe(3);
    expect(layer.draw).not.toHaveBeenCalled();
  });

  it("returns early without attaching setFrameQuad when tileinfo lacks dimensions", () => {
    const layer = makeLayer();
    const quadInfo = makeQuadInfo(makeQuadData(2));
    setFrameQuad({ ...makeTileInfo(), sizeX: 0 }, layer, quadInfo, {});

    expect(layer.setFrameQuad).toBeUndefined();
    expect(quadInfo.restRequest).not.toHaveBeenCalled();
  });
});
