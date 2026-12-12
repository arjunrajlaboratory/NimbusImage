import { requireDatasetScales } from "@/utils/scales";
import {
  getModule,
  Action,
  Module,
  Mutation,
  VuexModule,
} from "vuex-module-decorators";
import store from "./root";
import { markRaw, toRaw } from "vue";

type TimeoutHandle = ReturnType<typeof setTimeout>;

import {
  IAnnotationProperty,
  IWorkerInterface,
  IToolConfiguration,
  IAnnotationPropertyValues,
  IWorkerImageList,
  IAnnotationPropertyConfiguration,
  IAnnotation,
  IWorkerInterfaceValues,
  IPropertyComputeJob,
  IProgressInfo,
  ProgressType,
  IJobEventData,
  IErrorInfoList,
  IDatasetView,
  MessageType,
  NotificationType,
  SPATIAL_PROPERTY_ID,
  IComputeJob,
  IScales,
} from "./model";

import main, { adoptServerConfirmedPropertyId, shownDatasetId } from "./index";

import { canComputeAnnotationProperty } from "@/utils/annotation";
import {
  collectLeafPaths,
  idsMissingPaths,
  mergeNestedPropertyValues,
  scopedMergePropertyValues,
  selectUncomputedCount,
} from "@/utils/propertyValues";
import { createSequenceGuard } from "@/utils/sequenceGuard";
import annotations from "./annotation";
import { sessionEndedSignal } from "./batchRuns";
import jobs, {
  createProgressEventCallback,
  createErrorEventCallback,
} from "./jobs";
import { logError, logWarning } from "@/utils/log";
import {
  arePathEquals,
  findIndexOfPath,
  serializePropertyPath,
} from "@/utils/paths";
import type { TPropertyValueEntry } from "./PropertiesAPI";

// Virtual property paths (server-side value providers, SPATIAL_PLUGIN.md
// "Phase 2"): a path whose first segment is SPATIAL_PROPERTY_ID is a column of
// the dataset's spatial table, read straight from it wherever the app reads a
// property path. It has no property document, so the store answers for it.
export { SPATIAL_PROPERTY_ID } from "./model";
export const SPATIAL_PSEUDO_PROPERTY: IAnnotationProperty = Object.freeze({
  id: SPATIAL_PROPERTY_ID,
  name: "Spatial table",
  image: "",
  tags: { tags: [], exclusive: false },
  shape: "polygon",
  workerInterface: {},
}) as IAnnotationProperty;

export function isVirtualPropertyPath(path: string[]): boolean {
  return path[0] === SPATIAL_PROPERTY_ID;
}
import progress from "./progress";
import {
  MAX_DISPLAYED_PROPERTY_PATHS,
  MAX_PROPERTY_COMPUTE_BATCH,
} from "./constants";

// Lazy mode: the dataset and property ids the last path discovery asked for,
// so fetchProperties re-runs it only when the property set changed.
let propertyPathsRequestKey: string | null = null;
let propertyValuesGeneration = 0;
// Ordinary values are independent of the active expression table. A table
// switch cancels virtual reads, but must not drop the initial ordinary load.
let propertyDatasetGeneration = 0;
// Ids of properties being created: added to the local configuration but not
// yet registered server-side, so a batch fetch omits them (fetchProperties).
const pendingPropertyIds = new Set<string>();

// Server-registered properties adopted into a configuration's ids that no
// fetch has loaded into the list yet, as `${configurationId}:${id}`. A save in
// that window builds its ids from the list, so it carries these over rather
// than unregister them (see setProperties).
const adoptedUnloadedPropertyIds = new Set<string>();

// In-flight setProperties saves, per configuration (the same grouping as
// writeConfigurationKey's propertyIds writes, so the list is rebuilt when that
// configuration's ids are restored). `before` holds the properties those saves
// started from, so once the last one settles after a failure the list can be
// rebuilt from the restored ids even if an earlier save removed some of them.
// An entry lives until that configuration's last pending save settles.
const pendingPropertySaves = new Map<
  string,
  {
    pending: number;
    failed: boolean;
    before: Map<string, IAnnotationProperty>;
  }
>();

export interface IPropertyStatus {
  running: boolean;
  previousRun: boolean | null;
  progressInfo: IProgressInfo;
  errorInfo?: IErrorInfoList;
}

const defaultStatus: () => IPropertyStatus = () => ({
  running: false,
  previousRun: null,
  progressInfo: {},
  errorInfo: { errors: [] },
});

