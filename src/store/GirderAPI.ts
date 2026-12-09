import {
  RestClientInstance,
  IGirderItem,
  IGirderFolder,
  IGirderSelectAble,
  IGirderUser,
  IGirderFile,
  IGirderAssetstore,
  IGirderLargeImage,
  IGirderApiKey,
  IUPennCollection,
  IGirderLocation,
} from "@/girder";
import {
  configurationBaseKeys,
  copyLayerWithoutPrivateAttributes,
  exampleConfigurationBase,
  IContrast,
  IDataset,
  IConfigurationAccessList,
  IDatasetAccessList,
  IDatasetConfiguration,
  IDatasetConfigurationBase,
  IDatasetView,
  IDatasetViewBase,
  IDisplayLayer,
  IFrameInfo,
  IHistoryEntry,
  IImage,
  IScaleInformation,
  IScales,
  IPixel,
  IPixelMultiLayer,
  newLayer,
  TJobType,
  TUnitLength,
  IDatasetConfigurationCompatibility,
  IJob,
  IUserStorageQuota,
  resolveVisibilityConfig,
  resolveAnnotationOverviewConfig,
} from "@/store/model";
import {
  toStyle,
  ITileOptionsBands,
  mergeHistograms,
  ITileHistogram,
} from "@/store/images";
import progressStore from "@/store/progress";
import { Promise as BluebirdPromise } from "bluebird";
import { AxiosRequestConfig, AxiosResponse, isAxiosError } from "axios";
import { fetchAllPages } from "@/utils/fetch";
import type { TTileEncoding } from "@/utils/displayTileEncoding";
import { stringify } from "qs";
import { logError, logWarning } from "@/utils/log";
import { markRaw } from "vue";
import { inferZStepFromDimensionLabelsUm } from "@/utils/dimensionLabels";
import {
  BATCH_RESOURCES_CHUNK_SIZE,
  MAX_PIXEL_CALIBRATION_DATASETS,
} from "@/store/constants";
import { knownPixelSize, pixelSizeFromTileInfo } from "@/utils/scales";
import { IRawImageData, parseRawTiff } from "@/utils/tiff";

// Modern browsers limit concurrency to a single domain at 6 requests (though
// using HTML 2 might improve that slightly).  For a single layer, if we set
// this to exactly 6, processing in javascript can leave some of the request
// capacity slack.  If it is too great (thousands, for instance), browsers can
// fail.  9 is a balance that is somewhat low but was measured as fast as
// higher values in a limited set of tests.
const HistogramConcurrency: number = 9;

// A raw pixel region of one frame, with the mapping from image coordinates
// to region pixels: regionX = (imageX - left) * scaleX
export interface IRawRegion {
  image: IRawImageData;
  left: number;
  top: number;
  scaleX: number;
  scaleY: number;
}

function toId(item: string | { _id: string }) {
  return typeof item === "string" ? item : item._id;
}

function itemsToResourceObject(items: IGirderSelectAble[]) {
  const resourceObj: { folder: string[]; upenn_collection: string[] } = {
    folder: [],
    upenn_collection: [],
  };
  for (const resource of items) {
    const type = resource._modelType;
    if (type === "folder" || type === "upenn_collection") {
      resourceObj[type].push(resource._id);
    }
  }
  return resourceObj;
}

const BATCH_RESOURCES_CONCURRENCY = 2;

const BATCH_RESOURCE_KINDS = [
  "folder",
  "item",
  "upenn_collection",
  "user",
] as const;

type IBatchResourcesArgs = {
  [kind in (typeof BATCH_RESOURCE_KINDS)[number]]?: string[];
};

interface IBatchResourcesResult {
  folder?: Record<string, IGirderFolder>;
  item?: Record<string, IGirderItem>;
  upenn_collection?: Record<string, IGirderItem>;
  user?: Record<string, IGirderUser>;
}

function mergeBatchKind<K extends keyof IBatchResourcesResult>(
  target: IBatchResourcesResult,
  source: IBatchResourcesResult,
  kind: K,
) {
  if (source[kind]) {
    target[kind] = Object.assign({}, target[kind], source[kind]);
  }
}

// POST dataset_view/set_public. Views and collections owned by other users
// are left unchanged and counted as skipped.
export interface ISetDatasetPublicResult {
  dataset: string;
  public: boolean;
  datasetViewsUpdated: number;
  configurationsUpdated: number;
  datasetViewsSkipped: number;
  configurationsSkipped: number;
}

export default class GirderAPI {
  client: RestClientInstance;

  // markRaw on each cache so Vue's reactive() doesn't intercept Map.get/set
  // with track/trigger calls. Lookups happen on every tile fetch — the
  // overhead adds up. The GirderAPI instance itself stays reactive so
  // `histogramsLoaded` (and any future reactive fields) still work.
  private readonly imageCache = markRaw(new Map<string, HTMLImageElement>());
  private readonly histogramCache = markRaw(
    new Map<string, Promise<ITileHistogram>>(),
  );
  private readonly resolvedHistogramCache = markRaw(
    new Map<string, ITileHistogram>(),
  );
  private readonly configurationUpdateChains = markRaw(
    new Map<string, Promise<IUPennCollection>>(),
  );

  constructor(client: RestClientInstance) {
    this.client = client;
  }

  // Reactive counters used by viewer getters. `histogramsLoaded` is bumped
  // both when a histogram resolves and when caches are invalidated, so
  // computed tile URLs re-evaluate. `histogramCacheRevision` is bumped only
  // on cache invalidation and is recorded on each layer's `_histogram` so
  // `getLayerHistogram` can force a refetch when the revision no longer
  // matches.
  histogramsLoaded = 0;
  histogramCacheRevision = 0;

  baseHistogramOptions: IHistogramOptions = {
    frame: 0,
    bins: 4096,
    width: 2048,
    height: 2048,
    resample: false,
    cache: "none",
  };

  async getResource(
    id: string,
    type: IGirderSelectAble["_modelType"],
  ): Promise<IGirderSelectAble | null> {
    try {
      const response = await this.client.get(`${type}/${id}`);
      const resource = response.data;
      if (resource) {
        resource._modelType = type;
      }
      return response.data;
    } catch (error) {
      // Handle cases where the resource has been deleted or doesn't exist
      if (
        isAxiosError(error) &&
        (error.response?.status === 400 || error.response?.status === 404)
      ) {
        logWarning(`Resource ${type}/${id} not found (may have been deleted)`);
        return null;
      }
      // Handle 401 (Unauthorized) errors - user may not be logged in or doesn't have access
      if (isAxiosError(error) && error.response?.status === 401) {
        logWarning(
          `Resource ${type}/${id} unauthorized (user may not be logged in)`,
        );
        return null;
      }
      // Re-throw other errors
      throw error;
    }
  }

