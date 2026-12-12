import { requireDatasetScales } from "@/utils/scales";
import {
  getModule,
  Action,
  Module,
  Mutation,
  VuexModule,
} from "vuex-module-decorators";
import store from "./root";

import main from "./index";
import sync from "./sync";
import { sessionEndedSignal } from "./batchRuns";
import jobs, {
  toolRunKey,
  createProgressEventCallback,
  createErrorEventCallback,
} from "./jobs";

import {
  IAnnotation,
  IAnnotationConnection,
  IGeoJSPosition,
  IToolConfiguration,
  IAnnotationBase,
  IAnnotationConnectionBase,
  IWorkerInterfaceValues,
  IAnnotationComputeJob,
  IProgressInfo,
  IErrorInfoList,
  ProgressType,
  IJobEventData,
  IDatasetView,
  IAnnotationLocation,
  type IAnnotationStub,
  type TAnnotationOrStub,
  type THydrationMode,
  type IVisibilityConfig,
  type IAnnotationOverviewConfig,
  resolveVisibilityConfig,
  resolveAnnotationOverviewConfig,
  ANNOTATION_LIST_SERVER_THRESHOLD,
  IComputeJob,
  IScales,
} from "./model";
import type AnnotationsAPI from "./AnnotationsAPI";

import { markRaw, toRaw } from "vue";
import {
  simpleCentroid,
  selectStableSubset,
  selectLargestBySize,
  stubFromAnnotation,
  idsNeedingHydration,
  planHydrationEvictions,
  idHasHydratableShape,
  materializeStubAnnotation,
} from "@/utils/annotation";
import { selectVisibleIds, clampVisibleBudget } from "@/utils/visibilityBudget";
import {
  annotationSpatialIndex,
  frameKeyForLocation,
  type IBoundingBox,
} from "@/utils/spatialIndex";
import {
  createDebouncedAbortableTask,
  isAbortError,
} from "@/utils/debouncedAbortable";
import {
  buildStubUpdates,
  getAnnotationUpdatePatch,
  type AnnotationUpdatePatch,
  type IStubFieldUpdate,
} from "@/utils/annotationUpdate";
import { logError } from "@/utils/log";
import { TIMELAPSE_CONNECTION_TAG } from "./constants";
import { stubPerf } from "@/utils/stubPerf";
import { createSequenceGuard } from "@/utils/sequenceGuard";
import { annotationLoadingTitle } from "@/utils/loadingLabels";
import progress from "./progress";
import { IAnnotationSetup } from "@/tools/creation/templates/AnnotationConfiguration.vue";

type IndexedAnnotationUpdate = {
  annotation: IAnnotation;
  index: number;
  updateCentroid?: boolean;
};

// Whether a failed color write can have changed backend colors. 400
// (validation), 401 and 403 (authentication/authorization) are all raised
// BEFORE the first mutation — the color endpoints check dataset WRITE access
// up front, and the bulk update's access check precedes its saves — so those
// leave colors untouched: the legend must stay and the refetch is pure
// waste (a READ-only user clicking Apply used to lose their valid legend to
// a guaranteed-no-write 403). Anything else can be a partial write.
function failureMayHaveWritten(error: unknown): boolean {
  const status = (error as any)?.response?.status;
  return status !== 400 && status !== 401 && status !== 403;
}