// Order-preserving dedupe with no cap (the displayed-column cap below is a
// separate concern).
function dedupePropertyPaths(paths: string[][]): string[][] {
  const seen = new Set<string>();
  return paths.filter((path) => {
    const key = serializePropertyPath(path);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function uniquePropertyPaths(paths: string[][]): string[][] {
  const pathsByKey = new Map<string, string[]>();
  for (const path of paths) {
    const key = serializePropertyPath(path);
    if (!pathsByKey.has(key)) {
      pathsByKey.set(key, path);
    }
    if (pathsByKey.size === MAX_DISPLAYED_PROPERTY_PATHS) {
      break;
    }
  }
  return [...pathsByKey.values()];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function addComputeError(
  errorInfo: IErrorInfoList,
  title: string,
  error: unknown,
  notify = true,
) {
  const message = errorMessage(error);
  errorInfo.errors.push({
    title,
    error: message,
    type: MessageType.ERROR,
  });
  if (notify) {
    progress.createNotification({
      type: NotificationType.ERROR,
      title,
      message,
      timeout: 0,
    });
  }
}

// The refusal recorded when a run is asked for while the property already
// runs (no toast: nothing failed, and the running run reports its own end).
const ALREADY_COMPUTING_TITLE = "Property is already computing";

function addAlreadyComputingError(
  errorInfo: IErrorInfoList,
  property: IAnnotationProperty,
) {
  addComputeError(
    errorInfo,
    ALREADY_COMPUTING_TITLE,
    `${property.name} is already computing; wait for that run to finish.`,
    false,
  );
}

// A refusal belongs to the run it was refused for: once that run ends, it no
// longer describes anything, so it is dropped rather than left on the row.
function dropAlreadyComputingErrors(errorInfo: IErrorInfoList) {
  errorInfo.errors = errorInfo.errors.filter(
    ({ title }) => title !== ALREADY_COMPUTING_TITLE,
  );
}

interface IPropertyRun {
  property: IAnnotationProperty;
  // The dataset the run computes on
  datasetId: string;
  // True once a logout has ended the session the run started in
  sessionEnded: () => boolean;
  status: IPropertyStatus;
  errorInfo: IErrorInfoList;
  progressId: string;
}

function finishPropertyRun(
  run: IPropertyRun,
  success: boolean,
  error?: { title: string; value: unknown; notify?: boolean },
) {
  // Logout settles the tracked job as not successful (retireTrackedJobs),
  // but the job did not fail: it is still running server-side. Release the
  // run without reporting a failure to whoever logs in next.
  if (run.sessionEnded()) {
    progress.complete(run.progressId);
    run.status.running = false;
    run.status.progressInfo = {};
    return;
  }
  dropAlreadyComputingErrors(run.errorInfo);
  if (error) {
    addComputeError(
      run.errorInfo,
      error.title,
      error.value,
      error.notify ?? true,
    );
  } else if (!success && run.errorInfo.errors.length === 0) {
    addComputeError(
      run.errorInfo,
      "Property computation failed",
      "The worker job did not complete successfully.",
    );
  }
  progress.complete(run.progressId);
  run.status.running = false;
  run.status.progressInfo = {};
  // The status is kept across navigation while the run is in flight (see
  // resetPropertyStateImpl), so the dataset on screen may be another one of
  // the same collection. The lock is released there, but the outcome is not
  // shown: it would read as that dataset's own failed or finished run.
  if (shownDatasetId() === run.datasetId) {
    run.status.previousRun = success && !error;
    run.status.errorInfo = run.errorInfo;
  } else {
    run.status.previousRun = null;
    run.status.errorInfo = { errors: [] };
  }
}

async function finishPropertyRuns(
  tracked: { run: IPropertyRun; completion: Promise<boolean> }[],
  refresh: () => Promise<void>,
) {
  const results = await Promise.all(
    tracked.map(async ({ run, completion }) => {
      try {
        return { run, success: await completion, trackingError: null };
      } catch (trackingError) {
        return { run, success: false, trackingError };
      }
    }),
  );

  let refreshError: unknown = null;
  if (results.some(({ success }) => success)) {
    try {
      await refresh();
    } catch (error) {
      refreshError = error;
    }
  }

  let refreshNotificationShown = false;
  for (const { run, success, trackingError } of results) {
    if (trackingError) {
      finishPropertyRun(run, false, {
        title: "Property job tracking failed",
        value: trackingError,
      });
    } else if (refreshError && success) {
      finishPropertyRun(run, false, {
        title: "Property refresh failed",
        value: refreshError,
        notify: !refreshNotificationShown,
      });
      refreshNotificationShown = true;
    } else {
      finishPropertyRun(run, success);
    }
  }
}

// Track a submitted job, unless the session it was submitted in has ended.
// The submit request can still be unanswered when logout retires the tracked
// jobs; tracked after that, the job would be the previous account's, held
// "running" for the next account on a shared dataset (which cannot read it).
// Resolves false, as a retired job does: the waiter releases its run.
function trackJob(job: IComputeJob, sessionEnded: () => boolean) {
  return sessionEnded()
    ? Promise.resolve(false)
    : jobs.addJob({ ...job, leavesResults: true });
}

@Module({ dynamic: true, store, name: "properties" })
export class Properties extends VuexModule {
  propertiesAPI = main.propertiesAPI;

  properties: IAnnotationProperty[] = [];
  // The configuration whose fetch filled `properties`. After a switch the
  // list is still the previous configuration's until the new fetch lands
  // (setConfiguration does not await it). Null until a fetch succeeds.
  // setProperties saves only a list whose owner is the loaded
  // configuration.
  propertiesConfigurationId: string | null = null;

  displayedPropertyPaths: string[][] = [];
  // Virtual (spatial-table) paths the user has added as live columns this
  // session. Displayed virtual paths are also kept (they persist with the
  // configuration), so the union below survives a reload.
  virtualPropertyPaths: string[][] = [];

  // Largest mutable structure in the app (annotations × properties). The
  // mutation that replaces it already wraps with markRaw, but the initial
  // empty object would still go through Vuex's reactive() at module init.
  // Mark it raw at declaration so first-load assignment doesn't proxy-walk
  // the whole tree.
  propertyValues: IAnnotationPropertyValues = markRaw({});

  // Lazy mode (stub-only) only: leaf paths discovered from a bounded sample of
  // value docs, since `propertyValues` then holds only the visible subset and
  // can't be walked for the full path set. Empty in wholesale mode.
  discoveredPropertyPaths: string[][] = markRaw([]);

  // Bumped whenever the dataset's property values are (re)loaded — after a
  // compute or an import, not on a viewport pan. Consumers that must re-derive
  // from property values (the analysis gates) watch this: values live
  // server-side, so there is nothing client-side for them to diff.
  propertyValuesRevision = 0;

  /**
   * The dataset the current propertyValuesRevision belongs to — the readiness
   * signal for per-dataset value consumers. During a dataset load,
   * stubOnlyMode is settled (by fetchAnnotations) BEFORE fetchPropertyValues
   * runs, and fetchPropertyValues' first operation bumps the revision; a
   * consumer keying its cache on the revision that fetches in that gap gets
   * superseded (and refetches) moments later. Gate on this id matching the
   * open dataset instead (see the Connections tab's track-label fetcher).
   */
  propertyValuesDatasetId: string | null = null;

  // Lazy mode (stub-only) only: server-computed count of annotations still
  // awaiting each property's computation ({propertyId: count}). In wholesale
  // mode the count is derived client-side from the resident annotation set
  // (uncomputedAnnotationsPerProperty) and this stays empty.
  uncomputedCounts: { [propertyId: string]: number } = {};

  propertyStatuses: {
    [propertyId: string]: IPropertyStatus;
  } = {};

  workerImageList: IWorkerImageList = {};
  workerInterfaces: { [image: string]: IWorkerInterface | null } = {};
  workerPreviews: { [image: string]: { text: string; image: string } } = {};
  displayWorkerPreview = true;

  // Pending fallback timers from requestWorkerPreview, keyed by image so a
  // new request supersedes the previous one. Held in markRaw to keep Vue
  // from making the timer handles reactive.
  pendingWorkerPreviewTimeouts: Map<string, TimeoutHandle> = markRaw(new Map());

  get getStatus() {
    return (propertyId: string) => {
      return this.propertyStatuses[propertyId] || defaultStatus();
    };
  }

  get getWorkerInterface(): (
    image: string,
  ) => IWorkerInterface | null | undefined {
    return (image: string) => this.workerInterfaces[image];
  }

  get getWorkerPreview() {
    return (image: string) => this.workerPreviews[image];
  }

  @Mutation
  setWorkerPreview({
    image,
    workerPreview,
  }: {
    image: string;
    workerPreview: { text: string; image: string };
  }) {
    this.workerPreviews = {
      ...this.workerPreviews,
      [image]: workerPreview,
    };
  }
  @Action
  async fetchWorkerPreview(image: string) {
    const workerPreview = await this.propertiesAPI.getWorkerPreview(image);
    this.setWorkerPreview({ image, workerPreview });
  }

  @Mutation
  setWorkerInterface({
    image,
    workerInterface,
  }: {
    image: string;
    workerInterface: IWorkerInterface | null;
  }) {
    this.workerInterfaces = {
      ...this.workerInterfaces,
      [image]: workerInterface,
    };
  }

  @Mutation
  deleteWorkerInterface(image: string) {
    delete this.workerInterfaces[image];
  }

  @Mutation
  setDisplayWorkerPreview(value: boolean) {
    this.displayWorkerPreview = value;
  }

  @Mutation
  setPendingWorkerPreviewTimeout({
    image,
    handle,
  }: {
    image: string;
    handle: TimeoutHandle;
  }) {
    const previous = this.pendingWorkerPreviewTimeouts.get(image);
    if (previous !== undefined) {
      clearTimeout(previous);
    }
    this.pendingWorkerPreviewTimeouts.set(image, handle);
  }

  @Mutation
  clearPendingWorkerPreviewTimeout(image: string) {
    const handle = this.pendingWorkerPreviewTimeouts.get(image);
    if (handle !== undefined) {
      clearTimeout(handle);
      this.pendingWorkerPreviewTimeouts.delete(image);
    }
  }

  // The previous session's runs. Logout settles their tracked jobs, which
  // releases most of them; one whose job was not tracked yet would stay
  // "running" and block the property for good.
  @Mutation
  clearPropertyRunStatuses() {
    this.propertyStatuses = {};
  }

  @Mutation
  protected resetPropertyStateImpl() {
    propertyValuesGeneration++;
    propertyDatasetGeneration++;
    visiblePropertyValuesGuard.next();
    this.propertyValues = markRaw({});
    // A run still in flight keeps its status: it is the only "already
    // computing" guard for UI runs, and a batch is meant to survive
    // navigation. The run holds this same object and keeps writing to it.
    // Settled entries belong to the previous dataset and are dropped.
    const inFlightStatuses: { [propertyId: string]: IPropertyStatus } = {};
    for (const [propertyId, status] of Object.entries(this.propertyStatuses)) {
      if (status.running) {
        inFlightStatuses[propertyId] = toRaw(status);
      }
    }
    this.propertyStatuses = inFlightStatuses;
    this.workerPreviews = {};
    // Property paths reference the previous dataset's property IDs and are
    // not meaningful in the new dataset. updateDisplayedFromComputedProperties
    // would prune them once new property values arrive, but resetting here
    // releases the references immediately and avoids a UI flash.
    this.displayedPropertyPaths = [];
    this.virtualPropertyPaths = [];
    // Sibling lazy-mode field: also references the previous dataset's property
    // ids and is meaningless in the new dataset, so reset it here too (it is
    // otherwise only refreshed on the next fetchPropertyPaths).
    this.discoveredPropertyPaths = markRaw([]);
    propertyPathsRequestKey = null;
    propertyPathsGuard.next();
    this.uncomputedCounts = {};
    // refreshDataset() resets this state while the dataset id stays the same,
    // then re-runs fetchPropertyValues; leaving the readiness id in place
    // would let revision-gated consumers fetch before the new bump and get
    // superseded — the duplicate-query window the signal exists to close.
    this.propertyValuesDatasetId = null;
    for (const handle of this.pendingWorkerPreviewTimeouts.values()) {
      clearTimeout(handle);
    }
    this.pendingWorkerPreviewTimeouts.clear();
  }

  // Clear per-dataset property state. Worker interfaces and the worker
  // image list are intentionally preserved since they are not dataset-scoped.
  @Action
  public resetPropertyState() {
    this.resetPropertyStateImpl();
  }

  @Action
  async fetchWorkerInterface({
    image,
    force,
  }: {
    image: string;
    force?: boolean;
  }) {
    this.deleteWorkerInterface(image);
    // First request to see if girder already has the worker interface
    let workerInterface: IWorkerInterface | null = null;
    if (!force) {
      workerInterface = await this.propertiesAPI.getWorkerInterface(image);
    }
    if (
      !workerInterface ||
      Object.values(workerInterface).find(({ noCache }) => noCache)
    ) {
      // If girder didn't fetch the interface or the cache is disabled, make it ask the worker for its interface
      await this.requestWorkerInterface(image);
      // Then, getWorkerInterface: client asks girder for the interface it should have received
      workerInterface = await this.propertiesAPI.getWorkerInterface(image);
    }
    // Associate the worker interface with the image
    this.setWorkerInterface({ image, workerInterface });
  }

  @Mutation
  bumpPropertyValuesRevision() {
    this.propertyValuesRevision++;
  }

  @Mutation
  setPropertyValuesDatasetId(datasetId: string) {
    this.propertyValuesDatasetId = datasetId;
  }

  @Mutation
  updatePropertyValues(values: IAnnotationPropertyValues) {
    this.propertyValues = markRaw(values);
  }

  @Mutation
  setDiscoveredPropertyPaths(paths: string[][]) {
    this.discoveredPropertyPaths = markRaw(paths);
  }

  @Mutation
  setUncomputedCounts(counts: { [propertyId: string]: number }) {
    this.uncomputedCounts = counts;
  }

  // Lazy mode: merge freshly-fetched values into the cache, scoped to the
  // currently-rendered set so the cache stays bounded (see scopedMerge docs).
  @Mutation
  mergeVisiblePropertyValues(payload: {
    newEntries: {
      annotationId: string;
      values: IAnnotationPropertyValues[string];
    }[];
    keepIds: Set<string>;
  }) {
    this.propertyValues = markRaw(
      scopedMergePropertyValues(
        this.propertyValues,
        payload.newEntries,
        payload.keepIds,
      ),
    );
  }

  @Mutation
  replaceProperty(property: IAnnotationProperty) {
    const find = (prop: IAnnotationProperty) => prop.id === property.id;
    const prev = this.properties.find(find);
    if (!prev) {
      return;
    }
    this.properties.splice(this.properties.indexOf(prev), 1, property);
  }

  get getPropertyById() {
    return (id: string) => {
      if (id === SPATIAL_PROPERTY_ID) {
        return SPATIAL_PSEUDO_PROPERTY;
      }
      const find = (prop: IAnnotationProperty) => prop.id === id;
      return this.properties.find(find) || null;
    };
  }

  // Every virtual path in play: added this session or displayed as a column.
  get allVirtualPropertyPaths(): string[][] {
    return dedupePropertyPaths([
      ...this.virtualPropertyPaths,
      ...this.displayedPropertyPaths.filter(isVirtualPropertyPath),
    ]);
  }

  @Mutation
  setVirtualPropertyPaths(paths: string[][]) {
    this.virtualPropertyPaths = dedupePropertyPaths(paths);
  }

  // Merge fetched value documents into the cache without dropping what is
  // already there (the wholesale fetch REPLACES; this is for adding virtual
  // columns to an existing map).
  @Mutation
  mergePropertyValueEntries(entries: TPropertyValueEntry[]) {
    const next: IAnnotationPropertyValues = { ...this.propertyValues };
    for (const entry of entries) {
      next[entry.annotationId] = mergeNestedPropertyValues(
        next[entry.annotationId],
        entry.values,
      );
    }
    this.propertyValues = markRaw(next);
  }

  /**
   * Add spatial-table columns as live (virtual) paths and show them. In
   * stub-only mode the visible-value fetch picks them up like any displayed
   * path; below the threshold the wholesale value map is loaded once from
   * the find endpoint, which knows nothing about virtual paths, so their
   * values are fetched for every annotation here.
   */
  @Action({ rawError: true })
  async addVirtualPropertyPaths(paths: string[][]) {
    this.setVirtualPropertyPaths([...this.virtualPropertyPaths, ...paths]);
    this.setPropertyPathsVisibility({ paths, visible: true });
    await this.fetchVirtualPropertyValues(paths);
  }

  @Action
  removeVirtualPropertyPath(path: string[]) {
    this.setVirtualPropertyPaths(
      this.virtualPropertyPaths.filter(
        (candidate) => findIndexOfPath(candidate, [path]) < 0,
      ),
    );
    this.setPropertyPathsVisibility({ paths: [path], visible: false });
  }

  @Action({ rawError: true })
  async fetchVirtualPropertyValues(paths?: string[][]) {
    const generation = propertyValuesGeneration;
    const datasetId = main.dataset?.id;
    const virtualPaths = paths ?? this.allVirtualPropertyPaths;
    if (!datasetId || annotations.stubOnlyMode || virtualPaths.length === 0) {
      return;
    }
    const entries = await this.propertiesAPI.getPropertyValuesForIds(
      datasetId,
      annotations.allAnnotationIds,
      virtualPaths,
    );
    if (
      generation === propertyValuesGeneration &&
      main.dataset?.id === datasetId
    ) {
      this.mergePropertyValueEntries(entries);
    }
  }

  @Mutation
  invalidateVirtualPropertyValues() {
    propertyValuesGeneration++;
    visiblePropertyValuesGuard.next();
    const next: IAnnotationPropertyValues = {};
    for (const [id, values] of Object.entries(this.propertyValues)) {
      const retained = { ...values };
      delete retained[SPATIAL_PROPERTY_ID];
      next[id] = retained;
    }
    this.propertyValues = markRaw(next);
    this.propertyValuesRevision++;
  }

  @Action({ rawError: true })
  async refreshVirtualPropertyValues() {
    this.invalidateVirtualPropertyValues();
    if (annotations.stubOnlyMode) {
      this.ensureVisiblePropertyValues();
    } else {
      await this.fetchVirtualPropertyValues();
    }
  }

  @Mutation
  private setPropertyPathsVisibilityImpl({
    paths,
    visible,
  }: {
    paths: string[][];
    visible: boolean;
  }) {
    const requestedKeys = new Set(paths.map(serializePropertyPath));
    if (requestedKeys.size === 0) {
      return;
    }
    if (!visible) {
      const filtered = this.displayedPropertyPaths.filter(
        (path) => !requestedKeys.has(serializePropertyPath(path)),
      );
      if (filtered.length !== this.displayedPropertyPaths.length) {
        this.displayedPropertyPaths = filtered;
      }
      return;
    }

    const displayedKeys = new Set(
      this.displayedPropertyPaths.map(serializePropertyPath),
    );
    const additions: string[][] = [];
    for (const path of paths) {
      if (
        this.displayedPropertyPaths.length + additions.length >=
        MAX_DISPLAYED_PROPERTY_PATHS
      ) {
        break;
      }
      const key = serializePropertyPath(path);
      if (!displayedKeys.has(key)) {
        displayedKeys.add(key);
        additions.push(path);
      }
    }
    if (additions.length > 0) {
      this.displayedPropertyPaths = [
        ...this.displayedPropertyPaths,
        ...additions,
      ];
    }
  }

  @Action
  togglePropertyPathVisibility(path: string[]) {
    const previous = this.displayedPropertyPaths;
    this.setPropertyPathsVisibilityImpl({
      paths: [path],
      visible: findIndexOfPath(path, previous) < 0,
    });
    if (previous !== this.displayedPropertyPaths) {
      main.scheduleAnnotationBrowserSave();
    }
  }

  @Action
  setPropertyPathsVisibility({
    paths,
    visible,
  }: {
    paths: string[][];
    visible: boolean;
  }) {
    const previous = this.displayedPropertyPaths;
    this.setPropertyPathsVisibilityImpl({ paths, visible });
    if (previous !== this.displayedPropertyPaths) {
      main.scheduleAnnotationBrowserSave();
    }
  }

  // Restore displayed columns persisted in the configuration. Uses the raw
  // mutation so hydration never schedules a save of its own.
  @Action
  hydrateDisplayedPropertyPaths(paths: string[][]) {
    this.setDisplayedPropertyPaths(paths);
  }

  get getFullNameFromPath() {
    return (propertyPath: string[]) => {
      const propertyId = propertyPath[0];
      if (!propertyId) {
        return null;
      }
      const property = this.getPropertyById(propertyId);
      if (!property) {
        return null;
      }
      const propertyName = property.name;
      const subIds = propertyPath.slice(1);
      const fullName = [propertyName, ...subIds].join(" / ");
      return fullName;
    };
  }

  get getSubIdsNameFromPath() {
    return (propertyPath: string[]) => {
      const propertyId = propertyPath[0];
      if (!propertyId) {
        return null;
      }
      const property = this.getPropertyById(propertyId);
      if (!property) {
        return null;
      }
      const propertyName = property.name;
      const subIds = propertyPath.slice(1);

      // Check if subIds array is empty
      if (subIds.length === 0) {
        // Return only the propertyName if there are no subIds
        return propertyName;
      } else {
        // Otherwise, return the subIds joined by " / "
        return subIds.join(" / ");
      }
    };
  }

  get uncomputedAnnotationsPerProperty() {
    const uncomputed: { [propertyId: string]: IAnnotation[] } = {};
    for (const property of this.properties) {
      uncomputed[property.id] = [];
    }
    for (const annotation of annotations.annotations) {
      for (const property of this.properties) {
        if (
          this.propertyValues[annotation.id]?.[property.id] === undefined &&
          canComputeAnnotationProperty(property, annotation)
        ) {
          uncomputed[property.id].push(annotation);
        }
      }
    }
    return uncomputed;
  }

  // Per-property count of annotations awaiting computation, for the panels'
  // badge / "Compute all" gating. In lazy (stub-only) mode the full annotation
  // set isn't resident, so the client count above is always 0; use the
  // server-computed `uncomputedCounts` instead. This is a plain map (not a
  // function-returning getter) so a `uncomputedCounts` change is tracked as a
  // reactive dependency by consuming computeds.
  get uncomputedCountByProperty(): { [propertyId: string]: number } {
    const lazy = annotations.stubOnlyMode;
    const serverCounts = this.uncomputedCounts;
    const clientCounts = this.uncomputedAnnotationsPerProperty;
    const result: { [propertyId: string]: number } = {};
    for (const property of this.properties) {
      result[property.id] = selectUncomputedCount(
        lazy,
        serverCounts[property.id],
        clientCounts[property.id]?.length ?? 0,
      );
    }
    return result;
  }

  get computedPropertyPaths() {
    // In lazy mode `propertyValues` holds only the visible subset, so the full
    // path set comes from the server-discovered `discoveredPropertyPaths`.
    const leafPaths = annotations.stubOnlyMode
      ? this.discoveredPropertyPaths
      : collectLeafPaths(Object.values(this.propertyValues));

    const stored = leafPaths.filter((path) => {
      // Check that the values have a corresponding property
      if (path.length < 1) {
        return false;
      }
      return this.getPropertyById(path[0]) !== null;
    });
    // Virtual paths are not discoverable from value documents in stub mode
    // (the sample endpoint reads stored values), so they are added here.
    return dedupePropertyPaths([...stored, ...this.allVirtualPropertyPaths]);
  }

  @Mutation
  private setDisplayedPropertyPaths(paths: string[][]) {
    const unique = uniquePropertyPaths(paths);
    if (unique.length < new Set(paths.map(serializePropertyPath)).size) {
      // A saved configuration can exceed the cap (or the cap may shrink);
      // clamping is the invariant, but a silent drop of saved columns should
      // at least be diagnosable.
      logWarning(
        `Displayed property columns clamped to ${MAX_DISPLAYED_PROPERTY_PATHS}; ` +
          "hide columns to make room for others.",
      );
    }
    // Keep the array when nothing changed. updateDisplayedFromComputedProperties
    // runs on every propertyValues write, and the lazy-mode visible fetch
    // watches this array: a fresh copy re-ran the fetch after each merge, which
    // refetched forever for visible annotations the property has no value for.
    if (
      unique.length === this.displayedPropertyPaths.length &&
      unique.every((path, index) =>
        arePathEquals(path, this.displayedPropertyPaths[index]),
      )
    ) {
      return;
    }
    this.displayedPropertyPaths = unique;
  }

  @Action
  updateDisplayedFromComputedProperties() {
    // This action is called in a global watcher (see "setupWatchers" in main store)
    // When propertyValues changes, some paths may be removed
    const availablePaths = new Set(
      this.computedPropertyPaths.map((path) => serializePropertyPath(path)),
    );
    // While properties or values haven't been fetched yet for the current
    // dataset, computedPropertyPaths is empty; pruning against it would wipe
    // the paths just hydrated from the configuration. Skip until data arrives.
    if (availablePaths.size === 0) {
      return;
    }
    const newPaths = this.displayedPropertyPaths.filter((displayedPath) =>
      availablePaths.has(serializePropertyPath(displayedPath)),
    );
    this.setDisplayedPropertyPaths(newPaths);
  }

  @Action
  async computeProperty({
    property,
    errorInfo,
  }: {
    property: IAnnotationProperty;
    errorInfo?: IErrorInfoList;
  }) {
    if (!main.dataset) {
      return null;
    }
    const propertyId = property.id;
    const datasetId = main.dataset.id;
    const scales = main.scales;
    const sessionEnded = sessionEndedSignal();

    // One run of a property at a time: `running` is a flag, so a second run
    // would let the first to finish clear it while the other still runs, and
    // would replace the first's progress and errors.
    if (this.propertyStatuses[propertyId]?.running) {
      if (errorInfo) {
        addAlreadyComputingError(errorInfo, property);
      }
      return null;
    }

    // Read back through the store: the assignment expression itself yields
    // the raw object, and writes to that never reach the UI.
    if (!this.propertyStatuses[propertyId]) {
      this.propertyStatuses[propertyId] = defaultStatus();
    }
    const status = this.propertyStatuses[propertyId];
    status.running = true;
    status.previousRun = null;
    status.progressInfo = {};
    const activeErrorInfo = errorInfo ?? { errors: [] };
    activeErrorInfo.errors = [];
    status.errorInfo = activeErrorInfo;

    let progressId;
    try {
      progressId = await progress.create({
        type: ProgressType.PROPERTY_COMPUTE,
        title: `Computing ${property.name}`,
      });
    } catch (error) {
      addComputeError(
        activeErrorInfo,
        "Property progress tracking failed",
        error,
      );
      status.running = false;
      status.previousRun = false;
      return null;
    }
    const run: IPropertyRun = {
      property,
      datasetId,
      sessionEnded,
      status,
      errorInfo: activeErrorInfo,
      progressId,
    };

    let response;
    try {
      response = await this.propertiesAPI.computeProperty(
        propertyId,
        datasetId,
        property,
        scales,
      );
    } catch (error) {
      finishPropertyRun(run, false, {
        title: "Property submission failed",
        value: error,
      });
      return null;
    }

    // Keep track of running jobs
    const jobId = response.data[0]?._id;
    if (!jobId) {
      finishPropertyRun(run, false, {
        title: "Property submission failed",
        value: "The server did not return a compute job.",
      });
      return null;
    }

    const computeJob: IPropertyComputeJob = {
      propertyId,
      jobId,
      datasetId,
      eventCallback: (jobData: IJobEventData) => {
        // Handle old progress system
        createProgressEventCallback(status.progressInfo)(jobData);

        // Handle new progress system
        progress.handleJobProgress({
          jobData,
          progressId,
          defaultTitle: `Computing ${property.name}`,
        });
      },
      errorCallback: createErrorEventCallback(activeErrorInfo),
    };

    const completion = trackJob(computeJob, sessionEnded);
    void finishPropertyRuns([{ run, completion }], async () => {
      await this.fetchPropertyValues();
      await (await import("./filters")).default.updateHistograms();
    });

    return computeJob;
  }

  @Action
  async computeProperties(
    requestedProperties: IAnnotationProperty[],
  ): Promise<IPropertyComputeJob[]> {
    if (!main.dataset || requestedProperties.length === 0) {
      return [];
    }
    // Read together, before the awaits below: scales are per dataset.
    const datasetId = main.dataset.id;
    const scales = main.scales;
    const sessionEnded = sessionEndedSignal();
    const eligibleProperties = requestedProperties
      .filter((property) => !this.propertyStatuses[property.id]?.running)
      .slice(0, MAX_PROPERTY_COMPUTE_BATCH);
    if (eligibleProperties.length === 0) {
      return [];
    }

    const runs: IPropertyRun[] = [];
    for (const property of eligibleProperties) {
      const errorInfo: IErrorInfoList = { errors: [] };
      // Read back through the store, as in computeProperty
      if (!this.propertyStatuses[property.id]) {
        this.propertyStatuses[property.id] = defaultStatus();
      }
      const status = this.propertyStatuses[property.id];
      status.running = true;
      status.previousRun = null;
      status.progressInfo = {};
      status.errorInfo = errorInfo;
      try {
        const progressId = await progress.create({
          type: ProgressType.PROPERTY_COMPUTE,
          title: `Computing ${property.name}`,
        });
        runs.push({
          property,
          datasetId,
          sessionEnded,
          status,
          errorInfo,
          progressId,
        });
      } catch (error) {
        addComputeError(errorInfo, "Property progress tracking failed", error);
        status.running = false;
        status.previousRun = false;
        status.progressInfo = {};
      }
    }
    if (runs.length === 0) {
      return [];
    }
    const properties = runs.map(({ property }) => property);

    let submissions;
    try {
      submissions = await this.propertiesAPI.computeProperties(
        datasetId,
        properties,
        scales,
      );
    } catch (error) {
      for (const [index, run] of runs.entries()) {
        finishPropertyRun(run, false, {
          title: "Property submission failed",
          value: error,
          notify: index === 0,
        });
      }
      return [];
    }

    const submissionsByProperty = new Map(
      submissions.map((submission) => [submission.propertyId, submission]),
    );
    const tracked: {
      run: (typeof runs)[number];
      job: IPropertyComputeJob;
      completion: Promise<boolean>;
    }[] = [];
    let missingJobNotificationShown = false;
    for (const run of runs) {
      const jobId = submissionsByProperty.get(run.property.id)?.jobs[0]?._id;
      if (!jobId) {
        finishPropertyRun(run, false, {
          title: "Property submission failed",
          value: "The server did not return a compute job.",
          notify: !missingJobNotificationShown,
        });
        missingJobNotificationShown = true;
        continue;
      }
      const job: IPropertyComputeJob = {
        propertyId: run.property.id,
        jobId,
        datasetId,
        eventCallback: (jobData: IJobEventData) => {
          createProgressEventCallback(run.status.progressInfo)(jobData);
          progress.handleJobProgress({
            jobData,
            progressId: run.progressId,
            defaultTitle: `Computing ${run.property.name}`,
          });
        },
        errorCallback: createErrorEventCallback(run.errorInfo),
      };
      tracked.push({
        run,
        job,
        completion: trackJob(job, sessionEnded),
      });
    }

    void finishPropertyRuns(tracked, async () => {
      await this.fetchPropertyValues();
      await (await import("./filters")).default.updateHistograms();
    });

    return tracked.map(({ job }) => job);
  }

  // Thin, promise-returning submitter for a single property-compute job.
  // Unlike computeProperty it does NOT own progress creation or the
  // post-completion fetchPropertyValues/updateHistograms — the caller (e.g. the
  // pipeline runner) drives those once for the whole run.
  @Action({ rawError: true })
  async submitPropertyJob({
    property,
    datasetId,
    scales,
    eventCallback,
    errorCallback,
  }: {
    property: IAnnotationProperty;
    datasetId: string;
    // The target dataset's own scales (see main.resolveScalesForDatasets):
    // the open dataset's are wrong for another dataset of the collection.
    scales: IScales;
    eventCallback?: (data: IJobEventData) => void;
    errorCallback?: (data: IJobEventData) => void;
  }): Promise<{
    job: IPropertyComputeJob;
    completionPromise: Promise<boolean>;
  } | null> {
    if (!main.isLoggedIn) {
      return null;
    }
    const sessionEnded = sessionEndedSignal();
    const response = await this.propertiesAPI.computeProperty(
      property.id,
      datasetId,
      property,
      scales,
    );
    const jobId = response.data[0]?._id;
    if (!jobId) {
      return null;
    }
    const computeJob: IPropertyComputeJob = {
      propertyId: property.id,
      jobId,
      datasetId,
      eventCallback,
      errorCallback,
    };
    // Capture the completion promise immediately (a fast job can be removed
    // from the job map before we could look it up later).
    const completionPromise = trackJob(computeJob, sessionEnded);
    return { job: computeJob, completionPromise };
  }

  @Action({ rawError: true })
  async computePropertyBatch({
    property,
    configurationId,
    onBatchProgress,
    onCancel,
    onComplete,
  }: {
    property: IAnnotationProperty;
    configurationId: string;
    onBatchProgress: (status: {
      total: number;
      completed: number;
      failed: number;
      canceled: number;
      currentDatasetName: string;
    }) => void;
    // Called immediately with the cancel function so the caller can wire up
    // cancellation UI before the batch loop starts (avoids timing issue where
    // awaiting the full batch would delay setting the cancel function).
    onCancel: (cancel: () => void) => void;
    onComplete: (results: {
      succeeded: number;
      failed: number;
      canceled: number;
    }) => void;
  }): Promise<boolean> {
    const propertyId = property.id;
    const submittedJobIds: string[] = [];
    let isCanceled = false;
    const sessionEnded = sessionEndedSignal();

    // Refuse while the property runs anywhere (a single run or another
    // batch), as computeProperty does; returns false without calling any
    // callback. Checked and claimed before the first await. The refusal is
    // recorded on the property's status, where its row shows errors, until
    // the running run ends.
    const runningStatus = this.propertyStatuses[propertyId];
    if (runningStatus?.running) {
      if (!runningStatus.errorInfo) {
        runningStatus.errorInfo = { errors: [] };
      }
      // Read back through the store, as in computeProperty
      addAlreadyComputingError(runningStatus.errorInfo, property);
      return false;
    }

    // Create the cancel function and notify the caller immediately
    const cancel = () => {
      isCanceled = true;
      for (const jobId of submittedJobIds) {
        main.api.cancelJob(jobId);
      }
    };
    onCancel(cancel);

    // Set property status to running before anything is awaited, and release
    // it in the finally: a rejection outside the per-dataset try (listing
    // the datasets, a progress entry) used to leave it running for good.
    if (!this.propertyStatuses[propertyId]) {
      this.propertyStatuses[propertyId] = defaultStatus();
    }
    const status = this.propertyStatuses[propertyId];
    status.running = true;
    status.previousRun = null;
    status.errorInfo = { errors: [] };
    // What the run reports when it ends; stays false if anything throws.
    let previousRun: boolean | null = false;

    try {
      // Get all dataset views for this configuration
      const datasetViews: IDatasetView[] = await main.api.findDatasetViews({
        configurationId,
      });
      const datasetIds = [...new Set(datasetViews.map((v) => v.datasetId))];
      const total = datasetIds.length;

      if (total === 0) {
        previousRun = null;
        onComplete({ succeeded: 0, failed: 0, canceled: 0 });
        return true;
      }

      // Each dataset measured with its own pixel size: one collection holds
      // datasets of different pixel sizes. When they cannot be read, no job
      // runs with a size that was never checked.
      let scalesByDataset: Map<string, IScales>;
      try {
        scalesByDataset = await main.resolveScalesForDatasets({
          configurationId,
          datasetIds,
          datasetViews,
        });
      } catch (error) {
        logError("Could not read the datasets' pixel sizes:", error);
        onBatchProgress({
          total,
          completed: 0,
          failed: total,
          canceled: 0,
          currentDatasetName: "Could not read the datasets' pixel sizes",
        });
        onComplete({ succeeded: 0, failed: total, canceled: 0 });
        return true;
      }

      // Get dataset names for progress display
      const datasetInfo = await main.api.batchResources({
        folder: datasetIds,
      });
      const datasetNames: { [id: string]: string } = {};
      for (const id of datasetIds) {
        datasetNames[id] = datasetInfo.folder?.[id]?.name || "Unknown dataset";
      }

      // Create overall batch progress entry
      const batchProgressId = await progress.create({
        type: ProgressType.BATCH_PROPERTY_COMPUTE,
        title: `Batch: ${property.name}`,
      });
      progress.update({
        id: batchProgressId,
        progress: 0,
        total,
      });

      let completed = 0;
      let failed = 0;
      let canceled = 0;

      for (const datasetId of datasetIds) {
        if (isCanceled || sessionEnded()) {
          canceled++;
          onBatchProgress({
            total,
            completed,
            failed,
            canceled,
            currentDatasetName: datasetNames[datasetId],
          });
          continue;
        }

        const datasetName = datasetNames[datasetId];
        onBatchProgress({
          total,
          completed,
          failed,
          canceled,
          currentDatasetName: datasetName,
        });

        let datasetProgressId: string | undefined;
        try {
          // Create per-dataset progress entry
          datasetProgressId = await progress.create({
            type: ProgressType.PROPERTY_COMPUTE,
            title: `${property.name}: ${datasetName}`,
          });
          const jobProgressId = datasetProgressId;

          const response = await this.propertiesAPI.computeProperty(
            propertyId,
            datasetId,
            property,
            // Throws for a dataset whose file could not be read: it fails
            // alone, below.
            requireDatasetScales(scalesByDataset, datasetId),
          );

          const jobId = response.data[0]?._id;
          if (!jobId) {
            failed++;
          } else {
            submittedJobIds.push(jobId);

            const computeJob: IPropertyComputeJob = {
              propertyId,
              jobId,
              datasetId,
              eventCallback: (jobData: IJobEventData) => {
                progress.handleJobProgress({
                  jobData,
                  progressId: jobProgressId,
                  defaultTitle: `${property.name}: ${datasetName}`,
                });
              },
            };

            const success = await trackJob(computeJob, sessionEnded);

            if (isCanceled || sessionEnded()) {
              canceled++;
            } else if (success) {
              completed++;
            } else {
              failed++;
            }
          }
        } catch (error) {
          logError(`Failed to compute property for ${datasetName}: ${error}`);
          failed++;
        } finally {
          if (datasetProgressId) {
            progress.complete(datasetProgressId);
          }
        }

        // Update batch progress
        progress.update({
          id: batchProgressId,
          progress: completed + failed + canceled,
          total,
        });
        onBatchProgress({
          total,
          completed,
          failed,
          canceled,
          currentDatasetName: datasetName,
        });
      }

      // Complete batch progress
      progress.complete(batchProgressId);

      // Refresh property values for the current dataset. Job completion and
      // client refresh are separate success conditions: a failed refresh must
      // still release the running state and remain visible to the user.
      let refreshSucceeded = true;
      try {
        await this.fetchPropertyValues();
        await (await import("./filters")).default.updateHistograms();
      } catch (error) {
        refreshSucceeded = false;
        const errorInfo = status.errorInfo ?? { errors: [] };
        status.errorInfo = errorInfo;
        addComputeError(errorInfo, "Property refresh failed", error);
      }

      previousRun = completed > 0 && failed === 0 && refreshSucceeded;
      onComplete({ succeeded: completed, failed, canceled });
      return true;
    } finally {
      if (status.errorInfo) {
        dropAlreadyComputingErrors(status.errorInfo);
      }
      status.running = false;
      status.previousRun = previousRun;
      status.progressInfo = {};
    }
  }

  @Mutation
  protected setPropertiesImpl(properties: IAnnotationProperty[]) {
    this.properties = [...properties];
  }

  @Mutation
  protected setPropertiesConfigurationId(configurationId: string | null) {
    this.propertiesConfigurationId = configurationId;
  }

  // rawError: true because this rolls back and rethrows so the caller can
  // report the real reason; a bare @Action would replace the message with
  // vuex-module-decorators' generic ERR_ACTION_ACCESS_UNDEFINED text. Part of
  // the create_property chain the AI panel reports on (#1239).
  @Action({ rawError: true })
  protected async setProperties(properties: IAnnotationProperty[]) {
    // The list is saved as the loaded configuration's propertyIds, so it
    // must be the list a fetch loaded for that configuration. One from the
    // previous configuration (an import rollback, a delete, a create right
    // after a switch) would replace the new one's properties with the old
    // ones, and one no fetch has loaded yet (still loading, or the fetch
    // failed) would replace them with whatever the write adds.
    const configurationId = main.configuration?.id;
    if (this.propertiesConfigurationId !== configurationId) {
      throw new Error(
        "The properties of this configuration have not loaded, so the " +
          "property list was not saved. Try again once they have loaded.",
      );
    }
    const configuration = main.configuration!;
    let saves = pendingPropertySaves.get(configuration.id);
    if (!saves) {
      saves = { pending: 0, failed: false, before: new Map() };
      pendingPropertySaves.set(configuration.id, saves);
    }
    for (const property of this.properties) {
      saves.before.set(property.id, property);
    }
    saves.pending++;
    this.setPropertiesImpl(properties);
    const listedIds = this.properties.map((p) => p.id);
    const propertyIds = [
      ...listedIds,
      ...configuration.propertyIds.filter(
        (id) =>
          adoptedUnloadedPropertyIds.has(`${configuration.id}:${id}`) &&
          !listedIds.includes(id),
      ),
    ];
    try {
      await this.context.dispatch("updateConfigurationProperties", propertyIds);
    } catch (error) {
      saves.failed = true;
      throw error;
    } finally {
      if (--saves.pending === 0) {
        pendingPropertySaves.delete(configuration.id);
        // By now updateConfigurationProperties has put back the ids the
        // server holds (see writeConfigurationKey). Rebuild the list from
        // them rather than restore a snapshot, which a later save or a fetch
        // during the await may have superseded. Not if the list is now
        // another configuration's (that one's fetch landed meanwhile).
        // The restore landed on the loaded object if it has this id (a
        // switch away and back loads a new one), else on the captured one.
        const restoredIds = (
          main.configuration?.id === configurationId
            ? main.configuration
            : configuration
        ).propertyIds;
        if (
          saves.failed &&
          this.propertiesConfigurationId === configurationId
        ) {
          const known = new Map(saves.before);
          for (const property of this.properties) {
            known.set(property.id, property);
          }
          this.setPropertiesImpl(
            restoredIds.flatMap((id) => {
              const property = known.get(id);
              return property ? [property] : [];
            }),
          );
        }
      }
    }
    // The plots and track label below are the loaded configuration's: after
    // a switch during the save they belong to another one.
    if (main.configuration?.id !== configurationId) {
      return;
    }
    // The persisted plot resolver drops axes whose property is unknown, but a
    // live deletion must do the same immediately. Reconcile only AFTER the
    // propertyIds write succeeds so a failed backend sync leaves both the
    // property list and every plot untouched. The plural action batches all
    // affected plots into one annotation-browser configuration save.
    await (
      await import("./filters")
    ).default.reconcileAnalysisPlotsForPropertyIds(propertyIds);
    // Same contract for the Connections tab's track-label path (dynamic
    // import for the same cycle reason as filters).
    await (
      await import("./connectionList")
    ).default.reconcileTrackLabelPathForPropertyIds(propertyIds);
  }

  @Mutation
  setWorkerImageList(list: IWorkerImageList) {
    this.workerImageList = list;
  }

  @Action
  // Fetch properties corresponding of the configuration
  // This action should be called when changing configuration
  async fetchProperties() {
    if (main.configuration) {
      const configuration = main.configuration;
      const propertyIds = configuration.propertyIds;
      // The server omits ids it cannot resolve. A deleted property should
      // drop out, but one being created is in the local configuration before
      // its propertyIds save lands, so the server omits it too. Keep the
      // loaded copy of those only (pending now, or when the request went
      // out), or the next setProperties would persist the drop.
      const pendingAtRequest = new Set(pendingPropertyIds);
      // This fetch loads (or finds deleted) the adoptions requested with it.
      const adoptedAtRequest = propertyIds
        .map((id) => `${configuration.id}:${id}`)
        .filter((key) => adoptedUnloadedPropertyIds.has(key));
      const fetched = new Map(
        (await this.propertiesAPI.getProperties(propertyIds)).map(
          (property) => [property.id, property],
        ),
      );
      // A response for a configuration that has since been replaced (e.g.
      // a dataset switch while a fetch was in flight) must not overwrite
      // the new configuration's properties.
      if (main.configuration?.id !== configuration.id) {
        return;
      }
      const loaded = new Map(
        this.properties.map((property) => [property.id, property]),
      );
      const isPending = (id: string) =>
        pendingAtRequest.has(id) || pendingPropertyIds.has(id);
      this.setPropertiesImpl(
        propertyIds.flatMap((id) => {
          const property =
            fetched.get(id) ?? (isPending(id) ? loaded.get(id) : undefined);
          return property ? [property] : [];
        }),
      );
      this.setPropertiesConfigurationId(configuration.id);
      for (const key of adoptedAtRequest) {
        adoptedUnloadedPropertyIds.delete(key);
      }
      // Properties may load after fetchPropertyValues already ran (the stub
      // fetch can resolve first when cached), so trigger the count fetch here
      // too; the guard in fetchUncomputedCounts dedupes (no-op in wholesale
      // mode or before stub-only mode is known).
      this.fetchUncomputedCounts();
      // Path discovery asks about the loaded properties, so for the same
      // reason it re-runs here, but only for a property set it has not
      // asked about (fetchPropertyValues always runs it).
      if (
        annotations.stubOnlyMode &&
        main.dataset?.id &&
        propertyPathsKey(main.dataset.id, this.properties) !==
          propertyPathsRequestKey
      ) {
        this.fetchPropertyPaths().catch((error: Error) =>
          logError(`Property path discovery failed: ${error.message}`),
        );
      }
    }
  }

  // Smart entry used by callers (dataset mount, import, compute completion).
  // In lazy (stub-only) mode it avoids loading every value into memory: it
  // asks the server for each property's paths and loads values only for the
  // visible set.
  // Otherwise it loads everything as before. The property-filter case (which
  // still needs every value for client-side filtered drawing) is handled by
  // AnnotationViewer, which calls fetchAllPropertyValues while a filter is on.
  /**
   * A server job (materialize, score, neighborhood) created a property and
   * registered it in the configuration itself; the client's copy of the
   * configuration does not know it yet, so fetchProperties would not load
   * it and the new measurement stayed invisible until a reload. Adopt the
   * id locally (the server already saved it) and as confirmed, so a pending
   * propertyIds save that fails does not restore it away. Until a fetch
   * loads it, saves carry it over.
   */
  @Action
  async adoptServerRegisteredProperty(propertyId: string) {
    const configuration = main.configuration;
    if (!configuration) {
      return;
    }
    adoptServerConfirmedPropertyId(configuration, propertyId);
    if (!this.properties.some((property) => property.id === propertyId)) {
      adoptedUnloadedPropertyIds.add(`${configuration.id}:${propertyId}`);
    }
  }

  @Action({ rawError: true })
  async fetchPropertyValues() {
    if (!main.dataset?.id) {
      return;
    }
    this.bumpPropertyValuesRevision();
    // In the same tick as the bump, so revision-keyed consumers see one
    // consistent readiness change (see propertyValuesDatasetId).
    this.setPropertyValuesDatasetId(main.dataset.id);
    if (annotations.stubOnlyMode) {
      await this.fetchPropertyPaths();
      this.ensureVisiblePropertyValues();
      this.fetchUncomputedCounts();
      return;
    }
    await this.fetchAllPropertyValues();
  }

  // Lazy mode: refresh the per-property uncomputed-annotation counts from the
  // server (counts only — never values). No-op in wholesale mode, where the
  // count is derived from the resident annotation set. Runs the fetch outside
  // the action proxy (vuex-module-decorators breaks state/mutation access
  // after await).
  @Action
  fetchUncomputedCounts() {
    // Needs both lazy mode AND a loaded property list. These are populated by
    // two independent async flows (fetchAnnotations sets stubOnlyMode;
    // fetchProperties loads properties) with no guaranteed order, so this is
    // called from both fetchPropertyValues and fetchProperties; the
    // properties-empty guard makes whichever fires first a no-op, so it runs
    // exactly once per open (when both are ready). No properties => nothing to
    // count.
    if (
      !annotations.stubOnlyMode ||
      !main.dataset?.id ||
      this.properties.length === 0
    ) {
      return;
    }
    _fetchUncomputedCounts(
      this.propertiesAPI,
      main.dataset.id,
      this.properties,
    );
  }

  @Action({ rawError: true })
  async fetchAllPropertyValues() {
    const generation = propertyDatasetGeneration;
    // Claim before the early return so a bail-out also supersedes an in-flight
    // load (see allPropertyValuesGuard).
    const token = allPropertyValuesGuard.next();
    if (!main.dataset?.id) {
      return;
    }
    const datasetId = main.dataset.id;
    const values = await this.propertiesAPI.getPropertyValues(datasetId);
    // A dataset switch can overlap two loads; the old one must not land last.
    if (
      generation !== propertyDatasetGeneration ||
      !allPropertyValuesGuard.isCurrent(token) ||
      main.dataset?.id !== datasetId
    ) {
      return;
    }
    this.updatePropertyValues(values);
    await this.fetchVirtualPropertyValues();
  }

  // Lazy mode: discover the stored property paths (the columns) of the
  // loaded properties. A property covers only the annotations matching its
  // tags and shape, so the server returns documents per property rather
  // than a dataset-wide sample, which missed any property not computed on
  // the oldest annotations (issue #1463). No-op in wholesale mode, where
  // the paths come from the resident values.
  @Action({ rawError: true })
  async fetchPropertyPaths() {
    // Claim before the early returns so a bail-out also supersedes an
    // in-flight discovery for a previous dataset or property set.
    const token = propertyPathsGuard.next();
    if (!annotations.stubOnlyMode || !main.dataset?.id) {
      return;
    }
    const datasetId = main.dataset.id;
    const propertyIds = this.properties.map((property) => property.id);
    propertyPathsRequestKey = propertyPathsKey(datasetId, this.properties);
    const documents =
      propertyIds.length > 0
        ? await this.propertiesAPI.getPropertyValueSamples(
            datasetId,
            propertyIds,
          )
        : [];
    if (
      !propertyPathsGuard.isCurrent(token) ||
      main.dataset?.id !== datasetId
    ) {
      return;
    }
    this.setDiscoveredPropertyPaths(
      collectLeafPaths(documents.map((entry) => entry.values)),
    );
  }

  // Lazy mode: ensure the rendered annotations have values for the displayed
  // columns, pruning the cache to that set. Runs the fetch outside the action
  // proxy (vuex-module-decorators breaks after await).
  @Action
  ensureVisiblePropertyValues() {
    const token = visiblePropertyValuesGuard.next();
    if (!annotations.stubOnlyMode || !main.dataset?.id) {
      return;
    }
    // Claim the latest token up front so any in-flight fetch from a prior call
    // is superseded (and a synchronous prune below reflects the latest set).
    const visibleIds = [...annotations.visibleAnnotationIds];
    const keepIds = new Set(visibleIds);
    const paths = this.displayedPropertyPaths;
    const idsToFetch = idsMissingPaths(visibleIds, this.propertyValues, paths);
    if (idsToFetch.length === 0) {
      // Nothing to fetch; only prune if the cache holds values outside the
      // visible set. Skipping the no-op rebuild avoids churning the tooltip /
      // path watchers on every pan when nothing actually changed.
      const hasStale = Object.keys(this.propertyValues).some(
        (id) => !keepIds.has(id),
      );
      if (hasStale) {
        this.mergeVisiblePropertyValues({ newEntries: [], keepIds });
      }
      return;
    }
    _fetchVisiblePropertyValues(
      this.propertiesAPI,
      main.dataset.id,
      idsToFetch,
      paths,
      keepIds,
      token,
    );
  }

  // rawError: true because both awaits here propagate on failure (the
  // annotation_property POST, and the propertyIds sync inside setProperties)
  // and the AI panel reports that reason to the user. See setProperties.
  @Action({ rawError: true })
  async createProperty(property: IAnnotationPropertyConfiguration) {
    const configurationId = main.configuration?.id;
    const newProperty = await this.propertiesAPI.createProperty(property);
    // After a switch to another configuration, this.properties may still be
    // the previous one's list (the new one's fetch lands later), and
    // setProperties would save it as the newly loaded configuration's
    // propertyIds. Register nothing: the property stays unattached.
    if (newProperty && main.configuration?.id !== configurationId) {
      throw new Error(
        "Another configuration was opened while the property was being " +
          "created, so it was not added to either configuration.",
      );
    }
    if (newProperty) {
      // Pending until the configuration's propertyIds save settles; see
      // fetchProperties.
      pendingPropertyIds.add(newProperty.id);
      try {
        await this.setProperties([...this.properties, newProperty]);
      } finally {
        pendingPropertyIds.delete(newProperty.id);
      }
    }
    return newProperty;
  }

  // Both deletion actions propagate configuration-sync failures to callers;
  // rawError preserves the backend message across each decorator boundary.
  @Action({ rawError: true })
  async deleteProperty(propertyId: string) {
    await this.deleteProperties([propertyId]);
  }

  // Batch variant: removes all the given properties with a single
  // configuration sync instead of one per property.
  @Action({ rawError: true })
  async deleteProperties(propertyIds: string[]) {
    // TODO: temp another configuration could be using this property!
    // await this.propertiesAPI.deleteProperty(propertyId);
    const removedIds = new Set(propertyIds);
    await this.setProperties(
      this.properties.filter((p) => !removedIds.has(p.id)),
    );
  }

  @Action
  async deletePropertyValues({
    propertyId,
    datasetId,
  }: {
    propertyId: string;
    // The dataset whose values to delete, captured by the caller: another
    // dataset may be open by the time this runs.
    datasetId: string;
  }) {
    await this.propertiesAPI.deletePropertyValues(propertyId, datasetId);
    if (main.dataset?.id === datasetId) {
      await this.fetchPropertyValues();
    }
  }

  @Action
  async fetchWorkerImageList() {
    if (!main.isLoggedIn) {
      return;
    }
    const list = await this.propertiesAPI.getWorkerImages();
    // Filter out test images (those with ":test" in their name)
    const filteredList: IWorkerImageList = {};
    for (const [imageName, imageData] of Object.entries(list)) {
      if (!imageName.includes(":test")) {
        // images with ":test" are used for unit tests and so should not be shown
        filteredList[imageName] = imageData;
      }
    }
    this.setWorkerImageList(filteredList);
  }

  @Action
  async requestWorkerInterface(image: string) {
    const response = await this.propertiesAPI.requestWorkerInterface(image);
    const jobId = response.data[0]?._id;
    if (!jobId) {
      return;
    }
    return jobs.addJob({ jobId: jobId, datasetId: main.dataset?.id || null });
  }

  @Action
  async requestWorkerPreview({
    image,
    tool,
    workerInterface,
  }: {
    image: string;
    tool: IToolConfiguration;
    workerInterface: IWorkerInterfaceValues;
  }) {
    if (!main.dataset || !main.configuration) {
      return;
    }
    const datasetId = main.dataset.id;
    const { location, channel } = await annotations.context.dispatch(
      "getAnnotationLocationFromTool",
      tool,
    );
    const tile = { ...location };
    this.propertiesAPI
      .requestWorkerPreview(
        image,
        tool,
        datasetId,
        workerInterface,
        {
          location,
          channel,
          tile,
        },
        main.layers,
      )
      .then((response: any) => {
        // Keep track of running jobs
        const job = response.data[0];
        if (!job) {
          return;
        }
        if (job && job._id) {
          jobs
            .addJob({
              jobId: job._id,
              datasetId: main.dataset?.id || "",
            })
            .then((success: boolean) => {
              if (success) {
                this.clearPendingWorkerPreviewTimeout(image);
                this.fetchWorkerPreview(image);
              }
            });
          const handle = setTimeout(() => {
            this.clearPendingWorkerPreviewTimeout(image);
            this.fetchWorkerPreview(image);
          }, 5000);
          this.setPendingWorkerPreviewTimeout({ image, handle });
        }
      });
  }

  get showAdvancedOptionsPanel() {
    return (image: string) => {
      const labels = this.workerImageList[image];
      return labels
        ? labels.advancedOptionsPanel?.toLowerCase() !== "false"
        : true;
    };
  }

  get showAnnotationConfigurationPanel() {
    return (image: string) => {
      const labels = this.workerImageList[image];
      return labels
        ? labels.annotationConfigurationPanel?.toLowerCase() !== "false"
        : true;
    };
  }

  get defaultToolName() {
    return (image: string) => {
      const labels = this.workerImageList[image];
      return labels ? labels.defaultToolName : null;
    };
  }

  get hasPreview() {
    return (image: string) => {
      const labels = this.workerImageList[image];
      return labels ? labels.hasPreview?.toLowerCase() === "true" : false;
    };
  }
}

const propertiesModule = getModule(Properties);
export default propertiesModule;

// Stale-response guard for the visible-property-value fetch: rapid pans can fire
// overlapping fetches scoped to different visible sets; only the latest may
// merge. Without it, a slow earlier fetch resolving last prunes freshly-fetched
// entries against its stale keepIds. The wholesale load has its own guard
// (allPropertyValuesGuard) rather than sharing this one: a spatial table switch
// bumps this one, and must not drop the ordinary load.
const visiblePropertyValuesGuard = createSequenceGuard();

// Stale-response guard for the wholesale load: overlapping loads (of one
// dataset, or across a switch) commit only the latest.
const allPropertyValuesGuard = createSequenceGuard();
// fetchPropertyPaths: a discovery for an earlier dataset or property set must
// not land after a later one.
const propertyPathsGuard = createSequenceGuard();

function propertyPathsKey(
  datasetId: string,
  properties: IAnnotationProperty[],
): string {
  return [datasetId, ...properties.map((property) => property.id).sort()].join(
    ":",
  );
}

/**
 * Fetch property values for the given ids (lazy mode) and merge them scoped to
 * `keepIds`. Runs outside the Vuex action proxy — vuex-module-decorators breaks
 * state/mutation access after `await`, so we commit via the module instance.
 *
 * `token` is the guard token captured when this fetch was scheduled; the result
 * is dropped if a newer fetch/prune superseded it while we were awaiting.
 */
async function _fetchVisiblePropertyValues(
  api: typeof main.propertiesAPI,
  datasetId: string,
  idsToFetch: string[],
  paths: string[][],
  keepIds: Set<string>,
  token: number,
) {
  try {
    const newEntries = await api.getPropertyValuesForIds(
      datasetId,
      idsToFetch,
      paths,
    );
    if (
      visiblePropertyValuesGuard.isCurrent(token) &&
      main.dataset?.id === datasetId
    ) {
      propertiesModule.mergeVisiblePropertyValues({ newEntries, keepIds });
    }
  } catch (error) {
    logError(`Property value fetch failed: ${(error as Error).message}`);
  }
}

/**
 * Fetch the per-property uncomputed-annotation counts (lazy mode) and store
 * them. Runs outside the Vuex action proxy — vuex-module-decorators breaks
 * state/mutation access after `await`, so we commit via the module instance.
 */
async function _fetchUncomputedCounts(
  api: typeof main.propertiesAPI,
  datasetId: string,
  properties: IAnnotationProperty[],
) {
  try {
    const counts = await api.getUncomputedCounts(datasetId, properties);
    propertiesModule.setUncomputedCounts(counts);
  } catch (error) {
    logError(`Uncomputed count fetch failed: ${(error as Error).message}`);
  }
}

// Self-accept HMR to prevent vuex-module-decorators from re-registering
// the dynamic module (which causes duplicate getters and state overwrites).
if (import.meta.hot) {
  import.meta.hot.accept();
}