  async getAllUserIds(): Promise<string[]> {
    const result = await this.client.get("user");

    if (result.status !== 200) {
      throw new Error(
        `Could not get a list of all users: ${result.status} ${result.statusText}`,
      );
    }
    const users = result.data;
    return users.map((user: IGirderUser) => user._id);
  }

  getUserPrivateFolder(userId?: string): Promise<IGirderFolder | null> {
    return this.getUserFolder("Private", userId);
  }

  async getUserFolder(
    folderName: string,
    userId?: string,
  ): Promise<IGirderFolder | null> {
    let parentId = userId;
    if (userId === undefined) {
      const me = await this.client.get("user/me");
      const myId = me.data?._id;
      if (myId) {
        parentId = myId;
      } else {
        return null;
      }
    }

    const result = await this.client.get(
      `folder?parentType=user&parentId=${parentId}&name=${folderName}`,
    );
    return result.data.length > 0 ? result.data[0] : null;
  }

  async getAssetstores(): Promise<IGirderAssetstore[]> {
    const response = await this.client.get("user_assetstore");
    return response.data;
  }

  async moveFolderToAssetstore(folderId: string, assetstoreId: string) {
    const response = await this.client.put(
      `user_assetstore/${folderId}/move`,
      null,
      { params: { assetstoreId, ignoreImported: false, progress: true } },
    );
    return response.data;
  }

  moveItems(items: IGirderSelectAble[], folderId: string) {
    const resourceObj = itemsToResourceObject(items);
    return this.client.put("resource/move", null, {
      params: {
        resources: JSON.stringify(resourceObj),
        parentType: "folder",
        parentId: folderId,
      },
    });
  }

  renameItem(renamable: IGirderFolder | IGirderItem, name: string) {
    return this.client.put(`${renamable._modelType}/${renamable._id}`, null, {
      params: { name },
    });
  }

  renameConfiguration(config: IDatasetConfiguration, name: string) {
    return this.client.put(`upenn_collection/${config.id}`, null, {
      params: { name },
    });
  }

  deleteItems(items: IGirderSelectAble[]) {
    const resourceObj = itemsToResourceObject(items);
    return this.client.delete("resource", {
      params: {
        resources: JSON.stringify(resourceObj),
      },
    });
  }

  downloadResource(
    girderDownloadable: IGirderItem | IGirderFile | IGirderFolder,
  ) {
    return this.client
      .get<Blob>(
        `${girderDownloadable._modelType}/${girderDownloadable._id}/download`,
        {
          responseType: "blob",
        },
      )
      .then((r) => r.data);
  }

  async getHistoryEntries(datasetId: string): Promise<IHistoryEntry[]> {
    try {
      const params = { datasetId };
      const response = await this.client.get("history", { params });
      return response.data.map(toHistoryEntry);
    } catch {
      return [];
    }
  }

  generateTiles(itemId: string, force: boolean, localJob: boolean) {
    return this.client.post(`item/${itemId}/tiles`, undefined, {
      params: { force, localJob },
    });
  }

  async getUserJobs(limit: number = 10): Promise<IJob[]> {
    try {
      const response = await this.client.get("job", {
        params: {
          limit,
          offset: 0,
          sort: "created",
          sortdir: -1,
        },
      });
      return response.data;
    } catch {
      logError("Failed to fetch user jobs");
      return [];
    }
  }

  async getJobInfo(jobId: string): Promise<IJob | null> {
    try {
      const response = await this.client.get(`job/${jobId}`);
      return response.data;
    } catch {
      logError(`Failed to fetch job info for job ${jobId}`);
      return null;
    }
  }

  removeLargeImageForItem(itemId: string) {
    return this.client.delete(`item/${itemId}/tiles`);
  }

  async createLargeImage(item: IGirderItem): Promise<any> {
    const url = `item/${item._id}/tiles`;
    return this.client.post(url, {
      fileId: item.largeImage?.fileId || undefined,
      notify: true,
    });
  }

  uploadJSONFile(
    name: string,
    content: string,
    parentId: string,
    parentType: "folder" | "item" = "folder",
  ) {
    const blob = new Blob([content], { type: "application/json" });
    return this.client.post(
      `file?parentId=${parentId}&parentType=${parentType}&name=${name}&size=${blob.size}`,
      blob,
      {
        headers: {
          "Content-Type": "text/plain",
        },
      },
    );
  }

  tileTemplateUrl(
    image: IImage,
    color: string,
    contrast: IContrast,
    hist: any,
    layer: IDisplayLayer | null,
    ds: IDataset | null,
    authToken?: string | null,
    encoding: TTileEncoding = "PNG",
  ): string | undefined {
    if (hist === null) {
      return;
    }
    const url = new URL(
      `${this.client.apiRoot}/item/${toId(image.item)}/tiles/zxy`,
    );
    if (encoding === "JPEG") {
      // Display tiles are opaque (edge=crop, black-to-color palette), so JPEG at
      // q=90 with 4:4:4 subsampling avoids chroma subsampling bleed while cutting encode CPU and bytes.
      url.searchParams.set("encoding", "JPEG");
      url.searchParams.set("jpegQuality", "90");
      url.searchParams.set("jpegSubsampling", "0");
    } else {
      url.searchParams.set("encoding", "PNG");
    }
    const style = <ITileOptionsBands>(
      toStyle(color, contrast, hist, layer, ds, image)
    );
    if (
      !style.bands ||
      style.bands.length <= 1 ||
      style.bands[0].frame === undefined
    ) {
      url.searchParams.set("frame", image.frameIndex.toString());
    }
    url.searchParams.set("style", JSON.stringify(style));
    url.searchParams.set("edge", "crop");
    if (authToken) {
      url.searchParams.set("token", authToken);
    }
    return url.href.replace("tiles/zxy", "tiles/zxy/{z}/{x}/{y}");
  }