function cloneAnnotation(annotation: IAnnotation): IAnnotation {
  const rawAnnotation = toRaw(annotation);
  return markRaw({
    ...rawAnnotation,
    tags: [...rawAnnotation.tags],
    location: { ...rawAnnotation.location },
    coordinates: toRaw(rawAnnotation.coordinates),
  });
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

@Module({ dynamic: true, store, name: "annotation" })
export class Annotations extends VuexModule {
  annotationsAPI = main.annotationsAPI;

  // Annotations from the current dataset and configuration
  annotations: IAnnotation[] = [];
  // Connections from the current dataset and configuration
  annotationConnections: IAnnotationConnection[] = [];

  annotationCentroids: { [annotationId: string]: IGeoJSPosition } = {};
  annotationIdToIdx: { [annotationId: string]: number } = {};

  selectedAnnotationIds: Set<string> = markRaw(new Set());
  activeAnnotationIds: string[] = [];

  // Store copied annotations for paste operation
  copiedAnnotations: IAnnotation[] = [];

  pendingAnnotation: IAnnotation | null = null;
  submitPendingAnnotationTimeout: number = 1;
  submitPendingAnnotation: ((submit: boolean) => void) | null = null;

  isDeletingAnnotations: boolean = false;

  // When true, annotations[] is empty and all metadata lives in annotationStubs.
  stubOnlyMode: boolean = false;

  // Cheap change identity for annotation CONTENT and MEMBERSHIP. Every
  // mutation that adds, removes, or edits annotations (or stubs) bumps it;
  // view-only mutations (hover, selection, activation) must not. Above the
  // analysis plot cap the server-gate refresh watches this instead of
  // hashing a 700K-stub population per reactive touch (SERVER_GATING.md).
  // Guarded by annotationContentRevision.test.ts, including a source scan
  // that fails by name when a content-changing mutation forgets its bump.
  contentRevision: number = 0;

  // Whether the annotation browser list should use the backend-paginated
  // (server) list instead of materializing a client-side v-data-table. True in
  // stub-only mode (the client has no full annotations to list) and for
  // fully-fetched datasets too large to sort/render as client table rows —
  // possible because stubThreshold (a data-loading knob) can sit well above
  // the table's materialization limit. Note: the server list cannot apply ROI
  // filters (a client-side polygon test); the list UI surfaces a warning.
  get isListServerMode() {
    return (
      this.stubOnlyMode ||
      this.annotations.length > ANNOTATION_LIST_SERVER_THRESHOLD
    );
  }

  get allAnnotationIds() {
    if (this.stubOnlyMode) {
      return Array.from(this.annotationStubs.keys());
    }
    return this.annotations.map((annotation: IAnnotation) => annotation.id);
  }

  get isAnnotationSelected() {
    const ids = this.selectedAnnotationIds;
    return (annotationId: string) => ids.has(annotationId);
  }

  // The selection with ids that no longer resolve dropped: a delete or undo
  // can leave stale ids behind, and a bulk action or export sized by the raw
  // selection would then silently mis-scope (a stale id counted against
  // annotationCount can make a real subset look like the whole dataset).
  get resolvedSelectedAnnotationIds(): string[] {
    const resolve = this.getAnnotationOrStubFromId;
    return Array.from(this.selectedAnnotationIds).filter(
      (id) => resolve(id) !== undefined,
    );
  }

  get isDeleting() {
    return this.isDeletingAnnotations;
  }

  get inactiveAnnotationIds() {
    const activeIds = new Set(this.activeAnnotationIds);
    return this.allAnnotationIds.filter((id: string) => !activeIds.has(id));
  }

  get getAnnotationFromId() {
    // Resolved once per getter access (not per call) so the hot resolution path
    // — and callers that capture this function once and call it in a loop (e.g.
    // the connection-draw loop) — don't pay a cross-store `main.dataset` read on
    // every id. Only used to stamp materialized point stubs (below).
    const datasetId = main.dataset?.id ?? "";
    return (annotationId: string): IAnnotation | undefined => {
      const hydrated = this.hydratedAnnotations.get(annotationId);
      if (hydrated) {
        return hydrated;
      }
      const idx = this.annotationIdToIdx[annotationId];
      if (idx !== undefined) {
        return this.annotations[idx];
      }
      // A point never hydrates (its centroid IS its only coordinate), so resolve
      // a point stub to a materialized full annotation. This keeps connection
      // rendering, copy/paste, and timelapse linking — all of which resolve ids
      // through this getter — working for point annotations in stub-only mode.
      // Non-point stubs return undefined (they need real hydration).
      const stub = this.annotationStubs.get(annotationId);
      return stub ? materializeStubAnnotation(stub, datasetId) : undefined;
    };
  }

  /**
   * Resolve an id to whatever representation is loaded — hydrated, full, or
   * raw stub — without materializing the whole stub map. Unlike
   * `getAnnotationFromId`, this returns non-point stubs as-is (typed as the
   * honest union), so callers that only need stub fields can look ids up in
   * O(1) instead of scanning `annotationsForIteration`.
   */
  get getAnnotationOrStubFromId() {
    return (annotationId: string): TAnnotationOrStub | undefined => {
      const hydrated = this.hydratedAnnotations.get(annotationId);
      if (hydrated) {
        return hydrated;
      }
      const idx = this.annotationIdToIdx[annotationId];
      if (idx !== undefined) {
        return this.annotations[idx];
      }
      return this.annotationStubs.get(annotationId);
    };
  }

  get annotationTags() {
    const tagSet: Set<string> = new Set();
    if (this.stubOnlyMode) {
      for (const stub of this.annotationStubs.values()) {
        for (const tag of stub.tags) {
          tagSet.add(tag);
        }
      }
    } else {
      for (const { tags } of this.annotations) {
        for (const tag of tags) {
          tagSet.add(tag);
        }
      }
    }
    return tagSet;
  }

  /**
   * How many objects the dataset has, without allocating. Deliberately not
   * `annotationsForIteration.length`: that materializes an array from the stub
   * map, which is 700K+ entries on a large dataset — far too expensive for a
   * count rendered in a tab badge.
   */
  get annotationCount(): number {
    return this.stubOnlyMode
      ? this.annotationStubs.size
      : this.annotations.length;
  }

  get annotationsForIteration(): TAnnotationOrStub[] {
    if (!this.stubOnlyMode) {
      return this.annotations;
    }
    // In stub-only mode the full annotations[] array is empty; iterate the
    // stub map instead. Typed as the honest union so consumers must narrow via
    // isHydratedAnnotation before touching coordinates/name/shape (Finding 6).
    return Array.from(this.annotationStubs.values());
  }

  hoveredAnnotationId: string | null = null;

  annotationStubs: Map<string, IAnnotationStub> = markRaw(new Map());
  hydratedAnnotations: Map<string, IAnnotation> = markRaw(new Map());
  visibleAnnotationIds: Set<string> = markRaw(new Set());
  hydrationMode: THydrationMode = "dots";
  visibilityConfig: IVisibilityConfig = resolveVisibilityConfig();
  overviewConfig: IAnnotationOverviewConfig = resolveAnnotationOverviewConfig();
  mutationCounter = 0;
  visibilitySuppressed = false;

  // Average annotation radius (world units) over the loaded stubs, computed once
  // when stubs are set. Feeds the density-derived zoomed-out render budget.
  averageStubRadius = 0;

  // Counts within the ACTUAL (unexpanded) viewport on the current frame, set by
  // each visibility update. The render-coverage indicator reads these to show
  // how much of what's in view is actually drawn.
  viewportAnnotationCount = 0;
  viewportRenderedCount = 0;

  @Mutation
  setVisibilityConfig(config: Partial<IVisibilityConfig>) {
    this.visibilityConfig = { ...this.visibilityConfig, ...config };
  }

  @Mutation
  replaceVisibilityConfig(config?: Partial<IVisibilityConfig>) {
    this.visibilityConfig = resolveVisibilityConfig(config);
  }

  // Load configuration metadata over the shipped defaults so configurations
  // created before persistence (and partial metadata from future migrations)
  // always get a complete, independent settings object.
  @Action
  loadVisibilityConfig(config?: Partial<IVisibilityConfig>) {
    this.replaceVisibilityConfig(config);
  }

  @Action
  async updateVisibilityConfig(config: Partial<IVisibilityConfig>) {
    this.setVisibilityConfig(config);
    await main.saveVisibilityConfig(this.visibilityConfig);
  }

  // Reset the shared configuration metadata as well as the live renderer.
  @Action
  async resetVisibilityConfig() {
    this.replaceVisibilityConfig();
    await main.saveVisibilityConfig(this.visibilityConfig);
  }

  @Mutation
  setOverviewConfig(config: Partial<IAnnotationOverviewConfig>) {
    this.overviewConfig = { ...this.overviewConfig, ...config };
  }

  @Mutation
  replaceOverviewConfig(config?: Partial<IAnnotationOverviewConfig>) {
    this.overviewConfig = resolveAnnotationOverviewConfig(config);
  }

  @Action
  loadOverviewConfig(config?: Partial<IAnnotationOverviewConfig>) {
    this.replaceOverviewConfig(config);
  }

  @Action
  async updateOverviewConfig(config: Partial<IAnnotationOverviewConfig>) {
    this.setOverviewConfig(config);
    await main.saveOverviewConfig(this.overviewConfig);
  }

  @Action
  async resetOverviewConfig() {
    this.replaceOverviewConfig();
    await main.saveOverviewConfig(this.overviewConfig);
  }

  @Mutation
  bumpMutationCounter() {
    this.mutationCounter += 1;
  }

  @Mutation
  setVisibilitySuppressed(value: boolean) {
    this.visibilitySuppressed = value;
  }

  @Mutation
  setAverageStubRadius(value: number) {
    this.averageStubRadius = value;
  }

  @Mutation
  setViewportCounts(counts: { total: number; rendered: number }) {
    this.viewportAnnotationCount = counts.total;
    this.viewportRenderedCount = counts.rendered;
  }

  get isHydrated() {
    return (id: string): boolean => this.hydratedAnnotations.has(id);
  }

  get getStub() {
    return (id: string): IAnnotationStub | undefined =>
      this.annotationStubs.get(id);
  }

  get getHydratedAnnotation() {
    return (id: string): IAnnotation | undefined =>
      this.hydratedAnnotations.get(id);
  }

  get isVisible() {
    return (id: string): boolean => this.visibleAnnotationIds.has(id);
  }

  get shouldRenderAsShape() {
    return (id: string): boolean => {
      if (this.selectedAnnotationIds.has(id)) {
        return this.hydratedAnnotations.has(id);
      }
      return (
        this.hydrationMode === "shapes" && this.hydratedAnnotations.has(id)
      );
    };
  }

  get getForRendering() {
    return (id: string): TAnnotationOrStub | undefined => {
      if (this.shouldRenderAsShape(id)) {
        return this.hydratedAnnotations.get(id);
      }
      return this.annotationStubs.get(id);
    };
  }

  @Mutation
  setCopiedAnnotations(annotations: IAnnotation[]) {
    this.copiedAnnotations = annotations;
  }

  @Action
  copySelectedAnnotations() {
    this.setCopiedAnnotations(
      [...this.selectedAnnotationIds]
        .map((id) => this.getAnnotationFromId(id))
        .filter((a): a is IAnnotation => a !== undefined),
    );
  }

  @Action
  async createMultipleAnnotations(
    annotationBases: IAnnotationBase[],
  ): Promise<IAnnotation[]> {
    if (annotationBases.length === 0 || !main.isLoggedIn) {
      return [];
    }

    sync.setSaving(true);
    try {
      const newAnnotations =
        await this.annotationsAPI.createMultipleAnnotations(annotationBases);

      // Add the new annotations to the store
      if (newAnnotations && newAnnotations.length > 0) {
        this.addAnnotationsImpl(newAnnotations);
        this.bumpMutationCounter();
      }

      return newAnnotations || [];
    } catch (error) {
      logError((error as Error).message);
      return [];
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  async pasteAnnotations() {
    if (!this.copiedAnnotations.length || !main.dataset) {
      return;
    }

    // Get current location
    const currentLocation = {
      XY: main.xy,
      Z: main.z,
      Time: main.time,
    };

    // Create new annotation bases from copied annotations with updated location
    const annotationBases: IAnnotationBase[] = this.copiedAnnotations.map(
      (annotation) => {
        // Create a deep clone of the annotation to avoid mutating the original
        return {
          tags: [...annotation.tags],
          shape: annotation.shape,
          location: { ...currentLocation },
          channel: annotation.channel,
          coordinates: [...annotation.coordinates],
          datasetId: main.dataset!.id,
          color: annotation.color,
        };
      },
    );

    // Create the new annotations
    await this.createMultipleAnnotations(annotationBases);
  }

  @Action
  async undoOrRedo(undo: boolean) {
    if (!main.isLoggedIn) {
      return;
    }
    // Undo the pending annotation if there is one
    if (undo && this.submitPendingAnnotation) {
      this.submitPendingAnnotation(false);
      return;
    }

    // Otherwise, call the undo/redo endpoint of the API and refetch annotations
    const datasetId = main.dataset?.id;
    if (!datasetId) {
      return;
    }
    try {
      sync.setSaving(true);
      // Add progress bar
      let progressId: string | null = null;
      if (undo) {
        progressId = await progress.create({
          type: ProgressType.ANNOTATION_UNDO,
          title: "Undoing",
        });
        await this.annotationsAPI.undo(datasetId);
      } else {
        progressId = await progress.create({
          type: ProgressType.ANNOTATION_REDO,
          title: "Redoing",
        });
        await this.annotationsAPI.redo(datasetId);
      }
      this.bumpMutationCounter();
      this.context.dispatch("fetchAnnotations");
      progress.complete(progressId);
      sync.setSaving(false);
    } catch (error) {
      sync.setSaving(error as Error);
    }
  }

  @Mutation
  public setHoveredAnnotationId(id: string | null) {
    this.hoveredAnnotationId = id;
  }

  @Mutation
  protected resetAnnotationStateImpl() {
    this.selectedAnnotationIds = markRaw(new Set());
    this.activeAnnotationIds = [];
    this.copiedAnnotations = [];
    this.hoveredAnnotationId = null;
    this.pendingAnnotation = null;
    this.submitPendingAnnotation = null;
    // Drop the previous dataset's annotations and connections. Without this,
    // navigating away from a viewer (e.g. on logout, or to a non-viewer
    // route) leaves the full array pinned on the heap until the next viewer
    // entry calls fetchAnnotations.
    this.annotations = [];
    this.annotationConnections = [];
    this.annotationCentroids = markRaw({});
    this.annotationIdToIdx = markRaw({});
    // Stub-only state. Without this, switching/clearing a large dataset (e.g.
    // 708K) leaves the stub map, hydration cache, and centroid spatial index
    // pinned on the heap until the next fetchAnnotations happens to call
    // setAnnotations([]) — a memory leak and a stale-state risk. Mirror the
    // empty-load clearing semantics here, and cancel any in-flight viewport
    // hydration so a late response can't repopulate the just-cleared cache.
    this.annotationStubs = markRaw(new Map());
    this.hydratedAnnotations = markRaw(new Map());
    this.visibleAnnotationIds = markRaw(new Set());
    this.viewportAnnotationCount = 0;
    this.viewportRenderedCount = 0;
    this.averageStubRadius = 0;
    this.stubOnlyMode = false;
    this.visibilitySuppressed = false;
    annotationSpatialIndex.clear();
    viewportHydrationTask.cancel();
    this.contentRevision++;
  }

  // Clear per-dataset annotation state. Call when switching datasets so
  // stale references (selection, active set, copied annotations, hover,
  // pending) don't pin objects from the previous view.
  @Action
  public resetAnnotationState() {
    // If a submission is pending, cancel it so the awaiting Promise inside
    // getAnnotationSubmission resolves (with `false`) and its timer is
    // cleared. Otherwise nulling submitPendingAnnotation in the mutation
    // below would orphan the Promise — the timer's
    // `submitPendingAnnotation?.(true)` would no-op, and createAnnotation
    // would await indefinitely. The callback itself nulls
    // submitPendingAnnotation and pendingAnnotation via their setters.
    if (this.submitPendingAnnotation) {
      this.submitPendingAnnotation(false);
    }
    this.resetAnnotationStateImpl();
  }

  @Mutation
  public activateAnnotations(ids: string[]) {
    const activeIds = new Set(this.activeAnnotationIds);
    const idsToAdd = ids.filter((id: string) => !activeIds.has(id));
    if (idsToAdd.length > 0) {
      this.activeAnnotationIds.push(...idsToAdd);
    }
  }

  @Mutation
  public deactivateAnnotations(ids: string[]) {
    const idsToRemove = new Set(ids);
    this.activeAnnotationIds = this.activeAnnotationIds.filter(
      (id: string) => !idsToRemove.has(id),
    );
  }

  @Action
  public toggleActiveAnnotations(ids: string[]) {
    const activeIds = new Set(this.activeAnnotationIds);
    const toRemove = ids.filter((id: string) => activeIds.has(id));
    const toAdd = ids.filter((id: string) => !activeIds.has(id));
    this.activateAnnotations(toAdd);
    this.deactivateAnnotations(toRemove);
  }

  @Action
  public toggleActiveAnnotation(id: string) {
    this.toggleActiveAnnotations([id]);
  }

  @Mutation
  public setSelected(ids: string[]) {
    this.selectedAnnotationIds = markRaw(new Set(ids));
  }

  @Mutation
  public selectAnnotation(id: string) {
    if (this.selectedAnnotationIds.has(id)) {
      return;
    }
    this.selectedAnnotationIds = markRaw(
      new Set([...this.selectedAnnotationIds, id]),
    );
  }

  @Mutation
  public selectAnnotations(ids: string[]) {
    const current = this.selectedAnnotationIds;
    const toAdd = ids.filter((id) => !current.has(id));
    if (toAdd.length > 0) {
      this.selectedAnnotationIds = markRaw(new Set([...current, ...toAdd]));
    }
  }

  @Mutation
  public unselectAnnotation(id: string) {
    if (!this.selectedAnnotationIds.has(id)) {
      return;
    }
    const next = new Set(this.selectedAnnotationIds);
    next.delete(id);
    this.selectedAnnotationIds = markRaw(next);
  }

  @Mutation
  public unselectAnnotations(ids: string[]) {
    if (ids.length === 0) return;
    const toRemove = new Set(ids);
    this.selectedAnnotationIds = markRaw(
      new Set(
        [...this.selectedAnnotationIds].filter((id) => !toRemove.has(id)),
      ),
    );
  }

  @Action
  public toggleSelected(ids: string[]) {
    const toggledIds = new Set(ids);
    const current = this.selectedAnnotationIds;

    const next: string[] = [];
    for (const id of current) {
      if (!toggledIds.has(id)) {
        next.push(id);
      }
    }
    for (const id of ids) {
      if (!current.has(id)) {
        next.push(id);
      }
    }

    this.setSelected(next);
  }

  @Mutation
  setPendingAnnotation(annotationBase: IAnnotationBase | null) {
    if (!annotationBase) {
      this.pendingAnnotation = null;
    } else {
      this.pendingAnnotation = {
        ...annotationBase,
        id: "pendingAnnotation",
        name: null,
      };
    }
  }

  @Mutation
  setSubmitPendingAnnotationFunction(
    newSubmitFunction: ((x: boolean) => void) | null,
  ) {
    this.submitPendingAnnotation = newSubmitFunction;
  }

  @Action
  private getAnnotationSubmission(annotationBase: IAnnotationBase) {
    // If there is a pending annotation, submit it
    this.submitPendingAnnotation?.(true);

    // Set pending annotation for preview
    this.setPendingAnnotation(annotationBase);

    // Start a new timer to submit the annotation
    const timeoutId = setTimeout(() => {
      this.submitPendingAnnotation?.(true);
    }, 1000 * this.submitPendingAnnotationTimeout);

    // Create a new promise and get its "resolve" function
    let promiseResolve: (submit: boolean) => void;
    const outputPromise = new Promise<boolean>(
      (resolve) => (promiseResolve = resolve),
    );

    // This function will submit or cancel the annotation
    const newSubmitFunction = (x: boolean) => {
      this.setSubmitPendingAnnotationFunction(null);
      this.setPendingAnnotation(null);
      clearTimeout(timeoutId);
      promiseResolve(x);
    };

    this.setSubmitPendingAnnotationFunction(newSubmitFunction);

    return outputPromise;
  }

  @Action
  public async createAnnotation(
    annotationBase: IAnnotationBase,
  ): Promise<IAnnotation | null> {
    const submitted = await this.getAnnotationSubmission(annotationBase);
    if (!submitted || !main.isLoggedIn) {
      return null;
    }

    sync.setSaving(true);
    try {
      const newAnnotation =
        await this.annotationsAPI.createAnnotation(annotationBase);
      if (newAnnotation) {
        this.bumpMutationCounter();
      }
      return newAnnotation;
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  private async addConnectionsForNewAnnotation({
    annotation,
    toolConfiguration,
  }: {
    annotation: IAnnotation;
    toolConfiguration: IToolConfiguration;
  }): Promise<IAnnotationConnection[]> {
    // Find eligible annotations (matching tags and channel)
    const connectTo = toolConfiguration.values.connectTo;
    if (!connectTo?.tags?.length) {
      return [];
    }
    const connectToTags = connectTo.tags;
    const connectToLayer = main.getLayerFromId(connectTo.layer);
    const connectToChannel = connectToLayer?.channel ?? null;

    // API call, the server creates the annotation itself
    const connections =
      (await this.createConnections({
        annotationsIds: [annotation.id],
        tags: connectToTags,
        channelId: connectToChannel,
      })) ?? [];

    // Add the annotations to the store
    connections.forEach((connection: any) => {
      this.addConnectionImpl(connection);
    });

    return connections;
  }

  @Action
  public async addAnnotationFromTool({
    coordinates,
    toolConfiguration,
    datasetId,
  }: {
    coordinates: IGeoJSPosition[];
    toolConfiguration: IToolConfiguration;
    datasetId: string;
  }): Promise<IAnnotation | null> {
    // Create the new annotation on the server
    const { location, channel } =
      await this.getAnnotationLocationFromTool(toolConfiguration);
    const { tags, shape, color } = toolConfiguration.values.annotation;
    const annotationBase: IAnnotationBase = {
      tags,
      shape,
      location,
      channel,
      coordinates,
      datasetId,
      color: color ?? null, // Can be undefined because color was optional
    };
    const annotation = await this.createAnnotation(annotationBase);
    if (!annotation) {
      return null;
    }

    // Add to the store
    this.addAnnotationImpl(annotation);

    // Create the connections
    await this.addConnectionsForNewAnnotation({
      annotation,
      toolConfiguration,
    });

    return annotation;
  }

  // Single interactive add. Clones the whole stub/hydrated maps, so it is
  // O(stub count) per call and MUST NOT be looped (Finding 16) — bulk creation
  // goes through addAnnotationsImpl, which clones each map once for the batch.
  @Mutation
  private addAnnotationImpl(value: IAnnotation) {
    const annotation = markRaw(value);
    this.annotations = [...this.annotations, annotation];
    this.annotationCentroids[annotation.id] = markRaw(
      simpleCentroid(annotation.coordinates),
    );
    this.annotationIdToIdx[value.id] = this.annotations.length - 1;

    const centroid = this.annotationCentroids[value.id];
    this.annotationStubs = markRaw(
      new Map(this.annotationStubs).set(
        value.id,
        stubFromAnnotation(value, centroid),
      ),
    );

    // New annotations are always hydrated
    this.hydratedAnnotations = markRaw(
      new Map(this.hydratedAnnotations).set(value.id, value),
    );

    // Spatial index
    annotationSpatialIndex.insert(
      value.id,
      centroid.x,
      centroid.y,
      frameKeyForLocation(value.location),
    );
    this.contentRevision++;
  }

  @Mutation
  private addAnnotationsImpl(values: IAnnotation[]) {
    const startIndex = this.annotations.length;
    const annotations = values.map((annotation) => markRaw(annotation));
    this.annotations = [...this.annotations, ...annotations];

    const newStubs = new Map(this.annotationStubs);
    const newHydrated = new Map(this.hydratedAnnotations);
    for (let offset = 0; offset < annotations.length; ++offset) {
      const annotation = annotations[offset];
      const index = startIndex + offset;
      const centroid = markRaw(simpleCentroid(annotation.coordinates));
      this.annotationCentroids[annotation.id] = centroid;
      this.annotationIdToIdx[annotation.id] = index;

      newStubs.set(annotation.id, stubFromAnnotation(annotation, centroid));

      // New annotations are always hydrated
      newHydrated.set(annotation.id, annotation);

      // Spatial index
      annotationSpatialIndex.insert(
        annotation.id,
        centroid.x,
        centroid.y,
        frameKeyForLocation(annotation.location),
      );
    }
    this.annotationStubs = markRaw(newStubs);
    this.hydratedAnnotations = markRaw(newHydrated);
    this.contentRevision++;
  }

  @Mutation
  private setAnnotation({
    annotation,
    index,
  }: {
    annotation: IAnnotation;
    index: number;
  }) {
    // Remove old position from spatial index
    const oldStub = this.annotationStubs.get(annotation.id);
    if (oldStub) {
      annotationSpatialIndex.remove(annotation.id);
    }

    const nextAnnotations = [...this.annotations];
    nextAnnotations[index] = markRaw(annotation);
    this.annotations = nextAnnotations;
    this.annotationCentroids[annotation.id] = markRaw(
      simpleCentroid(annotation.coordinates),
    );
    this.annotationIdToIdx[annotation.id] = index;

    const centroid = this.annotationCentroids[annotation.id];
    const newStubs = new Map(this.annotationStubs);
    newStubs.set(annotation.id, stubFromAnnotation(annotation, centroid));
    this.annotationStubs = markRaw(newStubs);

    // Update hydrated if present
    if (this.hydratedAnnotations.has(annotation.id)) {
      this.hydratedAnnotations = markRaw(
        new Map(this.hydratedAnnotations).set(annotation.id, annotation),
      );
    }

    // Insert new position into spatial index
    annotationSpatialIndex.insert(
      annotation.id,
      centroid.x,
      centroid.y,
      frameKeyForLocation(annotation.location),
    );
    this.contentRevision++;
  }

  @Mutation
  private setAnnotationsAtIndices(values: IndexedAnnotationUpdate[]) {
    if (!values.length) {
      return;
    }
    this.contentRevision++;

    const nextAnnotations = [...this.annotations];
    const nextStubs = new Map(this.annotationStubs);
    const nextHydrated = new Map(this.hydratedAnnotations);
    let hydratedChanged = false;
    for (const { annotation: value, index, updateCentroid = true } of values) {
      const annotation = markRaw(value);
      nextAnnotations[index] = annotation;
      if (updateCentroid) {
        this.annotationCentroids[annotation.id] = markRaw(
          simpleCentroid(annotation.coordinates),
        );
      }
      this.annotationIdToIdx[annotation.id] = index;

      // Keep the derived maps the canvas renders from in sync with the edit
      // (Finding 2): layerAnnotations resolves renderData from hydrated/stub
      // maps whenever the stub system is active, so an in-place edit that only
      // touched annotations[] would otherwise repaint stale color/tags/shape.
      const centroid = this.annotationCentroids[annotation.id];
      const oldStub = this.annotationStubs.get(annotation.id);
      if (oldStub) {
        nextStubs.set(annotation.id, stubFromAnnotation(annotation, centroid));
      }
      if (nextHydrated.has(annotation.id)) {
        nextHydrated.set(annotation.id, annotation);
        hydratedChanged = true;
      }
      if (
        oldStub &&
        (updateCentroid ||
          oldStub.location.XY !== annotation.location.XY ||
          oldStub.location.Z !== annotation.location.Z ||
          oldStub.location.Time !== annotation.location.Time)
      ) {
        // insert is upsert-safe, so this repositions the existing node and
        // moves it between frame buckets when location changed.
        annotationSpatialIndex.insert(
          annotation.id,
          centroid.x,
          centroid.y,
          frameKeyForLocation(annotation.location),
        );
      }
    }
    this.annotations = nextAnnotations;
    this.annotationStubs = markRaw(nextStubs);
    if (hydratedChanged) {
      this.hydratedAnnotations = markRaw(nextHydrated);
    }
  }

  @Mutation
  public setAnnotations(
    payload:
      | IAnnotation[]
      | { values: IAnnotation[]; serverStubsFollow?: boolean },
  ) {
    // Accept a bare array (the common case) or an options object. When
    // `serverStubsFollow` is set, a setStubsFromServer call follows
    // immediately and will (re)build the centroids, stub map, and spatial
    // index from server data — so skip the client-side build here instead of
    // doing the O(N) work twice (Finding 14).
    const values = Array.isArray(payload) ? payload : payload.values;
    const serverStubsFollow = Array.isArray(payload)
      ? false
      : !!payload.serverStubsFollow;

    this.annotations = values.map((annotation) => markRaw(annotation));
    this.annotationIdToIdx = markRaw({});
    for (let idx = 0; idx < this.annotations.length; ++idx) {
      this.annotationIdToIdx[this.annotations[idx].id] = idx;
    }

    if (!serverStubsFollow) {
      this.annotationCentroids = markRaw({});
      const newStubs = new Map<string, IAnnotationStub>();
      const spatialItems: {
        id: string;
        x: number;
        y: number;
        frameKey: string;
      }[] = new Array(this.annotations.length);
      for (let idx = 0; idx < this.annotations.length; ++idx) {
        const annotation = this.annotations[idx];
        const centroid = markRaw(simpleCentroid(annotation.coordinates));
        this.annotationCentroids[annotation.id] = centroid;
        newStubs.set(annotation.id, stubFromAnnotation(annotation, centroid));
        spatialItems[idx] = {
          id: annotation.id,
          x: centroid.x,
          y: centroid.y,
          frameKey: frameKeyForLocation(annotation.location),
        };
      }
      this.annotationStubs = markRaw(newStubs);
      annotationSpatialIndex.bulkLoad(spatialItems);
    }

    // Clear hydration cache — will be repopulated on demand by
    // updateVisibilityAndHydration
    this.hydratedAnnotations = markRaw(new Map());
    this.stubOnlyMode = false;
    this.contentRevision++;
  }

  @Mutation
  public setStubsFromServer(stubs: IAnnotationStub[]) {
    const newStubs = new Map<string, IAnnotationStub>();
    const newCentroids: { [annotationId: string]: IGeoJSPosition } = {};
    const spatialItems: {
      id: string;
      x: number;
      y: number;
      frameKey: string;
    }[] = new Array(stubs.length);
    let radiusSum = 0;
    let radiusCount = 0;
    for (let idx = 0; idx < stubs.length; ++idx) {
      const stub = stubs[idx];
      newStubs.set(stub.id, stub);
      newCentroids[stub.id] = markRaw(stub.centroid);
      spatialItems[idx] = {
        id: stub.id,
        x: stub.centroid.x,
        y: stub.centroid.y,
        frameKey: frameKeyForLocation(stub.location),
      };
      if (typeof stub.estimatedRadius === "number") {
        radiusSum += stub.estimatedRadius;
        radiusCount += 1;
      }
    }
    this.annotationStubs = markRaw(newStubs);
    this.annotationCentroids = markRaw(newCentroids);
    // Mean radius feeds the density-derived zoomed-out render budget.
    this.averageStubRadius = radiusCount > 0 ? radiusSum / radiusCount : 0;
    annotationSpatialIndex.bulkLoad(spatialItems);
    this.contentRevision++;
  }

  @Mutation
  public removeAnnotationStubs(ids: string[]) {
    const newStubs = new Map(this.annotationStubs);
    const newHydrated = new Map(this.hydratedAnnotations);
    const newCentroids = { ...this.annotationCentroids };
    for (const id of ids) {
      newStubs.delete(id);
      newHydrated.delete(id);
      delete newCentroids[id];
      annotationSpatialIndex.remove(id);
    }
    this.annotationStubs = markRaw(newStubs);
    this.hydratedAnnotations = markRaw(newHydrated);
    this.annotationCentroids = markRaw(newCentroids);
    this.contentRevision++;
  }

  @Mutation
  public setStubOnlyMode(mode: boolean) {
    this.stubOnlyMode = mode;
  }

  // Patch tags/color (and, for a moved point, centroid) on existing stubs (and
  // any hydrated copies) after a stub-only-mode edit, so the canvas reflects the
  // change without a reload.
  @Mutation
  public applyStubFieldUpdates(updates: IStubFieldUpdate[]) {
    if (!updates.length) {
      return;
    }
    this.contentRevision++;
    const newStubs = new Map(this.annotationStubs);
    const newHydrated = new Map(this.hydratedAnnotations);
    for (const update of updates) {
      const stub = newStubs.get(update.id);
      if (stub) {
        newStubs.set(update.id, {
          ...stub,
          ...(update.tags !== undefined ? { tags: update.tags } : {}),
          ...(update.color !== undefined ? { color: update.color } : {}),
          ...(update.centroid !== undefined
            ? { centroid: update.centroid }
            : {}),
        });
      }
      const hydrated = newHydrated.get(update.id);
      if (hydrated) {
        newHydrated.set(
          update.id,
          markRaw({
            ...hydrated,
            ...(update.tags !== undefined ? { tags: update.tags } : {}),
            ...(update.color !== undefined ? { color: update.color } : {}),
            // A moved point can still be in hydratedAnnotations (newly-created
            // annotations are always hydrated), and getAnnotationFromId prefers
            // the hydrated copy over materializing from the updated stub — so the
            // hydrated copy's coordinate must follow the move too, or it resolves
            // to the stale position. A point's only coordinate IS its centroid.
            ...(update.centroid !== undefined
              ? { coordinates: [{ ...update.centroid }] }
              : {}),
          }),
        );
      }
      // A moved point stub: follow the move in the centroid index (mutated in
      // place — copying the up-to-1M-entry map per drag would be wasteful, and
      // it's markRaw/non-reactive so the redraw is driven by the annotationStubs
      // reassignment below) and the spatial index (clean upsert).
      if (update.centroid !== undefined) {
        this.annotationCentroids[update.id] = update.centroid;
        const updatedStub = newStubs.get(update.id);
        annotationSpatialIndex.insert(
          update.id,
          update.centroid.x,
          update.centroid.y,
          updatedStub ? frameKeyForLocation(updatedStub.location) : undefined,
        );
      }
    }
    this.annotationStubs = markRaw(newStubs);
    this.hydratedAnnotations = markRaw(newHydrated);
  }

  @Action
  public async createConnections({
    annotationsIds,
    tags,
    channelId,
  }: {
    annotationsIds: string[];
    tags: string[];
    channelId: number | null;
  }) {
    if (!main.isLoggedIn) {
      return [];
    }
    sync.setSaving(true);
    try {
      const connections = await this.annotationsAPI.createConnections(
        annotationsIds,
        tags,
        channelId,
      );
      return connections;
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  public async createAllConnections({
    parentIds,
    childIds,
    label,
    tags,
  }: {
    parentIds: string[];
    childIds: string[];
    label: string;
    tags: string[];
  }) {
    if (!main.dataset || !main.isLoggedIn) {
      return [];
    }
    sync.setSaving(true);
    try {
      const connectionBases: IAnnotationConnectionBase[] = [];
      for (const parentId of parentIds) {
        for (const childId of childIds) {
          connectionBases.push({
            label,
            tags,
            parentId,
            childId,
            datasetId: main.dataset.id,
          });
        }
      }
      const connections =
        await this.annotationsAPI.createMultipleConnections(connectionBases);
      if (connections) {
        this.addMultipleConnections(connections);
      }
      return connections || [];
    } finally {
      sync.setSaving(false);
    }
  }

  // Create connections from explicit parent/child pairs. Unlike
  // createAllConnections (which builds the full cross product of two id lists),
  // this persists exactly the pairs it is given — used by the connection list's
  // "Connect selected", which chains annotations in time order.
  // rawError: errors are re-wrapped at every @Action boundary they cross, so
  // connectionList's rawError alone would not preserve the message.
  @Action({ rawError: true })
  public async createConnectionsFromBases(
    connectionBases: IAnnotationConnectionBase[],
  ): Promise<IAnnotationConnection[]> {
    if (!main.isLoggedIn || connectionBases.length === 0) {
      return [];
    }
    sync.setSaving(true);
    // try/finally, because this action is rawError: a rejection propagates to
    // the caller, and without the finally the app-wide saving indicator would
    // stay on forever.
    try {
      const connections =
        await this.annotationsAPI.createMultipleConnections(connectionBases);
      if (connections) {
        this.addMultipleConnections(connections);
      }
      return connections || [];
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  public async deleteAllConnections({
    parentIds,
    childIds,
  }: {
    parentIds: string[];
    childIds: string[];
  }) {
    if (!main.isLoggedIn) {
      return;
    }
    const parentsSet = new Set(parentIds);
    const childrenSet = new Set(childIds);
    const connectionsToDelete = this.annotationConnections.filter(
      (connection) =>
        parentsSet.has(connection.parentId) &&
        childrenSet.has(connection.childId),
    );
    const connectionIds = connectionsToDelete.map(({ id }) => id);
    return await this.deleteConnections(connectionIds);
  }

  // rawError: propagates the API's rejection through connectionList's
  // deleteConnectionsById, which is rawError for the same reason.
  @Action({ rawError: true })
  public async deleteConnections(connectionIds: string[]) {
    if (!main.isLoggedIn) {
      return;
    }
    sync.setSaving(true);
    try {
      await this.annotationsAPI.deleteMultipleConnections(connectionIds);
      this.deleteMultipleConnections(connectionIds);
      return connectionIds;
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  public async deleteAllTimelapseConnections() {
    if (!main.isLoggedIn) {
      return;
    }
    const connectionsToDelete = this.annotationConnections.filter(
      (connection) => connection.tags.includes(TIMELAPSE_CONNECTION_TAG),
    );
    await this.deleteConnections(connectionsToDelete.map(({ id }) => id));
  }

  @Action
  public async createConnection(
    annotationConnectionBase: IAnnotationConnectionBase,
  ): Promise<IAnnotationConnection | null> {
    if (!main.isLoggedIn) {
      return null;
    }
    sync.setSaving(true);
    try {
      const newConnection: IAnnotationConnection | null =
        await this.annotationsAPI.createConnection(annotationConnectionBase);
      if (newConnection) {
        this.addMultipleConnections([newConnection]);
      }
      return newConnection;
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  public async createTimelapseConnection(
    annotationConnectionBase: IAnnotationConnectionBase,
  ): Promise<IAnnotationConnection | null> {
    if (!main.isLoggedIn) {
      return null;
    }
    sync.setSaving(true);
    try {
      const parentAnnotation = this.getAnnotationFromId(
        annotationConnectionBase.parentId,
      );
      const childAnnotation = this.getAnnotationFromId(
        annotationConnectionBase.childId,
      );
      // Make sure that the parentAnnotation.location.Time is less than the childAnnotation.location.Time
      if (parentAnnotation && childAnnotation) {
        if (parentAnnotation.location.Time > childAnnotation.location.Time) {
          [
            annotationConnectionBase.parentId,
            annotationConnectionBase.childId,
          ] = [
            annotationConnectionBase.childId,
            annotationConnectionBase.parentId,
          ];
        }
      }
      // TODO: Perhaps we want to delete any existing connections between these two annotations?
      const newConnection: IAnnotationConnection | null =
        await this.annotationsAPI.createConnection(annotationConnectionBase);
      if (newConnection) {
        this.addMultipleConnections([newConnection]);
      }
      return newConnection;
    } finally {
      sync.setSaving(false);
    }
  }

  @Action
  public async createAllTimelapseConnections({
    parentIds,
    childIds,
    label,
    tags,
  }: {
    parentIds: string[];
    childIds: string[];
    label: string;
    tags: string[];
  }) {
    if (!main.dataset || !main.isLoggedIn) {
      return [];
    }
    sync.setSaving(true);
    try {
      // Helper functions to calculate distance between annotations
      const getDistanceBetweenAnnotations = (
        a1: IAnnotation,
        a2: IAnnotation,
      ): number => {
        const centroid1 = getAnnotationCentroid(a1);
        const centroid2 = getAnnotationCentroid(a2);

        if (!centroid1 || !centroid2) {
          return Infinity; // Return a large number if centroids can't be calculated
        }

        // Calculate Euclidean distance
        const dx = centroid1.x - centroid2.x;
        const dy = centroid1.y - centroid2.y;
        return Math.sqrt(dx * dx + dy * dy);
      };

      // This calculates the "centroid", but is not the actual centroid;
      // instead, it just averages the coordinates. Fine enough for our purposes for now.
      // TODO: Use the actual centroid instead.
      const getAnnotationCentroid = (
        annotation: IAnnotation,
      ): { x: number; y: number } | null => {
        if (annotation.coordinates.length === 0) {
          return null;
        }

        let sumX = 0;
        let sumY = 0;

        for (const coord of annotation.coordinates) {
          sumX += coord.x;
          sumY += coord.y;
        }

        return {
          x: sumX / annotation.coordinates.length,
          y: sumY / annotation.coordinates.length,
        };
      };

      // 0. Remove all existing connections between the parent and child annotations
      await this.deleteAllConnections({ parentIds, childIds });

      // 1. Collect all annotations into a single set
      const allIds = new Set([...parentIds, ...childIds]);
      const annotations = Array.from(allIds)
        .map((id) => this.getAnnotationFromId(id))
        .filter((a): a is IAnnotation => !!a);

      // 2. Find closest temporal parent for each annotation
      const connectionBases: IAnnotationConnectionBase[] = [];

      for (const annotation of annotations) {
        const potentialParents = annotations.filter(
          (a) => a.location.Time < annotation.location.Time,
        );

        if (potentialParents.length > 0) {
          // Find max time among potential parents
          const maxParentTime = Math.max(
            ...potentialParents.map((a) => a.location.Time),
          );
          const parentsAtMaxTime = potentialParents.filter(
            (a) => a.location.Time === maxParentTime,
          );

          if (parentsAtMaxTime.length > 0) {
            // Find closest parent by centroid distance
            const parent = parentsAtMaxTime.reduce((closest, current) => {
              const closestDist = getDistanceBetweenAnnotations(
                closest,
                annotation,
              );
              const currentDist = getDistanceBetweenAnnotations(
                current,
                annotation,
              );
              return currentDist < closestDist ? current : closest;
            }, parentsAtMaxTime[0]);

            connectionBases.push({
              label,
              tags,
              parentId: parent.id,
              childId: annotation.id,
              datasetId: main.dataset.id,
            });
          }
        }
      }
      const connections =
        await this.annotationsAPI.createMultipleConnections(connectionBases);
      if (connections) {
        this.addMultipleConnections(connections);
      }
      return connections || [];
    } finally {
      sync.setSaving(false);
    }
  }

  @Mutation
  public addMultipleConnections(value: IAnnotationConnection[]) {
    if (value.length > 0) {
      this.annotationConnections = [...this.annotationConnections, ...value];
    }
  }

  @Mutation
  private deleteMultipleConnections(connectionIds: string[]) {
    const idsSet = new Set(connectionIds);
    this.annotationConnections = this.annotationConnections.filter(
      (connection) => !idsSet.has(connection.id),
    );
  }

  @Mutation
  private addConnectionImpl(value: IAnnotationConnection) {
    this.annotationConnections = [...this.annotationConnections, value];
  }

  @Mutation
  public setConnections(values: IAnnotationConnection[]) {
    this.annotationConnections = values;
  }

  @Action
  public async deleteAnnotations(ids: string[]) {
    if (ids.length === 0 || !main.isLoggedIn) {
      return;
    }

    this.setDeletingState(true);
    sync.setSaving(true);

    let progressId: string | null = null;
    try {
      progressId = await progress.create({
        type: ProgressType.ANNOTATION_DELETE,
        title: "Deleting annotations",
      });
      await this.annotationsAPI.deleteMultipleAnnotations(ids);
      this.bumpMutationCounter();

      const idsSet = new Set(ids);
      if (this.stubOnlyMode) {
        this.removeAnnotationStubs(ids);
      } else {
        this.setAnnotations(
          this.annotations.filter(
            (annotation: IAnnotation) => !idsSet.has(annotation.id),
          ),
        );
      }
      // Prune id-holding UI state so nothing keeps referencing the deleted
      // annotations (a stale selection id can widen a subset CSV export to
      // the whole dataset; a stale hover id dangles like the connection-list
      // case did).
      this.unselectAnnotations(ids);
      if (
        this.hoveredAnnotationId !== null &&
        ids.includes(this.hoveredAnnotationId)
      ) {
        this.setHoveredAnnotationId(null);
      }
      // The server removes every connection whose parent or child was
      // deleted; drop them here too so the connection list and overlay
      // don't keep edges to annotations that no longer exist. Skip the
      // mutation when none match: it replaces the array, which would
      // re-run every connection watcher for nothing.
      const orphanedConnectionIds = this.annotationConnections
        .filter(
          (connection) =>
            idsSet.has(connection.parentId) || idsSet.has(connection.childId),
        )
        .map((connection) => connection.id);
      if (orphanedConnectionIds.length > 0) {
        this.deleteMultipleConnections(orphanedConnectionIds);
      }
    } finally {
      // Always set the state back to false, even if there's an error
      sync.setSaving(false);
      this.setDeletingState(false);
      if (progressId !== null) {
        progress.complete(progressId);
      }
    }
  }

  @Action
  public deleteSelectedAnnotations() {
    this.deleteAnnotations([...this.selectedAnnotationIds]);
    this.setSelected([]);
  }

  @Action
  public async deleteUnselectedAnnotations() {
    // Use allAnnotationIds (stub-aware) rather than this.annotations: in
    // stub-only mode annotations[] is empty, so the old version computed an
    // empty unselected set and deleted nothing. This action is dataset-wide;
    // the AnnotationList toolbar handles filter/list-scoped deletion via the
    // server endpoint separately.
    const selectedIds = this.selectedAnnotationIds;
    const unselectedIds = this.allAnnotationIds.filter(
      (id) => !selectedIds.has(id),
    );

    await this.deleteAnnotations(unselectedIds);
  }

  /**
   * editFunction must reassign fields (e.g. `ann.coordinates = newArray`)
   * rather than mutate them in place. cloneAnnotation shares the original
   * `coordinates` array reference for performance, so an in-place mutation
   * would corrupt the stored annotation, defeat patch diffing in
   * getAnnotationUpdatePatch, and prevent rollback on error.
   */
  // rawError: true because both paths below rethrow, so the
  // real reason reaches the caller (and the console/Sentry) instead of
  // vuex-module-decorators' generic ERR_ACTION_ACCESS_UNDEFINED text. The
  // sync indicator is unaffected either way: setSaving receives the error
  // caught inside this action, before any wrapping. See index.ts
  // syncConfiguration. (Only the full path is optimistic: a failed edit is
  // put back to what the server holds once no edit of that annotation is
  // pending, see pendingAnnotationEdits; the promise can reject before that.)
  @Action({ rawError: true })
  public async updateAnnotationsPerId({
    annotationIds,
    editFunction,
  }: {
    annotationIds: string[];
    editFunction: (annotation: IAnnotation) => void;
  }): Promise<number> {
    // Returns how many annotations were actually patched. Callers that own
    // state derived from the edit (the color-by-property legend) must not act
    // on an edit that wrote nothing — not logged in, an empty selection, or
    // values that already matched.
    if (!main.isLoggedIn) {
      return 0;
    }
    if (this.stubOnlyMode) {
      // In stub-only mode annotations[] is empty, so the patch-from-full-
      // annotation path below would look up annotationIdToIdx[id] (undefined)
      // and skip every id — silently never calling the backend. Build patches
      // from the stubs instead, persist them, and sync tags/color back onto
      // local stubs so the canvas stays consistent.
      if (!annotationIds.length) {
        return 0;
      }
      sync.setSaving(true);
      try {
        const { patches, stubFieldUpdates } = buildStubUpdates(
          annotationIds,
          (id) => this.annotationStubs.get(id),
          editFunction,
        );
        if (patches.length) {
          await this.annotationsAPI.updateAnnotations(patches);
          this.applyStubFieldUpdates(stubFieldUpdates);
          this.bumpMutationCounter();
        }
        sync.setSaving(false);
        return patches.length;
      } catch (error) {
        logError(`Failed to update annotations: ${(error as Error).message}`);
        sync.setSaving(error as Error);
        throw error;
      }
    }
    sync.setSaving(true);
    const localUpdates: IndexedAnnotationUpdate[] = [];
    const annotationUpdates: AnnotationUpdatePatch[] = [];
    const claims: IPendingAnnotationEdits[] = [];
    let succeeded = false;
    try {
      // Deduplicated: a second claim of the same id in one call would start
      // a new chain on top of the first claim's unconfirmed write.
      for (const annotationId of new Set(annotationIds)) {
        const annotationIndex = this.annotationIdToIdx[annotationId];
        if (annotationIndex === undefined) {
          continue;
        }
        const oldAnnotation = this.annotations[annotationIndex];
        const newAnnotation = cloneAnnotation(oldAnnotation);
        editFunction(newAnnotation);
        const update = getAnnotationUpdatePatch(oldAnnotation, newAnnotation);
        if (update) {
          localUpdates.push({
            annotation: newAnnotation,
            index: annotationIndex,
            updateCentroid: update.coordinates !== undefined,
          });
          annotationUpdates.push(update);
        }
      }
      // Claim only once every edit is built: a claim joins (and repoints) the
      // annotation's pending chain, so a throwing editFunction must not leave
      // a claim for an object that was never stored.
      for (const { annotation, index } of localUpdates) {
        claims.push(claimAnnotationEdit(this.annotations[index], annotation));
      }
      this.setAnnotationsAtIndices(localUpdates);
      if (annotationUpdates.length) {
        await this.annotationsAPI.updateAnnotations(annotationUpdates);
        this.bumpMutationCounter();
      }
      succeeded = true;
      sync.setSaving(false);
      return annotationUpdates.length;
    } catch (error) {
      logError(`Failed to update annotations: ${(error as Error).message}`);
      sync.setSaving(error as Error);
      throw error;
    } finally {
      // Restore after a failure only once no edit of the annotation is
      // pending, and only where the store still holds that chain's latest
      // write: a fetch, a dataset switch or a deletion during the await
      // replaced or removed it, and its indices may have moved.
      const restores: IndexedAnnotationUpdate[] = [];
      claims.forEach((edits, i) => {
        if (!settleAnnotationEdit(edits, annotationUpdates[i], succeeded)) {
          return;
        }
        const index = this.annotationIdToIdx[edits.written.id];
        const stored =
          index === undefined ? undefined : this.annotations[index];
        if (stored === edits.written) {
          restores.push({
            annotation: edits.confirmed,
            index,
            updateCentroid: stored.coordinates !== edits.confirmed.coordinates,
          });
        }
      });
      this.setAnnotationsAtIndices(restores);
      if (restores.length > 0) {
        void this.reconcileRestoredAnnotations(
          restores.map(({ annotation }) => annotation),
        );
      }
    }
  }

  // After a failed edit is put back, read the annotations back: the restored
  // value is an estimate of what the server holds (overlapping saves may have
  // been applied in another order than their responses arrived, a bulk save
  // that failed may be partly written). Only a read: it can't overwrite the
  // server, so overlapping writes, undo or a session switch can't make it
  // corrupt anything. Each server copy replaces an annotation only while the
  // store still holds the restored object, in the same session and dataset;
  // otherwise something newer replaced it. On a failed read the estimate stays.
  @Action
  private async reconcileRestoredAnnotations(restored: IAnnotation[]) {
    const session = toRaw(main.girderRest);
    const datasetId = main.dataset?.id;
    // Only the latest read-back of an annotation may apply: two rollbacks
    // can restore the same object, so identity alone can't tell them apart.
    const generations = new Map(
      restored.map(({ id }) => {
        const generation = ++lastReadBackToken;
        readBackGenerations.set(id, generation);
        return [id, generation];
      }),
    );
    let serverCopies: IAnnotation[];
    try {
      serverCopies = await this.annotationsAPI.hydrateAnnotations(
        restored.map(({ id }) => id),
      );
    } catch (error) {
      logError(
        `Failed to read back annotations after a failed edit: ${
          (error as Error).message
        }`,
      );
      forgetReadBacks(generations);
      return;
    }
    if (toRaw(main.girderRest) !== session || main.dataset?.id !== datasetId) {
      forgetReadBacks(generations);
      return;
    }
    const restoredById = new Map(restored.map((a) => [a.id, a]));
    const updates: IndexedAnnotationUpdate[] = [];
    for (const serverCopy of serverCopies) {
      const index = this.annotationIdToIdx[serverCopy.id];
      const stored = index === undefined ? undefined : this.annotations[index];
      if (
        stored &&
        stored === restoredById.get(serverCopy.id) &&
        readBackGenerations.get(serverCopy.id) ===
          generations.get(serverCopy.id)
      ) {
        updates.push({
          annotation: serverCopy,
          index,
          updateCentroid: true,
        });
      }
    }
    forgetReadBacks(generations);
    this.setAnnotationsAtIndices(updates);
  }

  // rawError: propagates updateAnnotationsPerId's rejection, and the AI
  // agent reports error.message (errors re-wrap at every @Action boundary).
  @Action({ rawError: true })
  public async addTagsByAnnotationIds({
    annotationIds,
    tags,
  }: {
    annotationIds: string[];
    tags: string[];
  }) {
    const editFunction = (annotation: IAnnotation): void => {
      const newTags = tags.reduce((newTags: string[], tag: string) => {
        if (!newTags.includes(tag)) {
          newTags.push(tag);
        }
        return newTags;
      }, annotation.tags);
      annotation.tags = newTags;
    };
    await this.updateAnnotationsPerId({ annotationIds, editFunction });
  }

  // rawError: propagates updateAnnotationsPerId's rejection, and the AI
  // agent reports error.message (errors re-wrap at every @Action boundary).
  @Action({ rawError: true })
  public async replaceTagsByAnnotationIds({
    annotationIds,
    tags,
  }: {
    annotationIds: string[];
    tags: string[];
  }) {
    const editFunction = (annotation: IAnnotation): void => {
      annotation.tags = [...tags];
    };
    await this.updateAnnotationsPerId({ annotationIds, editFunction });
  }

  // rawError: propagates updateAnnotationsPerId's rejection, and the AI
  // agent reports error.message (errors re-wrap at every @Action boundary).
  @Action({ rawError: true })
  public async removeTagsByAnnotationIds({
    annotationIds,
    tags,
  }: {
    annotationIds: string[];
    tags: string[];
  }) {
    const editFunction = (annotation: IAnnotation): void => {
      annotation.tags = annotation.tags.filter((tag) => !tags.includes(tag));
    };
    await this.updateAnnotationsPerId({ annotationIds, editFunction });
  }

  @Action
  public async tagSelectedAnnotations({
    tags,
    replace,
  }: {
    tags: string[];
    replace: boolean;
  }) {
    if (replace) {
      await this.replaceTagsByAnnotationIds({
        annotationIds: [...this.selectedAnnotationIds],
        tags,
      });
    } else {
      await this.addTagsByAnnotationIds({
        annotationIds: [...this.selectedAnnotationIds],
        tags,
      });
    }
  }

  @Action
  public async removeTagsFromSelectedAnnotations(tags: string[]) {
    await this.removeTagsByAnnotationIds({
      annotationIds: [...this.selectedAnnotationIds],
      tags,
    });
  }

  @Action
  public async addTagsToAllAnnotations(tags: string[]) {
    await this.addTagsByAnnotationIds({
      annotationIds: this.allAnnotationIds,
      tags,
    });
  }

  @Action
  public async removeTagsFromAllAnnotations(tags: string[]) {
    await this.removeTagsByAnnotationIds({
      annotationIds: this.allAnnotationIds,
      tags,
    });
  }

  // rawError: propagates updateAnnotationsPerId's rejection, and the AI
  // agent reports error.message (errors re-wrap at every @Action boundary).
  @Action({ rawError: true })
  public async colorAnnotationIds({
    color,
    annotationIds,
    randomize = false,
  }: {
    color: string | null;
    annotationIds: string[];
    randomize?: boolean;
  }) {
    const editFunction = (annotation: IAnnotation): void => {
      if (randomize) {
        // Generate a random color if randomize is true
        const randomColor =
          "#" + Math.floor(Math.random() * 16777215).toString(16);
        annotation.color = randomColor;
      } else {
        annotation.color = color;
      }
    };
    // Capture before the await: a large selection takes seconds to persist,
    // and the legend below belongs to the dataset/configuration this recolor
    // started from — not to whatever is open when it finishes.
    const datasetId = main.dataset?.id;
    const configurationId = main.configuration?.id;
    let patched = 0;
    try {
      patched = await this.updateAnnotationsPerId({
        annotationIds,
        editFunction,
      });
    } catch (error) {
      // Same may-have-written shape as the apply/clear failure paths: the
      // backend's bulk save is remove + insert_many, so a non-400 failure
      // can leave PART of the manual recolor written. A property legend
      // standing over half-overwritten colors is the wrong-legend state the
      // design forbids — retire it (a missing legend is the accepted worst
      // case) and resync the canvas to whatever actually landed. A 400 was
      // rejected before any write, so nothing changed and the legend holds.
      if (failureMayHaveWritten(error) && datasetId && configurationId) {
        await main.saveColorByPropertyFor({
          datasetId,
          configurationId,
          state: null,
        });
        if (main.dataset?.id === datasetId) {
          await this.fetchAnnotations();
        }
      }
      throw error;
    }
    // Retire the persisted legend so it stops claiming the colors come from a
    // property mapping. This action is the choke point for every manual color
    // assignment (context menu, color-selected dialog, tag-cloud coloring, AI
    // agent).
    //
    // Only when something was actually recolored: "Color Selected" with an
    // empty selection, a color that every target already had, and a
    // not-logged-in attempt all reach here having written nothing, and
    // deleting the legend then would leave the canvas correctly colored by
    // the property with no legend to explain it.
    //
    // The retirement targets the CAPTURED pair, not the current one: the
    // colors it invalidated were written to that dataset regardless of what
    // is open when the write completes, so a mid-await switch must not
    // abandon the cleanup (it used to, leaving the stale legend to reappear
    // on the captured dataset's next load).
    if (patched > 0 && datasetId && configurationId) {
      await main.saveColorByPropertyFor({
        datasetId,
        configurationId,
        state: null,
      });
    }
  }

  @Action
  public async colorSelectedAnnotations({
    color,
    randomize = false,
  }: {
    color: string | null;
    randomize?: boolean;
  }) {
    await this.colorAnnotationIds({
      annotationIds: [...this.selectedAnnotationIds],
      color,
      randomize,
    });
  }

  // Apply server-side color-by-property and keep the three-step invariant in
  // one place: colors written on the backend ⇒ applied locally from the
  // returned assignment (a full refetch only as the fallback when the local
  // apply couldn't happen) ⇒ legend persisted in the configuration. rawError
  // so callers (the dialog) can show the backend's real 400 message instead
  // of the decorator's generic wrapper.
  @Action({ rawError: true })
  public async applyColorByProperty(params: {
    propertyPath: string[];
    propertyName: string;
    mode?: "auto" | "continuous" | "categorical";
    colormap?: string;
    rangeMin?: number;
    rangeMax?: number;
    percentileLow?: number;
    percentileHigh?: number;
  }) {
    const datasetId = main.dataset?.id;
    const configurationId = main.configuration?.id;
    if (!datasetId) {
      return null;
    }
    const { propertyName, ...request } = params;
    // The backend's write covers the dataset, so any failure past validation
    // may have already changed colors — the canvas must not keep showing the
    // old ones. 400/401/403 are rejected before any write (see
    // failureMayHaveWritten), so nothing changed and the
    // (potentially large) refetch can be skipped.
    let backendMayHaveChanged = true;
    let applied = false;
    try {
      const result = await this.annotationsAPI.colorByProperty({
        datasetId,
        ...request,
      });
      // Coloring a large dataset takes seconds, and the user can switch
      // datasets while it runs. The LOCAL apply below targets whatever is
      // loaded now, so it must be skipped after a switch: the assignment's
      // ids would match none of the new dataset's annotations and null every
      // one of their colors. Apply locally BEFORE persisting the legend —
      // this is a synchronous mutation, so nothing can interleave between
      // the guard and its effect, while persisting first would put an
      // awaited configuration PUT in that gap.
      // The endpoint returns the id→color grouping it just wrote, so the new
      // colors can be applied to the annotations already in memory instead of
      // refetching the whole dataset.
      if (main.dataset?.id !== datasetId) {
        applied = true; // nothing local to do, and nothing to refetch either
      } else if (result.assignment) {
        this.applyColorAssignment(result.assignment);
        applied = true;
      }
      // The legend, unlike the local apply, is NOT skipped on a switch: the
      // backend recolored the captured dataset either way, and that dataset's
      // slot in the captured configuration must describe the colors it now
      // has — an older property coloring's legend left standing would not.
      // saveColorByPropertyFor targets the captured pair even when a switch
      // means it is no longer the pair on screen.
      if (result.legend && configurationId) {
        await main.saveColorByPropertyFor({
          datasetId,
          configurationId,
          state: { ...result.legend, propertyName, showLegend: true },
        });
      }
      return result;
    } catch (error) {
      backendMayHaveChanged = failureMayHaveWritten(error);
      // A non-400 failure can be a PARTIAL write (the bulk write is
      // unordered; the backend bumps its raster version in a finally for
      // exactly this case), so a legend persisted by an EARLIER apply now
      // describes neither the half-applied mapping nor the refetched
      // colors. Retire it. 400/401/403 were rejected before any write, so the
      // earlier legend still holds and must stay.
      if (backendMayHaveChanged && configurationId) {
        await main.saveColorByPropertyFor({
          datasetId,
          configurationId,
          state: null,
        });
      }
      throw error;
    } finally {
      // Only fall back to the full refetch when the local apply couldn't
      // happen (a failure mid-write leaves colors we can't enumerate) AND the
      // dataset is still the one we colored.
      if (!applied && backendMayHaveChanged && main.dataset?.id === datasetId) {
        await this.fetchAnnotations();
      }
    }
  }

  // Twin of applyColorByProperty: reset every color to null (layer color)
  // and retire the persisted legend.
  @Action({ rawError: true })
  public async removeColorByProperty() {
    const datasetId = main.dataset?.id;
    if (!datasetId) {
      return;
    }
    const configurationId = main.configuration?.id;
    let backendMayHaveChanged = true;
    let applied = false;
    try {
      await this.annotationsAPI.clearColorByProperty(datasetId);
      // Same dataset-switch guard as applyColorByProperty for the LOCAL
      // apply: an empty assignment nulls EVERY loaded color, so applying it
      // to a dataset we didn't clear would wipe that dataset's colors
      // locally. Local apply first, because an awaited configuration write
      // between the guard and this mutation is a window in which the dataset
      // can change.
      if (main.dataset?.id === datasetId) {
        this.applyColorAssignment([]);
      }
      applied = true;
      // And like applyColorByProperty, the legend retirement is NOT skipped
      // on a switch: the backend cleared the captured dataset's colors, so
      // leaving its legend standing would claim a property mapping that no
      // longer exists.
      if (configurationId) {
        await main.saveColorByPropertyFor({
          datasetId,
          configurationId,
          state: null,
        });
      }
    } catch (error) {
      backendMayHaveChanged = failureMayHaveWritten(error);
      // Same as applyColorByProperty's failure path: the clear's update can
      // fail partway, and partially cleared colors under a standing legend
      // is the same wrong-legend state — retire it. Nothing was written on
      // a 400, so the legend stays.
      if (backendMayHaveChanged && configurationId) {
        await main.saveColorByPropertyFor({
          datasetId,
          configurationId,
          state: null,
        });
      }
      throw error;
    } finally {
      if (!applied && backendMayHaveChanged && main.dataset?.id === datasetId) {
        await this.fetchAnnotations();
      }
    }
  }

  @Action
  public async updateAnnotationName({
    name,
    id,
  }: {
    name: string;
    id: string;
  }) {
    const editFunction = (annotation: IAnnotation): void => {
      annotation.name = name;
    };
    await this.updateAnnotationsPerId({ annotationIds: [id], editFunction });
  }

  /**
   * Combine two polygon annotations into one by computing their union.
   * The first annotation is updated with the union shape, and the second
   * annotation is deleted. Connections referencing the second annotation
   * are transferred to the first annotation.
   *
   * @param firstAnnotationId - The ID of the annotation to keep (will be updated)
   * @param secondAnnotationId - The ID of the annotation to merge and delete
   * @returns true if successful, false otherwise
   */
  @Action
  public async combineAnnotations({
    firstAnnotationId,
    secondAnnotationId,
    tolerance = 2.0,
  }: {
    firstAnnotationId: string;
    secondAnnotationId: string;
    tolerance?: number;
  }): Promise<boolean> {
    if (!main.isLoggedIn || !main.dataset) {
      return false;
    }

    const firstAnnotation = this.getAnnotationFromId(firstAnnotationId);
    const secondAnnotation = this.getAnnotationFromId(secondAnnotationId);

    if (!firstAnnotation || !secondAnnotation) {
      logError("Cannot combine: one or both annotations not found");
      return false;
    }

    // Import dynamically to avoid issues if polygon-clipping isn't available
    const { computePolygonUnionWithTolerance } = await import(
      "@/utils/polygonUnion"
    );

    // Compute the union of the two polygons with tolerance for adjacent polygons
    const unionCoordinates = computePolygonUnionWithTolerance(
      firstAnnotation.coordinates,
      secondAnnotation.coordinates,
      tolerance,
    );

    if (!unionCoordinates) {
      logError(
        "Cannot combine: polygons are not overlapping and are beyond " +
          "tolerance distance. Move them closer together or ensure they overlap.",
      );
      return false;
    }

    // No sync bracket here: each step reports its own save, and an outer
    // "done" would clear the error a failed step just reported.
    try {
      // Step 1: Update the first annotation with the union coordinates
      await this.updateAnnotationsPerId({
        annotationIds: [firstAnnotationId],
        editFunction: (annotation: IAnnotation) => {
          annotation.coordinates = unionCoordinates;
        },
      });

      // Step 2: Transfer connections from the second annotation to the first
      // Find connections where secondAnnotation is involved
      const connectionsToUpdate = this.annotationConnections.filter(
        (conn) =>
          conn.parentId === secondAnnotationId ||
          conn.childId === secondAnnotationId,
      );

      if (connectionsToUpdate.length > 0) {
        // Create new connections with the updated references
        const newConnectionBases: IAnnotationConnectionBase[] = [];
        const connectionIdsToDelete: string[] = [];

        for (const conn of connectionsToUpdate) {
          const newParentId =
            conn.parentId === secondAnnotationId
              ? firstAnnotationId
              : conn.parentId;
          const newChildId =
            conn.childId === secondAnnotationId
              ? firstAnnotationId
              : conn.childId;

          // Skip self-connections (if both annotations had connections to each other)
          if (newParentId === newChildId) {
            connectionIdsToDelete.push(conn.id);
            continue;
          }

          // Check if this connection already exists (to avoid duplicates)
          const existingConnection = this.annotationConnections.find(
            (existing) =>
              existing.id !== conn.id &&
              existing.parentId === newParentId &&
              existing.childId === newChildId,
          );

          if (existingConnection) {
            // Connection already exists, just delete the old one
            connectionIdsToDelete.push(conn.id);
          } else {
            // Create new connection with updated IDs
            newConnectionBases.push({
              parentId: newParentId,
              childId: newChildId,
              datasetId: main.dataset!.id,
              label: conn.label,
              tags: conn.tags,
            });
            connectionIdsToDelete.push(conn.id);
          }
        }

        // Delete old connections
        if (connectionIdsToDelete.length > 0) {
          await this.annotationsAPI.deleteMultipleConnections(
            connectionIdsToDelete,
          );
          this.deleteMultipleConnections(connectionIdsToDelete);
        }

        // Create new connections
        if (newConnectionBases.length > 0) {
          const newConnections =
            await this.annotationsAPI.createMultipleConnections(
              newConnectionBases,
            );
          if (newConnections) {
            this.addMultipleConnections(newConnections);
          }
        }
      }

      // Step 3: Delete the second annotation
      // (Property values are automatically cleaned up by the backend)
      await this.deleteAnnotations([secondAnnotationId]);

      return true;
    } catch (error) {
      logError(`Failed to combine annotations: ${(error as Error).message}`);
      return false;
    }
  }

  // Overlapping calls (e.g. a dataset switch) resolve in any order; only the
  // latest call, still for the current dataset, commits. A superseded call
  // waits for the latest one to settle, then resolves true iff the store holds
  // its dataset — so callers chaining work that reads the committed state
  // (stubOnlyMode) run it once that state is final, and skip it after a
  // dataset switch.
  @Action
  async fetchAnnotations(): Promise<boolean> {
    // Claim the token before the early return: a bail-out must also supersede
    // an in-flight fetch, or that fetch would commit over the cleared state.
    const token = annotationFetchGuard.next();
    let settle!: () => void;
    latestAnnotationFetch = new Promise<void>((resolve) => (settle = resolve));
    this.setAnnotations([]);
    this.setConnections([]);
    if (!main.dataset || !main.configuration) {
      stubPerf.setDataset(null);
      settle();
      return true;
    }
    stubPerf.setDataset(main.dataset.id);
    const datasetId = main.dataset.id;
    const isCurrent = () =>
      annotationFetchGuard.isCurrent(token) && main.dataset?.id === datasetId;
    const superseded = () => annotationFetchSettledFor(datasetId);
    try {
      const connectionsPromise =
        this.annotationsAPI.getConnectionsForDatasetId(datasetId);
      // A superseded call may return before awaiting this; mark it handled so
      // a late rejection isn't reported as unhandled. Awaiting it below still
      // rejects into the catch.
      connectionsPromise.catch(() => {});

      const { stubThreshold } = this.visibilityConfig;
      let count: number;
      try {
        count = await this.annotationsAPI.getAnnotationCount(datasetId);
      } catch (error) {
        // A transient count failure must NOT route a large dataset into the
        // full-fetch branch (the OOM path). Treat "unknown count" as
        // over-threshold so we take the safe stub-only path. Infinity also
        // gives the loading bar a count-less title.
        logError(
          `Annotation count failed; using stub-only mode: ${
            (error as Error).message
          }`,
        );
        count = Number.POSITIVE_INFINITY;
      }
      if (!isCurrent()) {
        return superseded();
      }

      if (count <= stubThreshold) {
        // Under threshold: full fetch only. Full annotations are a superset of
        // the server stubs, and setAnnotations builds the centroids / stub map /
        // spatial index client-side — cheap at this size — so re-fetching stubs
        // separately is a redundant round-trip (Finding 8). Passing a bare array
        // leaves serverStubsFollow false, triggering that client-side build.
        const [annotations, connections] = await Promise.all([
          this.annotationsAPI.getAnnotationsForDatasetId(datasetId),
          connectionsPromise,
        ]);
        if (!isCurrent()) {
          return superseded();
        }
        this.setConnections(connections?.length ? connections : []);
        this.setAnnotations(annotations?.length ? annotations : []);
      } else {
        // Over threshold: stubs only, hydrate on demand. The stub fetch is a
        // single streamed GET with no incremental progress, so surface an
        // indeterminate bar titled with the known count ("Loading N
        // annotations…") — otherwise the canvas sits empty for seconds with no
        // feedback. (The under-threshold branch already shows a "Fetching
        // annotations" bar via fetchAllPages, so no bar is added there.)
        const stubProgressId = await progress.create({
          type: ProgressType.ANNOTATION_FETCH,
          title: annotationLoadingTitle(count),
        });
        try {
          const [stubs, connections] = await Promise.all([
            this.annotationsAPI.getAnnotationStubs(datasetId),
            connectionsPromise,
          ]);
          if (!isCurrent()) {
            return superseded();
          }
          this.setConnections(connections?.length ? connections : []);
          this.setAnnotations([]);
          if (stubs?.length) {
            this.setStubsFromServer(stubs);
            this.setStubOnlyMode(true);
          }
        } finally {
          progress.complete(stubProgressId);
        }
      }
      this.bumpMutationCounter();
      return true;
    } catch (error) {
      if (!isCurrent()) {
        return superseded();
      }
      this.setAnnotations([]);
      this.setConnections([]);
      logError((error as Error).message);
      return true;
    } finally {
      settle();
    }
  }

  @Action
  public async computeAnnotationsWithWorker({
    tool,
    workerInterface,
    progress: progressInfo,
    error,
    callback,
  }: {
    tool: IToolConfiguration;
    workerInterface: IWorkerInterfaceValues;
    progress: IProgressInfo;
    error: IErrorInfoList;
    callback: (success: boolean) => void;
  }) {
    if (!main.dataset || !main.configuration || !main.isLoggedIn) {
      callback(false);
      return null;
    }
    const datasetId = main.dataset.id;
    const sessionEnded = sessionEndedSignal();

    // Clear errors
    error.errors = [];

    // Held in the store until the run settles: the caller's own "running"
    // flag is lost if its component is replaced before the job is tracked.
    const runKey = toolRunKey(main.girderUser?._id, datasetId, tool.id);
    jobs.toolRunStarted(runKey);

    // Every way out of the submission must call back, or the caller's
    // "running" state never ends: a rejected request reports failure too.
    let progressId: string | undefined;
    let jobId: string | undefined;
    try {
      // Create a progress entry using the new progress store
      progressId = await progress.create({
        type: ProgressType.ANNOTATION_COMPUTE,
        title: `Computing ${tool.name}`,
      });

      const { location, channel } =
        await this.getAnnotationLocationFromTool(tool);
      const tile = { ...location };
      const response = await this.annotationsAPI.computeAnnotationWithWorker(
        tool,
        main.dataset,
        {
          location,
          channel,
          tile,
        },
        workerInterface,
        main.layers,
        main.scales,
      );
      jobId = response.data[0]?._id;
    } catch (submitError) {
      logError(`Failed to start ${tool.name}`, submitError);
    }

    // Keep track of running jobs
    if (!jobId || !progressId) {
      if (progressId) {
        progress.complete(progressId);
      }
      jobs.toolRunEnded(runKey);
      callback(false);
      return null;
    }

    const computeJob: IAnnotationComputeJob = {
      toolId: tool.id,
      jobId,
      datasetId,
      eventCallback: (jobData: IJobEventData) => {
        // Handle old progress system
        createProgressEventCallback(progressInfo)(jobData);

        // Handle new progress system
        progress.handleJobProgress({
          jobData,
          progressId,
          defaultTitle: `Computing ${tool.name}`,
        });
      },
      errorCallback: createErrorEventCallback(error),
    };

    const jobProgressId = progressId;
    const endRun = (success: boolean) => {
      progress.complete(jobProgressId);
      jobs.toolRunEnded(runKey);
      callback(success);
    };
    trackJob(computeJob, sessionEnded).then(
      async (success: boolean) => {
        try {
          // Awaited: `callback` consumers (the AI panel's wait_for_job among
          // them) read annotation state as soon as they are told the worker
          // finished, so the refresh must complete before the callback fires.
          // fetchAnnotations handles its own errors and never rejects.
          await this.fetchAnnotations();
          // If this was a worker that makes a new large_image, this line will load it
          // I'm pretty sure this function won't reload the large image if it's already loaded
          // loadLargeImages acts on the dataset open now, which is not the
          // job's dataset if the user switched while it ran; the caches
          // must be scheduled for the dataset the new image belongs to.
          const currentDatasetId = main.dataset?.id;
          const newLargeImage = await main.loadLargeImages(true); // true means switch to the new large image
          if (newLargeImage && currentDatasetId) {
            // If the computation resulted in at least one new large image, we need to compute the tile frames, max merge cache, and histogram cache
            main.scheduleTileFramesComputation(currentDatasetId);
            main.scheduleMaxMergeCache(currentDatasetId);
            main.scheduleHistogramCache(currentDatasetId);
          }
          // TODO: We may also want to fetch connections and properties here, depending on flags set in the worker image
        } catch (refreshError) {
          // The job's own outcome still stands; only the refresh failed.
          logError(`Failed to refresh after ${tool.name}`, refreshError);
        } finally {
          endRun(success);
        }
      },
      (trackingError) => {
        // The job could not be tracked, so nothing will report its outcome.
        logError(`Failed to track ${tool.name}`, trackingError);
        endRun(false);
      },
    );

    return computeJob;
  }

  // Thin, promise-returning submitter for a single annotation-worker job.
  // Unlike computeAnnotationsWithWorker it does NOT own progress creation or
  // post-completion side effects (fetchAnnotations/loadLargeImages) — the
  // caller (e.g. the pipeline runner) drives those once for the whole run.
  // Reads the worker interface values from tool.values.workerInterfaceValues,
  // so transient tools built by the pipeline runner work without extra args.
  // rawError: a rejected submit propagates, and the pipeline runner shows it
  // ("Failed to submit job: ...").
  @Action({ rawError: true })
  public async submitAnnotationWorkerJob({
    tool,
    datasetId,
    scales,
    eventCallback,
    errorCallback,
  }: {
    tool: IToolConfiguration;
    datasetId: string;
    // The target dataset's own scales (see main.resolveScalesForDatasets):
    // the open dataset's are wrong for another dataset of the collection.
    scales: IScales;
    eventCallback?: (data: IJobEventData) => void;
    errorCallback?: (data: IJobEventData) => void;
  }): Promise<{
    job: IAnnotationComputeJob;
    completionPromise: Promise<boolean>;
  } | null> {
    if (!main.isLoggedIn) {
      return null;
    }
    const sessionEnded = sessionEndedSignal();
    const workerInterface = (tool.values?.workerInterfaceValues ??
      {}) as IWorkerInterfaceValues;
    const { location, channel } =
      await this.getAnnotationLocationFromTool(tool);
    const tile = { ...location };
    const response = await this.annotationsAPI.computeAnnotationWithWorker(
      tool,
      { id: datasetId },
      { location, channel, tile },
      workerInterface,
      main.layers,
      scales,
    );
    const jobId = response.data[0]?._id;
    if (!jobId) {
      return null;
    }
    const computeJob: IAnnotationComputeJob = {
      toolId: tool.id,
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

  // rawError: a failed dataset listing propagates to the worker menu, which
  // logs it.
  @Action({ rawError: true })
  public async computeAnnotationsWithWorkerBatch({
    tool,
    workerInterface,
    configurationId,
    onBatchProgress,
    onJobProgress,
    onJobError,
    onCancel,
    onComplete,
  }: {
    tool: IToolConfiguration;
    workerInterface: IWorkerInterfaceValues;
    configurationId: string;
    onBatchProgress: (status: {
      total: number;
      completed: number;
      failed: number;
      canceled: number;
      currentDatasetName: string;
    }) => void;
    onJobProgress: (datasetId: string, progressInfo: IProgressInfo) => void;
    onJobError: (datasetId: string, errorInfo: IErrorInfoList) => void;
    // Called immediately with the cancel function so the caller can wire up
    // cancellation UI before the batch loop starts (avoids timing issue where
    // awaiting the full batch would delay setting the cancel function).
    onCancel: (cancel: () => void) => void;
    onComplete: (results: {
      succeeded: number;
      failed: number;
      canceled: number;
    }) => void;
  }): Promise<{
    cancel: () => void;
    jobs: IAnnotationComputeJob[];
  }> {
    const submittedJobs: IAnnotationComputeJob[] = [];
    let isCanceled = false;
    const sessionEnded = sessionEndedSignal();

    // Create the cancel function and notify the caller immediately
    const cancel = () => {
      isCanceled = true;
      // Cancel all running jobs
      for (const job of submittedJobs) {
        main.api.cancelJob(job.jobId);
      }
    };
    onCancel(cancel);

    // Get all dataset views for this configuration
    const datasetViews: IDatasetView[] = await main.api.findDatasetViews({
      configurationId,
    });

    // Get unique dataset IDs
    const datasetIds = [...new Set(datasetViews.map((v) => v.datasetId))];
    const total = datasetIds.length;

    if (total === 0) {
      onComplete({ succeeded: 0, failed: 0, canceled: 0 });
      return { cancel, jobs: [] };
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
      return { cancel, jobs: [] };
    }

    // Get dataset names for progress display
    const datasetInfo = await main.api.batchResources({ folder: datasetIds });
    const datasetNames: { [id: string]: string } = {};
    for (const id of datasetIds) {
      datasetNames[id] = datasetInfo.folder?.[id]?.name || "Unknown dataset";
    }

    // Create overall batch progress entry
    const batchProgressId = await progress.create({
      type: ProgressType.BATCH_ANNOTATION_COMPUTE,
      title: `Batch: ${tool.name}`,
    });
    // Initialize the batch progress with total
    progress.update({
      id: batchProgressId,
      progress: 0,
      total,
    });

    let completed = 0;
    let failed = 0;
    let canceled = 0;

    // Process each dataset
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

      // Create per-dataset progress tracking
      const datasetProgressInfo: IProgressInfo = {};
      const datasetErrorInfo: IErrorInfoList = { errors: [] };

      let datasetProgressId: string | undefined;
      try {
        // Create a progress entry for this specific dataset
        datasetProgressId = await progress.create({
          type: ProgressType.ANNOTATION_COMPUTE,
          title: `${tool.name}: ${datasetName}`,
        });

        // Submit the job for this dataset
        const result = await this.submitWorkerJobForDataset({
          tool,
          workerInterface,
          datasetId,
          scales: requireDatasetScales(scalesByDataset, datasetId),
          progressInfo: datasetProgressInfo,
          errorInfo: datasetErrorInfo,
          onProgress: (info) => onJobProgress(datasetId, info),
          onError: (info) => onJobError(datasetId, info),
          progressId: datasetProgressId,
        });

        if (result) {
          submittedJobs.push(result.job);

          // Wait for the job to complete using the captured promise
          // (avoids race condition where job finishes before we look it up)
          const success = await result.completionPromise;

          if (isCanceled || sessionEnded()) {
            canceled++;
          } else if (success) {
            completed++;
          } else {
            failed++;
          }
        } else {
          failed++;
        }
        progress.complete(datasetProgressId);
      } catch (error) {
        logError(`Failed to process dataset ${datasetName}: ${error}`);
        failed++;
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

    // Refresh annotations for the currently viewed dataset
    this.fetchAnnotations();

    // Handle any new large images created by the worker. A failure here
    // must not keep onComplete from reporting the jobs' outcome.
    const currentDatasetId = main.dataset?.id;
    if (currentDatasetId) {
      try {
        const newLargeImage = await main.loadLargeImages(true);
        if (newLargeImage) {
          main.scheduleTileFramesComputation(currentDatasetId);
          main.scheduleMaxMergeCache(currentDatasetId);
          main.scheduleHistogramCache(currentDatasetId);
        }
      } catch (refreshError) {
        logError(`Failed to refresh after batch ${tool.name}`, refreshError);
      }
    }

    onComplete({ succeeded: completed, failed, canceled });

    return { cancel, jobs: submittedJobs };
  }

  // rawError: a rejected submit propagates to the batch loop, which logs it
  // per dataset.
  @Action({ rawError: true })
  private async submitWorkerJobForDataset({
    tool,
    workerInterface,
    datasetId,
    scales,
    progressInfo,
    errorInfo,
    onProgress,
    onError,
    progressId,
  }: {
    tool: IToolConfiguration;
    workerInterface: IWorkerInterfaceValues;
    datasetId: string;
    scales: IScales;
    progressInfo: IProgressInfo;
    errorInfo: IErrorInfoList;
    onProgress: (info: IProgressInfo) => void;
    onError: (info: IErrorInfoList) => void;
    progressId: string;
  }): Promise<{
    job: IAnnotationComputeJob;
    completionPromise: Promise<boolean>;
  } | null> {
    if (!main.configuration || !main.isLoggedIn) {
      return null;
    }
    const sessionEnded = sessionEndedSignal();

    // Clear errors
    errorInfo.errors = [];

    // Get location and channel from tool configuration
    const { location, channel } =
      await this.getAnnotationLocationFromTool(tool);
    const tile = { ...location };

    const response = await this.annotationsAPI.computeAnnotationWithWorker(
      tool,
      { id: datasetId },
      {
        location,
        channel,
        tile,
      },
      workerInterface,
      main.layers,
      scales,
    );

    const jobId = response.data[0]?._id;
    if (!jobId) {
      progress.complete(progressId);
      return null;
    }

    const computeJob: IAnnotationComputeJob = {
      toolId: tool.id,
      jobId,
      datasetId,
      eventCallback: (jobData: IJobEventData) => {
        createProgressEventCallback(progressInfo)(jobData);
        onProgress(progressInfo);

        progress.handleJobProgress({
          jobData,
          progressId,
          defaultTitle: `Computing ${tool.name}`,
        });
      },
      errorCallback: (jobData: IJobEventData) => {
        createErrorEventCallback(errorInfo)(jobData);
        onError(errorInfo);
      },
    };

    // Capture the completion promise before the job can finish and
    // be removed from the job map (race condition fix)
    const completionPromise = trackJob(computeJob, sessionEnded);

    return { job: computeJob, completionPromise };
  }

  @Action
  public getAnnotationLocationFromTool(tool: IToolConfiguration) {
    const toolAnnotation = tool.values.annotation as IAnnotationSetup;
    // Find location in the assigned layer
    const location = {
      XY: main.xy,
      Z: main.z,
      Time: main.time,
    };

    const layerId = toolAnnotation?.coordinateAssignments?.layer;
    const layer = layerId ? main.getLayerFromId(layerId) : null;
    const channel = layer?.channel ?? 0;
    if (layer) {
      const indexes = main.layerSliceIndexes(layer);
      if (indexes) {
        const { xyIndex, zIndex, tIndex } = indexes;
        location.XY = xyIndex;
        const assign = toolAnnotation?.coordinateAssignments;
        // Values are 1 indexed, but the location uses 0 indexing
        location.Z =
          assign?.Z?.type === "layer" ? zIndex : (assign?.Z?.value ?? 1) - 1;
        location.Time =
          assign?.Time?.type === "layer"
            ? tIndex
            : (assign?.Time?.value ?? 1) - 1;
      }
    }
    return { channel, location };
  }

  @Action
  public clearSelectedAnnotations() {
    this.setSelected([]);
  }

  @Mutation
  private setDeletingState(isDeleting: boolean) {
    this.isDeletingAnnotations = isDeleting;
  }

  @Mutation
  setVisibleAnnotationIds(ids: string[]) {
    this.visibleAnnotationIds = markRaw(new Set(ids));
  }

  @Mutation
  setHydrationMode(mode: THydrationMode) {
    this.hydrationMode = mode;
  }

  /**
   * Accumulating LRU hydration cache.
   *
   * - Entries already in the cache whose ids appear in `touchedIds` are
   *   bumped to the tail (most-recently-used).
   * - `newEntries` (freshly fetched from the backend) are inserted at the
   *   tail, overwriting any prior value for their ids.
   * - If the total exceeds `hydrationCacheCap`, LRU entries (at the head)
   *   are evicted. Selected annotation ids are skipped during eviction, but
   *   `cap` is a HARD ceiling: if the selected set alone exceeds it (e.g.
   *   "select all" on a huge dataset), selected LRU entries are evicted too
   *   so the cache can't grow unbounded.
   *
   * JS Map preserves insertion order, so `delete(id); set(id, v)` moves an
   * entry to the tail — that's the touch operation.
   */
  @Mutation
  mergeHydratedAnnotations(payload: {
    newEntries: { id: string; annotation: IAnnotation }[];
    touchedIds: string[];
  }) {
    const newMap = new Map(this.hydratedAnnotations);
    for (const id of payload.touchedIds) {
      const existing = newMap.get(id);
      if (existing !== undefined) {
        newMap.delete(id);
        newMap.set(id, existing);
      }
    }
    for (const { id, annotation } of payload.newEntries) {
      newMap.delete(id);
      // Take `color` from the local stub when we have one. The stub map is the
      // client's authoritative view of per-annotation color — every local
      // color operation patches it — while hydration exists to supply
      // geometry. Without this, a hydration issued BEFORE a bulk recolor
      // (e.g. color-by-property, which takes seconds on a large dataset) can
      // land AFTER it and reinstate the pre-recolor color on whichever
      // annotations happened to be hydrating at the time. Preferring the stub
      // is also self-consistent: a stub that has gone stale relative to the
      // backend is already what the other ~99% of the canvas is drawn from.
      const stub = this.annotationStubs.get(id);
      newMap.set(
        id,
        stub === undefined || stub.color === annotation.color
          ? annotation
          : markRaw({ ...annotation, color: stub.color }),
      );
    }
    const cap = this.visibilityConfig.hydrationCacheCap;
    if (cap > 0 && newMap.size > cap) {
      // Selected ids are protected from eviction, but `cap` is a HARD ceiling:
      // when (nearly) everything is selected — e.g. "select all" on a huge
      // dataset — selected LRU entries are evicted too so the cache can't grow
      // without bound (which would defeat lazy mode / risk OOM).
      const { evict, protectedSkipped } = planHydrationEvictions(
        Array.from(newMap.keys()),
        this.selectedAnnotationIds,
        cap,
      );
      for (const id of evict) {
        newMap.delete(id);
      }
      stubPerf.trackEviction(evict.length, protectedSkipped);
    }
    this.hydratedAnnotations = markRaw(newMap);
    stubPerf.trackCache(newMap.size, cap);
  }

  @Mutation
  clearHydrationCache() {
    this.hydratedAnnotations = markRaw(new Map());
  }

  /**
   * Apply a whole-dataset color assignment locally, mirroring exactly what the
   * backend just wrote: every annotation listed takes its group's color, and
   * every annotation NOT listed becomes null (the layer color) — because the
   * backend's write covers the dataset, clearing whatever it doesn't assign.
   * An empty assignment therefore means "all colors cleared".
   *
   * This replaces refetching every stub after a recolor: the geometry is
   * unchanged, so the centroid index and spatial index stay valid and only the
   * color field moves. Measured on a 708K-annotation dataset: ~0.5s here
   * against 12.8s for fetchAnnotations.
   */
  @Mutation
  applyColorAssignment(groups: { color: string; ids: string[] }[]) {
    const colorById = new Map<string, string>();
    for (const group of groups) {
      for (const id of group.ids) {
        colorById.set(id, group.color);
      }
    }
    // The annotation-overview raster is a server-rendered image of these
    // colors, and its tile URLs carry mutationCounter as their cache buster —
    // so a recolor that doesn't bump it leaves the overview drawing the
    // previous colors. Bumped here rather than in the two callers because this
    // mutation is the only place a color assignment lands locally; the
    // wholesale-refetch fallback bumps via fetchAnnotations.
    let changed = false;
    if (this.annotationStubs.size > 0) {
      const newStubs = new Map(this.annotationStubs);
      for (const [id, stub] of newStubs) {
        const color = colorById.get(id) ?? null;
        if (stub.color !== color) {
          newStubs.set(id, { ...stub, color });
          changed = true;
        }
      }
      // markRaw like every other assignment to this map: without it Vue walks
      // and proxies all ~700K entries, which dwarfs the patch itself.
      this.annotationStubs = markRaw(newStubs);
    }
    if (this.hydratedAnnotations.size > 0) {
      const newHydrated = new Map(this.hydratedAnnotations);
      for (const [id, annotation] of newHydrated) {
        const color = colorById.get(id) ?? null;
        if (annotation.color !== color) {
          newHydrated.set(id, markRaw({ ...annotation, color }));
          changed = true;
        }
      }
      this.hydratedAnnotations = markRaw(newHydrated);
    }
    if (this.annotations.length > 0) {
      this.annotations = this.annotations.map((annotation) => {
        const color = colorById.get(annotation.id) ?? null;
        // The server wrote this color, whether or not it is already shown: a
        // pending edit that matched it optimistically must count it as
        // confirmed, or a failed edit's rollback would undo it.
        confirmServerAnnotationFields(annotation, { color });
        // Also newer than a pending read-back, even if nothing changes here.
        supersedeReadBack(annotation.id);
        if (annotation.color === color) {
          return annotation;
        }
        changed = true;
        return markRaw(
          followServerAnnotationWrite(annotation, { ...annotation, color }),
        );
      });
    }
    // Only when a color actually moved: an assignment that changes nothing
    // (re-applying the same coloring, clearing an already-cleared dataset)
    // would otherwise make the overview discard and re-fetch every tile for
    // an identical image.
    //
    // Deliberately NOT contentRevision, unlike every other mutation that edits
    // stubs: that counter feeds the analysis gate/histogram signatures, and no
    // gate depends on color. Bumping it would re-resolve every gate
    // server-side, over the whole dataset, for a guaranteed-identical answer.
    // (applyStubFieldUpdates does bump it because it also carries tags.)
    // Pinned by annotationContentRevision.test.ts.
    if (changed) {
      this.mutationCounter += 1;
    }
  }

  @Action
  updateVisibilityAndHydration(params: {
    // The client-filtered id set. Omit it when no client filter is active: the
    // action then iterates its own stub map directly, avoiding a full-dataset
    // id array allocation in the component on every frame change (Finding 15).
    // Accepts a prebuilt ReadonlySet<string> (reused as-is without rebuilding)
    // or a string[] for backward compatibility.
    filteredIds?: string[] | ReadonlySet<string>;
    gcsBounds?: IGeoJSPosition[];
    currentFrameLocation: IAnnotationLocation;
    // Zoom-adaptive budget overrides (computed from the live map zoom in the
    // component). Fall back to the static config caps when not supplied.
    maxVisible?: number;
    maxHydrated?: number;
    suppress?: boolean;
    // Bypass the hydration debounce when the caller has already debounced the
    // gesture (e.g. AnnotationViewer's 250 ms camera debounce), avoiding a
    // stacked 250 ms + 200 ms wait while still aborting any in-flight fetch.
    immediateHydration?: boolean;
  }) {
    if (params.suppress) {
      this.setVisibilitySuppressed(true);
      this.setVisibleAnnotationIds([]);
      this.setViewportCounts({ total: 0, rendered: 0 });
      this.setHydrationMode("dots");
      viewportHydrationTask.cancel();
      return;
    }
    this.setVisibilitySuppressed(false);
    const { filteredIds, gcsBounds, currentFrameLocation } = params;
    const zoomVisibleBudget =
      params.maxVisible ?? this.visibilityConfig.maxVisible;
    const zoomHydrated =
      params.maxHydrated ?? this.visibilityConfig.maxHydrated;
    // Floor the VISIBLE budget at minimumVisible so at least that many are drawn
    // in the actual viewport (capped at the configured max).
    const { minimumVisible, maxVisible: configMaxVisible } =
      this.visibilityConfig;
    const visibleBudget = clampVisibleBudget(
      zoomVisibleBudget,
      minimumVisible,
      configMaxVisible,
    );
    // Never hydrate more than the drawn (visible) set — fetching coordinates for
    // annotations that aren't drawn is wasted work. The zoom-progress scaling
    // lives in the zoom budget; this just prevents over-hydration (notably in
    // coverage mode, where the visible budget can be well below maxHydrated).
    const hydrationBudget = Math.min(zoomHydrated, visibleBudget);

    // Capture the stub map once. `this.annotationStubs` resolves through the
    // vuex-module-decorators action proxy on every access; reading it inside the
    // hot loops below (~1.4M times at 700K) added hundreds of ms. The local
    // reference is a plain Map.
    const stubsMap = this.annotationStubs;

    const onCurrentFrame = (stub: IAnnotationStub | undefined): boolean =>
      !!stub &&
      stub.location.XY === currentFrameLocation.XY &&
      stub.location.Z === currentFrameLocation.Z &&
      stub.location.Time === currentFrameLocation.Time;

    // Parse the UNEXPANDED viewport (tier 1 / hydration / coverage counts) and
    // the 50%-expanded pan-preload box (tier 2) once.
    let innerBox: IBoundingBox | null = null;
    let outerBox: IBoundingBox | null = null;
    if (gcsBounds && gcsBounds.length === 4) {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const pt of gcsBounds) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
      const width = maxX - minX;
      const height = maxY - minY;
      innerBox = { minX, minY, maxX, maxY };
      outerBox = {
        minX: minX - width * 0.5,
        minY: minY - height * 0.5,
        maxX: maxX + width * 0.5,
        maxY: maxY + height * 0.5,
      };
    }

    // Cached uint32 hash lookup (falls back to hashString for any unindexed id),
    // avoiding re-hashing ObjectIds on every pan/zoom.
    const hashOf = (id: string) => annotationSpatialIndex.getHash(id);

    // Steps 1–3: Filter by frame, classify against inner/outer viewports, and
    // fill the visible budget in priority tiers (actual viewport → pan-preload
    // ring → off-screen). When the spatial index is in sync with `stubsMap` and
    // either unfiltered or filtering a large fraction of stubs, query the RBush
    // and hash-sorted cache directly instead of scanning all ~700K stubs on
    // every pan/zoom.
    let inViewportTotal: number;
    let visibleInViewport: string[];
    let visibleMargin: string[];
    let visibleOutside: string[];

    const filteredSet: ReadonlySet<string> | null =
      filteredIds !== undefined && !Array.isArray(filteredIds)
        ? filteredIds
        : null;
    const filteredCount =
      filteredIds === undefined
        ? undefined
        : Array.isArray(filteredIds)
          ? filteredIds.length
          : filteredIds.size;

    if (
      annotationSpatialIndex.size === stubsMap.size &&
      (filteredCount === undefined || filteredCount * 4 >= stubsMap.size)
    ) {
      const resolvedFilteredSet =
        filteredSet ?? (filteredIds ? new Set(filteredIds) : null);
      const matches = resolvedFilteredSet
        ? (id: string) =>
            resolvedFilteredSet.has(id) && onCurrentFrame(stubsMap.get(id))
        : (id: string) => onCurrentFrame(stubsMap.get(id));
      ({ inViewportTotal, visibleInViewport, visibleMargin, visibleOutside } =
        annotationSpatialIndex.selectVisibleByViewports(
          matches,
          innerBox,
          outerBox,
          visibleBudget,
          frameKeyForLocation(currentFrameLocation),
        ));
    } else {
      // Small client-filtered set (cheaper to scan directly than walk the full
      // hash-sorted index) or a test fixture whose stub map was populated
      // without the spatial index.
      const currentFrameIds: string[] = [];
      if (filteredIds) {
        // Deduplicate array inputs so fallback and fast paths match on
        // duplicate ids; a ReadonlySet is already deduplicated.
        const uniqueFilteredIds: Iterable<string> =
          filteredSet ?? new Set(filteredIds);
        for (const id of uniqueFilteredIds) {
          if (onCurrentFrame(stubsMap.get(id))) {
            currentFrameIds.push(id);
          }
        }
      } else {
        for (const [id, stub] of stubsMap) {
          if (onCurrentFrame(stub)) {
            currentFrameIds.push(id);
          }
        }
      }

      let inViewport = currentFrameIds;
      let ring: string[] = [];
      let outside: string[] = [];
      if (innerBox && outerBox) {
        ({ inViewport, ring, outside } =
          annotationSpatialIndex.partitionByViewports(
            currentFrameIds,
            innerBox,
            outerBox,
          ));
      }

      inViewportTotal = inViewport.length;
      const selected = selectVisibleIds({
        inViewportIds: inViewport,
        marginIds: ring,
        offViewportIds: outside,
        budget: visibleBudget,
        selectSubset: (ids, maxCount) =>
          selectStableSubset(ids, maxCount, hashOf),
      });
      const inViewportRendered = Math.min(
        inViewportTotal,
        Math.max(0, visibleBudget),
      );
      visibleInViewport = selected.slice(0, inViewportRendered);
      const offViewportSelected = selected.slice(inViewportRendered);
      const marginRendered = Math.min(ring.length, offViewportSelected.length);
      visibleMargin = offViewportSelected.slice(0, marginRendered);
      visibleOutside = offViewportSelected.slice(marginRendered);
    }

    const visibleIds =
      visibleMargin.length === 0 && visibleOutside.length === 0
        ? visibleInViewport
        : [...visibleInViewport, ...visibleMargin, ...visibleOutside];

    // Step 4: Fill hydration budget (two-tier, largest first, UNEXPANDED box).
    // Candidates are already restricted to the DRAWN (visible) set per tier, so
    // we only inspect the ≤ visibleBudget drawn ids instead of scanning all
    // inViewport/ring/outside stubs. Points are self-complete (centroid IS the
    // only coordinate) so they never hydrate — dropped here too.
    const sizeOf = (id: string) => stubsMap.get(id)?.estimatedRadius ?? 0;
    const hydInViewport: string[] = [];
    for (let i = 0; i < visibleInViewport.length; i++) {
      const id = visibleInViewport[i];
      if (idHasHydratableShape(id, stubsMap)) {
        hydInViewport.push(id);
      }
    }
    let idsToHydrate: string[];
    if (hydInViewport.length >= hydrationBudget) {
      idsToHydrate = selectLargestBySize(
        hydInViewport,
        sizeOf,
        hydrationBudget,
        hashOf,
      );
    } else {
      // Fill the rest from off the actual viewport (drawn ring + outside).
      const offHydratable: string[] = [];
      for (let i = 0; i < visibleMargin.length; i++) {
        const id = visibleMargin[i];
        if (idHasHydratableShape(id, stubsMap)) {
          offHydratable.push(id);
        }
      }
      for (let i = 0; i < visibleOutside.length; i++) {
        const id = visibleOutside[i];
        if (idHasHydratableShape(id, stubsMap)) {
          offHydratable.push(id);
        }
      }
      const remainingBudget = hydrationBudget - hydInViewport.length;
      idsToHydrate = [
        ...hydInViewport,
        ...selectLargestBySize(offHydratable, sizeOf, remainingBudget, hashOf),
      ];
    }

    // Step 5: Apply visibility
    this.setVisibleAnnotationIds(visibleIds);

    // Step 5b: Render-coverage counts for the ACTUAL (unexpanded) viewport — how
    // many annotations are in view vs how many of those are drawn. Tier 1 fills
    // the viewport up to min(inViewportTotal, visibleBudget) before spending any
    // budget off-screen, so visibleInViewport.length is the exact rendered count
    // in view without rescanning inViewport.
    this.setViewportCounts({
      total: inViewportTotal,
      rendered: visibleInViewport.length,
    });

    // Step 6: Determine hydration mode
    this.setHydrationMode(idsToHydrate.length > 0 ? "shapes" : "dots");

    // Step 7: Hydrate from backend API
    // Capture state synchronously, then fire async hydration outside
    // the Vuex action proxy (vuex-module-decorators breaks after await).
    const hydratedCache = this.hydratedAnnotations;
    const api = this.annotationsAPI;
    const idsToFetch: string[] = [];
    const idsToTouch: string[] = [];
    for (const id of idsToHydrate) {
      if (hydratedCache.has(id)) {
        idsToTouch.push(id);
      } else {
        idsToFetch.push(id);
      }
    }
    stubPerf.trackVisibilityUpdate();
    stubPerf.trackRequest(idsToFetch.length, idsToTouch.length);
    // Debounced + abortable so rapid viewport changes collapse to one fetch and
    // a superseded in-flight fetch can't overwrite newer cache state (C1).
    // Callers that already debounced the gesture (e.g. camera pan/zoom) pass
    // immediateHydration to use a 1-frame coalesce window (16 ms) instead of
    // stacking another 200 ms, so multiple viewers sharing one camera in unroll
    // mode still collapse into a single /hydrate POST.
    viewportHydrationTask.schedule(
      { api, idsToFetch, idsToTouch },
      params.immediateHydration ? IMMEDIATE_HYDRATION_COALESCE_MS : undefined,
    );
  }

  /**
   * Hydrate-on-demand for specific ids (C3): selecting or navigating to a stub
   * that isn't in the hydration cache otherwise renders it as a dot until the
   * viewport happens to hydrate it. This fetches the full coordinates for the
   * given ids (known stubs not already hydrated) so they render as real shapes
   * immediately. No-op outside stub-only mode (everything is already full).
   */
  @Action
  ensureHydrated(ids: Iterable<string>) {
    // Accept any iterable (Array or the live selection Set) so callers don't
    // have to spread a large selection into a throwaway array on every change
    // (Finding 14). idsNeedingHydration iterates it directly and returns []
    // for an empty input, which the idsToFetch guard below already handles.
    if (!this.stubOnlyMode || this.visibilitySuppressed) {
      return;
    }
    const stubs = this.annotationStubs;
    const idsToFetch = idsNeedingHydration(
      ids,
      this.hydratedAnnotations,
      stubs,
    ).filter((id) => idHasHydratableShape(id, stubs));
    if (idsToFetch.length === 0) {
      return;
    }
    // Cap the on-demand hydration so a "select all" on a huge dataset can't
    // post the entire id set to /hydrate (a giant request that defeats lazy
    // mode and risks OOM). Beyond the cap the extras stay stubs (dots) — you
    // can't meaningfully view more than this many shapes at once anyway, and
    // the hydration cache is itself hard-capped. maxHydrated is the natural
    // "how many shapes to hold" budget.
    const cap = this.visibilityConfig.maxHydrated;
    const capped =
      idsToFetch.length > cap ? idsToFetch.slice(0, cap) : idsToFetch;
    // Fire the fetch outside the action proxy (vuex-module-decorators breaks
    // after await). mergeHydratedAnnotations accumulates into the cache and
    // protects selected ids from LRU eviction (up to the hard cap).
    _hydrateFromBackend(this.annotationsAPI, capped, []);
  }
}

// Orders overlapping fetchAnnotations calls; see fetchAnnotations.
const annotationFetchGuard = createSequenceGuard();
// Settles when the most recently started fetchAnnotations call finishes.
let latestAnnotationFetch: Promise<void> = Promise.resolve();

// Optimistic edits of one annotation that updateAnnotationsPerId has not yet
// settled, so a failure restores what the server holds instead of the
// snapshot its own call took. Edits overlap (a recolor while a rename is in
// flight); restoring per call would either overwrite a newer edit or bring
// back an earlier edit that also failed. Per annotation id:
// - confirmed: the annotation as the server holds it, advanced by each
//   patch that succeeds;
// - written: the object the latest edit stored, so a settle can tell whether
//   the store still holds this chain's work or a fetch replaced it. A
//   mutation that copies a pending annotation forward with fields the server
//   wrote (applyColorAssignment) must go through followServerAnnotationWrite,
//   or the chain loses track of it and a failed edit stays on screen.
interface IPendingAnnotationEdits {
  pending: number;
  failed: boolean;
  confirmed: IAnnotation;
  written: IAnnotation;
}
const pendingAnnotationEdits = new Map<string, IPendingAnnotationEdits>();

// Join the annotation's pending chain, or start one from `stored` (what the
// store held before this edit) when there is none or a fetch replaced the
// chain's last write.
function claimAnnotationEdit(stored: IAnnotation, written: IAnnotation) {
  const chain = pendingAnnotationEdits.get(written.id);
  if (chain && chain.written === stored) {
    chain.pending++;
    chain.written = written;
    return chain;
  }
  const edits: IPendingAnnotationEdits = {
    pending: 1,
    failed: false,
    confirmed: stored,
    written,
  };
  pendingAnnotationEdits.set(written.id, edits);
  return edits;
}

// Fields of `stored` the server has written (an authoritative assignment).
// If `stored` is a pending chain's latest write, they count as confirmed,
// including when they equal what the chain already shows.
function confirmServerAnnotationFields(
  stored: IAnnotation,
  fields: Partial<IAnnotation>,
) {
  if (pendingAnnotationEdits.size === 0) {
    return;
  }
  const chain = pendingAnnotationEdits.get(stored.id);
  if (chain?.written === stored) {
    chain.confirmed = { ...chain.confirmed, ...fields };
  }
}

// `replacement` is `stored` copied forward with fields the server has
// written (confirm them with confirmServerAnnotationFields first). If
// `stored` is a pending chain's latest write, the chain follows the copy.
// Returns `replacement`.
function followServerAnnotationWrite(
  stored: IAnnotation,
  replacement: IAnnotation,
) {
  const chain = pendingAnnotationEdits.get(stored.id);
  if (chain?.written === stored) {
    chain.written = replacement;
  }
  return replacement;
}

// The latest read-back started for each annotation (see
// reconcileRestoredAnnotations); an entry is removed once that read-back has
// finished, or when a newer server write supersedes it. Tokens come from one counter that never resets, so an older
// read-back still pending can't match a newer one after an entry was removed.
const readBackGenerations = new Map<string, number>();
let lastReadBackToken = 0;

// Read-backs whose bookkeeping is still held (tests assert it drains).
export function pendingReadBackCount() {
  return readBackGenerations.size;
}

// A server write newer than any pending read-back of these annotations (an
// authoritative color assignment): those read-backs must not apply. Removing
// the entry is enough, since a token never matches a missing entry; replacing
// it with a fresh token would leave an entry no read-back owns or removes.
function supersedeReadBack(annotationId: string) {
  readBackGenerations.delete(annotationId);
}

function forgetReadBacks(generations: Map<string, number>) {
  for (const [id, generation] of generations) {
    if (readBackGenerations.get(id) === generation) {
      readBackGenerations.delete(id);
    }
  }
}

// Record one edit's outcome. Returns true when it was the chain's last
// pending edit and some edit in the chain failed, so the caller should put
// `confirmed` back. A patch carries whole field values, so applying the ones
// that succeeded to `confirmed` estimates what the server holds; overlapping
// saves can be applied in another order than their responses arrive, and a
// non-400 failure of the bulk save can leave part of it written, so the
// caller then reads the annotation back (reconcileRestoredAnnotations).
function settleAnnotationEdit(
  edits: IPendingAnnotationEdits,
  patch: AnnotationUpdatePatch,
  succeeded: boolean,
) {
  if (succeeded) {
    edits.confirmed = { ...edits.confirmed, ...patch };
  } else {
    edits.failed = true;
  }
  if (--edits.pending > 0) {
    return false;
  }
  if (pendingAnnotationEdits.get(edits.written.id) === edits) {
    pendingAnnotationEdits.delete(edits.written.id);
  }
  return edits.failed;
}

// Wait until no fetchAnnotations call is in flight (a newer one may start
// while we wait), then report whether the store holds `datasetId`.
async function annotationFetchSettledFor(datasetId: string) {
  let awaited: Promise<void>;
  do {
    awaited = latestAnnotationFetch;
    await awaited;
  } while (awaited !== latestAnnotationFetch);
  return main.dataset?.id === datasetId;
}

const annotationModule = getModule(Annotations);
export default annotationModule;

/**
 * Hydrate annotations from the backend, outside the Vuex action proxy.
 * vuex-module-decorators breaks this/state/mutation access after await,
 * so we run the async fetch as a plain function and commit directly
 * to the module instance.
 */
async function _hydrateFromBackend(
  api: AnnotationsAPI,
  idsToFetch: string[],
  idsToTouch: string[],
  signal?: AbortSignal,
) {
  if (idsToFetch.length > 0) {
    const start = performance.now();
    try {
      const fetched = await api.hydrateAnnotations(idsToFetch, signal);
      stubPerf.trackLatency(performance.now() - start);
      annotationModule.mergeHydratedAnnotations({
        newEntries: fetched.map((a) => ({ id: a.id, annotation: a })),
        touchedIds: idsToTouch,
      });
    } catch (error) {
      // Aborted requests are superseded by a newer hydration (C1), not real
      // failures — swallow them so they can't overwrite newer cache state and
      // don't spam the log.
      if (isAbortError(error)) {
        return;
      }
      logError(`Hydration fetch failed: ${(error as Error).message}`);
    }
  } else if (idsToTouch.length > 0) {
    annotationModule.mergeHydratedAnnotations({
      newEntries: [],
      touchedIds: idsToTouch,
    });
  }
}

// Viewport-driven hydration (C1): pan/zoom/frame changes call
// updateVisibilityAndHydration repeatedly, each computing a fresh fetch set.
// Debounce so rapid changes collapse to one fetch, and abort the previous
// in-flight fetch when a newer one fires so a stale response can't clobber the
// newer hydration cache. Selection-driven hydration (ensureHydrated) bypasses
// this and fires immediately so selected annotations always land.
const HYDRATION_FETCH_DEBOUNCE_MS = 200;
export const IMMEDIATE_HYDRATION_COALESCE_MS = 16;
const viewportHydrationTask = createDebouncedAbortableTask<{
  api: AnnotationsAPI;
  idsToFetch: string[];
  idsToTouch: string[];
}>(
  ({ api, idsToFetch, idsToTouch }, signal) =>
    _hydrateFromBackend(api, idsToFetch, idsToTouch, signal),
  HYDRATION_FETCH_DEBOUNCE_MS,
);

// Self-accept HMR to prevent vuex-module-decorators from re-registering
// the dynamic module (which causes duplicate getters and state overwrites).
if (import.meta.hot) {
  import.meta.hot.accept();
}
