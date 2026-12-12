import {
  RestClient,
  RestClientInstance,
  IGirderItem,
  IGirderLocation,
  IGirderAssetstore,
  IGirderSelectAble,
  IGirderUser,
  IGirderLargeImage,
  DEFAULT_LARGE_IMAGE_SOURCE,
} from "@/girder";
import type { AxiosError, AxiosInstance } from "axios";
import pLimit from "p-limit";
import pRetry from "p-retry";
import {
  Action,
  getModule,
  Module,
  Mutation,
  VuexModule,
} from "vuex-module-decorators";
import { markRaw, toRaw } from "vue";
import { v4 as uuidv4 } from "uuid";

import AnnotationsAPI from "./AnnotationsAPI";
import SpatialAPI from "./SpatialAPI";
import ScalarMapAPI from "./ScalarMapAPI";
import ShareLinkAPI from "./ShareLinkAPI";
import McpOAuthAPI from "./McpOAuthAPI";
import PropertiesAPI from "./PropertiesAPI";
import ToolSuggestionsAPI from "./ToolSuggestionsAPI";
import AgentAPI from "./AgentAPI";
import { extractErrorMessage } from "@/utils/errors";
import GirderAPI from "./GirderAPI";
import ExportAPI from "./ExportAPI";
import ProjectsAPI from "./ProjectsAPI";
import ZenodoAPI from "./ZenodoAPI";
import girderResources from "./girderResources";

import { getLayerImages, getLayerSliceIndexes } from "./images";
import jobs from "./jobs";
import { jobStates } from "./jobConstants";
import progress from "./progress";
import { resetBatchRuns } from "./batchRuns";

import {
  IDataset,
  IDatasetConfiguration,
  IDisplayLayer,
  IImage,
  newLayer,
  AnnotationSelectionTypes,
  ILayerStackImage,
  IDisplaySlice,
  TLayerMode,
  ISnapshot,
  IDatasetConfigurationBase,
  IPipeline,
  IToolConfiguration,
  AnnotationNames,
  AnnotationShape,
  IDatasetView,
  IContrast,
  IMapEntry,
  IHistoryEntry,
  IJob,
  IJobEventData,
  IScales,
  TUnitLength,
  TPixelSizePolicy,
  TUnitTime,
  IScaleInformation,
  exampleConfigurationBase,
  IActiveTool,
  TToolType,
  BaseToolStateSymbol,
  TToolState,
  ICameraInfo,
  IDatasetLocation,
  ConnectionToolStateSymbol,
  CombineToolStateSymbol,
  NotificationType,
  IDimensionStrategy,
  IVisibilityConfig,
  IAnnotationOverviewConfig,
  IAnnotationBrowserConfig,
  IColorByPropertyState,
  IUserStorageQuota,
  TAnnotationBrowserTab,
  TRequestablePalette,
  IShareLink,
} from "./model";
import {
  buildAnnotationBrowserConfig,
  resolveAnnotationBrowserConfig,
} from "@/utils/annotationBrowserConfig";
import { IUnrollFlags, IUnrollGrid, unrollGridSize } from "@/utils/unroll";
import {
  storageSeverityFromPercentage,
  TStorageSeverity,
} from "@/utils/storage";

import type { IPanelLayout } from "@/utils/panelLayout";

import persister from "./Persister";
import store from "./root";
import sync from "./sync";
import { MAX_NUMBER_OF_RECENT_DATASET_VIEWS } from "./constants";
export { default as store } from "./root";
// NOTE: router is imported lazily where needed to avoid circular dependency with main.ts

import { Debounce } from "@/utils/debounce";
import {
  clampLocationIndex,
  clampLocationToDataset,
} from "@/utils/datasetLocation";
import { quotaExceededMessage } from "@/utils/quota";
import {
  IAppliedCameraDeepLink,
  IPendingCameraDeepLink,
  parseCameraDeepLink,
} from "@/utils/cameraDeepLink";
import {
  isKnownPixelSize,
  isSamePixelSize,
  knownPixelSize,
  normalizeScales,
  pixelSizeFromTileInfo,
  resolveCalibratedScales,
  resolveDatasetScales,
  type IPixelSizeResolution,
} from "@/utils/scales";
import { memDiag } from "@/utils/memoryDiagnostics";
import { TCompositionMode } from "@/utils/compositionModes";
import {
  createSamToolStateFromToolConfiguration,
  warmSamModelCache,
} from "@/pipelines/samPipeline";
import { createObjectSegmentationToolStateFromToolConfiguration } from "@/pipelines/objectSegmentationPipeline";
import { isEqual } from "lodash";
import { logError, logWarning } from "@/utils/log";
import { takeLogoutRestart } from "@/utils/logoutRestart";

const apiRootSuffix = "/api/v1";
const defaultGirderUrl =
  import.meta.env.VITE_GIRDER_URL || "http://localhost:8080";

export function girderUrlFromApiRoot(apiRoot: string): string {
  if (apiRoot.endsWith(apiRootSuffix)) {
    return apiRoot.slice(0, apiRoot.length - apiRootSuffix.length);
  }
  return apiRoot;
}

function apiRootFromGirderUrl(girderUrl: string) {
  return girderUrl + apiRootSuffix;
}

// Persist the Girder auth token in localStorage. @girder/components v4
// tries to use a JS-set `girderToken` cookie for this, but on Girder 5+
// the backend sets the same-named cookie as HttpOnly, and browsers reject
// the JS set on cookie-hygiene grounds. So the token vanishes on reload,
// the RestClient constructor falls back to parsing `window.location.hash`,
// the fallback returns the entire route hash as the "token" when there's
// no OAuth marker, and the bogus value goes out as `Girder-Token: #/...`
// on every request → 401s that look like spurious logouts. localStorage
// is the simplest fix: same XSS exposure as the JS-set cookie this code
// is replacing (i.e., none added), and Girder's `Girder-Token` header path
// continues to work normally.
//
// Cookie-based auth is not a viable substitute even though Girder 5 sets a
// cookie: Girder's API endpoints reject cookies unless they carry the
// `@access.cookie` decorator (a CSRF measure), which most don't.
// See: https://github.com/girder/girder_web_components/issues/364
//
// Key is namespaced to avoid collision if @girder/components ever adopts
// its own localStorage strategy under the bare name `girderToken` (Girder's
// own legacy web client does, per girder/girder#3484). Stored value is
// `{ apiRoot, token }` JSON so a token issued by one Girder server is never
// replayed to a different one when the user switches domains.
const TOKEN_STORAGE_KEY = "nimbus.girderToken";

// Per-configuration chain serializing EVERY colorByProperty write (current
// path and direct path alike — see saveColorByPropertyFor). File scope, not
// module state: it holds promises, which must never become reactive.
const directColorByPropertyWrites = new Map<string, Promise<void>>();

interface StoredAuth {
  apiRoot: string;
  token: string;
}

function loadStoredToken(apiRoot: string): string | null {
  const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredAuth;
    if (parsed.apiRoot !== apiRoot || !parsed.token) {
      return null;
    }
    return parsed.token;
  } catch {
    // Legacy or corrupted payload — drop it and force a fresh login.
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    return null;
  }
}

function storeToken(apiRoot: string, token: string) {
  const value: StoredAuth = { apiRoot, token };
  localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(value));
}

let shareBootstrapSequence = 0;
// The session a share link replaced, restored when the viewer leaves the
// shared route (leaveShareLink). The link's client lives in memory only, so
// without this a signed-in user who navigates back from a share link stays
// the read-only link user until a reload.
let shareLinkSession: {
  linkClient: RestClientInstance;
  previousClient: RestClientInstance;
} | null = null;

function clearStoredToken() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

function createGirderRestClient(options: {
  apiRoot: string;
}): RestClientInstance {
  const client = new RestClient(options);
  const stored = loadStoredToken(client.apiRoot);
  if (stored) {
    client.token = stored;
  } else if (client.token && client.token.startsWith("#")) {
    client.token = "";
  }
  client.on("userLoggedIn", () => {
    if (client.token) {
      storeToken(client.apiRoot, client.token);
    }
  });
  client.on("userLoggedOut", clearStoredToken);
  client.on("userFetched", () => {
    if (!client.user) {
      // fetchUser clears this.token when /user/me returns null, but doesn't
      // emit userLoggedOut. Keying off `user` rather than `token` survives a
      // hypothetical upstream change where v4 stops zeroing the token on
      // anonymous /user/me. If user is null, the session is dead regardless.
      clearStoredToken();
    }
  });
  // Belt-and-suspenders: any 401 anywhere indicates the persisted token is
  // no longer accepted (revoked, server-side cookie_lifetime hit, instance
  // wiped, etc.). Drop the storage so the next reload starts clean rather
  // than re-sending the dead token on every request. Reaches into `_axios`
  // because the v4 RestClient's `.get`/`.post`/etc. forward to an internal
  // axios instance and don't expose interceptors on the RestClient itself.
  const axios = (client as unknown as { _axios: AxiosInstance })._axios;
  axios.interceptors.response.use(
    (response) => response,
    (error) => {
      if (error?.response?.status === 401) {
        clearStoredToken();
      }
      return Promise.reject(error);
    },
  );
  return client;
}

// Optimistic writes of one configuration key can overlap. A failed write must
// not restore its own snapshot: a later write may have been made on top of
// it, an earlier write it built on may have failed too, or an earlier one may
// still succeed after it (a write can fail before reaching the API's
// per-key queue, e.g. when the session expired). So nothing is restored
// until the last pending write of the key settles; then, if any of them
// failed, the key gets the last value the server confirmed.
// `adopted` lists property ids the server registered itself while writes
// were pending (see adoptServerConfirmedPropertyId), in the order they
// arrived: they count as confirmed, so a failed write does not restore them
// away, including after a write sent before their adoption succeeds.
const configurationKeyWrites = new Map<
  string,
  {
    pending: number;
    failed: boolean;
    confirmed: unknown;
    adopted: string[];
  }
>();

async function writeConfigurationKey<K extends "propertyIds" | "pipelines">(
  configuration: IDatasetConfiguration,
  key: K,
  value: IDatasetConfiguration[K],
  sync: () => Promise<unknown>,
  // The configuration object loaded now: a switch away and back loads a new
  // object for the same id, and the restore belongs on that one.
  loaded: () => IDatasetConfiguration | null,
) {
  const writesKey = `${configuration.id}:${key}`;
  let writes = configurationKeyWrites.get(writesKey);
  if (!writes) {
    writes = {
      pending: 0,
      failed: false,
      confirmed: configuration[key],
      adopted: [],
    };
    configurationKeyWrites.set(writesKey, writes);
  }
  const adoptedBefore = writes.adopted.length;
  writes.pending++;
  configuration[key] = value;
  try {
    await sync();
    // Only propertyIds writes have adoptions. A write sent before an id was
    // adopted could not include it, so it stays confirmed; a write sent
    // after decided on it (a property the user removed stays removed).
    if (key === "propertyIds" && writes.adopted.length > adoptedBefore) {
      const ids = value as string[];
      const missing = writes.adopted
        .slice(adoptedBefore)
        .filter((id) => !ids.includes(id));
      writes.confirmed = missing.length > 0 ? [...ids, ...missing] : value;
    } else {
      writes.confirmed = value;
    }
  } catch (error) {
    writes.failed = true;
    throw error;
  } finally {
    if (--writes.pending === 0) {
      configurationKeyWrites.delete(writesKey);
      if (writes.failed) {
        const current = loaded();
        const target =
          current?.id === configuration.id ? current : configuration;
        target[key] = writes.confirmed as IDatasetConfiguration[K];
      }
    }
  }
}

// The server registered `propertyId` in this configuration itself (a
// materialize or neighborhood request does when it is made). Add it to the
// live list and, while propertyIds writes are pending, to what a failed write
// restores; otherwise that restore would drop it and the next save would
// unregister it on the server. Idempotent. Not covered: a write sent while
// that request was in flight replaces the server's list without the id; only
// a server-side merge of propertyIds writes could prevent that.
export function adoptServerConfirmedPropertyId(
  configuration: IDatasetConfiguration,
  propertyId: string,
) {
  const writes = configurationKeyWrites.get(`${configuration.id}:propertyIds`);
  if (writes) {
    const confirmed = writes.confirmed as string[];
    if (!confirmed.includes(propertyId)) {
      writes.confirmed = [...confirmed, propertyId];
    }
    if (!writes.adopted.includes(propertyId)) {
      writes.adopted.push(propertyId);
    }
  }
  if (!configuration.propertyIds.includes(propertyId)) {
    configuration.propertyIds = [...configuration.propertyIds, propertyId];
  }
}

// Tracks the most recently issued fetchRecentDatasetViews call so older
// in-flight requests can detect they are stale and skip the state write.
// Without this, a slower request with a different filter can land last and
// overwrite the result of a newer request.
let recentDatasetViewsRequestId = 0;
// setDatasetViewId calls, counted so only the latest one applies its view:
// an earlier view's fetch can resolve after a later one's.
let datasetViewNavigation = 0;
// GET dataset_view/<id> requests in flight, by token and id, so concurrent
// readers share one: a fresh page load of a view fetches it from the route
// mapper's setDatasetViewId and from BreadCrumbs at the same time. Keyed by
// token too, so a request made for one session never answers another's.
const datasetViewRequests = new Map<string, Promise<IDatasetView>>();
// The latest setDatasetViewId while it fetches its view, before it has
// started (or decided against) a dataset load. datasetLoading must stay set
// through that window even if another dataset load settles inside it.
let navigationFetchingView: number | null = null;
// setSelectedDataset / setSelectedConfiguration calls, counted so only the
// latest one commits: an earlier fetch can resolve after a later one's, and
// left unguarded it would pair one navigation's dataset with another's view.
// The pending entry is the latest call's target until it settles, and
// `settled` resolves when that call returns. A call that skips its own load
// because one of the same target is pending (setDatasetViewId), or that is
// superseded by a load of the same target, awaits it: so a resolved call
// means its target is loaded, unless a different target overtook it (then
// it resolves once its own fetch returns, without waiting for the newer
// load).
interface IPendingSelection<T> {
  id: T;
  settled: Promise<void>;
}
let datasetSelection = 0;
let pendingDatasetSelection: IPendingSelection<string | null> | null = null;
let configurationSelection = 0;
let pendingConfigurationSelection: IPendingSelection<string> | null = null;

// The dataset the viewer shows, or is loading: during a load `main.dataset`
// is still the one being left.
export function shownDatasetId(): string | null {
  return pendingDatasetSelection
    ? pendingDatasetSelection.id
    : main.dataset?.id ?? null;
}

function pendingSelection<T>(id: T) {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { pending: { id, settled } as IPendingSelection<T>, settle };
}

// The newer selection that superseded one for `id`, if it loads the same
// target: awaiting it is what loading `id` now means.
async function awaitSameTargetSelection<T>(
  newer: IPendingSelection<T> | null,
  id: T,
) {
  if (newer && newer.id === id) {
    await newer.settled;
  }
}

// The dataset a "reload what is selected" call (login, unroll toggle) should
// load: the one being switched to while a switch is in flight. Reloading
// selectedDatasetId then would supersede the switch with the outgoing dataset.
function datasetSelectionTarget(selectedId: string | null) {
  return pendingDatasetSelection ? pendingDatasetSelection.id : selectedId;
}

function configurationSelectionTarget(selectedId: string | null) {
  return pendingConfigurationSelection?.id ?? selectedId;
}

// datasetLoading ends only once no dataset load and no view fetch that may
// start one is in flight, so whichever settles last clears it.
function releaseDatasetLoading() {
  if (pendingDatasetSelection === null && navigationFetchingView === null) {
    sync.setDatasetLoading(false);
  }
}

// Annotation-browser persistence bookkeeping. Module-level rather than Vuex
// state because the debounce timer is never read by the UI.
let annotationBrowserSaveTimer: ReturnType<typeof setTimeout> | null = null;

// Pending save of the current location into the dataset view. A module-level
// timer (not lodash's @Debounce) so setDatasetViewId can flush it before
// switching views; otherwise a view left within the delay lost its save.
let lastLocationSaveTimer: ReturnType<typeof setTimeout> | null = null;
const LAST_LOCATION_SAVE_DELAY_MS = 5000;

/** The module's current girderRest (falls back to the construction-time
 * instance before the module is registered). */
function liveGirderRest(instance: Main): RestClientInstance {
  return (
    (store.state as { main?: Pick<Main, "girderRest"> }).main?.girderRest ??
    instance.girderRest
  );
}

const FINISHED_JOB_STATUSES: number[] = [
  jobStates.success,
  jobStates.error,
  jobStates.canceled,
];
// How long the notification stream gets to deliver a job's end after the
// request that ran it returned, before the job is read instead: a healthy
// stream can trail the HTTP response by a moment.
const STREAM_GRACE_MS = 2000;
const STREAM_GRACE_CHECK_MS = 100;
// Reading the job after a dropped stream: retried with backoff (2, 4, 8,
// 16 s), since the drop may be a server restart still finishing.
const JOB_READ_ATTEMPTS = 5;
const JOB_READ_RETRY_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Whether the notification stream has buffered this job's end.
function streamDeliveredEnd(jobId: string): boolean {
  return (jobs.messageStore[jobId] ?? []).some(
    (event: IJobEventData) =>
      event.status !== undefined &&
      FINISHED_JOB_STATUSES.includes(event.status),
  );
}

// Waits up to `ms` for the stream to buffer this job's end; true if it did.
// Measured on the clock, not in iterations: a background tab throttles
// timers, which would otherwise stretch the wait to minutes.
async function waitForStreamEnd(jobId: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!streamDeliveredEnd(jobId)) {
    if (Date.now() >= deadline) {
      return false;
    }
    await sleep(STREAM_GRACE_CHECK_MS);
  }
  return true;
}

// One read of the job, or null as soon as the stream delivers the end
// while the read is still in flight (a read stalled by the same outage
// would otherwise hold everything up until the request times out).
function readJobUnlessStreamEnds(
  getJobInfo: (jobId: string) => Promise<IJob | null>,
  jobId: string,
  onCheck?: () => void,
): Promise<IJob | null> {
  let readDone = false;
  const read = getJobInfo(jobId).finally(() => {
    readDone = true;
  });
  const streamEnd = (async () => {
    while (!readDone && !streamDeliveredEnd(jobId)) {
      onCheck?.();
      await sleep(STREAM_GRACE_CHECK_MS);
    }
    return null;
  })();
  return Promise.race([read, streamEnd]);
}

// The job document, retrying a failed read (getJobInfo returns null) with
// backoff; null if every attempt failed or the stream delivered the end
// meanwhile (it may reconnect while a read or the retries wait).
async function readJobWithRetries(
  getJobInfo: (jobId: string) => Promise<IJob | null>,
  jobId: string,
): Promise<IJob | null> {
  for (let attempt = 1; ; ++attempt) {
    const job = await readJobUnlessStreamEnds(getJobInfo, jobId);
    if (job || attempt >= JOB_READ_ATTEMPTS) {
      return job;
    }
    if (await waitForStreamEnd(jobId, JOB_READ_RETRY_MS * 2 ** (attempt - 1))) {
      return null;
    }
  }
}