  /**
   * Each dataset's file calibration (the pixel size of its current image's
   * tile metadata), or null for an uncalibrated file, in one request. A
   * dataset the caller cannot read is left out.
   */
  // "unreadable": the dataset's image file could not be opened, so its pixel
  // size is unknown (unlike null, an uncalibrated file).
  async getPixelCalibrations(
    datasetIds: string[],
  ): Promise<
    Record<string, IScaleInformation<TUnitLength> | null | "unreadable">
  > {
    const calibrations: Record<
      string,
      IScaleInformation<TUnitLength> | null | "unreadable"
    > = {};
    for (
      let start = 0;
      start < datasetIds.length;
      start += MAX_PIXEL_CALIBRATION_DATASETS
    ) {
      const response = await this.client.post("dataset/pixel_calibrations", {
        datasetIds: datasetIds.slice(
          start,
          start + MAX_PIXEL_CALIBRATION_DATASETS,
        ),
      });
      for (const [datasetId, calibration] of Object.entries(
        response.data as Record<
          string,
          IScaleInformation<TUnitLength> | { error: string } | null
        >,
      )) {
        calibrations[datasetId] =
          calibration && "error" in calibration
            ? "unreadable"
            : knownPixelSize(calibration);
      }
    }
    return calibrations;
  }

  getTiles(item: string | IGirderItem): Promise<ITileMeta> {
    return this.client.get(`item/${toId(item)}/tiles`).then((r) => r.data);
  }

  // Tile metadata plus slim internal metadata for up to 100 items of a
  // dataset folder in one request; see `dataset/:id/source_metadata`.
  getSourceMetadata(
    datasetId: string,
    itemIds: string[],
  ): Promise<ISourceMetadataEntry[]> {
    return this.client
      .get(`dataset/${datasetId}/source_metadata`, {
        params: { itemIds: JSON.stringify(itemIds) },
      })
      .then((r) => r.data);
  }

  private getHistogram(
    item: string | IGirderItem,
    options: Partial<IHistogramOptions> = {},
  ): Promise<ITileHistogram> {
    const params: Readonly<IHistogramOptions> = {
      ...this.baseHistogramOptions,
      ...options,
    };

    return this.client
      .get(`item/${toId(item)}/tiles/histogram`, { params })
      .then((r) => r.data[0]); // TODO deal with multiple channel data
  }

  async getPixelValue(
    image: IImage,
    geoX: number,
    geoY: number,
  ): Promise<IPixel> {
    if (geoX < 0 || geoY < 0) {
      return {};
    }
    const left = Math.floor(geoX);
    const top = Math.floor(geoY);
    const frame = image.frameIndex;
    const params = { left, top, frame };
    const itemId = toId(image.item);
    const response = await this.client.get(`item/${itemId}/tiles/pixel`, {
      params,
    });
    return response.data;
  }

  async getPixelValuesForAllLayers(
    itemId: string,
    geoX: number,
    geoY: number,
    frameIndices: number[],
  ): Promise<IPixelMultiLayer[]> {
    if (geoX < 0 || geoY < 0 || frameIndices.length === 0) {
      return [];
    }
    const left = Math.floor(geoX);
    const top = Math.floor(geoY);
    const frameList = frameIndices.join(",");
    const params = { left, top, frameList };
    const response = await this.client.get(`item/${itemId}/tiles/pixel`, {
      params,
    });
    return response.data;
  }

  /**
   * Fetch the raw (unstyled) pixel values of a rectangular region of one
   * frame as a typed array, along with the mapping from image coordinates to
   * the returned region pixels. The output is capped at maxDim pixels per
   * side; larger regions are downsampled by the server.
   */
  async getRawRegion(
    itemId: string,
    frame: number,
    region: { left: number; top: number; right: number; bottom: number },
    maxDim: number,
  ): Promise<IRawRegion | null> {
    const regionWidth = region.right - region.left;
    const regionHeight = region.bottom - region.top;
    if (regionWidth <= 0 || regionHeight <= 0) {
      return null;
    }
    const scale = Math.min(1, maxDim / Math.max(regionWidth, regionHeight));
    const params: { [key: string]: number } = { ...region, frame };
    if (scale < 1) {
      params.width = Math.round(regionWidth * scale);
      params.height = Math.round(regionHeight * scale);
    }
    // Not tiles/region: its TIFF encoding divides 16-bit samples down to 8
    const response = await this.client.get(`item/${itemId}/raw_region`, {
      params,
      responseType: "arraybuffer",
    });
    const image = parseRawTiff(response.data);
    return {
      image,
      left: region.left,
      top: region.top,
      // Use the actual returned size: the server preserves the aspect ratio,
      // so the effective scale can differ slightly from the requested one
      scaleX: image.width / regionWidth,
      scaleY: image.height / regionHeight,
    };
  }

  async getItems(folderId: string): Promise<IGirderItem[]> {
    const baseConfig: AxiosRequestConfig = {
      params: {
        folderId,
      },
    };
    const pages = await fetchAllPages(this.client, "item", baseConfig);
    return pages.flat();
  }

  async getFolders(
    parentId: string,
    parentType: string = "folder",
  ): Promise<IGirderFolder[]> {
    const baseConfig: AxiosRequestConfig = {
      params: {
        parentId,
        parentType,
      },
    };
    const pages = await fetchAllPages(this.client, "folder", baseConfig);
    return pages.flat();
  }

  getImages(folderId: string): Promise<IGirderItem[]> {
    return this.getItems(folderId).then((items) =>
      items.filter((d) => d.largeImage),
    );
  }

  deleteLargeImage(largeImage: IGirderLargeImage) {
    return this.client.delete(`/item/${largeImage._id}`);
  }

  createDatasetView(datasetViewBase: IDatasetViewBase) {
    return this.client
      .post("dataset_view", datasetViewBase)
      .then((r) => asDatasetView(r.data));
  }

  async getSnapshotImage(url: URL, signal?: AbortSignal): Promise<ArrayBuffer> {
    const response = await this.client.get<ArrayBuffer>(url.href, {
      responseType: "arraybuffer",
      signal,
    });
    if (response.data.byteLength === 0) {
      throw new Error("Snapshot crop contains no image data.");
    }
    return response.data;
  }

  getDatasetView(id: string) {
    return this.client
      .get(`dataset_view/${id}`)
      .then((r) => asDatasetView(r.data));
  }

  deleteDatasetView(id: string) {
    return this.client.delete(`dataset_view/${id}`);
  }

