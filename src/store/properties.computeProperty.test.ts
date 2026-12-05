import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  computeProperty: vi.fn(),
  computeProperties: vi.fn(),
  getPropertyValues: vi.fn(),
  addJob: vi.fn(),
  createProgress: vi.fn(),
  completeProgress: vi.fn(),
  createNotification: vi.fn(),
  updateHistograms: vi.fn(),
  findDatasetViews: vi.fn(),
  resolveScalesForDatasets: vi.fn(),
}));

vi.mock("@/store/index", () => ({
  default: {
    dataset: { id: "dataset-1" },
    isLoggedIn: true,
    scales: {},
    propertiesAPI: {
      computeProperty: (...args: any[]) => mocks.computeProperty(...args),
      computeProperties: (...args: any[]) => mocks.computeProperties(...args),
      getPropertyValues: (...args: any[]) => mocks.getPropertyValues(...args),
    },
    scheduleAnnotationBrowserSave: vi.fn(),
    api: {
      findDatasetViews: (...args: any[]) => mocks.findDatasetViews(...args),
      batchResources: async () => ({ folder: {} }),
      cancelJob: vi.fn(),
    },
    resolveScalesForDatasets: (...args: any[]) =>
      mocks.resolveScalesForDatasets(...args),
  },
}));

vi.mock("@/store/annotation", () => ({
  default: {
    annotations: [],
    stubOnlyMode: false,
    visibleAnnotationIds: new Set<string>(),
  },
}));

vi.mock("@/store/jobs", () => ({
  default: {
    addJob: (...args: any[]) => mocks.addJob(...args),
  },
  createProgressEventCallback: () => vi.fn(),
  createErrorEventCallback: () => vi.fn(),
}));

vi.mock("@/store/progress", () => ({
  default: {
    create: (...args: any[]) => mocks.createProgress(...args),
    complete: (...args: any[]) => mocks.completeProgress(...args),
    update: vi.fn(),
    createNotification: (...args: any[]) => mocks.createNotification(...args),
    handleJobProgress: vi.fn(),
  },
}));

vi.mock("@/store/filters", () => ({
  default: {
    updateHistograms: (...args: any[]) => mocks.updateHistograms(...args),
  },
}));

vi.mock("@/utils/log", () => ({
  logError: vi.fn(),
  logWarning: vi.fn(),
}));

vi.mock("geojs", () => ({ default: { util: {} } }));

import properties from "@/store/properties";
import main from "@/store/index";
import type { IAnnotationProperty, IErrorInfoList } from "@/store/model";

const property = {
  id: "property-1",
  name: "Area",
  image: "worker:latest",
  shape: "polygon",
  tags: { tags: [], exclusive: false },
  workerInterface: {},
} as IAnnotationProperty;

function status() {
  return properties.propertyStatuses[property.id];
}