// The request that ran `jobId` in-process has returned, so the job has
// finished and its events should be buffered from the notification stream,
// for addJob to replay. If the stream was down meanwhile (a server
// restart, a network drop) its end never arrives: read the job and buffer
// the missing events -- the log entries the stream did not carry, then the
// final status -- with the jobs store's storeMessage, so addJob replays
// them exactly as if the stream had: progress per entry, toasts, quota
// message and cleanup included.
//
// Known limits: if the server kept only the tail of a very long log, or
// the stream had a gap mid-job, some log lines may be shown twice, and a
// quota line lost in such a gap (with the end delivered) is not recovered.
// A stream more than the grace period late can repeat a toast, and its
// late events stay buffered in the jobs store.
async function supplyMissedJobEnd(
  getJobInfo: (jobId: string) => Promise<IJob | null>,
  jobId: string,
) {
  if (await waitForStreamEnd(jobId, STREAM_GRACE_MS)) {
    return; // the usual case: nothing to supply, nothing to read
  }
  const job = await readJobWithRetries(getJobInfo, jobId);
  if (
    !job ||
    !FINISHED_JOB_STATUSES.includes(job.status) ||
    streamDeliveredEnd(jobId)
  ) {
    return; // unreadable or unfinished: wait on the stream as before
  }
  supplyJobEnd(jobId, job);
}

// Buffers what the stream has not delivered of a finished job -- the log
// entries it did not carry, then the final status -- for addJob to replay.
function supplyJobEnd(jobId: string, job: IJob) {
  // GET job/:id returns the log as a list of chunks, though IJob declares
  // a string; accept either.
  const log: unknown = job.log;
  const entries: string[] = Array.isArray(log)
    ? log.map(String)
    : typeof log === "string" && log
      ? [log]
      : [];
  // Entries the stream already delivered form a prefix of the log; supply
  // the rest.
  const seen = (jobs.messageStore[jobId] ?? [])
    .map((event: IJobEventData) =>
      typeof event.text === "string" ? event.text : "",
    )
    .join("");
  let delivered = 0;
  let offset = 0;
  while (
    delivered < entries.length &&
    seen.startsWith(entries[delivered], offset)
  ) {
    offset += entries[delivered].length;
    delivered += 1;
  }
  for (const text of entries.slice(delivered)) {
    jobs.storeMessage({ jobId, event: { _id: jobId, text } });
  }
  jobs.storeMessage({
    jobId,
    event: { _id: jobId, status: job.status, title: job.title },
  });
}

// While a transcode runs, how often the stream's buffer is checked for its
// events (to show progress before the request that runs it returns).
const TRANSCODE_PROGRESS_CHECK_MS = 250;
// After a gateway timeout cut the request off: how long the stream may go
// quiet before the job is read instead, and how long the job may go without
// any update (or cannot be read) before it is given up on: its server
// process died with it.
const TRANSCODE_QUIET_READ_MS = 30000;
const TRANSCODE_STALL_MS = 60 * 60 * 1000;

// The transcode job of `itemId` whose events the stream has buffered, if
// any: its status events carry the job's type and meta.itemId.
function bufferedTranscodeJobId(itemId: string): string | undefined {
  return Object.keys(jobs.messageStore).find((jobId) =>
    jobs.messageStore[jobId].some(
      (event: IJobEventData) =>
        event.type === "large_image_tiff" && event.meta?.itemId === itemId,
    ),
  );
}

// Transcodes `itemId`. Resolves once the job has finished -- with its end
// buffered for addJob to replay, unless neither the stream nor a read of
// the job supplied it, in which case addJob waits on the stream as before --
// with the job's id and the buffered events already passed to `onEvent`,
// which the replay should skip.
//
// The request runs the job in-process and returns only when it is done
// (Girder 5 runs local jobs synchronously), so the page cannot track the
// job by id while it runs. Its events reach the stream's buffer meanwhile:
// they are found by item and passed to `onEvent` as they arrive, so the
// progress shows live.
//
// A proxy in front of Girder (HAProxy's `timeout server` in production) can
// answer a long request with a 504 while the job carries on. The job is
// then found -- in the buffer, or by listing transcode jobs -- and followed
// to its end, instead of failing an upload that will succeed.
async function transcodeItem(
  api: GirderAPI,
  itemId: string,
  onEvent: (event: IJobEventData) => void,
): Promise<{ jobId: string; delivered: Set<IJobEventData> }> {
  const delivered = new Set<IJobEventData>();
  let jobId: string | undefined;
  // Passes on the job's newly buffered events; returns how many.
  const forward = () => {
    jobId ??= bufferedTranscodeJobId(itemId);
    let count = 0;
    for (const event of jobId ? jobs.messageStore[jobId] ?? [] : []) {
      if (!delivered.has(event)) {
        delivered.add(event);
        onEvent(event);
        count += 1;
      }
    }
    return count;
  };

  // Reopen a stream that has closed (e.g. a server restart) -- the check
  // addJob makes, made before the job starts so its events arrive live.
  const source = jobs.notificationSource;
  if (
    !source ||
    source.readyState === WebSocket.CLOSED ||
    source.readyState === WebSocket.CLOSING
  ) {
    await jobs.initializeNotificationSubscription();
  }

  let outcome: { jobId?: string; error?: unknown } | undefined;
  const request = api.generateTiles(itemId, true, true).then(
    (response) => {
      outcome = { jobId: response.data?._id };
    },
    (error) => {
      outcome = { error };
    },
  );
  while (!outcome) {
    forward();
    await Promise.race([request, sleep(TRANSCODE_PROGRESS_CHECK_MS)]);
  }

  if (!outcome.error) {
    if (!outcome.jobId) {
      throw new Error("Failed to transcode the large image: no job received");
    }
    // The job has finished; supply its end if the stream missed it.
    await supplyMissedJobEnd((id) => api.getJobInfo(id), outcome.jobId);
    return { jobId: outcome.jobId, delivered };
  }
  if ((outcome.error as AxiosError)?.response?.status !== 504) {
    throw outcome.error;
  }
  forward();
  if (!jobId) {
    try {
      jobId = (
        await pRetry(() => api.findTranscodeJob(itemId), {
          retries: 2,
          minTimeout: 2000,
        })
      )?._id;
    } catch {
      // Report the request's failure, not the listing's.
    }
  }
  if (!jobId) {
    throw outcome.error; // the job never started, or cannot be found
  }
  await followJobToEnd(api, jobId, forward);
  return { jobId, delivered };
}

// Follows a running job until its end is buffered: passing on its events
// with `forward`, and reading the job whenever the stream has been quiet a
// while (it may have dropped too), to supply an end the stream missed.
async function followJobToEnd(
  api: GirderAPI,
  jobId: string,
  forward: () => number,
) {
  let quietSince = Date.now();
  let lastUpdated: string | undefined;
  let lastUpdatedAt = Date.now();
  while (!streamDeliveredEnd(jobId)) {
    if (forward() > 0) {
      quietSince = Date.now();
    }
    if (Date.now() - quietSince < TRANSCODE_QUIET_READ_MS) {
      await sleep(TRANSCODE_PROGRESS_CHECK_MS);
      continue;
    }
    // Raced against the stream: a read stalled by the same trouble that cut
    // the request off must not hold up an end the stream delivers.
    const job = await readJobUnlessStreamEnds(
      (id) => api.getJobInfo(id),
      jobId,
      forward,
    );
    quietSince = Date.now();
    if (streamDeliveredEnd(jobId)) {
      break;
    }
    if (job && FINISHED_JOB_STATUSES.includes(job.status)) {
      supplyJobEnd(jobId, job);
      break;
    }
    if (job && job.updated !== lastUpdated) {
      lastUpdated = job.updated;
      lastUpdatedAt = Date.now();
    } else if (Date.now() - lastUpdatedAt >= TRANSCODE_STALL_MS) {
      throw new Error(
        job
          ? "Failed to transcode the large image: the transcoding job " +
            "stopped responding. See the transcoding log for details."
          : "Failed to transcode the large image: lost contact with the " +
            "server while the transcoding job ran.",
      );
    }
  }
}

// Warn that an action was refused because nobody is logged in. This is a
// module-level function, not a method of Main: inside an @Action `this` is the
// module accessor, which carries only state, getters, mutations and actions,
// so a plain method called as `this.method()` is not a function there.
function createNotLoggedInNotification() {
  const title = "Authentication Required";
  const message = "You must be logged in to perform this action.";
  // One submission can refuse several actions at once (adding five datasets
  // to a collection calls createDatasetView five times). Show the warning
  // once while it is on screen, not once per refusal.
  if (
    progress.notifications.some(
      (notification) =>
        notification.title === title && notification.message === message,
    )
  ) {
    return;
  }
  progress.createNotification({
    type: NotificationType.WARNING,
    title,
    message,
    timeout: 5,
  });
}

// Delete a dataset or a collection together with the dataset views that point
// at it. Resolves to whether the dataset or collection itself was deleted:
// the caller navigates away on that answer, so it must not depend on the view
// cleanup.
// - Nothing is awaited before the delete request, so it goes out under the
//   session the user confirmed in.
// - The views are listed and deleted only after the delete succeeded. A
//   refused or failed delete must leave them alone, or the page the user stays
//   on would list views that are gone. Listing afterwards (the endpoint
//   filters on the stored ids and does not load the parent) also picks up a
//   view another tab added in the meantime.
// - A failed delete is shown as a notification: the caller keeps its confirm
//   dialog open, and the sync indicator is behind that dialog's scrim.
// - View cleanup is best effort. A failure is flagged on the sync indicator.
// - onDeleted, which clears what the calling page is showing, runs last: the
//   page's confirm button stays clickable until this resolves, and a second
//   click must still find the dataset or collection it names.
async function deleteWithItsDatasetViews({
  api,
  what,
  viewFilter,
  deleteIt,
  onDeleted,
}: {
  api: GirderAPI;
  what: "dataset" | "collection";
  viewFilter: { datasetId: string } | { configurationId: string };
  deleteIt: () => Promise<unknown>;
  onDeleted: () => Promise<void>;
}): Promise<boolean> {
  sync.setSaving(true);
  try {
    await deleteIt();
  } catch (error) {
    sync.setSaving(error as Error);
    progress.createNotification({
      type: NotificationType.ERROR,
      title: `Could not delete the ${what}`,
      // Girder's own reason ("Admin access denied for folder ...") when it
      // sent one: this toast is the only error the user sees.
      message: extractErrorMessage(error),
      timeout: 10,
    });
    return false;
  }
  let cleanupError: Error | null = null;
  try {
    const views: IDatasetView[] = await api.findDatasetViews(viewFilter);
    const failedCleanup = (
      await Promise.allSettled(views.map(({ id }) => api.deleteDatasetView(id)))
    ).find((result) => result.status === "rejected");
    if (failedCleanup) {
      cleanupError = (failedCleanup as PromiseRejectedResult).reason;
    }
  } catch (error) {
    cleanupError = error as Error;
  }
  await onDeleted();
  sync.setSaving(cleanupError ?? false);
  return true;
}

@Module({ dynamic: true, store, name: "main" })
export class Main extends VuexModule {
  girderRest = createGirderRestClient({
    apiRoot: apiRootFromGirderUrl(persister.get("girderUrl", defaultGirderUrl)),
  });

  // Use a proxy to dynamically resolve to the right girderRest client. It
  // must read the LIVE module state: `obj` is the instance the decorators
  // built the initial state from, and a mutation that replaces `girderRest`
  // (openShareLink commits the link's own client) never reaches it — every
  // API class would keep sending the boot client's token, i.e. the stored
  // login, or no token at all for a recipient without one.
  girderRestProxy = new Proxy(this, {
    get(obj: Main, prop: keyof RestClientInstance) {
      return liveGirderRest(obj)[prop];
    },
    set(target: Main, p: keyof RestClientInstance, newValue: any) {
      if (p != "token") {
        throw "Can only set token to RestClient";
      }
      liveGirderRest(target)[p] = newValue;
      return true;
    },
  }) as unknown as RestClientInstance;

  // The API instances stay reactive: GirderAPI exposes `histogramsLoaded`
  // that `layerStackImages` depends on; the others may grow similar
  // reactive fields. The actual Proxy-overhead concern from the diagnostic
  // was the heavy Maps inside GirderAPI (imageCache, histogramCache,
  // resolvedHistogramCache) — those are markRaw'd at their declaration in
  // GirderAPI.ts, which keeps Map.get/set out of Vue's reactive interceptor
  // without breaking field-level reactivity on the API instance itself.
  api = new GirderAPI(this.girderRestProxy);
  annotationsAPI = new AnnotationsAPI(this.girderRestProxy);
  spatialAPI = new SpatialAPI(this.girderRestProxy);
  scalarMapAPI = new ScalarMapAPI(this.girderRestProxy);
  shareLinkAPI = new ShareLinkAPI(this.girderRestProxy);
  mcpOAuthAPI = new McpOAuthAPI(this.girderRestProxy);
  propertiesAPI = new PropertiesAPI(this.girderRestProxy);
  toolSuggestionsAPI = new ToolSuggestionsAPI(this.girderRestProxy);
  agentAPI = new AgentAPI(this.girderRestProxy);
  exportAPI = new ExportAPI(this.girderRestProxy);
  projectsAPI = new ProjectsAPI(this.girderRestProxy);
  zenodoAPI = new ZenodoAPI(this.girderRestProxy);

  readonly girderResources = girderResources;

  girderUser: IGirderUser | null = this.girderRest.user as IGirderUser | null;
  folderLocation: IGirderLocation = this.girderUser || { type: "users" };
  assetstores: IGirderAssetstore[] = [];
  // True from a logout on, including on the page load that follows it:
  // logout reloads the page (see utils/logoutRestart.ts).
  hasUserLoggedOut: boolean = takeLogoutRestart();
  // True once startup has finished restoring the stored login (or found
  // none). Until then isLoggedIn is false even for a logged-in user, so a
  // page that sends logged-out users to login must wait for this.
  authRestored: boolean = false;
  userStorageInfo: IUserStorageQuota | null = null;

  history: IHistoryEntry[] = [];

  get shareLinkTileToken(): string | null {
    return this.girderUser?.shareLink ? this.girderRest.token || null : null;
  }

  selectedDatasetId: string | null = null;
  dataset: IDataset | null = null;

  selectedConfigurationId: string | null = null;
  configuration: IDatasetConfiguration | null = null;
  recentDatasetViews: IDatasetView[] = [];

  currentLargeImage: IGirderLargeImage | null = null;
  allLargeImages: IGirderLargeImage[] = [];
  // The dataset allLargeImages was listed for. The list is not reset on a
  // dataset switch, so until the new dataset's own listing lands it still
  // holds the previous dataset's images.
  allLargeImagesDatasetId: string | null = null;

  datasetView: IDatasetView | null = null;

  xy: number = 0;
  z: number = 0;
  time: number = 0;
  layerMode: TLayerMode = "multiple";

  previousMultipleLayerVisibility: string[] = []; // Store IDs of visible layers from multiple/unroll mode
  previousSingleLayerVisibility: string | null = null; // Store ID of the visible layer from single mode

  /**
   * Upload workflow state for single and batch dataset uploads.
   * Tracks the entire upload process from file selection to completion.
   */
  uploadWorkflow: {
    // --- Mode flags ---
    /** Whether an upload workflow is currently active */
    active: boolean;
    /** Quick import mode: auto-guess configuration for all datasets */
    quickupload: boolean;
    /** Batch mode: upload multiple files as separate datasets */
    batchMode: boolean;

    // --- Input data ---
    /** Name for the batch/collection (only used in batch mode) */
    batchName: string;
    /** File groups: each array element contains files for one dataset */
    fileGroups: File[][];
    /** Initial location where datasets will be created */
    initialUploadLocation: IGirderLocation | null;
    /** Initial dataset name (for single dataset mode) */
    initialName: string;
    /** Initial dataset description */
    initialDescription: string;

    // --- Processing state (batch mode) ---
    /** Index of the dataset currently being processed (0-based) */
    currentDatasetIndex: number;
    /** Datasets that have been successfully created */
    datasets: IDataset[];
    /** The configuration/collection linking all datasets (batch mode) */
    collection: IDatasetConfiguration | null;
    /** Dimension mapping strategy captured from first dataset */
    dimensionStrategy: IDimensionStrategy | null;
    /** Original path for creating datasets (preserved across batch) */
    originalPath: IGirderLocation | null;
    /** User-edited dataset names for batch mode (indexed by fileGroups) */
    datasetNames: string[];
  } = {
    active: false,
    quickupload: false,
    batchMode: false,
    batchName: "",
    fileGroups: [],
    initialUploadLocation: null,
    initialName: "",
    initialDescription: "",
    currentDatasetIndex: 0,
    datasets: [],
    collection: null,
    dimensionStrategy: null,
    originalPath: null,
    datasetNames: [],
  };

  cameraInfo: ICameraInfo = {
    center: { x: 0, y: 0 },
    zoom: 1,
    rotate: 0,
    gcsBounds: [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ],
  };

  // A `?x=&y=&zoom=` camera target from the route that loaded the current
  // view, waiting for ImageViewer to center on it once the view's dataset is
  // drawn. ImageViewer clears it when it applies it, so it applies once per
  // navigation. See utils/cameraDeepLink.ts.
  pendingCameraDeepLink: IPendingCameraDeepLink | null = null;
  // The target ImageViewer last applied (a new object each time), so the
  // routes can drop exactly its keys from the URL then (and only then: a
  // navigation also clears pendingCameraDeepLink, while its own target is
  // still loading).
  appliedCameraDeepLink: IAppliedCameraDeepLink | null = null;

  drawAnnotations: boolean = true;
  filteredDraw: boolean = true;
  annotationSelectionType: AnnotationSelectionTypes =
    AnnotationSelectionTypes.TOGGLE;

  showAnnotationsFromHiddenLayers: boolean = true;

  showTooltips: boolean = false;
  filteredAnnotationTooltips: boolean = false;

  valueOnHover: boolean = true;
  overview: boolean = true;
  hoverValue: { [layerId: string]: number[] } | null = null;

  showXYLabels: boolean = true;
  showZLabels: boolean = true;
  showTimeLabels: boolean = true;

  showScalebar: boolean = true;
  showPixelScalebar: boolean = true;
  scalebarColor: string = "#ffffff";

  scaleAnnotationsWithZoom: boolean = false;
  annotationsRadius: number = 4;
  annotationOpacity: number = 0.5;

  compositionMode: TCompositionMode = "lighten";
  backgroundColor: string = "black";

  restrictAnnotationsToFilters: boolean = true;
  restrictAnnotationsToActive: boolean = true;
  drawAnnotationConnections: boolean = true;

  unrollXY: boolean = false;
  unrollZ: boolean = false;
  unrollT: boolean = false;
  // The unroll flags this.dataset was FETCHED with, i.e. which of its axes
  // are collapsed to one entry. The flags above change as soon as the user
  // clicks, while the dataset only follows once its refresh lands, so
  // location clamps read these instead.
  datasetUnroll: IUnrollFlags = {
    unrollXY: false,
    unrollZ: false,
    unrollT: false,
  };

  // Timelapse mode's state lives in `src/store/timelapse.ts`.

  maps: IMapEntry[] = [];

