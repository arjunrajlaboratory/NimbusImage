/**
 * The annotation-worker batch measures each dataset of a collection with
 * that dataset's own pixel size: one collection can hold datasets calibrated
 * at different sizes, so the open dataset's scales are right for it alone.
 * (Its twin, the property batch, is tested in
 * properties.computeProperty.test.ts.)
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  computeAnnotationWithWorker: vi.fn(),
  resolveScalesForDatasets: vi.fn(),
}));

vi.mock("./index", () => ({
  default: {
    isLoggedIn: true,
    dataset: null,
    configuration: { id: "c" },
    layers: [],
    xy: 0,
    z: 0,
    time: 0,
    api: {
      findDatasetViews: vi.fn().mockResolvedValue([
        { datasetId: "coarse", configurationId: "c" },
        { datasetId: "fine", configurationId: "c" },
      ]),
      batchResources: vi.fn().mockResolvedValue({ folder: {} }),
      cancelJob: vi.fn(),
    },
    annotationsAPI: {
      computeAnnotationWithWorker: (...args: any[]) =>
        mocks.computeAnnotationWithWorker(...args),
    },
    resolveScalesForDatasets: (...args: any[]) =>
      mocks.resolveScalesForDatasets(...args),
  },
}));
vi.mock("./sync", () => ({ default: { setSaving: vi.fn() } }));
vi.mock("./jobs", () => ({
  default: { addJob: vi.fn().mockResolvedValue(true) },
  createProgressEventCallback: () => () => {},
  createErrorEventCallback: () => () => {},
}));
vi.mock("./progress", () => ({
  default: {
    create: vi.fn().mockResolvedValue("progress-1"),
    update: vi.fn(),
    complete: vi.fn(),
    handleJobProgress: vi.fn(),
  },
}));
vi.mock("geojs", () => ({
  default: { util: { pointInPolygon: () => false } },
}));
vi.mock("@/tools/creation/templates/AnnotationConfiguration.vue", () => ({}));
vi.mock("@/utils/log", () => ({ logError: vi.fn(), logWarning: vi.fn() }));

import annotationStore from "./annotation";

const scalesOf = (datasetId: string) => ({
  pixelSize: { value: datasetId === "coarse" ? 0.65 : 0.325, unit: "µm" },
});

function runBatch() {
  const onComplete = vi.fn();
  return annotationStore
    .computeAnnotationsWithWorkerBatch({
      tool: { id: "t", name: "Tool", values: { annotation: {} } } as any,
      workerInterface: {},
      configurationId: "c",
      onBatchProgress: vi.fn(),
      onJobProgress: vi.fn(),
      onJobError: vi.fn(),
      onCancel: vi.fn(),
      onComplete,
    })
    .then(() => onComplete);
}

describe("computeAnnotationsWithWorkerBatch", () => {
  beforeEach(() => {
    vi.spyOn(annotationStore, "fetchAnnotations").mockResolvedValue(
      undefined as any,
    );
    mocks.computeAnnotationWithWorker
      .mockReset()
      .mockResolvedValue({ data: [{ _id: "job" }] });
    mocks.resolveScalesForDatasets
      .mockReset()
      .mockImplementation(
        async ({ datasetIds }: { datasetIds: string[] }) =>
          new Map(datasetIds.map((id) => [id, scalesOf(id)])),
      );
  });

  it("runs each dataset's worker with that dataset's own pixel size", async () => {
    await runBatch();
    expect(mocks.resolveScalesForDatasets).toHaveBeenCalledTimes(1);
    expect(
      mocks.computeAnnotationWithWorker.mock.calls.map((call) => [
        call[1].id,
        call[5],
      ]),
    ).toEqual([
      ["coarse", scalesOf("coarse")],
      ["fine", scalesOf("fine")],
    ]);
  });

  it("runs no worker when the datasets' pixel sizes cannot be read", async () => {
    mocks.resolveScalesForDatasets.mockRejectedValue(new Error("offline"));
    const onComplete = await runBatch();
    expect(mocks.computeAnnotationWithWorker).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith({
      succeeded: 0,
      failed: 2,
      cancelled: 0,
    });
  });
});