  updateDatasetView(datasetView: Partial<IDatasetView> & { id: string }) {
    return this.client.put(`dataset_view/${datasetView.id}`, datasetView);
  }

  async findDatasetViews(options?: {
    datasetId?: string;
    configurationId?: string;
    datasetIds?: string[];
    configurationIds?: string[];
  }) {
    // Use POST for bulk requests, GET for single requests
    const hasBulkParams = options?.datasetIds || options?.configurationIds;

    if (hasBulkParams) {
      // Use POST with body for bulk requests (READ OPERATION)
      // NOTE: This is a POST endpoint for technical reasons (large arrays),
      // but it only performs read operations - no data is modified
      const response = await this.client.post("dataset_view/bulk_find", {
        datasetIds: options?.datasetIds,
        configurationIds: options?.configurationIds,
      });
      return response.data.map(asDatasetView);
    } else {
      // Use GET with query params for single requests (backward compatibility)
      const pages = await fetchAllPages(this.client, "dataset_view", {
        params: {
          sort: "lastViewed",
          ...options,
        },
      });
      const datasetViews: IDatasetView[] = [];
      for (const page of pages) {
        for (const data of page) {
          datasetViews.push(asDatasetView(data));
        }
      }
      return datasetViews;
    }
  }

  async getRecentDatasetViews(
    limit: number,
    offset: number = 0,
    currentUserOnly: boolean = false,
  ) {
    const formData: AxiosRequestConfig = {
      params: {
        limit,
        offset,
        sort: "lastViewed",
        sortdir: -1,
        ...(currentUserOnly ? { currentUserOnly: true } : {}),
      },
    };
    const response = await this.client.get("dataset_view", formData);
    return (response.data as any[]).map(asDatasetView);
  }