  isAnnotationPanelOpen: boolean = false;
  annotationBrowserTab: TAnnotationBrowserTab = "objects";
  // Palettes something has asked App.vue to open, in the order they should be
  // opened (a companion palette after its host stays open alongside it).
  // Same escape hatch as isAnnotationPanelOpen, for components with no path to
  // the palette registry — here, the render-coverage HUD deep inside
  // ImageViewer. App.vue opens them and clears the list.
  paletteOpenRequests: TRequestablePalette[] = [];
  annotationPanelBadge: boolean = false;
  isHelpPanelOpen: boolean = false;
  isAnalyzeDialogOpen: boolean = false;
  isPipelineDialogOpen: boolean = false;
  isColorByPropertyDialogOpen: boolean = false;
  // True while a layer is being dragged (reordered/grouped). Used to suppress
  // palette re-layout that would otherwise re-render the draggable mid-drag.
  isLayerDragging: boolean = false;

  toolTemplateList: any[] = [];
  selectedTool: IActiveTool | null = null;
  readonly availableToolShapes: {
    value: string;
    text: string;
    description?: string;
  }[] = [
    {
      text: AnnotationNames[AnnotationShape.Point],
      value: AnnotationShape.Point,
      description: "Click to place point markers on the image",
    },
    {
      text: AnnotationNames[AnnotationShape.Polygon],
      value: AnnotationShape.Polygon,
      description: "Draw freeform shapes by dragging",
    },
    {
      text: AnnotationNames[AnnotationShape.Line],
      value: AnnotationShape.Line,
      description: "Draw freeform lines by dragging",
    },
    {
      text: AnnotationNames[AnnotationShape.Rectangle],
      value: AnnotationShape.Rectangle,
      description: "Draw rectangular regions by dragging",
    },
    {
      text: AnnotationNames[AnnotationShape.Circle],
      value: AnnotationShape.Circle,
      description: "Draw circular regions by dragging",
    },
    {
      text: AnnotationNames[AnnotationShape.Ellipse],
      value: AnnotationShape.Ellipse,
      description: "Draw elliptical regions by dragging",
    },
  ];

  get tools() {
    return this.configuration?.tools || [];
  }

  get toolTags() {
    const tagSet: Set<string> = new Set();
    for (const tool of this.tools) {
      if (tool.values?.annotation?.tags) {
        const tags = tool.values.annotation.tags;
        for (const tag of tags) {
          tagSet.add(tag);
        }
      }
    }
    return tagSet;
  }

  get layers(): IDisplayLayer[] {
    const configurationLayers = this.configuration?.layers || [];
    // Use contrast from dataset view
    return configurationLayers.map((layer) => {
      const contrast = this.datasetView?.layerContrasts[layer.id];
      return contrast ? { ...layer, contrast } : { ...layer };
    });
  }

  get unroll() {
    return this.unrollXY || this.unrollZ || this.unrollT;
  }

  /**
   * The unrolled grid `ImageViewer` lays the tiles out on (issue #1280).
   *
   * `ImageViewer` owns the layout — it sizes its maps and places its frame
   * labels from it — but anything that has to reason about where an annotation
   * is *drawn* needs the same numbers, and the component's `unrollW` ref is
   * reachable only by the children it passes it to as a prop. This reads the
   * same `layerStackImages` entry through the same `unrollGridSize`, so the two
   * are the same grid by construction rather than by coincidence.
   */
  get unrollGrid(): IUnrollGrid {
    // Same entry `ImageViewer.draw` lays the tiles out from. Nothing loaded yet
    // degenerates to a 1×1 grid inside unrollGridSize, so no guard is needed
    // here — one fallback, in one place.
    const cellImages = this.layerStackImages.find(
      (lsi) => lsi.images[0],
    )?.images;
    return unrollGridSize(
      cellImages?.length ?? 0,
      cellImages?.[0]?.sizeX ?? 0,
      cellImages?.[0]?.sizeY ?? 0,
    );
  }

  get userName() {
    return this.girderUser ? this.girderUser.login : "anonymous";
  }

  get isLoggedIn() {
    return this.girderUser != null;
  }

  get isAdmin() {
    return this.girderUser?.admin === true;
  }

  // Whether the current user can write to the active dataset view.
  // Anonymous users are already blocked by the isLoggedIn check, but
  // logged-in users may also have only READ access — e.g. when a
  // project is made public or shared at READ level. The dataset-level
  // set_public endpoint sets the public flag (READ-only); it does NOT
  // grant WRITE. Without this check, every logged-in read-only user
  // would hit a 403 on the PUT /dataset_view/:id call that saves
  // lastViewed, lastLocation, contrasts, etc.
  get canEditDatasetView() {
    return (
      this.isLoggedIn &&
      this.datasetView != null &&
      (this.datasetView._accessLevel ?? 0) >= 1
    );
  }

  // Percentage of the storage quota currently used, or null when there is
  // no quota (unlimited) or usage hasn't been fetched yet.
  get storageUsagePercentage(): number | null {
    const info = this.userStorageInfo;
    // A null quota means unlimited storage — there is no percentage to show.
    // A zero quota is a real "no storage allowed" limit (girder-user-quota
    // blocks every upload against it), so any usage is at/over it: report
    // 100% (this also avoids dividing by zero).
    if (!info || info.quota == null) {
      return null;
    }
    if (info.quota <= 0) {
      return 100;
    }
    return (info.used / info.quota) * 100;
  }

  // Severity of the current storage usage, escalating from "ok" to "warning"
  // to "error" at the shared thresholds in @/utils/storage.
  get storageSeverity(): TStorageSeverity {
    return storageSeverityFromPercentage(this.storageUsagePercentage);
  }

  get isNearStorageLimit(): boolean {
    return this.storageSeverity !== "ok";
  }

  get userChannelColors() {
    return this.girderUser?.meta?.channelColors || {};
  }

  // Scales are normalized so an unknown pixel size reads as the single
  // unknown marker (0) whatever form it was stored in; workers receive these.
  get configurationScales() {
    return normalizeScales(
      this.configuration?.scales || exampleConfigurationBase().scales,
    );
  }

  get viewScales() {
    return this.datasetView?.scales || {};
  }

  // The open dataset's own calibration from its tile metadata, when known.
  get datasetCalibratedPixelSize(): IScaleInformation<TUnitLength> | null {
    const tileInfo = this.dataset?.anyImage()?.tileinfo;
    const pixelSize = pixelSizeFromTileInfo(tileInfo?.mm_x, tileInfo?.mm_y);
    return isKnownPixelSize(pixelSize) ? pixelSize : null;
  }

  // Which pixel size the open dataset uses and whether it disagrees with the
  // file's calibration (see resolvePixelSize). A collection can hold
  // datasets with different pixel sizes, so its single value is only a
  // fallback for uncalibrated files unless the collection says otherwise.
  private get resolvedDatasetScales() {
    return resolveDatasetScales({
      configurationScales: this.configurationScales,
      viewScales: this.viewScales,
      calibration: this.datasetCalibratedPixelSize,
      policy: this.configuration?.pixelSizePolicy,
    });
  }

  get pixelSizeResolution(): IPixelSizeResolution {
    return this.resolvedDatasetScales.resolution;
  }

  get scales(): IScales {
    return this.resolvedDatasetScales.scales;
  }

  // The open view, when the store's scales are right for it in the given
  // configuration. Mid-navigation the new view loads before its dataset, and
  // the store's scales then mix two datasets: no view counts as open.
  get openScalesView(): (configurationId: string) => IDatasetView | null {
    return (configurationId: string) =>
      this.datasetView != null &&
      this.dataset != null &&
      this.configuration?.id === configurationId &&
      this.datasetView.datasetId === this.dataset.id &&
      this.datasetView.configurationId === configurationId
        ? this.datasetView
        : null;
  }

  // Whether the user may change the open configuration (collection): its
  // scales and pixel-size policy are shared by everyone who opens it. The
  // backend enforces this; the UI only avoids offering a save that fails.
  get canEditConfiguration() {
    return (
      this.isLoggedIn &&
      this.configuration != null &&
      (this.configuration._accessLevel ?? 0) >= 1
    );
  }

  // Upload workflow getters
  get uploadTotalDatasets(): number {
    return this.uploadWorkflow.fileGroups.length;
  }

  get uploadIsFirstDataset(): boolean {
    return this.uploadWorkflow.currentDatasetIndex === 0;
  }

  get uploadIsLastDataset(): boolean {
    return (
      this.uploadWorkflow.currentDatasetIndex >=
      this.uploadWorkflow.fileGroups.length - 1
    );
  }

  get uploadCurrentFiles(): File[] {
    const { fileGroups, currentDatasetIndex } = this.uploadWorkflow;
    if (fileGroups.length > 0 && currentDatasetIndex < fileGroups.length) {
      return fileGroups[currentDatasetIndex] || [];
    }
    return [];
  }

  get uploadCurrentDatasetName(): string {
    const { datasetNames, currentDatasetIndex } = this.uploadWorkflow;

    // Use user-provided name if available
    if (
      datasetNames.length > currentDatasetIndex &&
      datasetNames[currentDatasetIndex]?.trim()
    ) {
      return datasetNames[currentDatasetIndex];
    }

    // Fallback to filename-derived name
    const files = this.uploadCurrentFiles;
    if (files.length === 0) return `Dataset ${currentDatasetIndex + 1}`;
    const filename = files[0].name;
    const components = filename.split(".");
    return components.length > 1
      ? components.slice(0, -1).join(".")
      : components[0];
  }

  get currentLocation(): IDatasetLocation {
    return {
      xy: this.xy,
      z: this.z,
      time: this.time,
    };
  }

  get layerSliceIndexes() {
    return (layer: IDisplayLayer) => {
      if (!this.dataset) {
        return null;
      }
      return getLayerSliceIndexes(
        layer,
        this.dataset,
        this.time,
        this.xy,
        this.z,
      );
    };
  }

  // Upload workflow mutations
  @Mutation
  setUploadWorkflow(params: Partial<Main["uploadWorkflow"]>) {
    Object.assign(this.uploadWorkflow, params);
  }

  @Mutation
  resetUploadWorkflow() {
    this.uploadWorkflow = {
      active: false,
      quickupload: false,
      batchMode: false,
      batchName: "",
      fileGroups: [],
      initialUploadLocation: null,
      initialName: "",
      initialDescription: "",
      currentDatasetIndex: 0,
      datasets: [],
      collection: null,
      dimensionStrategy: null,
      originalPath: null,
      datasetNames: [],
    };
  }

  @Mutation
  addUploadedDataset(dataset: IDataset) {
    this.uploadWorkflow.datasets.push(dataset);
  }

  @Mutation
  setUploadCollection(collection: IDatasetConfiguration | null) {
    this.uploadWorkflow.collection = collection;
  }

  @Mutation
  setUploadDimensionStrategy(strategy: IDimensionStrategy | null) {
    this.uploadWorkflow.dimensionStrategy = strategy;
  }

  @Mutation
  advanceUploadDatasetIndex() {
    this.uploadWorkflow.currentDatasetIndex++;
  }

  @Mutation
  setUploadOriginalPath(path: IGirderLocation | null) {
    this.uploadWorkflow.originalPath = path;
  }

  @Mutation
  setAssetstores(assetstores: IGirderAssetstore[]) {
    this.assetstores = assetstores;
  }

  @Mutation
  setFolderLocation(location: IGirderLocation) {
    this.folderLocation = location;
  }

  @Mutation
  public setMaps(maps: IMapEntry[]) {
    // Each entry already markRaws its inner GeoJS layers, but the IMapEntry
    // wrapper itself would still be Proxy-wrapped on assignment. Skip that —
    // every map-access in the canvas hot path is a Proxy.get otherwise.
    // The outer array stays reactive so mutation handlers and replacements
    // still trigger watchers.
    //
    // Note: markRaw(m) tags `m` itself by setting `__v_skip` — i.e., it
    // mutates the elements of the input array. In-practice unobservable
    // since callers should not rely on entries staying unmarked.
    this.maps = maps.map((m) => markRaw(m));
  }

  @Mutation
  public setMapAt(payload: { index: number; mapEntry: IMapEntry }) {
    const maps = [...this.maps];
    maps[payload.index] = markRaw(payload.mapEntry);
    this.maps = maps;
  }

  @Mutation
  public popMap() {
    this.maps = this.maps.slice(0, -1);
  }

  @Mutation
  public clearMaps() {
    this.maps = [];
  }

  @Mutation
  public setDrawAnnotations(value: boolean) {
    this.drawAnnotations = value;
  }

  @Mutation
  public setShowTooltips(value: boolean) {
    this.showTooltips = value;
  }

  @Mutation
  public setFilteredAnnotationTooltips(value: boolean) {
    this.filteredAnnotationTooltips = value;
  }

  @Mutation
  public setShowAnnotationsFromHiddenLayers(value: boolean) {
    this.showAnnotationsFromHiddenLayers = value;
  }

  get shouldShowAnnotationsFromHiddenLayers() {
    return this.showAnnotationsFromHiddenLayers;
  }

  @Mutation
  public setValueOnHover(value: boolean) {
    this.valueOnHover = value;
  }

  @Mutation
  public setShowScalebar(value: boolean) {
    this.showScalebar = value;
  }

  @Mutation
  public setShowPixelScalebar(value: boolean) {
    this.showPixelScalebar = value;
  }

  // This variable is watched in ImageViewer.vue to update the scale bar color
  // directly in the CSS variable.
  @Mutation
  public setScalebarColor(color: string) {
    this.scalebarColor = color;
  }

  @Mutation
  public setCompositionMode(value: TCompositionMode) {
    this.compositionMode = value;
  }

  @Mutation
  public setBackgroundColor(value: string) {
    this.backgroundColor = value;
  }

  @Mutation
  public setScaleAnnotationsWithZoom(value: boolean) {
    this.scaleAnnotationsWithZoom = value;
  }

  @Mutation
  public setAnnotationsRadius(value: number) {
    this.annotationsRadius = value;
  }

  @Mutation
  public setAnnotationOpacity(value: number) {
    this.annotationOpacity = value;
  }

  @Mutation
  public setOverview(value: boolean) {
    this.overview = value;
  }

  @Mutation
  public setShowXYLabels(value: boolean) {
    this.showXYLabels = value;
  }

  @Mutation
  public setShowZLabels(value: boolean) {
    this.showZLabels = value;
  }

  @Mutation
  public setShowTimeLabels(value: boolean) {
    this.showTimeLabels = value;
  }

  @Mutation
  public setHoverValue(value: { [layerId: string]: number[] } | null) {
    this.hoverValue = value;
  }

  @Mutation
  public setAnnotationSelectionType(value: AnnotationSelectionTypes) {
    this.annotationSelectionType = value;
  }

  @Mutation
  public setFilteredDraw(value: boolean) {
    this.filteredDraw = value;
  }

  @Mutation
  public setDrawAnnotationConnections(value: boolean) {
    this.drawAnnotationConnections = value;
  }

  @Mutation
  setToolTemplateList(value: any[]) {
    this.toolTemplateList = value;
  }

  @Mutation
  private setSelectedToolImpl<T extends TToolType>(
    configuration: IToolConfiguration<T> | null,
  ) {
    if (configuration === null) {
      this.selectedTool = null;
    } else if (this.selectedTool?.configuration.id === configuration.id) {
      // Update the configuration but not the state
      this.selectedTool.configuration = configuration;
    } else {
      let state: TToolState;
      switch (configuration.type) {
        case "samAnnotation":
          state = createSamToolStateFromToolConfiguration(
            configuration as IToolConfiguration<"samAnnotation">,
          );
          break;
        case "objectSegmentation":
          state = createObjectSegmentationToolStateFromToolConfiguration(
            configuration as IToolConfiguration<"objectSegmentation">,
          );
          break;
        case "connection":
          state = {
            type: ConnectionToolStateSymbol,
            selectedAnnotationId: null,
          };
          break;
        case "edit":
          // Edit tool with combine_click action needs CombineToolState
          if (configuration.values?.action?.value === "combine_click") {
            state = {
              type: CombineToolStateSymbol,
              selectedAnnotationId: null,
            };
          } else {
            state = { type: BaseToolStateSymbol };
          }
          break;
        default:
          state = { type: BaseToolStateSymbol };
          break;
      }
      this.selectedTool = { configuration, state };
    }
  }

  @Action
  setSelectedToolId(id: string | null) {
    let tool: IToolConfiguration | null = null;
    if (id) {
      tool = this.tools.find((t) => t.id === id) || null;
    }
    this.setSelectedToolImpl(tool);
  }