describe("property compute lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    properties.resetPropertyState();
    mocks.createProgress.mockResolvedValue("progress-1");
    mocks.computeProperty.mockResolvedValue({ data: [{ _id: "job-1" }] });
    mocks.computeProperties.mockResolvedValue([
      { propertyId: property.id, jobs: [{ _id: "job-1" }] },
    ]);
    mocks.addJob.mockResolvedValue(true);
    mocks.getPropertyValues.mockResolvedValue({});
    mocks.updateHistograms.mockResolvedValue(undefined);
  });

  it("cleans up and surfaces an API submission failure", async () => {
    mocks.computeProperty.mockRejectedValue(new Error("backend unavailable"));
    const errorInfo: IErrorInfoList = { errors: [] };

    const result = await properties.computeProperty({ property, errorInfo });

    expect(result).toBeNull();
    expect(status()).toMatchObject({ running: false, previousRun: false });
    expect(errorInfo.errors).toEqual([
      expect.objectContaining({
        title: "Property submission failed",
        error: "backend unavailable",
      }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("cleans up and surfaces a response without a job id", async () => {
    mocks.computeProperty.mockResolvedValue({ data: [] });
    const errorInfo: IErrorInfoList = { errors: [] };

    const result = await properties.computeProperty({ property, errorInfo });

    expect(result).toBeNull();
    expect(status()).toMatchObject({ running: false, previousRun: false });
    expect(errorInfo.errors[0]?.error).toContain(
      "did not return a compute job",
    );
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("cleans up and surfaces job tracking failures", async () => {
    mocks.addJob.mockRejectedValue(new Error("websocket failed"));
    const errorInfo: IErrorInfoList = { errors: [] };

    await properties.computeProperty({ property, errorInfo });

    await vi.waitFor(() => expect(status().running).toBe(false));
    expect(status().previousRun).toBe(false);
    expect(errorInfo.errors).toEqual([
      expect.objectContaining({ error: "websocket failed" }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("cleans up and surfaces post-job refresh failures", async () => {
    mocks.getPropertyValues.mockRejectedValue(new Error("refresh failed"));
    const errorInfo: IErrorInfoList = { errors: [] };

    await properties.computeProperty({ property, errorInfo });

    await vi.waitFor(() => expect(status().running).toBe(false));
    expect(status().previousRun).toBe(false);
    expect(errorInfo.errors).toEqual([
      expect.objectContaining({
        title: "Property refresh failed",
        error: "refresh failed",
      }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("marks a successful run complete after refreshing values and histograms", async () => {
    const errorInfo: IErrorInfoList = { errors: [] };

    await properties.computeProperty({ property, errorInfo });

    await vi.waitFor(() => expect(status().running).toBe(false));
    expect(status().previousRun).toBe(true);
    expect(mocks.getPropertyValues).toHaveBeenCalledTimes(1);
    expect(mocks.updateHistograms).toHaveBeenCalledTimes(1);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("surfaces worker failure when job completes unsuccessfully", async () => {
    mocks.addJob.mockResolvedValue(false);
    const errorInfo: IErrorInfoList = { errors: [] };

    await properties.computeProperty({ property, errorInfo });

    await vi.waitFor(() => expect(status().running).toBe(false));
    expect(status().previousRun).toBe(false);
    expect(errorInfo.errors).toEqual([
      expect.objectContaining({
        title: "Property computation failed",
        error: "The worker job did not complete successfully.",
      }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("cleans up batch state when the batch API rejects", async () => {
    mocks.computeProperties.mockRejectedValue(new Error("batch unavailable"));
    const secondProperty = {
      ...property,
      id: "property-2",
      name: "Perimeter",
    };

    const result = await properties.computeProperties([
      property,
      secondProperty,
    ]);

    expect(result).toEqual([]);
    expect(status()).toMatchObject({ running: false, previousRun: false });
    expect(properties.propertyStatuses[secondProperty.id]).toMatchObject({
      running: false,
      previousRun: false,
    });
    expect(status().errorInfo?.errors).toEqual([
      expect.objectContaining({
        title: "Property submission failed",
        error: "batch unavailable",
      }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
    expect(mocks.createNotification).toHaveBeenCalledTimes(1);
  });

  it("cleans up batch state when the server omits a job", async () => {
    mocks.computeProperties.mockResolvedValue([
      { propertyId: property.id, jobs: [] },
    ]);

    const result = await properties.computeProperties([property]);

    expect(result).toEqual([]);
    expect(status()).toMatchObject({ running: false, previousRun: false });
    expect(status().errorInfo?.errors[0]?.error).toContain(
      "did not return a compute job",
    );
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("applies the same cleanup guarantee to batch job tracking failures", async () => {
    mocks.addJob.mockRejectedValue(new Error("subscription failed"));

    await properties.computeProperties([property]);

    await vi.waitFor(() => expect(status().running).toBe(false));
    expect(status().previousRun).toBe(false);
    expect(status().errorInfo?.errors).toEqual([
      expect.objectContaining({ error: "subscription failed" }),
    ]);
    expect(mocks.completeProgress).toHaveBeenCalledWith("progress-1");
  });

  it("does not strand batch state when progress creation fails", async () => {
    mocks.createProgress.mockRejectedValue(new Error("progress store failed"));

    const result = await properties.computeProperties([property]);

    expect(result).toEqual([]);
    expect(status()).toMatchObject({ running: false, previousRun: false });
    expect(status().errorInfo?.errors).toEqual([
      expect.objectContaining({ error: "progress store failed" }),
    ]);
    expect(mocks.computeProperties).not.toHaveBeenCalled();
  });

  it("submits with the pixel size of the dataset it was started on", async () => {
    const store = main as any;
    const scalesA = { pixelSize: { value: 0.00065, unit: "mm" } };
    store.scales = scalesA;
    // The user switches datasets while the run is being set up.
    mocks.createProgress.mockImplementation(async () => {
      store.dataset = { id: "dataset-2" };
      store.scales = { pixelSize: { value: 0.000325, unit: "mm" } };
      return "progress-1";
    });
    try {
      await properties.computeProperties([property]);
      expect(mocks.computeProperties).toHaveBeenCalledWith(
        "dataset-1",
        [property],
        scalesA,
      );
    } finally {
      store.dataset = { id: "dataset-1" };
      store.scales = {};
    }
  });

  it("submits at most 100 properties so the client matches the server limit", async () => {
    const requested = Array.from({ length: 101 }, (_, index) => ({
      ...property,
      id: `property-${index}`,
      name: `Property ${index}`,
    }));
    mocks.computeProperties.mockResolvedValue([]);

    await properties.computeProperties(requested);

    expect(mocks.computeProperties).toHaveBeenCalledWith(
      "dataset-1",
      requested.slice(0, 100),
      {},
    );
  });
});

describe("computePropertyBatch", () => {
  // Two datasets of one collection at different pixel sizes.
  const views = [
    { datasetId: "coarse", configurationId: "c" },
    { datasetId: "fine", configurationId: "c" },
  ];
  const scalesOf = (datasetId: string) => ({
    pixelSize: { value: datasetId === "coarse" ? 0.65 : 0.325, unit: "µm" },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createProgress.mockResolvedValue("progress");
    mocks.findDatasetViews.mockResolvedValue(views);
    mocks.resolveScalesForDatasets.mockImplementation(
      async ({ datasetIds }: { datasetIds: string[] }) =>
        new Map(datasetIds.map((id) => [id, scalesOf(id)])),
    );
    mocks.computeProperty.mockResolvedValue({ data: [{ _id: "job" }] });
    mocks.addJob.mockResolvedValue(true);
  });

  function runBatch() {
    const onComplete = vi.fn();
    return properties
      .computePropertyBatch({
        property,
        configurationId: "c",
        onBatchProgress: vi.fn(),
        onCancel: vi.fn(),
        onComplete,
      })
      .then(() => onComplete);
  }

  it("computes each dataset with its own pixel size", async () => {
    await runBatch();
    expect(mocks.resolveScalesForDatasets).toHaveBeenCalledTimes(1);
    expect(
      mocks.computeProperty.mock.calls.map((call) => [call[1], call[3]]),
    ).toEqual([
      ["coarse", scalesOf("coarse")],
      ["fine", scalesOf("fine")],
    ]);
  });

  it("fails only the dataset whose image file could not be read", async () => {
    // resolveScalesForDatasets leaves an unreadable dataset out.
    mocks.resolveScalesForDatasets.mockResolvedValue(
      new Map([["fine", scalesOf("fine")]]),
    );
    const onComplete = await runBatch();
    expect(mocks.computeProperty.mock.calls.map((call) => call[1])).toEqual([
      "fine",
    ]);
    expect(onComplete).toHaveBeenCalledWith({
      succeeded: 1,
      failed: 1,
      cancelled: 0,
    });
  });

  it("submits nothing when the datasets' pixel sizes cannot be read", async () => {
    mocks.resolveScalesForDatasets.mockRejectedValue(new Error("offline"));
    const onComplete = await runBatch();
    expect(mocks.computeProperty).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith({
      succeeded: 0,
      failed: 2,
      cancelled: 0,
    });
  });
});