  // Bulk map dataset and configuration relationships
  async mapDatasetViews(args: {
    datasetIds?: string[];
    configurationIds?: string[];
    includeNames?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<
    Array<{
      datasetId: string;
      configurationId: string;
      datasetName?: string;
      configurationName?: string;
    }>
  > {
    const response = await this.client.post("dataset_view/map", args);
    return response.data;
  }

  // Batch resolve multiple resources (folders, items, collections, users).
  // Lookups larger than the server's per-request cap are split across
  // requests of BATCH_RESOURCES_CHUNK_SIZE ids and merged.
  async batchResources(
    args: IBatchResourcesArgs,
  ): Promise<IBatchResourcesResult> {
    const pairs = BATCH_RESOURCE_KINDS.flatMap((kind) =>
      [...new Set(args[kind] ?? [])].map((id) => ({ kind, id })),
    );
    const chunks: IBatchResourcesArgs[] = [];
    for (let i = 0; i < pairs.length; i += BATCH_RESOURCES_CHUNK_SIZE) {
      const chunk: IBatchResourcesArgs = {};
      for (const { kind, id } of pairs.slice(
        i,
        i + BATCH_RESOURCES_CHUNK_SIZE,
      )) {
        (chunk[kind] ??= []).push(id);
      }
      chunks.push(chunk);
    }
    try {
      // Each chunk is a full-size request; keep at most two in flight.
      const responses = await BluebirdPromise.map(
        chunks,
        (chunk) =>
          this.client.post<IBatchResourcesResult>("resource/batch", chunk),
        { concurrency: BATCH_RESOURCES_CONCURRENCY },
      );
      const result: IBatchResourcesResult = {};
      for (const { data } of responses) {
        for (const kind of BATCH_RESOURCE_KINDS) {
          mergeBatchKind(result, data, kind);
        }
      }
      return result;
    } catch (error) {
      // Handle 401 (Unauthorized) errors gracefully - user may not be logged in
      if (isAxiosError(error) && error.response?.status === 401) {
        logWarning(
          "Batch resources request unauthorized (user may not be logged in)",
        );
        // Return empty result instead of throwing
        return {};
      }
      // Re-throw other errors
      throw error;
    }
  }

  // Bulk fetch collections by multiple folder ids
  async getCollectionsByFolders(folderIds: string[]): Promise<IGirderItem[]> {
    const response = await this.client.post("upenn_collection/by_folders", {
      folderIds,
    });
    return response.data;
  }

  /**
   * Share or revoke access to dataset views for a user.
   * @param datasetViews - The dataset views to share
   * @param userMailOrUsername - Email or username of the target user
   * @param accessType - 0 (READ), 1 (WRITE), or -1 to remove access
   * @returns true on success, or an error message string on failure
   */
  async shareDatasetView(
    datasetViews: IDatasetView[],
    userMailOrUsername: string,
    accessType: number,
  ) {
    const datasetViewIds = datasetViews.map((datasetView) => datasetView.id);
    try {
      const response = await this.client.post("dataset_view/share", {
        datasetViewIds,
        userMailOrUsername,
        accessType,
      });
      return response.data as boolean;
    } catch (error) {
      if (isAxiosError(error) && error.response?.data?.message) {
        return error.response.data.message;
      }
      throw error;
    }
  }

  /**
   * Get the current access list for a dataset.
   * Returns users with their access levels and associated configurations.
   * Requires READ access to the dataset.
   */
  async getDatasetAccess(datasetId: string): Promise<IDatasetAccessList> {
    const response = await this.client.get(`dataset_view/access/${datasetId}`);
    return response.data;
  }

  /**
   * Get the current access list for a configuration.
   * Returns users with their access levels and associated datasets.
   * Requires READ access to the configuration.
   */
  async getConfigurationAccess(
    configurationId: string,
  ): Promise<IConfigurationAccessList> {
    const response = await this.client.get(
      `dataset_view/configuration_access/${configurationId}`,
    );
    return response.data;
  }

  async setDatasetPublic(
    datasetId: string,
    isPublic: boolean,
  ): Promise<ISetDatasetPublicResult> {
    const response = await this.client.post("dataset_view/set_public", null, {
      params: {
        datasetId,
        public: isPublic,
      },
    });
    return response.data;
  }

  async getCompatibleConfigurations(dataset: IDataset) {
    const compatibility = getDatasetCompatibility(dataset);
    const pages = await fetchAllPages(this.client, "item/query", {
      params: {
        query: JSON.stringify({
          "meta.subtype": "contrastConfiguration",
          "meta.compatibility": compatibility,
        }),
        sort: "updated",
        sortdir: -1,
      },
    });
    const configurations: IDatasetConfiguration[] = [];
    for (const page of pages) {
      for (const data of page) {
        configurations.push(setBaseCollectionValues(data));
      }
    }
    return configurations;
  }

  async getAllConfigurations(
    folderId?: string,
  ): Promise<IDatasetConfiguration[]> {
    try {
      let targetFolderId = folderId;

      // If no folderId provided, try to get user's private folder
      if (!targetFolderId) {
        const privateFolder = await this.getUserPrivateFolder();
        if (privateFolder) {
          targetFolderId = privateFolder._id;
        }
      }

      if (!targetFolderId) {
        logError("No folderId found");
        return [];
      }

      // Fetch collections with folderId
      const response = await this.client.get("upenn_collection", {
        params: {
          folderId: targetFolderId,
          limit: 0, // Get all collections
          sort: "updated",
          sortdir: -1,
        },
      });

      // Convert to IDatasetConfiguration format using the same logic as setBaseCollectionValues
      return response.data.map((item: any) => setBaseCollectionValues(item));
    } catch (error) {
      logError("Failed to fetch all configurations:", error);
      return [];
    }
  }

  createDataset(
    name: string,
    description: string,
    path: IGirderSelectAble,
  ): Promise<IDataset> {
    const data = new FormData();
    data.set("parentType", path._modelType);
    data.set("parentId", path._id);
    data.set("name", name);
    data.set("description", description);
    data.set("reuseExisting", "false");
    data.set(
      "metadata",
      JSON.stringify({
        subtype: "contrastDataset",
        selectedLargeImageId: null,
      }),
    );
    return this.client.post("folder", data).then((r) => asDataset(r.data));
  }

  createFolder(
    name: string,
    parentFolder: IGirderSelectAble,
    metadata: any = {},
  ): Promise<IGirderFolder> {
    const data = new FormData();
    data.set("parentType", parentFolder._modelType);
    data.set("parentId", parentFolder._id);
    data.set("name", name);
    data.set("reuseExisting", "false");

    // First create the folder
    return this.client.post("folder", data).then((response) => {
      const folder = response.data;

      // Then set metadata if provided
      if (Object.keys(metadata).length > 0) {
        return this.client
          .put(`folder/${folder._id}/metadata`, metadata)
          .then(() => folder);
      }

      return folder;
    });
  }

  importDataset(path: IGirderSelectAble): Promise<IDataset> {
    return this.client
      .put(`/folder/${path._id}/metadata`, {
        subtype: "contrastDataset",
      })
      .then((r) => asDataset(r.data));
  }

  async updateDatasetMetadata(
    datasetId: string,
    metadata: Record<string, any>,
  ) {
    // First get existing metadata
    const response = await this.client.get(`folder/${datasetId}`);
    const existingMetadata = response.data.meta || {};

    // Merge existing metadata with new metadata
    const updatedMetadata = {
      ...existingMetadata,
      ...metadata,
    };

    const data = new FormData();
    data.set("id", datasetId);
    data.set("metadata", JSON.stringify(updatedMetadata));

    // Update the dataset metadata
    return this.client.put(`folder/${datasetId}/metadata`, data);
  }

  deleteDataset(dataset: IDataset): Promise<IDataset> {
    // DELETE /resource, not DELETE /folder/:id. Since Girder 5.0.11 the folder
    // endpoint hands deletion to a Celery task on the "local" queue and returns
    // 503 when no worker consumes it; /resource removes the folder in-request
    // through the same Folder().remove(), as the dataset browser (deleteItems)
    // already does.
    return this.client
      .delete("resource", {
        params: { resources: JSON.stringify({ folder: [dataset.id] }) },
      })
      .then(() => dataset);
  }

  async createConfigurationFromBase(
    name: string,
    description: string,
    folderId: string,
    base: IDatasetConfigurationBase,
  ): Promise<IDatasetConfiguration> {
    // Create metadata for the configuration item
    const metadata: { [key: string]: any } = {
      subtype: "contrastConfiguration",
      compatibility: {},
      ...toConfiguationMetadata(base),
    };

    // Create the item
    const data = new FormData();
    data.set("folderId", folderId);
    data.set("name", name);
    data.set("description", description);
    data.set("reuseExisting", "false");
    data.set("metadata", JSON.stringify(metadata));
    const item: IGirderItem = (await this.client.post("upenn_collection", data))
      .data;

    // Create configuration from item and configBase
    return setBaseCollectionValues(item);
  }

  createConfigurationFromDataset(
    name: string,
    description: string,
    folderId: string,
    dataset: IDataset,
    userColors?: { [key: string]: string },
  ) {
    return this.createConfigurationFromBase(
      name,
      description,
      folderId,
      defaultConfigurationBase(dataset, userColors),
    );
  }

  duplicateConfiguration(
    configuration: IDatasetConfiguration,
    folderId: string,
  ) {
    return this.createConfigurationFromBase(
      configuration.name,
      configuration.description,
      folderId,
      configuration,
    );
  }

  updateConfigurationKey(
    config: IDatasetConfiguration,
    key: keyof IDatasetConfigurationBase,
  ): Promise<IUPennCollection> {
    return this.updateConfigurationKeys(config, [key]);
  }

  // Several keys in one request, so a change spanning them (a pixel size and
  // the policy that makes it apply) is saved whole or not at all.
  async updateConfigurationKeys(
    config: IDatasetConfiguration,
    keys: (keyof IDatasetConfigurationBase)[],
  ): Promise<IUPennCollection> {
    // Snapshot the values when the save is requested, then serialize writes
    // for the same configuration key. Metadata updates replace the complete
    // value for that key, so allowing an older request to finish last can
    // discard a newer edit.
    const metadata = toConfiguationMetadata(
      Object.fromEntries(keys.map((key) => [key, config[key]])),
    );
    const queueKeys = keys.map((key) => `${config.id}:${key}`);
    const previousUpdates = queueKeys.map(
      (queueKey) =>
        this.configurationUpdateChains.get(queueKey) ?? Promise.resolve(),
    );
    const update = Promise.all(
      previousUpdates.map((previous) => previous.catch(() => undefined)),
    ).then(async () => {
      const data = new FormData();
      data.set("metadata", JSON.stringify(metadata));
      return (
        await this.client.put(`upenn_collection/${config.id}/metadata`, data)
      ).data as IUPennCollection;
    });
    for (const queueKey of queueKeys) {
      this.configurationUpdateChains.set(queueKey, update);
    }

    try {
      return await update;
    } finally {
      for (const queueKey of queueKeys) {
        if (this.configurationUpdateChains.get(queueKey) === update) {
          this.configurationUpdateChains.delete(queueKey);
        }
      }
    }
  }

  deleteConfiguration(
    config: IDatasetConfiguration,
  ): Promise<IDatasetConfiguration> {
    return this.client
      .delete(`/upenn_collection/${config.id}`)
      .then(() => config);
  }

  getLayerHistogram(images: IImage[]) {
    const key = images.map((i) => `${i.item._id}#${i.frameIndex}`).join(",");
    if (this.histogramCache.has(key)) {
      return this.histogramCache.get(key)!;
    }

    // BluebirdPromise.map is used for concurrency control, but wrap in
    // native Promise so downstream instanceof checks work (e.g. prop validation)
    const promise = Promise.resolve(
      BluebirdPromise.map(
        images,
        (image: IImage) =>
          this.getHistogram(image.item, {
            frame: image.frameIndex,
          }),
        { concurrency: HistogramConcurrency },
      ).then((histograms: ITileHistogram[]) => mergeHistograms(histograms)),
    );
    this.histogramCache.set(key, promise);
    promise.then((hist: ITileHistogram) => {
      this.resolvedHistogramCache.set(key, hist);
      this.histogramsLoaded = this.histogramsLoaded + 1;
      return hist;
    });
    return promise;
  }

  getResolvedLayerHistogram(images: IImage[]) {
    const key = images.map((i) => `${i.item._id}#${i.frameIndex}`).join(",");
    if (this.resolvedHistogramCache.has(key)) {
      return this.resolvedHistogramCache.get(key)!;
    }
    return null;
  }

  flushCaches() {
    this.imageCache.forEach((value) => {
      if (value.src) {
        // clean up blobs
        URL.revokeObjectURL(value.src);
      }
    });
    this.imageCache.clear();
    this.histogramCache.clear();
    this.resolvedHistogramCache.clear();
    this.histogramCacheRevision = this.histogramCacheRevision + 1;
    this.histogramsLoaded = this.histogramsLoaded + 1;
  }

  // Read-only snapshot of cache sizes for memory diagnostics.
  getCacheSizes() {
    return {
      imageCache: this.imageCache.size,
      histogramCache: this.histogramCache.size,
      resolvedHistogramCache: this.resolvedHistogramCache.size,
    };
  }

  scheduleTileFramesComputation(datasetId: string) {
    return this.getImages(datasetId).then((items: IGirderItem[]) => {
      return items.map((item: IGirderItem) => {
        return this.client.get(
          `/item/${item._id}/tiles/tile_frames/quad_info`,
          {
            params: {
              query:
                "style" +
                encodeURIComponent(
                  JSON.stringify({
                    min: "min",
                    max: "max",
                    palette: ["#000000", "#ffffff"],
                  }),
                ) +
                "&cache=true",
              maxTextureSize: 4096,
              maxTextures: 32,
              frameBase: "c",
              frameStride: "c",
              frameGroup: "z",
              frameGroupStride: "auto",
              cache: "schedule",
            },
          },
        );
      });
    });
  }

  async scheduleMaxMergeCache(datasetId: string) {
    const items = await this.getImages(datasetId);
    try {
      // Don't use Promise.all to avoid flooding the backend with requests
      // Process one item at a time
      const responses = [];
      for (const item of items) {
        const response = await this.client.put(
          `/item/${item._id}/cache_maxmerge`,
        );
        responses.push(response);
      }
      for (const response of responses) {
        for (const jobId of response.data.scheduledJobs) {
          await progressStore.trackMaxMergeJob(jobId);
        }
      }
      return responses;
    } catch {
      return null;
    }
  }

  cancelJob(jobId: string) {
    return this.client.put(`/job/${jobId}/cancel`);
  }

  async scheduleHistogramCache(datasetId: string) {
    const largeImageItems = await this.getImages(datasetId);
    const responses = [];

    try {
      // Don't use a Promise.all to avoid flooding the backend with requests
      // Only send one cache request at a time
      for (const imageItem of largeImageItems) {
        const params: IHistogramOptions = {
          ...this.baseHistogramOptions,
          cache: "schedule",
        };
        const response = await this.client.get(
          `item/${imageItem._id}/tiles/histogram`,
          { params },
        );
        responses.push(response);
      }
    } catch {
      return null;
    }

    // TODO: It may be important to run this over all responses, but it's
    // probably not necessary for now, since if we have multiple large images
    // we'll have multiple jobs.
    const jobId = responses[0].data.scheduledJob;
    await progressStore.trackHistogramJob(jobId);
    return responses;
  }

  // The large-image transcode job started for `itemId`, if any, among the
  // most recent ones; throws if the jobs cannot be listed.
  async findTranscodeJob(itemId: string): Promise<IJob | undefined> {
    const response = await this.client.get("job", {
      params: {
        types: JSON.stringify(["large_image_tiff"]),
        limit: 10,
        sort: "created",
        sortdir: -1,
      },
    });
    return (response.data as IJob[]).find((job) => job.meta?.itemId === itemId);
  }

  async findJobs(type: TJobType, statuses: number[]): Promise<any[]> {
    const params = {
      types: JSON.stringify([type]),
      statuses: JSON.stringify(statuses),
    };
    const response = await this.client.get("job", {
      params,
      paramsSerializer: (obj, options) =>
        stringify(obj, {
          ...options,
          encoder: options?.encode,
          encode: !!options?.encode,
        }), // function from qs
    });
    return response.data;
  }

  async uploadFile(
    file: File,
    parentId: string,
    parentType: string = "folder",
  ) {
    return this.client.post(
      `file?parentId=${parentId}&parentType=${parentType}&name=${file.name}&size=${file.size}`,
      file,
      {
        headers: {
          "Content-Type": "application/octet-stream",
        },
      },
    );
  }

  async getUserApiKeys(): Promise<IGirderApiKey[]> {
    try {
      const response = await this.client.get("api_key", {
        params: {
          limit: 50,
          offset: 0,
          sort: "name",
          sortdir: 1,
        },
      });
      return response.data;
    } catch {
      logError("Failed to fetch user API keys");
      return [];
    }
  }

  // Fetch the user's storage usage and quota from the girder-user-quota
  // plugin. `quota` is null when the user has no quota (unlimited storage).
  // Returns null if the quota information cannot be fetched (e.g. the
  // user-quota plugin is not enabled on the backend).
  async getUserStorageQuota(userId: string): Promise<IUserStorageQuota | null> {
    try {
      const response = await this.client.get(`user/${userId}/quota`);
      return {
        used: response.data.size ?? 0,
        quota: response.data.quota?._currentFileSizeQuota ?? null,
      };
    } catch {
      logError("Failed to fetch user storage quota");
      return null;
    }
  }

  async getUserColors(): Promise<{ [key: string]: string }> {
    const response = await this.client.get("user_colors");
    if (response.status !== 200) {
      throw new Error(
        `Could not get user colors: ${response.status} ${response.statusText}`,
      );
    }
    // Extract channelColors from the UserColorPreferences dataclass
    return response.data.channelColors || {};
  }

  async setUserColors(channelColors: { [key: string]: string }): Promise<void> {
    const data = { channelColors };

    const response = await this.client.put("user_colors", data);

    if (response.status !== 200) {
      throw new Error(
        `Could not set user colors: ${response.status} ${response.statusText}`,
      );
    }
  }

  async checkDatasetNameExists(
    name: string,
    parentLocation: IGirderLocation,
  ): Promise<boolean> {
    if (!parentLocation || !("_id" in parentLocation)) {
      return false;
    }

    try {
      const parentType = parentLocation._modelType;
      const parentId = parentLocation._id;
      const result = await this.client.get(
        `folder?parentType=${parentType}&parentId=${parentId}&name=${encodeURIComponent(name)}`,
      );
      // Check if any of the returned folders is a dataset (has the contrastDataset subtype)
      if (result.data && result.data.length > 0) {
        // Check if any folder has the contrastDataset metadata subtype
        return result.data.some(
          (folder: any) =>
            folder.meta?.subtype === "contrastDataset" ||
            folder.meta?.subtype === "dataset",
        );
      }
      return false;
    } catch (error) {
      logError("Error checking dataset name:", error);
      return false; // Don't block on error
    }
  }
}

export function asDataset(folder: IGirderFolder): IDataset {
  return {
    id: folder._id,
    name: folder.name,
    description: folder.description,
    creatorId: folder.creatorId,
    dimensionLabels: folder.meta?.dimensionLabels,
    xy: [],
    z: [],
    width: 1,
    height: 1,
    time: [],
    channels: [],
    channelNames: new Map<number, string>(),
    images: () => [],
    anyImage: () => null,
    allImages: [],
  };
}

function getDefaultLayers(
  dataset: IDataset,
  userColors?: { [key: string]: string },
) {
  const nLayers = Math.min(6, dataset.channels.length);
  const layers: IDisplayLayer[] = [];
  for (let i = 0; i < nLayers; ++i) {
    layers.push(newLayer(dataset, layers, userColors));
  }
  return layers;
}

export function getDatasetCompatibility(
  dataset: IDataset,
): IDatasetConfigurationCompatibility {
  const channelNames: IDatasetConfigurationCompatibility["channels"] = {};
  for (const channel of dataset.channels) {
    channelNames[channel] =
      dataset.channelNames.get(channel) || "Unnamed channel";
  }
  return {
    xyDimensions: dataset.xy.length > 1 ? "multiple" : "one",
    zDimensions: dataset.z.length > 1 ? "multiple" : "one",
    tDimensions: dataset.time.length > 1 ? "multiple" : "one",
    channels: channelNames,
  };
}

export function getDatasetScales(dataset: IDataset): IScales {
  const scales = exampleConfigurationBase().scales;
  const tileInfo = dataset.anyImage()?.tileinfo;
  scales.pixelSize = pixelSizeFromTileInfo(tileInfo?.mm_x, tileInfo?.mm_y);
  const zStepUm = inferZStepFromDimensionLabelsUm(dataset.dimensionLabels);
  if (zStepUm !== null && zStepUm > 0) {
    scales.zStep = {
      value: zStepUm,
      unit: "µm",
    };
  }
  return scales;
}

function defaultConfigurationBase(
  dataset: IDataset,
  userColors?: { [key: string]: string },
): IDatasetConfigurationBase {
  return {
    compatibility: getDatasetCompatibility(dataset),
    layers: getDefaultLayers(dataset, userColors),
    tools: [],
    propertyIds: [],
    snapshots: [],
    pipelines: [],
    scales: getDatasetScales(dataset),
    // A new collection uses each file's own calibration; its pixel size
    // only fills in for uncalibrated files (see TPixelSizePolicy).
    pixelSizePolicy: "calibration",
  };
}

function toConfiguationMetadata(data: Partial<IDatasetConfigurationBase>) {
  let metadata: Partial<IDatasetConfigurationBase> = {};
  for (const key in data) {
    // Keep in metadata only keys that are part of IDatasetConfigurationBase
    if ((configurationBaseKeys as Set<string>).has(key)) {
      const typedKey = key as keyof IDatasetConfigurationBase;
      // Strip private attributes from layers (_histogram)
      let values = data[typedKey]!;
      if (typedKey === "layers") {
        values = data[typedKey]!.map(copyLayerWithoutPrivateAttributes);
      }
      // metadata[typedKey] = values; doesn't work because of typescript
      metadata = { ...metadata, [typedKey]: values };
    }
  }
  return metadata;
}

export function setBaseCollectionValues(
  item: IGirderItem,
): IDatasetConfiguration {
  const config: Partial<IDatasetConfiguration> = {
    id: item._id,
    name: item.name,
    description: item.description,
    _accessLevel: (item as { _accessLevel?: number })._accessLevel,
  };
  for (const key of configurationBaseKeys) {
    if (key === "visibilityConfig") {
      config.visibilityConfig = resolveVisibilityConfig(
        item.meta.visibilityConfig,
      );
      continue;
    }
    if (key === "overviewConfig") {
      config.overviewConfig = resolveAnnotationOverviewConfig(
        item.meta.overviewConfig,
      );
      continue;
    }
    config[key] =
      key in item.meta ? item.meta[key] : exampleConfigurationBase()[key];
  }
  return config as IDatasetConfiguration;
}

function asDatasetView(data: AxiosResponse["data"]): IDatasetView {
  return {
    id: data._id,
    configurationId: data.configurationId,
    datasetId: data.datasetId,
    layerContrasts: data.layerContrasts || {},
    scales: data.scales || {},
    lastViewed: data.lastViewed,
    lastLocation: data.lastLocation || { xy: 0, z: 0, time: 0 },
    _accessLevel: data._accessLevel,
  };
}

function toHistoryEntry(data: any): IHistoryEntry {
  return {
    actionName: data.actionName,
    isUndone: data.isUndone,
    actionDate: new Date(data.actionDate),
  };
}

export interface IHistogramOptions {
  frame: number;
  bins: number;
  width: number;
  height: number;
  resample: boolean;
  cache: "schedule" | "report" | "none";
}

// One item's entry from `getSourceMetadata`: its metadata, or the reason
// it has none (`notReady` when it is still being marked or converted, so
// worth retrying).
export interface ISourceMetadataEntry {
  itemId: string;
  tiles?: ITileMeta;
  internalMetadata?: { [key: string]: any };
  error?: string;
  notReady?: boolean;
}

export interface ITileMeta {
  [x: string]: any;
  dtype?: string;
  IndexRange: any;
  levels: number;
  magnification: number;
  mm_x: number;
  mm_y: number;
  sizeX: number;
  sizeY: number;
  tileWidth: number;
  tileHeight: number;
  frames: IFrameInfo[];
  omeinfo: IOMEInfo;
  channels: string[];
}

interface IOMEInfo {
  Image: {
    ID: string;
    Pixels: {
      SizeC: string; // but a number
      SizeT: string; // but a number
      SizeX: string; // but a number
      SizeY: string; // but a number
      SizeZ: string; // but a number
    };
  };
}

// in the end need a function that maps: t,z,c -> to an image (or tiled image) to be loaded which end up to be the frame
// number of time points

function toKey(
  z: number | string,
  time: number | string,
  xy: number | string,
  c: number | string,
) {
  return `z${z}:t${time}:xy${xy}:c${c}`;
}

export function parseTiles(
  item: IGirderItem,
  tile: ITileMeta,
  unrollXY: boolean,
  unrollZ: boolean,
  unrollT: boolean,
) {
  const xys = new Set<number>();
  const zs = new Map<number, Set<number>>();
  const cs = new Set<number>();

  const channelInt = new Map<string | null, number>();
  const lookup = new Map<string, IImage[]>();
  const frameChannels: string[] | undefined = tile.channels;
  const unrollCount: { [key: string]: number } = { t: 1, xy: 1, z: 1 };
  const unrollOrder: string[] = [];

  if (!tile.frames) {
    tile.frames = [{ Index: 0, Frame: 0 } as unknown as IFrameInfo];
  }

  tile.frames.forEach((frame, j) => {
    let t = frame.IndexT ?? 0;
    let xy = frame.IndexXY ?? 0;
    let z = frame.IndexZ ?? frame.PositionZ ?? 0;

    if (unrollT) {
      unrollCount.t = Math.max(unrollCount.t, t + 1);
      t = -1;
      if (!unrollOrder.includes("t")) {
        unrollOrder.push("t");
      }
    }
    if (unrollXY) {
      unrollCount.xy = Math.max(unrollCount.xy, xy + 1);
      xy = -1;
      if (!unrollOrder.includes("xy")) {
        unrollOrder.push("xy");
      }
    }
    if (unrollZ) {
      unrollCount.z = Math.max(unrollCount.z, z + 1);
      z = -1;
      if (!unrollOrder.includes("z")) {
        unrollOrder.push("z");
      }
    }

    const c = frame.IndexC !== undefined ? frame.IndexC : 0;

    if (zs.has(z)) {
      zs.get(z)!.add(t);
    } else {
      zs.set(z, new Set([t]));
    }
    xys.add(xy);
    cs.add(c);
    const key = toKey(z, t, xy, c);
    const info: IImage = {
      frame,
      levels: tile.levels,
      frameIndex: j,
      key: { z: z, t: t, xy: xy, c: c },
      keyOffset: lookup.has(key) ? lookup.get(key)!.length : 0,
      item,
      sizeX: tile.sizeX,
      sizeY: tile.sizeY,
      tileWidth: tile.tileWidth,
      tileHeight: tile.tileHeight,
      tileinfo: tile,
      mm_x: tile.mm_x,
      mm_y: tile.mm_y,
    };
    if (!lookup.has(key)) {
      lookup.set(key, [info]);
    } else {
      lookup.get(key)!.push(info);
    }
  });

  let width = 0;
  let height = 0;

  // Lay out images in a grid that is as roughly square as possible.
  //
  // TODO: this approach assumes all images have the same size.
  lookup.forEach((images) => {
    let rowLength = Math.ceil(Math.sqrt(images.length));
    if (unrollOrder.length > 1) {
      rowLength = unrollCount[unrollOrder[0]];
    }
    const colLength = Math.ceil(images.length / rowLength);

    const cwidth = rowLength * images[0].sizeX;
    const cheight = colLength * images[0].sizeY;
    if (cwidth > width) {
      width = cwidth;
    }
    if (cheight > height) {
      height = cheight;
    }
  });

  const entries = Array.from(zs.entries()).sort((a, b) => a[0] - b[0]);
  const zValues: number[] = entries.map(() => NaN);
  const numberOfTimeSlots = entries.reduce(
    (acc, v) => Math.max(acc, v[1].size),
    0,
  );
  const timeValues: number[] = Array.from({ length: numberOfTimeSlots });

  entries.forEach(([k, v], i) => {
    zValues[i] = k;
    const tValues = Array.from(v).sort((a, b) => a - b);
    tValues.forEach((t, j) => {
      timeValues[j] = t;
    });
  });

  const channels = Array.from(cs).sort((a, b) => a - b);

  // Create a map of channel names for use in display.
  const channelNames = new Map<number, string>();
  if (frameChannels === undefined) {
    for (const entry of channelInt) {
      channelNames.set(entry[1], entry[0]!);
    }
  } else {
    frameChannels.forEach((channel: string, index: number) => {
      channelNames.set(index, channel);
    });
  }

  const allImages: IImage[] = [];
  for (const images of lookup.values()) {
    allImages.push(...images);
  }
  return {
    images: (z: number, time: number, xy: number, channel: number) =>
      lookup.get(toKey(z, time, xy, channel)) || [],
    anyImage: () => allImages[0] ?? null,
    allImages,
    xy: Array.from(xys).sort((a, b) => a - b),
    z: zValues,
    time: timeValues,
    channels,
    channelNames,
    width,
    height,
  };
}