  @Mutation
  private setConfigurationTools(tools: IToolConfiguration[]) {
    if (this.configuration) {
      this.configuration.tools = tools;
    }
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async addToolToConfiguration(
    // Accept a bare tool or {tool, throwOnError}. throwOnError lets the AI
    // panel surface a failed persist (issue #1239); existing callers pass the
    // bare tool and keep the swallow behavior.
    payload:
      | IToolConfiguration
      | {
          tool: IToolConfiguration;
          throwOnError?: boolean;
        },
  ) {
    // Discriminate on a field the bare tool is REQUIRED to have rather than on
    // "tool" in payload: the latter would silently misroute (with no type
    // error, since both union members would match) if IToolConfiguration ever
    // gained a "tool" field.
    const isWrapped = !("template" in payload);
    const tool = isWrapped ? payload.tool : payload;
    const throwOnError = isWrapped ? payload.throwOnError ?? false : false;
    if (this.configuration) {
      this.setConfigurationTools([...this.configuration.tools, tool]);
      // Fetch the worker interface for this new tool if there is one
      const image = tool.values?.image?.image;
      if (image) {
        this.context.dispatch("requestWorkerInterface", image);
      }
      await this.syncConfiguration({ key: "tools", throwOnError });
    }
  }

  // Add several tools at once with a single configuration sync, instead of one
  // sync per tool (used by "Add all" in the tool suggestions panel).
  @Action
  addToolsToConfiguration(tools: IToolConfiguration[]) {
    if (!this.configuration || tools.length === 0) {
      return;
    }
    this.setConfigurationTools([...this.configuration.tools, ...tools]);
    for (const tool of tools) {
      const image = tool.values?.image?.image;
      if (image) {
        this.context.dispatch("requestWorkerInterface", image);
      }
    }
    this.syncConfiguration("tools");
  }

  @Action
  removeToolFromConfiguration(toolId: string) {
    if (this.selectedTool?.configuration.id === toolId) {
      this.setSelectedToolId(null);
    }
    if (this.configuration) {
      this.configuration.tools = this.tools.filter((t) => t.id !== toolId);
      this.syncConfiguration("tools");
    }
  }

  @Action
  editToolInConfiguration(tool: IToolConfiguration) {
    const configurationTools = this.configuration?.tools;
    if (!configurationTools) {
      return;
    }
    const toolIdx = configurationTools.findIndex(({ id }) => id === tool.id);
    if (toolIdx < 0) {
      return;
    }
    // The pin is owned by setToolPinned. Editors can hand in a copy taken
    // before a pin toggle (AnnotationWorkerMenu debounces its save of
    // props.tool), so keep the stored pin rather than let a late edit undo it.
    const { pinned } = configurationTools[toolIdx];
    const editedTool = tool.pinned === pinned ? tool : { ...tool, pinned };
    configurationTools.splice(toolIdx, 1, editedTool);
    if (this.selectedTool?.configuration.id === tool.id) {
      this.setSelectedToolImpl(editedTool);
    }
    this.syncConfiguration("tools");
  }

  // Pinning only changes where the Tools palette lists a tool: one write of
  // the tools key, and a selected tool keeps its state (setSelectedToolImpl
  // only swaps the configuration for the same id).
  @Action
  async setToolPinned({ toolId, pinned }: { toolId: string; pinned: boolean }) {
    const tool = this.tools.find((t) => t?.id === toolId);
    if (!this.configuration || !tool || !!tool.pinned === pinned) {
      return;
    }
    const pinnedTool = { ...tool, pinned };
    this.setConfigurationTools(
      this.tools.map((t) => (t?.id === toolId ? pinnedTool : t)),
    );
    if (this.selectedTool?.configuration.id === toolId) {
      this.setSelectedToolImpl(pinnedTool);
    }
    await this.syncConfiguration("tools");
  }

  // Reorder the toolset to `toolIds`. The ids must be exactly the current
  // tools: a list computed before a tool was added or removed is dropped
  // rather than applied, so a stale drag can never delete or resurrect a
  // tool. The current tool objects are reused, never the caller's copies.
  @Action
  async setToolOrder(toolIds: string[]) {
    if (!this.configuration) {
      return;
    }
    const currentTools = this.tools.filter(Boolean);
    const toolsById = new Map(currentTools.map((tool) => [tool.id, tool]));
    if (
      toolIds.length !== toolsById.size ||
      new Set(toolIds).size !== toolIds.length ||
      toolIds.some((id) => !toolsById.has(id))
    ) {
      return;
    }
    const reorderedTools = toolIds.map((id) => toolsById.get(id)!);
    if (reorderedTools.every((tool, index) => tool === currentTools[index])) {
      return;
    }
    this.setConfigurationTools(reorderedTools);
    await this.syncConfiguration("tools");
  }

  @Action
  protected async loggedIn(girderRest: RestClientInstance) {
    this.setGirderRest(girderRest);
    const user = this.girderUser;
    const promises = [];
    if (user) {
      promises.push(
        this.api.getUserPrivateFolder(user._id).then((privateFolder) => {
          if (privateFolder) {
            this.setFolderLocation(privateFolder);
          } else {
            this.setFolderLocation(user);
          }
        }),
        this.api
          .getAssetstores()
          .then((assetstores) => this.setAssetstores(assetstores))
          .catch(() => {
            this.setAssetstores([]);
          }),
        this.loadUserColors().catch((error) => {
          logError("Failed to load user colors during login:", error);
        }),
      );
      // A share link's bearer has no storage and runs no jobs: skip the
      // quota lookup (a logged error otherwise) and the notification socket
      // (which its read-only token cannot open).
      if (!user.shareLink) {
        promises.push(this.fetchUserStorageInfo());
      }
    } else {
      this.setAssetstores([]);
    }
    // Reload with the new credentials what is selected, or being switched to.
    promises.push(
      this.setSelectedConfiguration(
        configurationSelectionTarget(this.selectedConfigurationId),
      ),
      this.setSelectedDataset(datasetSelectionTarget(this.selectedDatasetId)),
      this.fetchRecentDatasetViews(!this.isAdmin),
    );
    // Initialize notification websocket as soon as the user has logged in because
    // any notification sent without would be lost.
    if (!user?.shareLink) {
      jobs.initializeNotificationSubscription();
    }
    await Promise.allSettled(promises);
  }

  @Mutation
  protected setGirderRest(girderRest: RestClientInstance) {
    this.girderRest = girderRest;
    this.girderUser = girderRest.user as IGirderUser | null;
    const girderUrl = girderUrlFromApiRoot(girderRest.apiRoot);
    persister.set("girderUrl", girderUrl);
  }

  @Mutation
  protected setUserStorageInfo(info: IUserStorageQuota | null) {
    this.userStorageInfo = info;
  }

  @Action
  async fetchUserStorageInfo() {
    const user = this.girderUser;
    if (!user) {
      this.setUserStorageInfo(null);
      return;
    }
    const userId = user._id;
    // getUserStorageQuota returns null when the quota cannot be fetched
    // (e.g. the user_quota plugin is not enabled on the backend).
    const info = await this.api.getUserStorageQuota(userId);
    // This action fires on login and on every profile-menu open, so a slow
    // response can resolve after the user logged out or switched accounts.
    // Discard it in that case so we never show one user's quota to another.
    if (this.girderUser?._id !== userId) {
      return;
    }
    this.setUserStorageInfo(info);
  }

  @Mutation
  protected setAuthRestored() {
    this.authRestored = true;
  }

  // Everything that describes the previous session: its user's locations and
  // recent views, and the dataset, view, image and tool that were open. The
  // per-dataset modules (annotations, properties, filters) are reset by the
  // setSelectedDataset(null) that follows in logout.
  @Mutation
  protected loggedOut() {
    this.girderUser = null;
    this.userStorageInfo = null;
    this.folderLocation = { type: "users" };
    this.assetstores = [];
    this.recentDatasetViews = [];
    this.history = [];
    this.selectedDatasetId = null;
    this.dataset = null;
    this.selectedConfigurationId = null;
    this.configuration = null;
    this.datasetView = null;
    this.pendingCameraDeepLink = null;
    this.currentLargeImage = null;
    this.allLargeImages = [];
    this.allLargeImagesDatasetId = null;
    this.selectedTool = null;
    this.hasUserLoggedOut = true;
  }

  @Mutation
  private updateUserChannelColors(channelColors: { [key: string]: string }) {
    if (this.girderUser) {
      const meta = this.girderUser.meta || {};
      meta.channelColors = channelColors;
      this.girderUser.meta = meta;
    }
  }

  @Mutation
  protected setDataset({
    id,
    data,
    unroll = { unrollXY: false, unrollZ: false, unrollT: false },
  }: {
    id: string | null;
    data: IDataset | null;
    unroll?: IUnrollFlags;
  }) {
    this.selectedDatasetId = id;
    this.dataset = data;
    this.datasetUnroll = unroll;
  }

  @Mutation
  setCurrentLargeImage(image: IGirderLargeImage | null) {
    this.currentLargeImage = image;
  }

  @Action
  async updateCurrentLargeImage(image: IGirderLargeImage) {
    if (!this.dataset?.id) return;

    // Update backend
    await this.girderResources.setCurrentLargeImage({
      datasetId: this.dataset.id,
      largeImage: image,
    });

    // Forces an updated fetch of the dataset, clearing caches
    await this.girderResources.forceFetchResource({
      id: this.dataset.id,
      type: "folder",
    });

    // TODO: Perhaps we need to flush caches here? Otherwise, we might not update the histograms and so on appropriately.
    // It doesn't seem to be a problem, but probably requires more testing.
    // this.store.api.flushCaches();

    // Update local state
    this.setCurrentLargeImage(image);

    // Refresh related data
    await this.refreshDataset();
  }

  @Action
  async deleteLargeImage(largeImage: IGirderLargeImage) {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return;
    }
    if (!this.dataset?.id || !largeImage._id) {
      return;
    }

    // Do not delete the default large image (original data)
    if (largeImage.name === DEFAULT_LARGE_IMAGE_SOURCE) {
      return;
    }

    if (largeImage._id === this.currentLargeImage?._id) {
      const originalLargeImage = this.allLargeImages.find(
        (img) => img.name === DEFAULT_LARGE_IMAGE_SOURCE,
      );
      if (originalLargeImage) {
        this.updateCurrentLargeImage(originalLargeImage);
      }
    }

    await this.api.deleteLargeImage(largeImage);
    await this.loadLargeImages();
  }

  @Mutation
  setAllLargeImages({
    images,
    datasetId,
  }: {
    images: IGirderLargeImage[];
    datasetId: string;
  }) {
    this.allLargeImages = images;
    this.allLargeImagesDatasetId = datasetId;
  }

  @Action
  async loadLargeImages(
    switchToNewLargeImage: boolean = false,
  ): Promise<IGirderLargeImage | null> {
    if (!this.dataset?.id) return null;

    // Claimed before any await: the images belong to this dataset only. A
    // switch (or a logout) while they load supersedes the call; it must not
    // write one dataset's images over another's. Overlapping calls for the
    // same dataset all apply, so a worker refresh that switches to its new
    // image is not dropped by a plain reload that started after it.
    const datasetId = this.dataset.id;
    const isCurrent = () => this.dataset?.id === datasetId;

    // Only a list loaded for this dataset can say which images are new
    const oldAllLargeImages =
      this.allLargeImagesDatasetId === datasetId ? this.allLargeImages : null;

    const newAllLargeImages =
      await this.girderResources.getAllLargeImages(datasetId);
    if (!isCurrent()) {
      return null;
    }
    // Set even when empty, so deleting the last image clears the list
    this.setAllLargeImages({ images: newAllLargeImages, datasetId });
    if (newAllLargeImages.length === 0) {
      logError("Store", "No large images found");
      return null;
    }

    if (switchToNewLargeImage) {
      if (!oldAllLargeImages) {
        // Nothing to compare against: this dataset's images were never
        // listed (a switch is still loading them), so none is known to be
        // new. The dataset load in flight selects the current image.
        return null;
      }
      // Switch to the first large image that was not there before, if any
      const newLargeImage = newAllLargeImages.find(
        (img) => !oldAllLargeImages.some((oldImg) => oldImg._id === img._id),
      );
      if (newLargeImage) {
        this.updateCurrentLargeImage(newLargeImage);
      }
      return newLargeImage ?? null;
    }

    // The held image may be another dataset's (it is not reset on a switch),
    // so it only stands if it is one of this dataset's images. When it does,
    // there is nothing to change and nothing to log.
    const heldImageId = this.currentLargeImage?._id;
    if (newAllLargeImages.some((img) => img._id === heldImageId)) {
      return null;
    }
    const currentLargeImage =
      await this.girderResources.getCurrentLargeImage(datasetId);
    if (!isCurrent()) {
      return null;
    }
    if (!currentLargeImage) {
      logError("Store", "Large images exist but none could be selected");
      return null;
    }
    this.setCurrentLargeImage(currentLargeImage);
    return currentLargeImage;
  }

  @Action
  protected setConfiguration({
    id,
    data,
  }: {
    id: string | null;
    data: IDatasetConfiguration | null;
  }) {
    this.setConfigurationImpl({ id, data });
    this.context.dispatch("loadVisibilityConfig", data?.visibilityConfig);
    this.context.dispatch("loadOverviewConfig", data?.overviewConfig);
    this.hydrateAnnotationBrowserState();
    // Warm the SAM model cache in the background: encoder downloads are
    // large, this way they are usually cached before a SAM tool is selected
    const samModels = new Set(
      (data?.tools ?? [])
        .filter(
          (tool) =>
            tool.type === "samAnnotation" || tool.type === "objectSegmentation",
        )
        .map((tool) => tool.values?.model?.value)
        .filter(Boolean),
    );
    samModels.forEach(warmSamModelCache);
    this.context.dispatch("fetchProperties");
  }

  @Mutation
  protected setConfigurationImpl({
    id,
    data,
  }: {
    id: string | null;
    data: IDatasetConfiguration | null;
  }) {
    this.selectedConfigurationId = id;
    this.configuration = data;
    if (!data) {
      return;
    }
  }

  @Mutation
  private setConfigurationVisibilityConfig(config: IVisibilityConfig) {
    if (this.configuration) {
      this.configuration.visibilityConfig = { ...config };
    }
  }

  @Mutation
  private setConfigurationOverviewConfig(config: IAnnotationOverviewConfig) {
    if (this.configuration) {
      this.configuration.overviewConfig = { ...config };
    }
  }

  @Mutation
  private setConfigurationDefaultPanelLayout(layout: IPanelLayout | null) {
    if (this.configuration) {
      this.configuration.defaultPanelLayout = layout;
    }
  }

  @Mutation
  protected setHistory(history: IHistoryEntry[]) {
    this.history = history;
  }

  @Mutation
  private setXYImpl(value: number) {
    this.xy = value;
  }

  @Mutation
  private setZImpl(value: number) {
    this.z = value;
  }

  @Mutation
  private setTimeImpl(value: number) {
    this.time = value;
  }

  // Pull xy/z/time back inside the loaded dataset's dimensions. A location
  // can arrive out of range from a ?xy=&z=&time= query or a saved lastLocation
  // that was set before the dataset was known (or carried over from another
  // dataset), and every dataset.images() lookup at it would then miss.
  @Mutation
  private clampLocationToDatasetImpl() {
    if (!this.dataset) {
      return;
    }
    const location = clampLocationToDataset(
      { xy: this.xy, z: this.z, time: this.time },
      this.dataset,
      this.datasetUnroll,
    );
    this.xy = location.xy;
    this.z = location.z;
    this.time = location.time;
  }

  @Mutation
  private setCameraInfoImpl(value: ICameraInfo) {
    this.cameraInfo = value;
  }

  @Mutation
  public setPendingCameraDeepLink(value: IPendingCameraDeepLink | null) {
    this.pendingCameraDeepLink = value;
  }

  /** ImageViewer has centered on the pending target: it is used up. */
  @Mutation
  public consumeCameraDeepLink() {
    this.appliedCameraDeepLink = this.pendingCameraDeepLink
      ? {
          ...this.pendingCameraDeepLink,
          datasetViewId: this.datasetView?.id ?? null,
        }
      : null;
    this.pendingCameraDeepLink = null;
  }

  /**
   * Center on a `?x=&y=&zoom=` target for the view that is already loaded
   * (the query changed without the view changing). A query with no valid
   * target drops a pending one. Ignored while no view is loaded.
   */
  @Action
  requestCameraDeepLink(
    routeQuery: Record<string, string | null | (string | null)[]>,
  ) {
    if (!this.datasetView) {
      return;
    }
    const cameraDeepLink = parseCameraDeepLink(routeQuery);
    // No valid target in the URL any more: an unapplied one it named is
    // obsolete, so it must not still jump the view once loading ends.
    this.setPendingCameraDeepLink(
      cameraDeepLink
        ? { ...cameraDeepLink, datasetId: this.datasetView.datasetId }
        : null,
    );
  }

  @Mutation
  public setUnrollXYImpl(value: boolean) {
    this.unrollXY = value;
  }

  @Mutation
  public setUnrollZImpl(value: boolean) {
    this.unrollZ = value;
  }

  @Mutation
  public setUnrollTImpl(value: boolean) {
    this.unrollT = value;
  }

  @Mutation
  public setAnnotationPanelBadge(value: boolean) {
    this.annotationPanelBadge = value;
  }

  @Mutation
  public setIsAnnotationPanelOpen(value: boolean) {
    this.isAnnotationPanelOpen = value;
  }

  @Mutation
  public setAnnotationBrowserTab(value: TAnnotationBrowserTab) {
    this.annotationBrowserTab = value;
  }

  /**
   * Open the Object Browser on a specific tab.
   *
   * `isAnnotationPanelOpen` is normally written BY App.vue (which owns palette
   * visibility) rather than read by it; App.vue watches it back so a component
   * with no path to the palette registry — the Timelapse panel — can still ask
   * for the browser.
   */
  @Action
  public openAnnotationBrowserTab(tab: TAnnotationBrowserTab) {
    this.setAnnotationBrowserTab(tab);
    this.setIsAnnotationPanelOpen(true);
  }

  @Mutation
  public setPaletteOpenRequests(palettes: TRequestablePalette[]) {
    this.paletteOpenRequests = palettes;
  }

  /**
   * Ask App.vue to open these palettes (see `paletteOpenRequests`). App.vue
   * clears the request once it has honored it, so asking for the same palette
   * twice in a row still opens it the second time.
   */
  @Action
  public requestPaletteOpen(palettes: TRequestablePalette[]) {
    this.setPaletteOpenRequests(palettes);
  }

  @Mutation
  public setIsHelpPanelOpen(value: boolean) {
    this.isHelpPanelOpen = value;
  }

  @Mutation
  public setIsAnalyzeDialogOpen(value: boolean) {
    this.isAnalyzeDialogOpen = value;
  }

  @Mutation
  public setIsPipelineDialogOpen(value: boolean) {
    this.isPipelineDialogOpen = value;
  }

  @Mutation
  public setIsColorByPropertyDialogOpen(value: boolean) {
    this.isColorByPropertyDialogOpen = value;
  }

  @Mutation
  public setIsLayerDragging(value: boolean) {
    this.isLayerDragging = value;
  }

  // The Logout button reloads the page once this has run
  // (UserProfileSettings.vue), which is what discards every store's state.
  // The resets below cover the time until then, and the stale work that
  // would otherwise run in it.
  @Action
  async logout() {
    sync.setSaving(true);
    try {
      await this.girderRest.logout();
      sync.setSaving(false);
    } catch (error) {
      sync.setSaving(error as Error);
    }
    // Loads started for the previous session are stale: none may commit
    // after the reset below. setSelectedDataset(null) claims the dataset
    // token, resets the per-dataset modules and releases datasetLoading,
    // which no superseded load will clear. (loadLargeImages and
    // fetchUserStorageInfo check the dataset and user they started for.)
    ++datasetViewNavigation;
    navigationFetchingView = null;
    ++configurationSelection;
    pendingConfigurationSelection = null;
    ++recentDatasetViewsRequestId;
    this.loggedOut();
    // The previous session's batch runs (their jobs keep running server-side)
    resetBatchRuns();
    // ...and its tracked jobs, which the next account could not read. By
    // name: the jobs module imports this one.
    await this.context.dispatch("retireTrackedJobs");
    await this.setSelectedDataset(null);
    // After the dataset reset, which keeps runs in flight across navigation.
    // By name: the properties module imports this one.
    this.context.commit("clearPropertyRunStatuses");
  }

  @Mutation
  private setRecentDatasetViewsImpl(recentDatasetViews: IDatasetView[]) {
    this.recentDatasetViews = recentDatasetViews;
  }

