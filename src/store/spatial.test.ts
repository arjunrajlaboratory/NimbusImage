import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchInfo: vi.fn(),
  saveScalesInConfiguration: vi.fn(),
  main: null as any,
}));

vi.mock("@/store/index", async () => {
  const { reactive } = await import("vue");
  mocks.main = reactive({
    dataset: { id: "ds1" } as { id: string } | null,
    configuration: {
      id: "cfg1",
      scales: { pixelSize: { value: 0, unit: "mm" } },
    } as any,
    canEditConfiguration: true,
    datasetCalibratedPixelSize: null as any,
    spatialAPI: { fetchInfo: (...a: any[]) => mocks.fetchInfo(...a) },
    // Mirrors the real action: it assigns into configuration.scales before
    // syncing, and the "write once" guard reads that value back.
    saveScalesInConfiguration: (payload: any) => {
      mocks.saveScalesInConfiguration(payload);
      Object.assign(mocks.main.configuration.scales, payload.scales);
      return Promise.resolve();
    },
  });
  return { default: mocks.main };
});

vi.mock("@/utils/log", () => ({ logError: vi.fn() }));

import spatialStore from "./spatial";

const INFO = {
  datasetId: "ds1",
  itemId: "i",
  fileId: "f",
  schemaVersion: 1,
  nObs: 10,
  nVar: 4,
  obsColumns: [],
  pixelSize: 0.2125,
};

describe("spatial store: the configuration scale pulls from the registry", () => {
  beforeEach(() => {
    mocks.fetchInfo.mockReset().mockResolvedValue(INFO);
    mocks.saveScalesInConfiguration.mockReset();
    mocks.main.dataset = { id: "ds1" };
    mocks.main.canEditConfiguration = true;
    mocks.main.datasetCalibratedPixelSize = null;
    mocks.main.configuration = {
      id: "cfg1",
      scales: { pixelSize: { value: 0, unit: "mm" } },
    };
    spatialStore.setInfo({ datasetId: "", info: null });
  });

  it("writes the registry's microns per pixel when the scale is unset", async () => {
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).toHaveBeenCalledWith({
      scales: { pixelSize: { value: 0.2125, unit: "µm" } },
    });
  });

  it("adopts over a stored null or the legacy 1 m placeholder", async () => {
    // An uncalibrated source used to persist NaN (as null), and a
    // configuration created without tile metadata the 1 m default; neither
    // is a size anyone set.
    for (const pixelSize of [
      { value: null, unit: "mm" },
      { value: 1, unit: "m" },
    ]) {
      mocks.saveScalesInConfiguration.mockReset();
      spatialStore.setInfo({ datasetId: "", info: null });
      mocks.main.configuration.scales.pixelSize = pixelSize;
      await spatialStore.refreshInfo();
      expect(mocks.saveScalesInConfiguration).toHaveBeenCalledWith({
        scales: { pixelSize: { value: 0.2125, unit: "µm" } },
      });
    }
  });

  it("never overwrites a pixel size someone already set", async () => {
    mocks.main.configuration.scales.pixelSize = { value: 0.5, unit: "µm" };
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("does not adopt over a calibrated file's own pixel size", async () => {
    // The dataset already measures with it; a different collection value
    // would only show up as a conflict.
    mocks.main.datasetCalibratedPixelSize = { value: 0.00065, unit: "mm" };
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("does not write for a read-only viewer or a share link", async () => {
    mocks.main.canEditConfiguration = false;
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("does nothing when the table has no pixel size", async () => {
    mocks.fetchInfo.mockResolvedValue({ ...INFO, pixelSize: null });
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("scales the source grid's pixel size through the transcript transform", async () => {
    // The kidney H&E registration: a 90° rotation scaling morphology px by
    // ~0.7754 onto H&E px, so an H&E pixel is ~0.274 µm, not 0.2125.
    mocks.fetchInfo.mockResolvedValue({
      ...INFO,
      transform: [
        [0.0018203078, -0.7754285254, 22442.08],
        [0.7754285254, 0.0018203078, 9171.58],
        [0, 0, 1],
      ],
    });
    await spatialStore.refreshInfo();
    const written =
      mocks.saveScalesInConfiguration.mock.calls[0][0].scales.pixelSize;
    expect(written.value).toBeCloseTo(0.27404, 4);
  });

  it("does not adopt a size from a degenerate transform", async () => {
    mocks.fetchInfo.mockResolvedValue({
      ...INFO,
      transform: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    });
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).not.toHaveBeenCalled();
  });

  it("writes once, not on every refresh", async () => {
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).toHaveBeenCalledTimes(1);
    await spatialStore.refreshInfo();
    expect(mocks.saveScalesInConfiguration).toHaveBeenCalledTimes(1);
  });
});

describe("spatial store: overlapping refreshes", () => {
  beforeEach(() => {
    mocks.fetchInfo.mockReset();
    mocks.main.dataset = { id: "ds1" };
    mocks.main.canEditConfiguration = false;
    spatialStore.setInfo({ datasetId: "", info: null });
    spatialStore.setError(null);
  });

  it("lets only the latest refresh commit, success or failure", async () => {
    let finishOld!: (info: any) => void;
    let failOld!: (error: Error) => void;
    mocks.fetchInfo
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve;
        }),
      )
      .mockResolvedValueOnce({ ...INFO, nObs: 20 })
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          failOld = reject;
        }),
      )
      .mockResolvedValueOnce({ ...INFO, nObs: 30 });
    const older = spatialStore.refreshInfo();
    await spatialStore.refreshInfo(); // e.g. after a table activation
    finishOld({ ...INFO, nObs: 10 });
    await older;
    expect(spatialStore.info?.nObs).toBe(20);

    const failing = spatialStore.refreshInfo();
    await spatialStore.refreshInfo();
    failOld(new Error("offline"));
    await failing;
    expect(spatialStore.info?.nObs).toBe(30);
    expect(spatialStore.error).toBeNull();
    expect(spatialStore.loading).toBe(false);
  });
});