  @Action
  createDatasetView({
    datasetId,
    configurationId,
  }: {
    datasetId: string;
    configurationId: string;
  }) {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return null;
    }
    return this.api.createDatasetView({
      datasetId,
      configurationId,
      layerContrasts: {},
      scales: {},
      lastViewed: Date.now(),
      lastLocation: {
        xy: this.xy,
        z: this.z,
        time: this.time,
      },
    });
  }

  @Action
  async fetchRecentDatasetViews(currentUserOnly: boolean = false) {
    const requestId = ++recentDatasetViewsRequestId;
    try {
      const recentDatasetViews = await this.api.getRecentDatasetViews(
        MAX_NUMBER_OF_RECENT_DATASET_VIEWS,
        0,
        currentUserOnly,
      );
      if (requestId !== recentDatasetViewsRequestId) {
        return;
      }
      this.setRecentDatasetViewsImpl(recentDatasetViews);
    } catch {
      if (requestId !== recentDatasetViewsRequestId) {
        return;
      }
      this.setRecentDatasetViewsImpl([]);
    }
  }

  /**
   * Open the app as the bearer of a share link (SHARING.md "Share links").
   * The token is set on the REST client in memory only: the client persists
   * a token solely on its own login event, so a user who is signed in on this
   * browser keeps their stored login for the next reload.
   */
  @Action({ rawError: true })
  async openShareLink({
    token,
    signal,
  }: {
    token: string;
    signal?: AbortSignal;
  }): Promise<IShareLink> {
    const sequence = ++shareBootstrapSequence;
    const previousClient = this.girderRest;
    const previousToken = previousClient.token;
    // Validate on an isolated client with no persisted-login handlers. Even
    // a successful user/me followed by a failed link/me must not change the
    // current token, Vuex identity, or user-dependent state.
    const candidate = new RestClient({ apiRoot: previousClient.apiRoot });
    candidate.token = token;
    if (!(await candidate.fetchUser())) {
      throw new Error("This share link is no longer valid.");
    }
    const link = await new ShareLinkAPI(candidate).me();
    // The view owns this attempt. Leaving its route cancels the commit even
    // when no newer login or share-link request has changed the session.
    if (signal?.aborted) {
      throw new Error("Share-link request was canceled.");
    }
    if (
      sequence !== shareBootstrapSequence ||
      this.girderRest !== previousClient ||
      previousClient.token !== previousToken
    ) {
      throw new Error("A newer session has replaced this share-link request.");
    }
    // Switching straight from one link to another restores the session from
    // before the first, not the first link's client.
    // Compared raw: Vuex state hands clients back as reactive proxies.
    shareLinkSession = {
      linkClient: candidate,
      previousClient:
        shareLinkSession?.linkClient === toRaw(previousClient)
          ? shareLinkSession.previousClient
          : toRaw(previousClient),
    };
    await this.loggedIn(candidate);
    return link;
  }

  /** Leaving a shared route: give back the session the link replaced, unless
   * something else (a login, a logout) has replaced the link's since. */
  @Action({ rawError: true })
  async leaveShareLink() {
    const session = shareLinkSession;
    shareLinkSession = null;
    if (!session) {
      // No link took over (it was invalid or canceled), so this client is
      // the saved login. A tab that started on a shared URL skipped
      // initialize(): settle that login now, or a page waiting on
      // authRestored (the consent page) spins forever.
      if (!this.authRestored) {
        await this.restoreSavedLogin();
      }
      return;
    }
    try {
      // A login or another link replaced this link's session: leave it
      // alone. (Logout clears the link client's token but keeps it, so
      // leaving still restores the saved login, as a reload would.)
      if (toRaw(this.girderRest) !== session.linkClient) {
        return;
      }
      // A shared URL opened directly skips initialize(), so the saved
      // login's client holds a token but has never fetched its user;
      // restoring it as-is would show the owner as logged out until a
      // reload.
      const previous = session.previousClient;
      if (previous.token && !previous.user) {
        try {
          await previous.fetchUser();
        } catch (error) {
          logError("Could not restore the saved login:", error);
        }
        // A login or another link may have taken over during the fetch.
        if (toRaw(this.girderRest) !== session.linkClient) {
          return;
        }
      }
      await this.loggedIn(previous);
    } finally {
      // A tab that started on a shared URL never ran initialize(); its
      // login is settled now, whether it was restored, failed, or was
      // replaced by a login or logout (a page waiting on authRestored
      // would spin forever).
      this.setAuthRestored();
    }
  }

  // The login half of initialize(), for a tab that skipped it.
  @Action
  async restoreSavedLogin() {
    const client = toRaw(this.girderRest);
    try {
      if (client.token && !client.user) {
        // A login or another link may take over during the fetch; leave
        // it alone then (as leaveShareLink's session path does).
        if ((await client.fetchUser()) && toRaw(this.girderRest) === client) {
          await this.loggedIn(client);
        }
      }
    } catch (error) {
      logError("Could not restore the saved login:", error);
    } finally {
      this.setAuthRestored();
    }
  }

  @Action
  async initialize() {
    if (!this.girderRest.token) {
      this.setAuthRestored();
      return;
    }
    try {
      sync.setLoading(true);
      const user = await this.girderRest.fetchUser();
      if (user) {
        await this.loggedIn(this.girderRest);
      }
      // The login is settled here; dataset loading below can take long.
      this.setAuthRestored();
      // loggedIn has already reloaded the selected dataset and configuration.
      if (!user) {
        await this.initFromUrl();
      }
      sync.setLoading(false);
    } catch (error) {
      this.setAuthRestored();
      sync.setLoading(error as Error);
    }
  }

  @Action
  setupWatchers() {
    store.watch(
      (state: any) => state.annotation.annotations,
      this.fetchHistory,
    );
    store.watch(
      (state: any) => state.annotation.annotationConnections,
      this.fetchHistory,
    );
    store.watch(
      (state: any) => state.properties.propertyValues,
      () => this.context.dispatch("updateDisplayedFromComputedProperties"),
    );
  }

  @Action
  private async initFromUrl() {
    // Note, removed the check for isLoggedIn to allow anonymous users to access datasets
    const datasetId = datasetSelectionTarget(this.selectedDatasetId);
    if (datasetId) {
      await this.setSelectedDataset(datasetId);
    }
    const configurationId = configurationSelectionTarget(
      this.selectedConfigurationId,
    );
    if (configurationId && this.dataset) {
      await this.setSelectedConfiguration(configurationId);
    }
  }

  @Action
  public async refreshDataset() {
    // During a switch, reload the incoming dataset (with the current unroll
    // flags), not the outgoing one.
    await this.setSelectedDataset(
      datasetSelectionTarget(this.selectedDatasetId),
    );
  }

  @Action
  async login({
    domain,
    username,
    password,
  }: {
    domain: string;
    username: string;
    password: string;
  }) {
    const restClient = createGirderRestClient({
      apiRoot: apiRootFromGirderUrl(domain),
    });

    try {
      sync.setLoading(true);
      await restClient.login(username, password);
      sync.setLoading(false);
    } catch (error) {
      const err = error as any;
      if (!err.response || err.response.status !== 401) {
        sync.setLoading(err);
        return "Unknown error occurred";
      } else {
        const { message } = err.response.data;
        sync.setLoading(false);
        return message || "Unauthorized.";
      }
    }

    // Insert new token in client so components using it (Like Girder Web
    // Components & BreadCrumbs can start using Girder API).
    this.api.client.token = restClient.token;

    // Also reloads the selected dataset and configuration.
    await this.loggedIn(restClient);
  }

  // rawError: true because the catch below turns the server's response into a
  // user-facing message ("login already in use", ...) that
  // UserMenuLoginForm.vue renders in its error alert. A bare @Action would
  // replace it with vuex-module-decorators' generic
  // ERR_ACTION_ACCESS_UNDEFINED text, so the user would see that instead of
  // the reason their sign-up failed. See syncConfiguration.
  @Action({ rawError: true })
  async signUp({
    domain,
    ...user
  }: {
    domain: string;
    login: string;
    email: string;
    firstName: string;
    lastName: string;
    password: string;
    admin: boolean;
  }): Promise<void> {
    const restClient = createGirderRestClient({
      apiRoot: apiRootFromGirderUrl(domain),
    });

    const formData = new FormData();
    formData.append("login", user.login);
    formData.append("email", user.email);
    formData.append("firstName", user.firstName);
    formData.append("lastName", user.lastName);
    formData.append("password", user.password);
    formData.append("admin", `${user.admin}`);

    try {
      await restClient.post("user", formData, {
        headers: {
          "Content-Type": "multipart/form-data",
          accept: "application/json",
        },
      });
    } catch (unknownError: unknown) {
      // Assume this is an object that looks like an AxiosError
      const error = unknownError as Partial<AxiosError>;
      if (error.response) {
        // The request was made and the server responded with a status code that falls out of the range of 2xx
        const responseData = error.response.data as { message: string };
        throw new Error(responseData.message || "An error occurred");
      }
      if (error.request) {
        // The request was made but no response was received
        throw new Error(
          "No response received from server. Please try again later.",
        );
      }
      // Something happened in setting up the request that triggered an Error
      throw new Error("An unexpected error occurred. Please try again later.");
    }

    this.setGirderRest(restClient);
  }

  @Action
  async setSelectedDataset(id: string | null) {
    memDiag.autoSnapshot(`setSelectedDataset:enter id=${id ?? "null"}`);
    // Claimed before any await or early return: a later selection supersedes
    // this one even if this one's fetch resolves last.
    const selection = ++datasetSelection;
    const { pending, settle } = pendingSelection(id);
    pendingDatasetSelection = pending;
    const isLatest = () => selection === datasetSelection;
    try {
      // this.dataset still holds the previously selected dataset here (setDataset
      // runs later), so this detects a genuine switch vs. a same-dataset refresh.
      const datasetChanged = id !== this.dataset?.id;
      if (datasetChanged) {
        // Save the pending location while this.dataset still matches the view.
        // Callers like Dataset.vue switch datasets without replacing the view,
        // and once the new dataset lands the save is rejected as a mismatch.
        // Not awaited: its state reads and commit run synchronously here.
        this.flushLastLocationInDatasetView();
      }
      // Persist any pending annotation-browser change before the resets below
      // wipe the state it would capture.
      try {
        await this.flushAnnotationBrowserSave();
      } catch (error) {
        // Rejects without loading, as before; just don't leave this selection
        // pending, which would hold datasetLoading for good.
        if (isLatest()) {
          pendingDatasetSelection = null;
          releaseDatasetLoading();
        }
        throw error;
      }
      if (!isLatest()) {
        // The newer selection runs the resets and the load.
        await awaitSameTargetSelection(pendingDatasetSelection, id);
        return;
      }
      this.api.flushCaches();
      this.context.dispatch("resetAnnotationState");
      this.context.dispatch("resetPropertyState");
      // Connection-list selection/hover/expansion reference ids from the
      // outgoing dataset. Dispatched by name (actions register unnamespaced) to
      // avoid an import cycle with the connectionList module, which imports main.
      this.context.dispatch("resetConnectionListState");
      // Filters hold unrecoverable user state (tag/property/ROI/ID filters), so
      // only reset them on an actual dataset change. refreshDataset() re-runs
      // setSelectedDataset with the same id (e.g. NavigatorPanel unroll toggles);
      // wiping filters there would discard the user's active filters. The
      // annotation/property resets above are safe to run every time because they
      // are repopulated by the reload that follows (the one exception, the
      // status of a property run still in flight, is kept by the reset).
      if (datasetChanged) {
        this.context.dispatch("resetFilterState");
        // Track bounds and the object-hiding opt-in are unrecoverable user
        // state like the filters above; the unconditional connection-list reset
        // deliberately leaves them alone.
        this.context.dispatch("resetConnectionTrackFilters");
      }
      if (!id) {
        this.setDataset({ id, data: null });
        pendingDatasetSelection = null;
        releaseDatasetLoading();
        memDiag.autoSnapshot("setSelectedDataset:exit (null)");
        return;
      }
      sync.setLoading(true); // For the Girder activity indicator
      sync.setDatasetLoading(true); // For the dataset loading overlay
      try {
        const unroll = {
          unrollXY: this.unrollXY,
          unrollZ: this.unrollZ,
          unrollT: this.unrollT,
        };
        const r = await this.context.dispatch("getDataset", { id, ...unroll });
        if (isLatest()) {
          this.setDataset({ id, data: r, unroll });
          // Before datasetLoading clears: location setters skip their own
          // clamp while it is set (see locationDataset), so this is where a
          // location requested for this dataset first meets its dimensions.
          this.clampLocationToDatasetImpl();
          await this.loadLargeImages();
        }
        if (isLatest()) {
          // setConfiguration only re-fires when the configuration changes; on
          // a same-dataset refresh (unroll toggles) or a switch that keeps the
          // same configuration, re-hydrate here to restore the browser state
          // the resets above wiped.
          this.hydrateAnnotationBrowserState();
        }
        sync.setLoading(false);
      } catch (error) {
        sync.setLoading(error as Error);
      }
      if (!isLatest()) {
        // Superseded: the newer selection owns datasetLoading and the save.
        await awaitSameTargetSelection(pendingDatasetSelection, id);
        return;
      }
      pendingDatasetSelection = null;
      releaseDatasetLoading();
      // Persist a location the clamp above corrected. Refreshes outside a view
      // load (unroll toggles, large-image changes) have no other save; a save
      // that came due mid-load was dropped by its loading guard. A no-op when
      // the location equals the saved lastLocation.
      this.updateLastLocationInDatasetView();
      memDiag.autoSnapshot(`setSelectedDataset:exit id=${id}`);
    } finally {
      settle();
    }
  }

  @Action
  async setSelectedConfiguration(id: string | null) {
    // Note, removed the check for isLoggedIn to allow anonymous users to access configurations
    // Needed to view public datasets even as anonymous
    // Note also that this does get called before the user is logged in with a null id,
    // so we need to return early if the id is null.
    // A null id selects nothing, so it does not supersede a pending load.
    if (id === null) {
      return;
    }
    // Claimed before any await: only the latest selection commits, even if
    // an earlier one's fetch resolves last.
    const selection = ++configurationSelection;
    const { pending, settle } = pendingSelection(id);
    pendingConfigurationSelection = pending;
    const isLatest = () => selection === configurationSelection;
    sync.setLoading(true);
    try {
      const configuration = await this.context.dispatch("getConfiguration", id);
      if (isLatest()) {
        // Flush any pending annotation-browser save while the previous
        // configuration is still loaded.
        // setConfiguration below flips this.configuration to the new one,
        // after which the debounced save would write to the wrong
        // configuration. This matters for same-dataset configuration
        // switches within the 500 ms debounce window, which never pass
        // through setSelectedDataset.
        await this.flushAnnotationBrowserSave();
      }
      if (isLatest()) {
        if (!configuration) {
          this.setConfiguration({ id: null, data: null });
        } else {
          this.setConfiguration({ id, data: configuration });
        }
      }
      sync.setLoading(false);
    } catch (error) {
      sync.setLoading(error as Error);
    } finally {
      if (isLatest()) {
        pendingConfigurationSelection = null;
      }
    }
    // The catch above takes every failure, so this always runs. (The awaited
    // promise never rejects.)
    if (!isLatest()) {
      await awaitSameTargetSelection(pendingConfigurationSelection, id);
    }
    settle();
  }

  @Action
  async setDatasetViewId({
    id,
    routeQuery,
  }: {
    id: string | null;
    routeQuery?: Record<string, string | null | (string | null)[]>;
  }) {
    // Save the outgoing view's pending location while this.datasetView and
    // this.dataset still describe it. Not awaited: its state reads and commit
    // run synchronously here, and datasetLoading must be set before any await.
    this.flushLastLocationInDatasetView();
    // A new navigation supersedes any camera target the last one left
    // unapplied. Parsed now: route.query may change while the view loads.
    const cameraDeepLink = parseCameraDeepLink(routeQuery);
    // Claimed before any await: a later navigation supersedes this one even
    // if this view's fetch resolves last.
    const navigation = ++datasetViewNavigation;
    this.setPendingCameraDeepLink(null);
    if (!id) {
      this.setDatasetViewImpl(null);
      // An overtaken load returns without clearing datasetLoading (the
      // newest navigation owns it), so this one must, unless a dataset load
      // is still in flight (it clears it when it settles).
      navigationFetchingView = null;
      releaseDatasetLoading();
    } else {
      // Set datasetLoading immediately BEFORE any async work.
      // Without this, the first await yields to the microtask queue,
      // pending watchers fire, and draw() renders stale tiles because
      // datasetLoading is still false.
      sync.setDatasetLoading(true);
      navigationFetchingView = navigation;
      let datasetView: IDatasetView;
      try {
        datasetView = await this.fetchDatasetView(id);
      } catch (err) {
        if (navigation !== datasetViewNavigation) {
          // Overtaken: the newer navigation owns datasetLoading.
          return;
        }
        // The datasetView doesn't exist
        logError(
          `Failed to fetch dataset view ${id}.\nIt may be because it has been deleted or that you don't have the access is forbidden.\n`,
          err,
        );
        navigationFetchingView = null;
        releaseDatasetLoading();
        return;
      }
      if (navigation !== datasetViewNavigation) {
        // A later navigation started while this view loaded: it is the one
        // the user asked for, so this view must not replace it (nor its
        // location, dataset, or camera target).
        return;
      }
      datasetView.lastViewed = Date.now();
      this.setDatasetViewImpl(datasetView);
      if (cameraDeepLink) {
        // Tied to the view's dataset: while it loads, this.dataset is still
        // the outgoing one, and ImageViewer must not center that.
        this.setPendingCameraDeepLink({
          ...cameraDeepLink,
          datasetId: datasetView.datasetId,
        });
      }
      const promises: Promise<any>[] = [];

      // Only update lastViewed if user has write access to the view. It is
      // bookkeeping: a failed PUT must not reject the batch below, which
      // would skip clearing datasetLoading and leave the overlay up.
      if (this.canEditDatasetView) {
        promises.push(
          this.api
            .updateDatasetView(datasetView)
            .catch((err) =>
              logError(`Failed to record lastViewed for view ${id}:`, err),
            ),
        );
      }

      const newLocation = datasetView.lastLocation;
      promises.push(
        this.setXY(
          routeQuery?.xy == null ? newLocation.xy : Number(routeQuery.xy),
        ),
        this.setZ(routeQuery?.z == null ? newLocation.z : Number(routeQuery.z)),
        this.setTime(
          routeQuery?.time == null ? newLocation.time : Number(routeQuery.time),
        ),
      );

      // Compared with what is loaded, or being loaded: a load still in flight
      // for another id (an overtaken navigation's, or a direct dataset
      // switch) would otherwise land after this view and replace its pair.
      // When a load of the same id is already in flight, wait for it instead,
      // so this resolves once the view's dataset and configuration are in.
      if (
        datasetSelectionTarget(this.dataset?.id ?? null) !==
        datasetView.datasetId
      ) {
        promises.push(this.setSelectedDataset(datasetView.datasetId));
      } else if (pendingDatasetSelection) {
        promises.push(pendingDatasetSelection.settled);
      }
      if (
        configurationSelectionTarget(this.configuration?.id ?? null) !==
        datasetView.configurationId
      ) {
        promises.push(
          this.setSelectedConfiguration(datasetView.configurationId),
        );
      } else if (pendingConfigurationSelection) {
        promises.push(pendingConfigurationSelection.settled);
      }
      // Any dataset load this view needs has started (and holds
      // datasetLoading itself).
      navigationFetchingView = null;
      await Promise.all(promises);
      if (navigation !== datasetViewNavigation) {
        // Overtaken while its dataset loaded: the newer navigation owns the
        // location (and its clamp and save) and datasetLoading.
        return;
      }
      // setSelectedDataset clamps the location when it loads a new dataset,
      // but it is skipped when the dataset is unchanged, so clamp here too.
      // Only against the view's own dataset: if its load failed, this.dataset
      // is still the previous one.
      if (this.dataset?.id === datasetView.datasetId) {
        this.clampLocationToDatasetImpl();
      }
      // Ensure datasetLoading is cleared even if setSelectedDataset wasn't called
      // (e.g., same dataset, different config/view settings), unless a
      // dataset load started elsewhere is still in flight.
      releaseDatasetLoading();
      // Persist a location the clamp corrected, so the view stops reopening
      // out of range. A no-op when it equals the saved lastLocation.
      this.updateLastLocationInDatasetView();
    }
  }

  @Mutation
  setDatasetViewImpl(datasetView: IDatasetView | null) {
    this.datasetView = datasetView;
  }

  /**
   * GET one dataset view, sharing a request already in flight for the same
   * id and token. Each caller gets its own copy: setDatasetViewId stores and
   * edits the one it receives. rawError: true so a 403/404 reaches callers
   * as the original error.
   */
  @Action({ rawError: true })
  async fetchDatasetView(id: string): Promise<IDatasetView> {
    const key = `${this.girderRest.token}\u0000${id}`;
    let request = datasetViewRequests.get(key);
    if (!request) {
      request = this.api.getDatasetView(id).finally(() => {
        datasetViewRequests.delete(key);
      });
      datasetViewRequests.set(key, request);
    }
    return { ...(await request) };
  }

  // Resolves to whether the view was deleted; a failed request still rejects.
  @Action
  async deleteDatasetView(datasetView: IDatasetView): Promise<boolean> {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return false;
    }
    await this.api.deleteDatasetView(datasetView.id);
    return true;
  }

  @Action
  async createDataset({
    name,
    description,
    path,
  }: {
    name: string;
    description: string;
    path: IGirderSelectAble;
  }) {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return null;
    }
    try {
      sync.setSaving(true);
      const ds = await this.api.createDataset(name, description, path);
      sync.setSaving(false);
      return ds;
    } catch (error) {
      sync.setSaving(error as Error);
    }
    return null;
  }

  @Action
  async importDataset(path: IGirderSelectAble) {
    try {
      sync.setSaving(true);
      const ds = await this.api.importDataset(path);
      sync.setSaving(false);
      return ds;
    } catch (error) {
      sync.setSaving(error as Error);
    }
    return null;
  }

  // Upload workflow actions
  @Action
  initializeUploadWorkflow(params: {
    quickupload: boolean;
    batchMode: boolean;
    batchName: string;
    fileGroups: File[][];
    initialUploadLocation: IGirderLocation | null;
    initialName: string;
    initialDescription: string;
    datasetNames: string[];
  }) {
    this.resetUploadWorkflow();
    this.setUploadWorkflow({
      active: true,
      quickupload: params.quickupload,
      batchMode: params.batchMode,
      batchName: params.batchName,
      fileGroups: params.fileGroups,
      initialUploadLocation: params.initialUploadLocation,
      initialName: params.initialName,
      initialDescription: params.initialDescription,
      originalPath: params.initialUploadLocation,
      datasetNames: params.datasetNames,
    });
  }

  @Action
  async createUploadCollection() {
    const { batchName, originalPath } = this.uploadWorkflow;

    if (!originalPath || !("_id" in originalPath)) {
      logError("Cannot determine original path for collection creation");
      return null;
    }

    // Use the LOADED dataset (this.dataset) which has full tile metadata,
    // not datasets[0] which is just basic folder info
    if (!this.dataset) {
      logError(
        "Cannot create collection - dataset not loaded. Call setSelectedDataset first.",
      );
      return null;
    }

    // Use batchName from store, with fallback
    let name = batchName;
    if (!name || name.trim() === "") {
      name = `${this.dataset.name || "New"} Collection`;
    }

    try {
      sync.setSaving(true);
      const collection = await this.api.createConfigurationFromDataset(
        name,
        "",
        originalPath._id,
        this.dataset, // Use the LOADED dataset with tile metadata
        this.userChannelColors,
      );
      sync.setSaving(false);

      if (collection) {
        this.setUploadCollection(collection);
      } else {
        logWarning(`[Store] createUploadCollection: Collection is null!`);
      }
      return collection;
    } catch (error) {
      sync.setSaving(error as Error);
      logError("Failed to create collection:", error);
      return null;
    }
  }

  @Action
  completeUploadWorkflow() {
    // Capture values before resetting
    const collection = this.uploadWorkflow.collection;
    const datasets = [...this.uploadWorkflow.datasets]; // Copy before reset

    // Reset the workflow state
    this.resetUploadWorkflow();

    return { collection, datasets };
  }

  @Action
  async createConfiguration({
    name,
    description,
    folderId,
  }: {
    name: string;
    description: string;
    folderId: string;
  }) {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return null;
    }
    if (!this.dataset) {
      return null;
    }
    try {
      sync.setSaving(true);
      const config = await this.api.createConfigurationFromDataset(
        name,
        description,
        folderId,
        this.dataset,
        this.userChannelColors,
      );
      sync.setSaving(false);
      return config;
    } catch (error) {
      sync.setSaving(error as Error);
    }
    return null;
  }

  @Mutation
  private deleteConfigurationImpl(configuration: IDatasetConfiguration) {
    if (this.configuration === configuration) {
      this.configuration = null;
    }
    if (this.selectedConfigurationId === configuration.id) {
      this.selectedConfigurationId = null;
    }
  }

  // rawError: true is required here because this action throws on failure
  // (e.g. a storage quota breach) and callers rely on reading the original
  // Error's message. Without it, vuex-module-decorators wraps any thrown
  // error in a generic "ERR_ACTION_ACCESS_UNDEFINED" message, discarding the
  // actual failure reason.
  @Action({ rawError: true })
  async addMultiSourceMetadata({
    parentId,
    metadata,
    transcode,
    eventCallback,
  }: {
    parentId: string;
    metadata: string;
    transcode: boolean;
    eventCallback?: (data: IJobEventData) => void;
  }) {
    try {
      sync.setSaving(true);
      const newFile = (
        await this.api.uploadJSONFile(
          DEFAULT_LARGE_IMAGE_SOURCE,
          metadata,
          parentId,
          "folder",
        )
      ).data;
      const itemId: string = newFile.itemId;

      const items = await this.api.getItems(parentId);

      // When transcoding, remove all large image
      // Otherwise, remove large image only for items that are large image but not the uploaded one
      const itemsToRemoveLargeImage = transcode
        ? items
        : items.filter((item: any) => !!item.largeImage && item._id !== itemId);
      const limit = pLimit(4);
      const promises = itemsToRemoveLargeImage.map((item: IGirderItem) =>
        limit(async () => {
          return pRetry(
            async () => this.api.removeLargeImageForItem(item._id),
            { retries: 3, minTimeout: 2000, maxTimeout: 2000, factor: 1 },
          );
        }),
      );
      await Promise.all(promises);

      // When transcoding, force the regeneration of large image for the new file
      if (transcode) {
        // Accumulate the job log so that on failure we can tell the user
        // why the job failed (e.g. a storage quota breach during the
        // server-side upload of the transcoded file).
        let jobLog = "";
        const onEvent = (jobData: IJobEventData) => {
          if (typeof jobData.text === "string") {
            jobLog += jobData.text;
          }
          eventCallback?.(jobData);
        };
        const { jobId, delivered } = await transcodeItem(
          this.api,
          itemId,
          onEvent,
        );
        const success = await jobs.addJob({
          jobId,
          datasetId: parentId,
          // The replay includes the events shown while the job ran.
          eventCallback: (jobData: IJobEventData) => {
            if (!delivered.has(jobData)) {
              onEvent(jobData);
            }
          },
        });
        if (!success) {
          throw new Error(
            quotaExceededMessage(jobLog) ??
              "Failed to transcode the large image: the transcoding job " +
                "failed. See the transcoding log for details.",
          );
        }
      }
      sync.setSaving(false);
      return itemId;
    } catch (error) {
      sync.setSaving(error as Error);
      throw error;
    }
  }

  // Resolves to whether the collection itself was deleted, so a caller can
  // tell a refusal or a failed delete from a delete before it navigates away
  // (see deleteWithItsDatasetViews).
  @Action
  async deleteConfiguration(
    configuration: IDatasetConfiguration,
  ): Promise<boolean> {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return false;
    }
    return deleteWithItsDatasetViews({
      api: this.api,
      what: "collection",
      viewFilter: { configurationId: configuration.id },
      deleteIt: () => this.api.deleteConfiguration(configuration),
      onDeleted: async () => {
        await this.context.dispatch("ressourceDeleted", configuration.id);
        this.deleteConfigurationImpl(configuration);
      },
    });
  }

  @Mutation
  private deleteDatasetImpl(dataset: IDataset) {
    if (this.dataset === dataset) {
      this.dataset = null;
      this.configuration = null;
      this.selectedConfigurationId = null;
    }
    if (this.selectedDatasetId === dataset.id) {
      this.selectedDatasetId = null;
    }
  }

  // Resolves to whether the dataset was deleted (see deleteConfiguration).
  @Action
  async deleteDataset(dataset: IDataset): Promise<boolean> {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return false;
    }
    return deleteWithItsDatasetViews({
      api: this.api,
      what: "dataset",
      viewFilter: { datasetId: dataset.id },
      deleteIt: () => this.api.deleteDataset(dataset),
      onDeleted: async () => this.deleteDatasetImpl(dataset),
    });
  }

  @Action
  async getCollectionDatasetCount(
    configurationId = this.selectedConfigurationId,
  ): Promise<number> {
    if (!configurationId) {
      return 0;
    }
    const views = await this.api.findDatasetViews({ configurationId });
    return new Set(views.map((v: IDatasetView) => v.datasetId)).size;
  }

  @Action
  @Debounce(100, { leading: false, trailing: true })
  async fetchHistory() {
    const datasetId = this.dataset?.id;
    // Only fetch history if user is logged in to avoid 401 errors
    // (and because anonymous users should not access history)
    if (this.isLoggedIn && datasetId !== undefined) {
      const history = await this.api.getHistoryEntries(datasetId);
      // A dataset switch or a logout while it loaded: not this one's history.
      if (this.dataset?.id !== datasetId || !this.isLoggedIn) {
        return;
      }
      this.setHistory(history);
    } else {
      this.setHistory([]);
    }
  }

  @Mutation
  setLastLocationInDatasetView(location: IDatasetView["lastLocation"]) {
    if (!this.datasetView) {
      return;
    }
    this.datasetView.lastLocation = location;
  }

  // The dataset to clamp a location setter against, or null to skip the
  // clamp. While a dataset view is loading, this.dataset is still the previous
  // dataset, and clamping against it would truncate a deep link meant for the
  // incoming one; setSelectedDataset and setDatasetViewId clamp once it lands.
  get locationDataset(): IDataset | null {
    return sync.datasetLoading ? null : this.dataset;
  }

  // Debounced: scrubbing a slider would otherwise PUT the view on every tick.
  @Action
  updateLastLocationInDatasetView() {
    if (lastLocationSaveTimer !== null) {
      clearTimeout(lastLocationSaveTimer);
    }
    lastLocationSaveTimer = setTimeout(() => {
      lastLocationSaveTimer = null;
      this.saveLastLocationInDatasetView();
    }, LAST_LOCATION_SAVE_DELAY_MS);
  }

  @Action
  async flushLastLocationInDatasetView() {
    if (lastLocationSaveTimer === null) {
      return;
    }
    clearTimeout(lastLocationSaveTimer);
    lastLocationSaveTimer = null;
    await this.saveLastLocationInDatasetView();
  }

  @Action
  private async saveLastLocationInDatasetView() {
    const datasetView = this.datasetView;
    const dataset = this.locationDataset;
    // Only save a location that was checked against the view's own dataset.
    // Mid-load, the location may still be an unclamped query value or the
    // previous dataset's.
    if (!datasetView || !dataset || dataset.id !== datasetView.datasetId) {
      return;
    }
    const location = clampLocationToDataset(
      this.currentLocation,
      dataset,
      this.datasetUnroll,
    );
    if (isEqual(datasetView.lastLocation, location)) {
      return;
    }
    this.setLastLocationInDatasetView(location);
    if (this.canEditDatasetView) {
      // Callers (the debounce timer, navigation flushes) don't await this,
      // so a failed PUT would otherwise be an unhandled rejection.
      try {
        await this.api.updateDatasetView(datasetView);
      } catch (err) {
        logError(
          `Failed to save lastLocation for view ${datasetView.id}:`,
          err,
        );
      }
    }
  }

  @Action
  async setXY(value: number) {
    const dataset = this.locationDataset;
    // An unrolled axis has one entry; see clampLocationToDataset.
    this.setXYImpl(
      dataset && !this.datasetUnroll.unrollXY
        ? clampLocationIndex(value, dataset.xy.length)
        : value,
    );
    this.updateLastLocationInDatasetView();
  }

  @Action
  async setUnrollXY(value: boolean) {
    this.setUnrollXYImpl(value);
  }

  @Action
  async setZ(value: number) {
    const dataset = this.locationDataset;
    // An unrolled axis has one entry; see clampLocationToDataset.
    this.setZImpl(
      dataset && !this.datasetUnroll.unrollZ
        ? clampLocationIndex(value, dataset.z.length)
        : value,
    );
    this.updateLastLocationInDatasetView();
  }

  @Action
  async setUnrollZ(value: boolean) {
    this.setUnrollZImpl(value);
  }

  @Action
  async setTime(value: number) {
    const dataset = this.locationDataset;
    // An unrolled axis has one entry; see clampLocationToDataset.
    this.setTimeImpl(
      dataset && !this.datasetUnroll.unrollT
        ? clampLocationIndex(value, dataset.time.length)
        : value,
    );
    this.updateLastLocationInDatasetView();
  }

  @Action
  async setCameraInfo(value: ICameraInfo) {
    this.setCameraInfoImpl(value);
  }

  @Action
  async setUnrollT(value: boolean) {
    this.setUnrollTImpl(value);
  }

  @Mutation
  private pushLayer(layer: IDisplayLayer) {
    if (this.configuration) {
      const layers = this.configuration.layers;
      layers.push(Object.assign({}, layer));
    }
  }

  @Mutation
  private toggleLayer(layerId: string) {
    if (!this.configuration) {
      return;
    }
    const layers = this.configuration.layers;
    switch (this.layerMode) {
      case "single":
        layers.forEach((l) => (l.visible = l.id === layerId));
        break;
      case "multiple":
      case "unroll":
        const index = layers.findIndex((l) => l.id === layerId);
        if (index === null) {
          break;
        }
        layers[index].visible = !layers[index].visible;
        layers.splice(index, 1, layers[index]);
        break;
    }
  }

  // rawError: true because this rolls back and rethrows so the caller can
  // report the real reason (see syncConfiguration). Third link in the
  // create_property chain the AI panel reports on (#1239).
  @Action({ rawError: true })
  async updateConfigurationProperties(propertyIds: string[]) {
    const configuration = this.configuration;
    if (!configuration) {
      throw new Error("Cannot update properties without a configuration");
    }
    await writeConfigurationKey(
      configuration,
      "propertyIds",
      propertyIds,
      () => this.syncConfiguration({ key: "propertyIds", throwOnError: true }),
      () => this.configuration,
    );
  }

  // rawError: true because this rolls back and rethrows so the caller can
  // report the real reason. The pipeline UI shows generic text but logs the
  // error, so without this the log holds the ERR_ACTION_ACCESS_UNDEFINED blob
  // instead of the failure. Mirrors updateConfigurationProperties.
  @Action({ rawError: true })
  async updateConfigurationPipelines(pipelines: IPipeline[]) {
    const configuration = this.configuration;
    if (!configuration) {
      throw new Error("Cannot update pipelines without a configuration");
    }
    await writeConfigurationKey(
      configuration,
      "pipelines",
      pipelines,
      () => this.syncConfiguration({ key: "pipelines", throwOnError: true }),
      () => this.configuration,
    );
  }

  // rawError: true is required because the throwOnError path rethrows the
  // backend error and callers (the AI panel) read the original message.
  // Without it, vuex-module-decorators replaces the error with a generic
  // "ERR_ACTION_ACCESS_UNDEFINED" message. Same rationale as
  // addMultiSourceMetadata. It is a no-op for the default swallow path,
  // which never throws.
  @Action({ rawError: true })
  async syncConfiguration(
    payload:
      | keyof IDatasetConfigurationBase
      | {
          // Several keys are written in one request.
          key:
            | keyof IDatasetConfigurationBase
            | (keyof IDatasetConfigurationBase)[];
          throwOnError?: boolean;
        },
  ) {
    const key = typeof payload === "string" ? payload : payload.key;
    const throwOnError =
      typeof payload === "string" ? false : payload.throwOnError ?? false;
    if (!this.isLoggedIn) {
      if (throwOnError) {
        createNotLoggedInNotification();
        throw new Error("Authentication is required to save configuration");
      }
      // Every caller of this has already applied its change to the local
      // configuration. A guest keeps that change for the session and it is
      // not saved, so there is nothing to warn about: "you must be logged in
      // to perform this action" would be false for an action that worked.
      // Actions that need the server refuse before changing anything and
      // warn themselves (addLayer, deleteDataset).
      return;
    }
    if (!this.configuration) {
      if (throwOnError) {
        throw new Error("Cannot save without a configuration");
      }
      return;
    }
    sync.setSaving(true);
    // Capture before the await: a configuration switch during the PUT must
    // invalidate the configuration that was WRITTEN in girderResources —
    // reading this.configuration.id afterwards invalidates the newly opened
    // one instead, leaving the written one's cached copy stale (switching
    // back in-session would restore an obsolete legend or any other stale
    // key). Also keeps a mid-PUT dataset close from dereferencing null.
    const configurationId = this.configuration.id;
    try {
      await (Array.isArray(key)
        ? this.api.updateConfigurationKeys(this.configuration, key)
        : this.api.updateConfigurationKey(this.configuration, key));
      this.context.dispatch("ressourceChanged", configurationId);
      sync.setSaving(false);
    } catch (error) {
      sync.setSaving(error as Error);
      if (throwOnError) {
        throw error;
      }
    }
  }

  @Action
  async saveVisibilityConfig(config: IVisibilityConfig) {
    if (!this.configuration) {
      return;
    }
    this.setConfigurationVisibilityConfig(config);
    await this.syncConfiguration("visibilityConfig");
  }

  @Action
  async saveOverviewConfig(config: IAnnotationOverviewConfig) {
    if (!this.configuration) {
      return;
    }
    this.setConfigurationOverviewConfig(config);
    await this.syncConfiguration("overviewConfig");
  }

  // The layout a collection opens with for someone who has none of their own
  // for it. One write per explicit request; null clears it (the server drops
  // a metadata key set to null).
  //
  // A refused write (a read-only or share-link user) puts the previous value
  // back: otherwise the app would offer, describe and reset to a default the
  // collection does not have. The failure itself is reported by
  // syncConfiguration, through the sync indicator.
  @Action
  async saveDefaultPanelLayout(layout: IPanelLayout | null) {
    if (!this.configuration) {
      return;
    }
    const configurationId = this.configuration.id;
    const previous = this.configuration.defaultPanelLayout ?? null;
    this.setConfigurationDefaultPanelLayout(layout);
    try {
      await this.syncConfiguration({
        key: "defaultPanelLayout",
        throwOnError: true,
      });
    } catch {
      // Only if the collection that was written to is still the open one.
      if (this.configuration?.id === configurationId) {
        this.setConfigurationDefaultPanelLayout(previous);
      }
    }
  }

  // Debounced entry point called by the properties/filters stores whenever
  // the user changes displayed columns or property filters. Debounced because
  // dragging a filter histogram slider emits a continuous stream of updates.
  @Action
  scheduleAnnotationBrowserSave() {
    // Anonymous viewers can filter and gate; their state just stays
    // session-only, so there is no save to schedule (syncConfiguration would
    // skip it anyway).
    if (!this.isLoggedIn) {
      return;
    }
    if (annotationBrowserSaveTimer !== null) {
      clearTimeout(annotationBrowserSaveTimer);
    }
    annotationBrowserSaveTimer = setTimeout(() => {
      annotationBrowserSaveTimer = null;
      this.saveAnnotationBrowserConfig();
    }, 500);
  }

  // Run any pending debounced save immediately. Called before dataset-switch
  // resets wipe the state the save would capture.
  @Action
  async flushAnnotationBrowserSave() {
    if (annotationBrowserSaveTimer === null) {
      return;
    }
    clearTimeout(annotationBrowserSaveTimer);
    annotationBrowserSaveTimer = null;
    await this.saveAnnotationBrowserConfig();
  }

  @Action
  private async saveAnnotationBrowserConfig() {
    const configuration = this.configuration;
    if (!configuration) {
      return;
    }
    // index.ts cannot statically import the properties/filters/connectionList
    // modules (they import this one), so pull their typed instances lazily.
    // buildAnnotationBrowserConfig keeps only the filters backing a visible
    // row.
    const properties = (await import("./properties")).default;
    const filters = (await import("./filters")).default;
    const connectionList = (await import("./connectionList")).default;
    this.setConfigurationAnnotationBrowserConfig(
      buildAnnotationBrowserConfig(
        properties.displayedPropertyPaths,
        filters.filterPaths,
        filters.propertyFilters,
        filters.analysisPlots,
        connectionList.trackLabelPath,
      ),
    );
    await this.syncConfiguration("annotationBrowserConfig");
  }

  @Mutation
  private setConfigurationAnnotationBrowserConfig(
    config: IAnnotationBrowserConfig,
  ) {
    if (this.configuration) {
      this.configuration.annotationBrowserConfig = config;
    }
  }

  // The color-by-property record for the dataset currently open, or null when
  // its colors don't come from a property mapping. Keyed by dataset because a
  // configuration is reusable across datasets while this state describes one
  // dataset's values (see TColorByPropertyByDataset).
  get colorByPropertyForCurrentDataset(): IColorByPropertyState | null {
    const datasetId = this.dataset?.id;
    if (!datasetId) {
      return null;
    }
    return this.configuration?.colorByProperty?.[datasetId] ?? null;
  }

  @Mutation
  private setConfigurationColorByProperty(payload: {
    datasetId: string;
    state: IColorByPropertyState | null;
  }) {
    if (!this.configuration) {
      return;
    }
    // Replace the map rather than mutate it so dependents recompute, and drop
    // the key when clearing so "absent" and "cleared" are one state.
    const next = { ...(this.configuration.colorByProperty ?? {}) };
    if (payload.state === null) {
      delete next[payload.datasetId];
    } else {
      next[payload.datasetId] = payload.state;
    }
    this.configuration.colorByProperty = next;
  }

  // Persist (or clear, with null) the record of the last color-by-property
  // apply for the dataset currently open. Non-null means that dataset's
  // annotation colors reflect the property mapping; the annotation store
  // clears it whenever colors are assigned by any other means, which is what
  // keeps the viewer legend honest.
  //
  // Best-effort by design: the colors are already written on the backend, so a
  // failed metadata write must not fail the operation that wrote them. The
  // global sync indicator surfaces it; the worst case is a legend missing
  // after a reload, never a wrong legend.
  @Action
  async saveColorByProperty(state: IColorByPropertyState | null) {
    const datasetId = this.dataset?.id;
    const configurationId = this.configuration?.id;
    if (!configurationId || !datasetId) {
      return;
    }
    // Delegates so that EVERY legend write joins the per-configuration
    // chain: an unchained current-path write (e.g. the legend collapse
    // toggle) could otherwise land inside a direct write's read window and
    // be erased by its older full-key PUT.
    await this.saveColorByPropertyFor({ datasetId, configurationId, state });
  }

  // Persist (state) or retire (null) the legend for a specific
  // dataset+configuration pair, which may no longer be the pair on screen: a
  // recolor takes seconds and can outlive a dataset or configuration switch,
  // and the colors it wrote belong to the captured pair regardless of what
  // is open when it completes. Skipping the write then leaves the captured
  // dataset's configuration WRONG in both directions — a manual recolor
  // leaves a legend claiming property colors that were just overwritten, and
  // a property apply leaves an older legend describing colors the dataset no
  // longer has. Same best-effort contract as saveColorByProperty: the
  // recolor already happened, a failed metadata write must not fail it.
  @Action
  async saveColorByPropertyFor({
    datasetId,
    configurationId,
    state,
  }: {
    datasetId: string;
    configurationId: string;
    state: IColorByPropertyState | null;
  }) {
    // EVERY write for a configuration — current-path and direct alike —
    // joins one per-configuration chain, and the current-vs-direct decision
    // happens INSIDE the chained task, at execution time. Serializing only
    // the direct writes was the classic one-of-two-symmetric-paths miss:
    // a current-path write completed during a direct write's awaited read
    // still lost to the direct task's older full-key PUT landing last.
    // Chained, the newer write runs after the older one and reads its
    // result; and a task that finds its configuration reopened simply takes
    // the live path. Two overlapping direct writes are covered for the same
    // reason (each re-reads girderResources inside the chain — every write
    // path evicts it).
    const previousWrite =
      directColorByPropertyWrites.get(configurationId) ?? Promise.resolve();
    const write = previousWrite.then(async () => {
      if (this.configuration?.id === configurationId) {
        if (
          state === null &&
          !this.configuration.colorByProperty?.[datasetId]
        ) {
          // Nothing to retire; writing would only churn the configuration.
          return;
        }
        // The mutation takes the CAPTURED dataset id: a configuration is
        // reusable across datasets, so "same configuration" does not imply
        // the captured dataset is still the one open.
        this.setConfigurationColorByProperty({ datasetId, state });
        await this.syncConfiguration("colorByProperty");
        return;
      }
      // The recolor outlived a configuration switch, so there is no live
      // store copy to mutate: write to the captured configuration directly.
      const configuration =
        await girderResources.getConfiguration(configurationId);
      if (!configuration) {
        return;
      }
      const basedOn = configuration.colorByProperty?.[datasetId];
      const colorByProperty = { ...(configuration.colorByProperty ?? {}) };
      if (state === null) {
        if (!(datasetId in colorByProperty)) {
          return;
        }
        delete colorByProperty[datasetId];
      } else {
        colorByProperty[datasetId] = state;
      }
      await this.api.updateConfigurationKey(
        { ...configuration, colorByProperty },
        "colorByProperty",
      );
      // The user can REOPEN the captured configuration while the PUT is in
      // flight; the copy they reopened predates the write, and the cache
      // eviction below only helps the NEXT load. Patch the live slot so the
      // session doesn't keep showing the stale legend the backend no longer
      // has. The basedOn equality check is defense-in-depth, not a live
      // race guard: every legend write joins this chain, so a newer write
      // cannot touch the slot mid-flight, and any reachable slot value
      // equals basedOn. It only matters if a future writer bypasses the
      // chain — then it keeps this older patch from clobbering that value.
      if (
        this.configuration?.id === configurationId &&
        JSON.stringify(
          this.configuration.colorByProperty?.[datasetId] ?? null,
        ) === JSON.stringify(basedOn ?? null)
      ) {
        this.setConfigurationColorByProperty({ datasetId, state });
      }
      this.context.dispatch("ressourceChanged", configurationId);
    });
    // Store settled so one failed write can't wedge the chain.
    const chained = write.then(
      () => undefined,
      () => undefined,
    );
    directColorByPropertyWrites.set(configurationId, chained);
    // Paired with the catch below: the indicator counts saves in flight.
    sync.setSaving(true);
    try {
      await write;
      sync.setSaving(false);
    } catch (error) {
      sync.setSaving(error as Error);
    } finally {
      if (directColorByPropertyWrites.get(configurationId) === chained) {
        directColorByPropertyWrites.delete(configurationId);
      }
    }
  }

  // Push the configuration's persisted annotation-browser state into the
  // properties and filters stores. Idempotent; called both when a
  // configuration loads and at the end of
  // setSelectedDataset, which covers the paths where setConfiguration never
  // re-fires (same-dataset refresh, or a dataset switch that keeps the same
  // configuration).
  @Action
  hydrateAnnotationBrowserState() {
    const configuration = this.configuration;
    if (!configuration) {
      return;
    }
    const config = resolveAnnotationBrowserConfig(
      configuration.annotationBrowserConfig,
      configuration.propertyIds,
    );
    this.context.dispatch(
      "hydrateDisplayedPropertyPaths",
      config.displayedPropertyPaths,
    );
    this.context.dispatch("hydrateAnnotationBrowserFilters", {
      filterPaths: config.filterPaths,
      propertyFilters: config.propertyFilters,
    });
    // Dispatched by name (actions register unnamespaced) to avoid an import
    // cycle with the connectionList module, which imports main.
    this.context.dispatch("hydrateTrackLabelPath", config.trackLabelPath ?? []);
    // Restored gates hold polygons, not ids. Hydration only seeds the plots;
    // Viewer owns resolution through its analysisInputSignature watcher, which
    // reacts to this state change in both 2D and 3D. Dispatching here as well
    // issued the same property-values request twice on dataset open.
    this.context.dispatch("hydrateAnalysisPlots", config.analysisPlots ?? []);
  }

  @Action
  async renameConfiguration(newName: string) {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return;
    }
    if (!this.configuration) {
      return;
    }
    sync.setSaving(true);
    try {
      await this.api.renameConfiguration(this.configuration, newName);
      this.context.dispatch("ressourceChanged", this.configuration.id);
      sync.setSaving(false);
    } catch (error) {
      sync.setSaving(error as Error);
    }
  }

  @Action
  async addLayer() {
    if (!this.isLoggedIn) {
      createNotLoggedInNotification();
      return;
    }
    if (!this.configuration || !this.dataset) {
      return;
    }
    this.pushLayer(newLayer(this.dataset, this.layers, this.userChannelColors));
    await this.syncConfiguration("layers");
  }

  @Mutation
  private setLayerModeImpl(mode: TLayerMode) {
    this.layerMode = mode;
  }

  @Mutation
  private storeLayerVisibility(mode: TLayerMode) {
    if (!this.configuration) {
      return;
    }

    // Store current layer visibility before switching mode
    if (
      mode === "single" &&
      (this.layerMode === "multiple" || this.layerMode === "unroll")
    ) {
      // Going from multiple/unroll to single, store visible layers
      this.previousMultipleLayerVisibility = this.configuration.layers
        .filter((layer) => layer.visible)
        .map((layer) => layer.id);
    } else if (
      (mode === "multiple" || mode === "unroll") &&
      this.layerMode === "single"
    ) {
      // Going from single to multiple/unroll, store the visible layer
      const visibleLayer = this.configuration.layers.find(
        (layer) => layer.visible,
      );
      this.previousSingleLayerVisibility = visibleLayer
        ? visibleLayer.id
        : null;
    }
  }

  @Mutation
  private verifySingleLayerMode() {
    if (!this.configuration) {
      return;
    }
    let first = true;
    this.configuration.layers.forEach((l) => {
      if (l.visible) {
        if (!first) {
          l.visible = false;
        }
        first = false;
      }
    });
    if (first && this.configuration.layers.length) {
      this.configuration.layers[0].visible = true;
    }
  }

  @Mutation
  private restoreLayerVisibility(mode: TLayerMode) {
    if (!this.configuration) {
      return;
    }

    // Restore previous layer visibility when switching mode
    if (mode === "multiple" || mode === "unroll") {
      // Coming from single mode, restore multiple mode visibility
      if (this.previousMultipleLayerVisibility.length > 0) {
        // First, set all layers to invisible
        this.configuration.layers.forEach((layer) => {
          layer.visible = false;
        });

        // Then restore visibility for layers that existed in the previous state
        this.configuration.layers.forEach((layer) => {
          if (this.previousMultipleLayerVisibility.includes(layer.id)) {
            layer.visible = true;
          }
        });
      }
    } else if (mode === "single") {
      // First, set all layers to invisible
      this.configuration.layers.forEach((l) => {
        l.visible = false;
      });

      // Coming from multiple mode, try to restore single mode visibility
      if (this.previousSingleLayerVisibility) {
        const layer = this.configuration.layers.find(
          (l) => l.id === this.previousSingleLayerVisibility,
        );
        if (layer) {
          // Make the previously visible single layer visible again
          layer.visible = true;
          return; // Don't need verifySingleLayerMode since we've set a layer visible
        }
      }

      // If we reach here, we need to select a layer to make visible
      // For the first switch to single mode, try to use a currently visible layer
      const visibleLayer = this.configuration.layers.find((l) => l.visible);
      if (visibleLayer) {
        // Keep only this one visible, set others to invisible
        this.configuration.layers.forEach((l) => {
          l.visible = l.id === visibleLayer.id;
        });
      } else if (this.configuration.layers.length > 0) {
        // If no layer is visible, make the first layer visible
        this.configuration.layers[0].visible = true;
      }
    }
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async setLayerMode(
    // Accept either a bare mode or {mode, throwOnError}, mirroring
    // syncConfiguration's payload shape. throwOnError lets the AI panel
    // surface a failed persist instead of reporting success (issue #1239);
    // existing callers pass the bare mode and keep the swallow behavior.
    payload: TLayerMode | { mode: TLayerMode; throwOnError?: boolean },
  ) {
    const mode = typeof payload === "string" ? payload : payload.mode;
    const throwOnError =
      typeof payload === "string" ? false : payload.throwOnError ?? false;

    // Store current visibility state before changing mode
    this.storeLayerVisibility(mode);

    // Update the layer mode
    this.setLayerModeImpl(mode);

    // Restore previous visibility or enforce single layer constraint
    this.restoreLayerVisibility(mode);

    // For safety, ensure single mode constraints are enforced
    if (mode === "single") {
      this.verifySingleLayerMode();
    }

    // Sync the configuration with the backend
    if (this.isLoggedIn) {
      await this.syncConfiguration({ key: "layers", throwOnError });
    }
  }

  @Action
  async toggleLayerVisibility(layerId: string) {
    if (!this.dataset || !this.configuration) {
      return;
    }
    this.toggleLayer(layerId);
    if (this.isLoggedIn) {
      await this.syncConfiguration("layers");
    }
  }

  @Action
  async toggleGlobalZMaxMerge() {
    const layers = this.layers;
    if (!layers || !this.dataset) {
      return;
    }
    const currentZMaxMerge = layers.every(
      (layer) => layer.z.type === "max-merge",
    );
    const newLayerZ: IDisplaySlice = currentZMaxMerge
      ? { type: "current", value: null }
      : { type: "max-merge", value: null };
    layers.forEach((layer) =>
      this.changeLayer({
        layerId: layer.id,
        delta: {
          z: { ...newLayerZ },
        },
      }),
    );
  }

  @Action
  async toggleGlobalLayerVisibility() {
    const layers = this.layers;
    const currentVisibility = layers.every((layer) => layer.visible);
    layers.forEach((layer) => {
      if (layer.visible === currentVisibility) {
        this.toggleLayerVisibility(layer.id);
      }
    });
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async saveContrastInConfiguration({
    layerId,
    contrast,
    delta,
    throwOnError,
  }: {
    layerId: string;
    contrast: IContrast;
    // Extra layer fields to write in the SAME configuration sync as the
    // contrast. The AI panel's update_layer can change color/name/visibility
    // and a collection-scoped contrast in one call; sending them as two
    // changeLayer calls wrote the "layers" key twice and could leave the
    // collection partially updated when the second failed (Codex P2 on
    // PR #1262).
    delta?: Partial<IDisplayLayer>;
    // See changeLayer: opt-in error propagation for the AI panel (#1239).
    throwOnError?: boolean;
  }) {
    await this.changeLayer({
      layerId,
      delta: { ...delta, contrast },
      sync: true,
      throwOnError,
    });
    if (this.datasetView) {
      delete this.datasetView.layerContrasts[layerId];
      if (this.canEditDatasetView) {
        const update = this.api.updateDatasetView(this.datasetView);
        if (throwOnError) {
          await update;
        }
      }
    }
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async saveContrastInView({
    layerId,
    contrast,
    throwOnError,
  }: {
    layerId: string;
    contrast: IContrast;
    // See changeLayer: opt-in error propagation for the AI panel (#1239).
    throwOnError?: boolean;
  }) {
    if (this.datasetView) {
      this.datasetView.layerContrasts[layerId] = contrast;
      if (this.canEditDatasetView) {
        const update = this.api.updateDatasetView(this.datasetView);
        if (throwOnError) {
          await update;
        }
      } else if (throwOnError) {
        // The local override was applied, but it can't be persisted (a
        // read-only / public dataset view). Callers opting into throwOnError
        // (the AI panel) must not report success for a change that won't
        // survive a reload -- see issue #1239.
        throw new Error(
          "Cannot save the contrast: you do not have permission to edit " +
            "this dataset view",
        );
      }
    } else if (throwOnError) {
      throw new Error("Cannot save the contrast: no dataset view is open");
    }
  }

  @Action
  async resetContrastInView(layerId: string) {
    if (this.datasetView) {
      delete this.datasetView.layerContrasts[layerId];
      if (this.canEditDatasetView) {
        this.api.updateDatasetView(this.datasetView);
      }
    }
  }

  // Replace the whole per-view contrast override map in one backend sync,
  // instead of one saveContrastInView call (and dataset-view update) per
  // layer. Used by the AI panel's revert-view-changes.
  // rawError: true because this action propagates a failed persist to its only
  // caller (the AI panel's revert) rather than swallowing it, and that caller
  // logs the reason (see syncConfiguration).
  @Action({ rawError: true })
  async setViewContrastOverrides(layerContrasts: {
    [layerId: string]: IContrast;
  }) {
    if (!this.datasetView) {
      return;
    }
    this.datasetView.layerContrasts = { ...layerContrasts };
    if (this.canEditDatasetView) {
      await this.api.updateDatasetView(this.datasetView);
    }
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async saveScaleInConfiguration({
    itemId,
    scale,
    throwOnError,
  }: {
    itemId: keyof IScales;
    scale: IScaleInformation<TUnitLength | TUnitTime>;
    // Opt-in error propagation for the AI panel (issue #1239); existing
    // callers omit it and keep the swallow behavior.
    throwOnError?: boolean;
  }) {
    if (this.configuration) {
      (this.configuration.scales as any)[itemId] = scale;
      await this.syncConfiguration({ key: "scales", throwOnError });
    }
  }

  // Batch sibling of saveScaleInConfiguration: assigns every provided scale
  // and syncs once. The AI panel's set_scale can set pixelSize, zStep and
  // tStep in a single call; saving them one at a time issued a backend write
  // per field and could leave the collection partially updated when a later
  // one failed (Codex P2 on PR #1262). The interactive UI edits one field at
  // a time and keeps using the singular action.
  @Action({ rawError: true })
  async saveScalesInConfiguration({
    scales,
    throwOnError,
  }: {
    scales: Partial<
      Record<keyof IScales, IScaleInformation<TUnitLength | TUnitTime>>
    >;
    throwOnError?: boolean;
  }) {
    if (!this.configuration) {
      return;
    }
    for (const [itemId, scale] of Object.entries(scales)) {
      (this.configuration.scales as any)[itemId] = scale;
    }
    await this.syncConfiguration({ key: "scales", throwOnError });
  }

  // On a failed save the policy goes back to what it was, so the viewer does
  // not draw with a choice the collection does not hold.
  @Action({ rawError: true })
  async savePixelSizePolicy(
    payload:
      | TPixelSizePolicy
      | { policy: TPixelSizePolicy; throwOnError?: boolean },
  ) {
    const { policy, throwOnError = false } =
      typeof payload === "string" ? { policy: payload } : payload;
    const configuration = this.configuration;
    if (!configuration) {
      return;
    }
    const previous = configuration.pixelSizePolicy;
    configuration.pixelSizePolicy = policy;
    try {
      await this.syncConfiguration({
        key: "pixelSizePolicy",
        throwOnError: true,
      });
    } catch (error) {
      if (configuration.pixelSizePolicy === policy) {
        configuration.pixelSizePolicy = previous;
      }
      if (throwOnError) {
        throw error;
      }
    }
  }

  /**
   * Save a pixel size in the collection so that it takes effect here. On a
   * calibrated file the collection value only applies when the collection
   * overrides calibration, so saving one that differs from the file's also
   * sets that policy (it then applies to every image of the collection).
   * Both are written in one request, so a failure or a collection switch
   * cannot leave the size saved without the policy that makes it apply. On
   * failure the policy goes back to what it was.
   */
  @Action({ rawError: true })
  async saveCollectionPixelSize({
    pixelSize,
    otherScales = {},
    throwOnError = false,
  }: {
    pixelSize: IScaleInformation<TUnitLength>;
    otherScales?: Partial<
      Record<keyof IScales, IScaleInformation<TUnitLength | TUnitTime>>
    >;
    throwOnError?: boolean;
  }) {
    const configuration = this.configuration;
    if (!configuration) {
      return;
    }
    const calibration = this.datasetCalibratedPixelSize;
    const known = knownPixelSize(pixelSize);
    const needsOverride =
      !!calibration &&
      !!known &&
      !isSamePixelSize(known, calibration) &&
      configuration.pixelSizePolicy !== "collection";
    const previousPolicy = configuration.pixelSizePolicy;
    for (const [itemId, scale] of Object.entries({
      ...otherScales,
      pixelSize,
    })) {
      (configuration.scales as any)[itemId] = scale;
    }
    if (needsOverride) {
      configuration.pixelSizePolicy = "collection";
    }
    try {
      await this.syncConfiguration({
        key: needsOverride ? ["scales", "pixelSizePolicy"] : "scales",
        throwOnError: true,
      });
    } catch (error) {
      if (needsOverride && configuration.pixelSizePolicy === "collection") {
        configuration.pixelSizePolicy = previousPolicy;
      }
      if (throwOnError) {
        throw error;
      }
    }
  }

  /**
   * The scales each dataset's jobs measure with, in the given configuration:
   * its own file calibration, its view's override and the
   * collection's (see resolveDatasetScales). One configuration holds
   * datasets of different pixel sizes, so the open dataset's scales are
   * right for it alone. The open dataset keeps the store's scales; the
   * others' calibrations come from one request. A dataset the server does
   * not report (one the user cannot read) gets no calibration: its job is
   * refused by the server anyway. Throws when a request fails, so no job
   * runs with a pixel size that was never checked.
   */
  @Action({ rawError: true })
  async resolveScalesForDatasets({
    configurationId,
    datasetIds,
    datasetViews,
  }: {
    configurationId: string;
    datasetIds: string[];
    // The configuration's views when the caller already has them.
    datasetViews?: IDatasetView[];
  }): Promise<Map<string, IScales>> {
    const result = new Map<string, IScales>();
    const openDatasetId = this.openScalesView(configurationId)?.datasetId;
    const others = datasetIds.filter((id) => id !== openDatasetId);
    if (openDatasetId && datasetIds.includes(openDatasetId)) {
      result.set(openDatasetId, this.scales);
    }
    if (others.length === 0) {
      return result;
    }
    const [configuration, calibrations, views] = await Promise.all([
      this.configurationForScales(configurationId),
      this.api.getPixelCalibrations(others),
      datasetViews ?? this.api.findDatasetViews({ configurationId }),
    ]);
    for (const datasetId of others) {
      // The dataset's view in this configuration, as the collection's
      // dataset list opens it. Views are shared: creating one reuses any
      // view of the pair the caller can write, so a pair normally has one.
      // With several, prefer one the user can write.
      const pairViews = views.filter(
        (candidate: IDatasetView) =>
          candidate.datasetId === datasetId &&
          candidate.configurationId === configurationId,
      );
      const scales = resolveCalibratedScales({
        configuration,
        calibration: calibrations[datasetId],
        view:
          pairViews.find(
            (candidate: IDatasetView) => (candidate._accessLevel ?? 0) >= 1,
          ) ?? pairViews[0],
      });
      if (scales) {
        result.set(datasetId, scales);
      }
    }
    return result;
  }

  /**
   * Each view's scales, keyed by view id, for a caller that knows the exact
   * views (a snapshot records the view it was taken in), so a dataset with
   * several views in the configuration is measured with the right one. A
   * view whose dataset's file could not be read is left out. Throws when a
   * request fails, like resolveScalesForDatasets.
   */
  @Action({ rawError: true })
  async resolveScalesForViews({
    configurationId,
    datasetViews,
  }: {
    configurationId: string;
    datasetViews: IDatasetView[];
  }): Promise<Map<string, IScales>> {
    const result = new Map<string, IScales>();
    const openViewId = this.openScalesView(configurationId)?.id;
    const others = datasetViews.filter((view) => view.id !== openViewId);
    if (openViewId && others.length < datasetViews.length) {
      result.set(openViewId, this.scales);
    }
    if (others.length === 0) {
      return result;
    }
    const [configuration, calibrations] = await Promise.all([
      this.configurationForScales(configurationId),
      this.api.getPixelCalibrations([
        ...new Set(others.map((view) => view.datasetId)),
      ]),
    ]);
    for (const view of others) {
      const scales = resolveCalibratedScales({
        configuration,
        calibration: calibrations[view.datasetId],
        view,
      });
      if (scales) {
        result.set(view.id, scales);
      }
    }
    return result;
  }

  // The configuration whose scales a batch resolves against.
  @Action({ rawError: true })
  async configurationForScales(configurationId: string) {
    const configuration =
      this.configuration?.id === configurationId
        ? this.configuration
        : await girderResources.getConfiguration(configurationId);
    if (!configuration) {
      throw new Error("The collection's pixel size could not be read.");
    }
    return configuration;
  }

  @Action
  saveScalesInView({
    itemId,
    scale,
  }: {
    itemId: keyof IScales;
    scale: IScaleInformation<TUnitLength | TUnitTime>;
  }) {
    if (this.datasetView) {
      (this.datasetView.scales as any)[itemId] = scale;
      if (this.canEditDatasetView) {
        this.api.updateDatasetView(this.datasetView);
      }
    }
  }

  @Action
  resetScalesInView(itemId: keyof IScales) {
    if (this.datasetView) {
      delete this.datasetView.scales[itemId];
      if (this.canEditDatasetView) {
        this.api.updateDatasetView(this.datasetView);
      }
    }
  }

  @Mutation
  private changeLayerImpl({
    layerId,
    delta,
  }: {
    layerId: string;
    delta: Partial<IDisplayLayer>;
  }) {
    if (!this.configuration) {
      return;
    }
    const confLayers = this.configuration.layers;
    const index = confLayers.findIndex((l) => l.id === layerId);
    if (index === null) {
      return;
    }
    const layer = confLayers[index];
    confLayers.splice(index, 1, Object.assign({}, layer, delta));
  }

  // rawError: true so a throwOnError rejection keeps its original message
  // (see syncConfiguration).
  @Action({ rawError: true })
  async changeLayer(args: {
    layerId: string;
    delta: Partial<IDisplayLayer>;
    sync?: boolean;
    // Opt-in: propagate a failed backend persist to the caller (default is
    // the app-wide swallow-and-surface-in-the-saving-indicator behavior).
    // Used by the AI panel so a rejected write isn't reported as success
    // (issue #1239).
    throwOnError?: boolean;
  }) {
    this.changeLayerImpl(args);
    if (args.sync !== false && this.isLoggedIn) {
      await this.syncConfiguration({
        key: "layers",
        throwOnError: args.throwOnError,
      });
    }
  }

  @Mutation
  private removeLayerImpl(layerId: string) {
    if (!this.configuration) {
      return;
    }
    const layers = this.configuration.layers;
    const index = layers.findIndex((l) => l.id === layerId);
    if (index === null) {
      return;
    }
    layers.splice(index, 1);
  }

  @Action
  async removeLayer(layerId: string) {
    this.removeLayerImpl(layerId);
    await this.syncConfiguration("layers");
  }

  // Put the given layers into a brand-new group (one backend sync, not one
  // per layer).
  @Action
  async groupLayers(layerIds: string[]) {
    if (layerIds.length === 0) {
      return;
    }
    const groupId = uuidv4();
    for (const layerId of layerIds) {
      this.changeLayerImpl({ layerId, delta: { layerGroup: groupId } });
    }
    if (this.isLoggedIn) {
      await this.syncConfiguration("layers");
    }
  }

  // Remove the given layers from whatever group they're in (used to dissolve
  // a group). One backend sync for all of them.
  @Action
  async ungroupLayers(layerIds: string[]) {
    if (layerIds.length === 0) {
      return;
    }
    for (const layerId of layerIds) {
      this.changeLayerImpl({ layerId, delta: { layerGroup: null } });
    }
    if (this.isLoggedIn) {
      await this.syncConfiguration("layers");
    }
  }

  get getImagesFromLayer() {
    return (layer: IDisplayLayer) => {
      if (!this.dataset) {
        return [];
      }
      const indexes = this.layerSliceIndexes(layer);
      if (!indexes) {
        return [];
      }
      return (
        this.dataset.images(
          indexes.zIndex,
          indexes.tIndex,
          indexes.xyIndex,
          layer.channel,
        ) || []
      );
    };
  }

  get getFullLayerImages() {
    return (time: number, xy: number, z: number) => {
      const results: {
        neededHistograms: IImage[][];
        urls: string[];
        fullUrls: string[];
      } = {
        neededHistograms: [],
        urls: [],
        fullUrls: [],
      };
      if (!this.dataset || !this.configuration || !this.api.histogramsLoaded) {
        return results;
      }
      this.layers.forEach((layer) => {
        const images = getLayerImages(layer, this.dataset!, time, xy, z);
        const hist = this.api.getResolvedLayerHistogram(images);
        if (!hist) {
          results.neededHistograms.push(images);
        } else {
          images.forEach((image) => {
            results.urls.push(
              this.api.tileTemplateUrl(
                image,
                layer.color,
                layer.contrast,
                hist,
                layer,
                this.dataset,
                this.shareLinkTileToken,
              )!,
            );
            results.fullUrls.push(
              this.api.tileTemplateUrl(
                image,
                "#ffffff",
                {
                  mode: "percentile",
                  blackPoint: 0,
                  whitePoint: 100,
                },
                hist,
                layer,
                this.dataset,
                this.shareLinkTileToken,
              )!,
            );
          });
        }
      });
      return results;
    };
  }

  get layerStackImages() {
    if (!this.dataset || !this.configuration || !this.api.histogramsLoaded) {
      return [];
    }

    return this.layers.map((layer) => {
      const images = getLayerImages(
        layer,
        this.dataset!,
        this.time,
        this.xy,
        this.z,
      );
      const hist = this.api.getResolvedLayerHistogram(images);
      const singleFrame =
        layer.xy.type !== "max-merge" &&
        layer.time.type !== "max-merge" &&
        layer.z.type !== "max-merge" &&
        images.length === 1;
      const results: ILayerStackImage = {
        layer,
        images,
        urls: images.map((image) =>
          this.api.tileTemplateUrl(
            image,
            layer.color,
            layer.contrast,
            hist,
            layer,
            this.dataset,
            this.shareLinkTileToken,
          ),
        ),
        fullUrls: images.map((image) =>
          this.api.tileTemplateUrl(
            image,
            "#ffffff",
            {
              mode: "percentile",
              blackPoint: 0,
              whitePoint: 100,
            },
            hist,
            layer,
            this.dataset,
            this.shareLinkTileToken,
          ),
        ),
        hist,
        singleFrame: singleFrame ? images[0].frameIndex : null,
      };
      if (results.fullUrls && results.fullUrls.length && results.fullUrls[0]) {
        results.baseQuadOptions = {
          baseUrl: results.fullUrls[0].split("/tiles")[0] + "/tiles",
          restRequest: (params: any) =>
            this.girderRest
              .get(params.url, { params: params.data })
              .then((data) => data.data),
          restUrl:
            "item/" +
            results.fullUrls[0].split("/tiles")[0].split("item/")[1] +
            "/tiles",
          queryParameters: {
            maxTextures: 32,
            maxTextureSize: 4096,
            query:
              "style=" +
              encodeURIComponent(
                JSON.stringify({
                  min: "min",
                  max: "max",
                  palette: ["#000000", "#ffffff"],
                }),
              ) +
              "&cache=true",
          },
        };
        const anyImage = this.dataset!.anyImage();
        if (
          anyImage &&
          anyImage.tileinfo &&
          anyImage.tileinfo.IndexStride &&
          anyImage.tileinfo.IndexStride.IndexC === 1 &&
          anyImage.tileinfo.IndexRange &&
          anyImage.tileinfo.IndexRange.IndexC > 1
        ) {
          const query = results.baseQuadOptions.queryParameters;
          query.frameBase = layer.channel;
          query.frameStride = anyImage.tileinfo.IndexRange.IndexC;
          query.frameGroup = anyImage.tileinfo.IndexRange.IndexZ || 1;
          if (
            (anyImage.tileinfo.IndexStride || {}).IndexZ &&
            (anyImage.tileinfo.IndexStride || {}).IndexC &&
            anyImage.tileinfo.IndexStride.IndexZ >
              anyImage.tileinfo.IndexRange.IndexC
          ) {
            query.frameGroupStride =
              anyImage.tileinfo.IndexStride.IndexZ /
              anyImage.tileinfo.IndexRange.IndexC;
          }
        }
      }
      return results;
    });
  }

  get getLayerHistogram() {
    // need to be like that to be detected as a getter
    return (layer: IDisplayLayer) => {
      if (!this.dataset || !this.configuration) {
        return Promise.resolve(null);
      }

      if (!layer._histogram) {
        layer._histogram = {
          promise: Promise.resolve(null),
          lastHistogram: null,
          lastImages: null,
          nextImages: null,
          lock: false,
          cacheRevision: this.api.histogramCacheRevision,
        };
      }

      // debounce histogram calls
      const nextHistogram = () => {
        if (
          layer._histogram &&
          !layer._histogram.lock &&
          layer._histogram.nextImages !== null
        ) {
          const histogramObj = layer._histogram;
          const images = layer._histogram.nextImages;
          const cacheRevision = this.api.histogramCacheRevision;
          histogramObj.nextImages = null;
          histogramObj.lock = true;
          histogramObj.promise = this.api.getLayerHistogram(images);
          histogramObj.promise.then((value) => {
            histogramObj.lastHistogram = value;
          });
          histogramObj.promise.catch(() => {
            histogramObj.lastHistogram = null;
          });
          histogramObj.promise.finally(() => {
            histogramObj.lastImages = images;
            histogramObj.cacheRevision = cacheRevision;
            histogramObj.lock = false;
            nextHistogram();
          });
        }
        return null;
      };

      const lastImages = layer._histogram.lastImages;
      const nextImages = getLayerImages(
        layer,
        this.dataset,
        this.time,
        this.xy,
        this.z,
      );

      if (
        lastImages === null ||
        layer._histogram.cacheRevision !== this.api.histogramCacheRevision ||
        nextImages.length !== lastImages.length ||
        nextImages.some((image, idx) => image !== lastImages[idx])
      ) {
        layer._histogram.nextImages = nextImages;
        nextHistogram();
      }
      return layer._histogram.promise;
    };
  }

  get getLayerFromId() {
    return (layerId: string | undefined) =>
      layerId === undefined
        ? undefined
        : this.layers.find((layer) => layer.id === layerId);
  }

  get getConfigurationLayerFromId() {
    return (layerId: string) =>
      this.configuration?.layers.find((layer) => layer.id === layerId);
  }

  get getLayerIndexFromId() {
    return (layerId: string) => {
      const index = this.configuration?.layers.findIndex(
        (layer) => layer.id === layerId,
      );
      if (index === undefined || index < 0) {
        return null;
      }
      return index;
    };
  }

  @Action
  async syncSnapshots() {
    if (!this.configuration) {
      return;
    }
    await this.syncConfiguration("snapshots");
  }

  @Action
  async addSnapshot(snapshot: ISnapshot) {
    if (!this.configuration) {
      return;
    }
    const snapshots = (this.configuration.snapshots || []).filter(
      (d) => d.name !== snapshot.name,
    );
    snapshots.push(snapshot);
    this.configuration.snapshots = snapshots;
    await this.syncSnapshots();
  }

  @Action
  async removeSnapshot(name: string) {
    if (!this.configuration) {
      return;
    }
    const snapshots = (this.configuration.snapshots || []).filter(
      (d) => d.name !== name,
    );
    this.configuration.snapshots = snapshots;
    await this.syncSnapshots();
  }

  @Action
  async setConfigurationLayers(layers: IDisplayLayer[]) {
    if (!this.configuration) {
      return;
    }
    this.configuration.layers = [];
    layers.forEach(this.pushLayer);
    await this.syncConfiguration("layers");
  }

  @Mutation
  resetDatasetViewContrasts() {
    if (!this.datasetView) {
      return;
    }
    this.datasetView.layerContrasts = {};
    if (this.canEditDatasetView) {
      this.api.updateDatasetView(this.datasetView);
    }
  }

  @Mutation
  setDatasetViewContrasts(contrasts: IDatasetView["layerContrasts"]) {
    if (!this.datasetView) {
      return;
    }
    this.datasetView.layerContrasts = contrasts;
    if (this.canEditDatasetView) {
      this.api.updateDatasetView(this.datasetView);
    }
  }

  @Action
  async loadSnapshotLayers(snapshot: ISnapshot) {
    await this.setLayerMode(snapshot.layerMode);
    await this.loadLayersContrastsInDatasetView(snapshot.layers);
    await this.loadLayersVisibilityInConfiguration(snapshot.layers);
  }

  @Action
  async loadLayersVisibilityInConfiguration(layers: IDisplayLayer[]) {
    for (const layer of layers) {
      this.changeLayer({
        layerId: layer.id,
        delta: { visible: layer.visible },
        sync: false,
      });
    }
    await this.syncConfiguration("layers");
  }

  @Action
  async loadLayersContrastsInDatasetView(layers: IDisplayLayer[]) {
    const contrasts: IDatasetView["layerContrasts"] = {};
    for (const layer of layers) {
      contrasts[layer.id] = layer.contrast;
    }
    this.setDatasetViewContrasts(contrasts);
  }

  @Action
  async scheduleTileFramesComputation(datasetId: string) {
    return this.api.scheduleTileFramesComputation(datasetId);
  }

  @Action
  async scheduleMaxMergeCache(datasetId: string) {
    return this.api.scheduleMaxMergeCache(datasetId);
  }

  @Action
  async scheduleHistogramCache(datasetId: string) {
    return this.api.scheduleHistogramCache(datasetId);
  }

  @Action
  async loadUserColors(): Promise<{ [key: string]: string }> {
    try {
      const colors = await this.api.getUserColors();

      // Update the local store with the loaded colors
      if (colors && Object.keys(colors).length > 0) {
        this.updateUserChannelColors(colors);
      }

      return colors;
    } catch (error) {
      logError("Failed to load user colors:", error);
      return {};
    }
  }

  // rawError: true because this logs and rethrows so the caller sees the real
  // reason (UserColorSettings.vue logs it). See syncConfiguration.
  @Action({ rawError: true })
  async saveUserColors(channelColors: {
    [key: string]: string;
  }): Promise<void> {
    try {
      if (this.isLoggedIn) {
        await this.api.setUserColors(channelColors);
      }

      // Update the user metadata in the store using mutation
      this.updateUserChannelColors(channelColors);
    } catch (error) {
      logError("Failed to save user colors:", error);
      throw error;
    }
  }
}

const main = getModule(Main);

export default main;

// Self-accept HMR to prevent vuex-module-decorators from re-registering
// the dynamic module (which causes duplicate getters and state overwrites).
if (import.meta.hot) {
  import.meta.hot.accept();
}
