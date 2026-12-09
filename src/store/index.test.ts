import { toRaw } from "vue";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Regression tests for addMultiSourceMetadata's error propagation.
//
// This action deliberately throws on failure (e.g. a storage quota breach
// during transcoding) so MultiSourceConfiguration.vue can show the real
// reason instead of a frozen spinner. Unlike most store tests, this file
// does NOT mock "@/store"/"./index": vuex-module-decorators wraps any error
// thrown from an @Action in a generic "ERR_ACTION_ACCESS_UNDEFINED" message
// unless the action is declared with { rawError: true } - a library quirk
// that silently defeats this kind of error surfacing (see the fix that
// added rawError: true to this action). These tests dispatch the REAL Vuex
// action so a regression - e.g. someone removing rawError: true - fails
// here instead of only showing up against a live backend.
import main from "./index";
import jobs from "./jobs";
import progress from "./progress";
import { jobStates } from "./jobConstants";
import rootStore from "./root";
import sync from "./sync";
import girderResources from "./girderResources";
import "./filters";
import "./properties";
// Registers hydrateTrackLabelPath, which hydrateAnnotationBrowserState
// dispatches by name.
import "./connectionList";
import { RestClient } from "@/girder";
import ShareLinkAPI from "./ShareLinkAPI";
import batchRuns, { runBatch } from "./batchRuns";
import { logError } from "@/utils/log";

// logError is console.error captured at import, so a console spy can't see
// it. Wrap it so the loadLargeImages tests can assert on it; everywhere else
// in this file it still calls through.
vi.mock("@/utils/log", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/utils/log")>();
  return { ...original, logError: vi.fn(original.logError) };
});

describe("share-link bootstrap identity", () => {
  let originalClient: typeof main.girderRest;
  let originalToken: typeof main.girderRest.token;
  let originalUser: typeof main.girderRest.user;
  let originalIdentity: typeof main.girderUser;
  beforeEach(() => {
    originalClient = main.girderRest;
    originalToken = originalClient.token;
    originalUser = originalClient.user;
    originalIdentity = main.girderUser;
    vi.spyOn(main.api, "getUserPrivateFolder").mockResolvedValue(null);
    vi.spyOn(main.api, "getAssetstores").mockResolvedValue([]);
    vi.spyOn(main, "loadUserColors").mockResolvedValue({});
    vi.spyOn(main, "fetchUserStorageInfo").mockResolvedValue(undefined);
    vi.spyOn(main, "setSelectedConfiguration").mockResolvedValue(undefined);
    vi.spyOn(main, "setSelectedDataset").mockResolvedValue(undefined);
    vi.spyOn(main, "fetchRecentDatasetViews").mockResolvedValue(undefined);
    vi.spyOn(jobs, "initializeNotificationSubscription").mockResolvedValue(
      undefined,
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(originalClient, { token: originalToken, user: originalUser });
    Object.assign((rootStore.state as any).main, {
      girderRest: originalClient,
      girderUser: originalIdentity,
    });
  });

  it.each([null, { _id: "owner", login: "owner" }])(
    "does not commit an attempted identity when link validation fails (%j)",
    async (previousUser) => {
      const client = main.girderRest;
      const previousToken = previousUser ? "previous-token" : null;
      Object.assign(client, { user: previousUser, token: previousToken });
      (rootStore.state as any).main.girderUser = previousUser;
      const before = main.girderUser;
      const attempted = { _id: "attempted", login: "attempted" };
      vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
        async function (this: any) {
          this.user = attempted;
          return attempted as any;
        },
      );
      vi.spyOn(ShareLinkAPI.prototype, "me").mockRejectedValue(
        new Error("not a link"),
      );
      const actions: string[] = [];
      const unsubscribe = rootStore.subscribeAction(({ type }) =>
        actions.push(type),
      );
      try {
        expect(
          await messageOf(main.openShareLink({ token: "attempted-token" })),
        ).toBe("not a link");
        expect(main.girderRest).toBe(client);
        expect(main.girderRest.token).toBe(previousToken);
        expect(main.girderRest.user).toEqual(previousUser);
        expect(main.girderUser).toBe(before);
        expect(actions).not.toContain("loggedIn");
      } finally {
        unsubscribe();
      }
    },
  );

  it("commits only the latest validated link and does not persist its bearer", async () => {
    const storedLogin = localStorage.getItem("nimbus.girderToken");
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token, shareLink: { datasetId: "d" } };
        return this.user;
      },
    );
    let finishFirst!: (link: any) => void;
    vi.spyOn(ShareLinkAPI.prototype, "me")
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ datasetViewId: "new-view" } as any);
    const first = messageOf(main.openShareLink({ token: "old-link" }));
    // Let the first isolated user lookup reach link validation.
    await Promise.resolve();
    await Promise.resolve();
    const link = await main.openShareLink({ token: "new-link" });
    expect(link.datasetViewId).toBe("new-view");
    expect(main.girderUser?._id).toBe("new-link");
    expect(main.girderRest.token).toBe("new-link");
    finishFirst({ datasetViewId: "old-view" });
    expect(await first).toBe(
      "A newer session has replaced this share-link request.",
    );
    expect(main.girderUser?._id).toBe("new-link");
    expect(localStorage.getItem("nimbus.girderToken")).toBe(storedLogin);
    // The API classes reach Girder through girderRestProxy: they must send
    // the link's bearer too, not the client (and stored login) from boot.
    expect(main.api.client.token).toBe("new-link");
    expect((main.girderRestProxy as any).token).toBe("new-link");
  });

  it("restores the replaced session when the shared route is left", async () => {
    const client = main.girderRest;
    const owner = { _id: "owner", login: "owner" };
    Object.assign(client, { user: owner, token: "owner-token" });
    (rootStore.state as any).main.girderUser = owner;
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token, shareLink: { datasetId: "d" } };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockResolvedValue({
      datasetViewId: "v",
    } as any);
    await main.openShareLink({ token: "link-a" });
    // Straight to a second link: leaving restores the owner, not link A.
    await main.openShareLink({ token: "link-b" });
    expect(main.girderRest.token).toBe("link-b");
    await main.leaveShareLink();
    expect(main.girderRest).toBe(client);
    expect(main.girderRest.token).toBe("owner-token");
    expect(main.girderUser).toEqual(owner);
    expect((main.girderRestProxy as any).token).toBe("owner-token");
    // Nothing to restore a second time.
    await main.leaveShareLink();
    expect(main.girderRest).toBe(client);
  });

  it("fetches the saved login's user when the shared URL was opened directly", async () => {
    // Opening a shared URL skips initialize(): the saved client has its
    // token but has never fetched its user.
    const client = main.girderRest;
    Object.assign(client, { user: null, token: "owner-token" });
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockResolvedValue({
      datasetViewId: "v",
    } as any);
    (rootStore.state as any).main.authRestored = false;
    await main.openShareLink({ token: "link-a" });
    await main.leaveShareLink();
    expect(main.girderRest).toBe(client);
    expect(main.girderUser?._id).toBe("owner-token");
    // initialize() never ran in this tab; leaving settles the login.
    expect(main.authRestored).toBe(true);
  });

  it("settles the saved login when a shared URL opened directly fails", async () => {
    // initialize() never ran in this tab and no link session took over:
    // leaving must restore the owner and settle authRestored, or the
    // consent page waits forever.
    const client = main.girderRest;
    Object.assign(client, { user: null, token: "owner-token" });
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockRejectedValue(
      new Error("not a link"),
    );
    (rootStore.state as any).main.authRestored = false;
    await messageOf(main.openShareLink({ token: "bad-link" }));
    await main.leaveShareLink();
    expect(main.girderRest).toBe(client);
    expect(main.girderUser?._id).toBe("owner-token");
    expect(main.authRestored).toBe(true);
  });

  it("leaves a link that took over during the restore alone", async () => {
    const client = main.girderRest;
    Object.assign(client, { user: null, token: "owner-token" });
    let finishOwner!: () => void;
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        if (toRaw(this) === toRaw(client)) {
          await new Promise<void>((resolve) => {
            finishOwner = resolve;
          });
        }
        this.user = { _id: this.token };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockRejectedValueOnce(
      new Error("not a link"),
    );
    (rootStore.state as any).main.authRestored = false;
    await messageOf(main.openShareLink({ token: "bad-link" }));
    const leaving = main.leaveShareLink();
    await vi.waitFor(() => expect(finishOwner).toBeTypeOf("function"));
    // Another link takes over while the owner's user is being fetched.
    const linkClient = { token: "other" };
    (rootStore.state as any).main.girderRest = linkClient;
    const loggedIn = vi.spyOn(main as any, "loggedIn");
    finishOwner();
    await leaving;
    expect(loggedIn).not.toHaveBeenCalled();
    expect(toRaw(main.girderRest)).toBe(linkClient);
    expect(main.authRestored).toBe(true);
  });

  it("settles authRestored when a login replaced the link before leaving", async () => {
    // A tab started on a shared URL (no initialize()); the share user
    // logged out and in as themselves, then left the shared route. The
    // login is settled: a consent page waiting on authRestored must not
    // spin after a later logout.
    const client = main.girderRest;
    Object.assign(client, { user: null, token: "owner-token" });
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token, shareLink: { datasetId: "d" } };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockResolvedValue({
      datasetViewId: "v",
    } as any);
    (rootStore.state as any).main.authRestored = false;
    await main.openShareLink({ token: "link-a" });
    const login = { token: "new-login" };
    (rootStore.state as any).main.girderRest = login;
    const loggedIn = vi.spyOn(main as any, "loggedIn");
    await main.leaveShareLink();
    expect(loggedIn).not.toHaveBeenCalled();
    expect(toRaw(main.girderRest)).toBe(login);
    expect(main.authRestored).toBe(true);
  });

  it("settles authRestored even if restoring the login throws", async () => {
    const client = main.girderRest;
    Object.assign(client, { user: null, token: "owner-token" });
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: this.token };
        return this.user;
      },
    );
    vi.spyOn(ShareLinkAPI.prototype, "me").mockResolvedValue({
      datasetViewId: "v",
    } as any);
    (rootStore.state as any).main.authRestored = false;
    await main.openShareLink({ token: "link-a" });
    vi.spyOn(main as any, "loggedIn").mockRejectedValue(new Error("boom"));
    await main.leaveShareLink().catch(() => undefined);
    expect(main.authRestored).toBe(true);
  });

  it("does not commit a share bootstrap after its route is canceled", async () => {
    const client = main.girderRest;
    const identity = main.girderUser;
    const controller = new AbortController();
    vi.spyOn(RestClient.prototype, "fetchUser").mockImplementation(
      async function (this: any) {
        this.user = { _id: "link-user", shareLink: { datasetId: "d" } };
        return this.user;
      },
    );
    let finish!: (link: any) => void;
    vi.spyOn(ShareLinkAPI.prototype, "me").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = messageOf(
      main.openShareLink({
        token: "link",
        signal: controller.signal,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    finish({ datasetViewId: "shared-view" });
    expect(await pending).toBe("Share-link request was canceled.");
    expect(main.girderRest).toBe(client);
    expect(main.girderUser).toBe(identity);
  });
});

function mockSuccessfulUploadAndTiles() {
  // Unless a test says otherwise the stream has delivered the job's end,
  // so the job is not read and the outcome comes from addJob.
  jobs.clearStoredMessages("job1");
  jobs.storeMessage({
    jobId: "job1",
    event: { _id: "job1", status: jobStates.success },
  });
  vi.spyOn(main.api, "getJobInfo").mockResolvedValue(null);
  vi.spyOn(jobs, "initializeNotificationSubscription").mockResolvedValue();
  vi.spyOn(main.api, "uploadJSONFile").mockResolvedValue({
    data: { itemId: "item1" },
  } as any);
  vi.spyOn(main.api, "getItems").mockResolvedValue([]);
  vi.spyOn(main.api, "removeLargeImageForItem").mockResolvedValue({} as any);
  vi.spyOn(main.api, "generateTiles").mockResolvedValue({
    data: { _id: "job1" },
  } as any);
}

// `.rejects.toThrow(string)` only checks that the message CONTAINS the
// string. A vuex-module-decorators "ERR_ACTION_ACCESS_UNDEFINED" wrapper
// embeds the original error's message as part of its own `.stack` text, so a
// substring match would pass even when rawError is missing and the real
// message never reaches the caller as `error.message`. Assert the exact
// message instead so a regression is actually caught.
async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected the promise to reject, but it resolved");
}

describe("addMultiSourceMetadata error propagation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // The jobs store is real and shared: drop events these tests buffered.
    jobs.clearStoredMessages("job1");
  });

  it("surfaces the friendly storage-quota message when the transcode job fails due to quota", async () => {
    mockSuccessfulUploadAndTiles();
    vi.spyOn(jobs, "addJob").mockImplementation(async (job: any) => {
      job.eventCallback?.({
        _id: "job1",
        text:
          "Upload would exceed file storage quota (need 9.7 MB, only 1.9 " +
          "MB available - used 15.4 GB out of 15.4 GB)\n",
      });
      return false;
    });

    const message = await messageOf(
      main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      }),
    );

    expect(message).toBe(
      "This operation needs 9.7 MB of storage, but only 1.9 MB of your " +
        "15.4 GB quota remains (15.4 GB used). Free up space by deleting " +
        "datasets you no longer need, or upgrade your account for more " +
        "storage.",
    );
  });

  it("surfaces a plain transcode-failure message (not a mangled vuex-module-decorators error) when the job fails for an unrelated reason", async () => {
    mockSuccessfulUploadAndTiles();
    vi.spyOn(jobs, "addJob").mockResolvedValue(false);

    const message = await messageOf(
      main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      }),
    );

    expect(message).toBe(
      "Failed to transcode the large image: the transcoding job failed. " +
        "See the transcoding log for details.",
    );
  });

  describe("when the stream missed the end of the finished job", () => {
    // e.g. the notification stream dropped (a server restart) while the
    // in-process transcode ran. The real jobs store is used: the read job's
    // end is buffered and addJob replays it like a stream message.
    let toasts: any[];
    beforeEach(() => {
      vi.useFakeTimers();
      mockSuccessfulUploadAndTiles();
      jobs.clearStoredMessages("job1"); // the stream delivered nothing
      vi.spyOn(jobs, "initializeNotificationSubscription").mockResolvedValue();
      toasts = [];
      vi.spyOn(progress, "createNotification").mockImplementation(
        (toast: any) => {
          toasts.push(toast);
          return "toast-id";
        },
      );
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // Runs the action past the stream's grace period and any read retries.
    const configure = async (eventCallback?: (event: any) => void) => {
      const done = main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
        eventCallback,
      });
      done.catch(() => {});
      await vi.advanceTimersByTimeAsync(60000);
      return done;
    };

    const finishedJob = (status: number, log?: string[]) =>
      vi
        .spyOn(main.api, "getJobInfo")
        .mockResolvedValue({ status, log, title: "Conversion" } as any);

    it("finishes, replaying the log entry by entry, with the usual toast", async () => {
      finishedJob(jobStates.success, [
        "Started large image conversion\n",
        "Processing frame 2/2\n",
        "Created a file of size 10\n",
      ]);
      const shown: string[] = [];
      await expect(
        configure((event) => event.text && shown.push(event.text)),
      ).resolves.toBe("item1");
      expect(shown).toEqual([
        "Started large image conversion\n",
        "Processing frame 2/2\n",
        "Created a file of size 10\n",
      ]);
      expect(toasts.map((toast) => toast.title)).toEqual([
        "Job Completed Successfully",
      ]);
      expect(jobs.messageStore.job1).toBeUndefined();
    });

    it("surfaces the quota message from the finished job's log", async () => {
      finishedJob(jobStates.error, [
        "Upload would exceed file storage quota (need 9.7 MB, only 1.9 " +
          "MB available - used 15.4 GB out of 15.4 GB)\n",
      ]);
      expect(await messageOf(configure())).toBe(
        "This operation needs 9.7 MB of storage, but only 1.9 MB of your " +
          "15.4 GB quota remains (15.4 GB used). Free up space by deleting " +
          "datasets you no longer need, or upgrade your account for more " +
          "storage.",
      );
      expect(toasts.map((toast) => toast.title)).toEqual([
        "Storage Quota Exceeded",
      ]);
    });

    it("reports a canceled job as a failure", async () => {
      finishedJob(jobStates.canceled);
      expect(await messageOf(configure())).toBe(
        "Failed to transcode the large image: the transcoding job failed. " +
          "See the transcoding log for details.",
      );
    });

    it("uses a log given as a single string", async () => {
      vi.spyOn(main.api, "getJobInfo").mockResolvedValue({
        status: jobStates.error,
        log:
          "Upload would exceed file storage quota (need 9.7 MB, only 1.9 " +
          "MB available - used 15.4 GB out of 15.4 GB)\n",
        title: "Conversion",
      } as any);
      expect(await messageOf(configure())).toContain(
        "only 1.9 MB of your 15.4 GB quota remains",
      );
    });

    it("finishes a job that has no log", async () => {
      finishedJob(jobStates.success);
      const shown: string[] = [];
      await expect(
        configure((event) => event.text && shown.push(event.text)),
      ).resolves.toBe("item1");
      expect(shown).toEqual([]);
    });

    it("supplies only what the stream had not delivered", async () => {
      jobs.storeMessage({
        jobId: "job1",
        event: { _id: "job1", text: "Started large image conversion\n" },
      });
      finishedJob(jobStates.success, [
        "Started large image conversion\n",
        "Created a file of size 10\n",
      ]);
      const shown: string[] = [];
      await configure((event) => event.text && shown.push(event.text));
      expect(shown).toEqual([
        "Started large image conversion\n",
        "Created a file of size 10\n",
      ]);
    });

    it("adds nothing when the stream did deliver the end", async () => {
      jobs.storeMessage({
        jobId: "job1",
        event: { _id: "job1", text: "done\n", status: jobStates.success },
      });
      finishedJob(jobStates.success, ["done\n"]);
      const shown: string[] = [];
      await configure((event) => event.text && shown.push(event.text));
      expect(shown).toEqual(["done\n"]);
      expect(toasts).toHaveLength(1);
    });

    it("retries a failed read of the job", async () => {
      vi.spyOn(main.api, "getJobInfo")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ status: jobStates.success } as any);
      await expect(configure()).resolves.toBe("item1");
    });

    it("stops retrying the read once the stream delivers the end", async () => {
      // The first read fails; the stream reconnects during the backoff.
      const getJob = vi.spyOn(main.api, "getJobInfo").mockResolvedValue(null);
      const done = main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      });
      await vi.advanceTimersByTimeAsync(2500); // grace + first read
      jobs.storeMessage({
        jobId: "job1",
        event: { _id: "job1", status: jobStates.success },
      });
      await vi.advanceTimersByTimeAsync(500);
      await expect(done).resolves.toBe("item1");
      expect(getJob).toHaveBeenCalledTimes(1);
    });

    it("does not wait on a stalled read once the stream delivers the end", async () => {
      // The read hangs (same outage); the stream reconnects meanwhile.
      vi.spyOn(main.api, "getJobInfo").mockReturnValue(new Promise(() => {}));
      const done = main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      });
      await vi.advanceTimersByTimeAsync(3000); // past the grace period
      jobs.storeMessage({
        jobId: "job1",
        event: { _id: "job1", status: jobStates.success },
      });
      await vi.advanceTimersByTimeAsync(500);
      await expect(done).resolves.toBe("item1");
    });

    it("lets a stream that is merely late deliver the end itself", async () => {
      const getJob = finishedJob(jobStates.success, ["done\n"]);
      const done = main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      });
      // The real end arrives within the grace period.
      await vi.advanceTimersByTimeAsync(500);
      jobs.storeMessage({
        jobId: "job1",
        event: { _id: "job1", text: "done\n", status: jobStates.success },
      });
      await vi.advanceTimersByTimeAsync(5000);
      await expect(done).resolves.toBe("item1");
      expect(getJob).not.toHaveBeenCalled();
      expect(toasts).toHaveLength(1);
    });
  });

  it("waits on the stream as before when the job cannot be read", async () => {
    vi.useFakeTimers();
    try {
      mockSuccessfulUploadAndTiles();
      jobs.clearStoredMessages("job1"); // the stream delivered nothing
      const getJob = vi.spyOn(main.api, "getJobInfo").mockResolvedValue(null);
      const addJob = vi.spyOn(jobs, "addJob").mockResolvedValue(true);
      const done = main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      });
      await vi.advanceTimersByTimeAsync(60000);
      expect(getJob).toHaveBeenCalledTimes(5);
      // Nothing was made up: the stream alone decides the outcome.
      expect(jobs.messageStore.job1).toBeUndefined();
      await expect(done).resolves.toBe("item1");
      expect(addJob).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves with the item id when transcoding succeeds", async () => {
    mockSuccessfulUploadAndTiles();
    vi.spyOn(jobs, "addJob").mockResolvedValue(true);

    await expect(
      main.addMultiSourceMetadata({
        parentId: "folder1",
        metadata: "{}",
        transcode: true,
      }),
    ).resolves.toBe("item1");
  });
});

describe("addMultiSourceMetadata transcode progress", () => {
  // The transcode request runs the job in-process and returns when it is
  // done; its events reach the stream's buffer meanwhile. The real jobs
  // store is used.
  let toasts: any[];
  let shown: string[];
  let finishRequest: (value: any) => void;
  let failRequest: (error: any) => void;
  beforeEach(() => {
    vi.useFakeTimers();
    mockSuccessfulUploadAndTiles();
    jobs.clearStoredMessages("job1"); // the stream delivered nothing yet
    vi.spyOn(main.api, "generateTiles").mockReturnValue(
      new Promise((resolve, reject) => {
        finishRequest = resolve;
        failRequest = reject;
      }),
    );
    vi.spyOn(jobs, "initializeNotificationSubscription").mockResolvedValue();
    toasts = [];
    vi.spyOn(progress, "createNotification").mockImplementation(
      (toast: any) => {
        toasts.push(toast);
        return "toast-id";
      },
    );
    shown = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    jobs.clearStoredMessages("job1");
    jobs.clearStoredMessages("job2");
  });

  const configure = () => {
    const done = main.addMultiSourceMetadata({
      parentId: "folder1",
      metadata: "{}",
      transcode: true,
      eventCallback: (event) => event.text && shown.push(event.text),
    });
    done.catch(() => {});
    return done;
  };
  // What the stream buffers: the job's status event (carrying its
  // document), then log lines and the end.
  const stream = (event: Record<string, any>, jobId = "job1") =>
    jobs.storeMessage({ jobId, event: { _id: jobId, ...event } as any });
  const started = (jobId = "job1", itemId = "item1") =>
    stream(
      {
        status: jobStates.running,
        type: "large_image_tiff",
        meta: { itemId },
      },
      jobId,
    );
  const gatewayTimeout = { response: { status: 504 } };

  it("shows the job's progress while the request is still running", async () => {
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    started();
    stream({ text: "Processing frame 1/2\n" });
    await vi.advanceTimersByTimeAsync(300);
    expect(shown).toEqual(["Processing frame 1/2\n"]);
    stream({ text: "Processing frame 2/2\n" });
    await vi.advanceTimersByTimeAsync(300);
    expect(shown).toHaveLength(2);
    stream({ status: jobStates.success });
    finishRequest({ data: { _id: "job1" } });
    await vi.advanceTimersByTimeAsync(0);
    await expect(done).resolves.toBe("item1");
    // Each line once: the replay skips what was already shown.
    expect(shown).toEqual(["Processing frame 1/2\n", "Processing frame 2/2\n"]);
    expect(toasts.map((toast) => toast.title)).toEqual([
      "Job Completed Successfully",
    ]);
    expect(jobs.messageStore.job1).toBeUndefined();
  });

  it("does not show another item's transcode", async () => {
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    started("job2", "other-item");
    stream({ text: "someone else's frame\n" }, "job2");
    await vi.advanceTimersByTimeAsync(300);
    expect(shown).toEqual([]);
    stream({ status: jobStates.success });
    finishRequest({ data: { _id: "job1" } });
    await expect(done).resolves.toBe("item1");
    expect(shown).toEqual([]);
    expect(jobs.messageStore.job2).toHaveLength(2);
  });

  it("follows the job to its end after a gateway timeout", async () => {
    const findJob = vi.spyOn(main.api, "findTranscodeJob");
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    started();
    stream({ text: "Processing frame 1/2\n" });
    failRequest(gatewayTimeout);
    await vi.advanceTimersByTimeAsync(1000);
    stream({ text: "Processing frame 2/2\n" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toHaveLength(2);
    stream({ status: jobStates.success });
    await vi.advanceTimersByTimeAsync(300);
    await expect(done).resolves.toBe("item1");
    expect(shown).toHaveLength(2);
    expect(findJob).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  it("finds the job by listing transcodes when the stream missed its start", async () => {
    vi.spyOn(main.api, "findTranscodeJob").mockResolvedValue({
      _id: "job1",
    } as any);
    vi.spyOn(main.api, "getJobInfo").mockResolvedValue({
      status: jobStates.success,
      log: ["Processing frame 1/1\n"],
      title: "Conversion",
    } as any);
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    failRequest(gatewayTimeout);
    await vi.advanceTimersByTimeAsync(31000);
    await expect(done).resolves.toBe("item1");
    expect(shown).toEqual(["Processing frame 1/1\n"]);
    expect(toasts.map((toast) => toast.title)).toEqual([
      "Job Completed Successfully",
    ]);
  });

  it("keeps following a job that is still updating", async () => {
    vi.spyOn(main.api, "findTranscodeJob").mockResolvedValue({
      _id: "job1",
    } as any);
    let reads = 0;
    vi.spyOn(main.api, "getJobInfo").mockImplementation(
      async () =>
        ({ status: jobStates.running, updated: `t${++reads}` }) as any,
    );
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    failRequest(gatewayTimeout);
    await vi.advanceTimersByTimeAsync(40 * 60 * 1000);
    stream({ status: jobStates.success });
    await vi.advanceTimersByTimeAsync(300);
    await expect(done).resolves.toBe("item1");
    expect(reads).toBeGreaterThan(60);
  });

  it("gives up on a job that stops updating", async () => {
    vi.spyOn(main.api, "findTranscodeJob").mockResolvedValue({
      _id: "job1",
    } as any);
    vi.spyOn(main.api, "getJobInfo").mockResolvedValue({
      status: jobStates.running,
      updated: "t0",
    } as any);
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    failRequest(gatewayTimeout);
    await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
    expect(await messageOf(done)).toBe(
      "Failed to transcode the large image: the transcoding job stopped " +
        "responding. See the transcoding log for details.",
    );
  });

  it("does not wait on a stalled read of the job once the stream delivers the end", async () => {
    const getJob = vi
      .spyOn(main.api, "getJobInfo")
      .mockReturnValue(new Promise(() => {}));
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    started();
    failRequest(gatewayTimeout);
    await vi.advanceTimersByTimeAsync(31000); // quiet: the job is read
    expect(getJob).toHaveBeenCalledTimes(1);
    stream({ text: "Processing frame 2/2\n" });
    stream({ status: jobStates.success });
    await vi.advanceTimersByTimeAsync(300);
    await expect(done).resolves.toBe("item1");
    expect(shown).toEqual(["Processing frame 2/2\n"]);
  });

  it("reports the gateway timeout when the jobs cannot be listed", async () => {
    const findJob = vi
      .spyOn(main.api, "findTranscodeJob")
      .mockRejectedValue(new Error("listing failed"));
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    failRequest(Object.assign(new Error("Gateway Timeout"), gatewayTimeout));
    await vi.advanceTimersByTimeAsync(10000);
    expect(await messageOf(done)).toBe("Gateway Timeout");
    expect(findJob).toHaveBeenCalledTimes(3);
  });

  it("does not show other jobs on the same item", async () => {
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    stream(
      {
        status: jobStates.running,
        type: "large_image_cache_histograms",
        meta: { itemId: "item1" },
      },
      "job2",
    );
    stream({ text: "Caching histograms\n" }, "job2");
    await vi.advanceTimersByTimeAsync(300);
    expect(shown).toEqual([]);
    stream({ status: jobStates.success });
    finishRequest({ data: { _id: "job1" } });
    await expect(done).resolves.toBe("item1");
    expect(shown).toEqual([]);
  });

  it("reopens a closed stream before the job starts", async () => {
    jobs.setNotificationSource({ readyState: WebSocket.CLOSED } as any);
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    const [reopened] = vi.mocked(jobs.initializeNotificationSubscription).mock
      .invocationCallOrder;
    const [requested] = vi.mocked(main.api.generateTiles).mock
      .invocationCallOrder;
    expect(reopened).toBeLessThan(requested);
    stream({ status: jobStates.success });
    finishRequest({ data: { _id: "job1" } });
    await expect(done).resolves.toBe("item1");
    jobs.setNotificationSource(null);
  });

  it("fails with the request's error when no job started", async () => {
    vi.spyOn(main.api, "findTranscodeJob").mockResolvedValue(undefined);
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    failRequest(Object.assign(new Error("Gateway Timeout"), gatewayTimeout));
    await vi.advanceTimersByTimeAsync(0);
    expect(await messageOf(done)).toBe("Gateway Timeout");
  });

  it("fails as before when the request fails otherwise", async () => {
    const findJob = vi.spyOn(main.api, "findTranscodeJob");
    const done = configure();
    await vi.advanceTimersByTimeAsync(0);
    started();
    failRequest(
      Object.assign(new Error("Server Error"), { response: { status: 500 } }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(await messageOf(done)).toBe("Server Error");
    expect(findJob).not.toHaveBeenCalled();
  });
});

describe("annotation-browser hydration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hydrates plots without directly dispatching a duplicate analysis refresh", async () => {
    (main as any).setConfigurationImpl({
      id: "config-1",
      data: {
        id: "config-1",
        name: "config",
        layers: [],
        tools: [],
        scales: {},
        propertyIds: [],
        annotationBrowserConfig: { analysisPlots: [] },
      },
    });
    const actionNames: string[] = [];
    const unsubscribe = rootStore.subscribeAction(({ type }) =>
      actionNames.push(type),
    );

    await main.hydrateAnnotationBrowserState();
    unsubscribe();

    expect(actionNames).toContain("hydrateAnalysisPlots");
    expect(actionNames).toContain("hydrateTrackLabelPath");
    // Viewer owns the one refresh through its analysisInputSignature watcher;
    // hydration only changes the state that drives that watcher.
    expect(actionNames).not.toContain("refreshAnalysis");
  });
});

describe("tool pinning and ordering", () => {
  function tool(id: string, pinned?: boolean) {
    return {
      id,
      name: id,
      type: "create",
      hotkey: null,
      values: {},
      template: {},
      ...(pinned === undefined ? {} : { pinned }),
    } as any;
  }

  function setTools(tools: any[]) {
    (main as any).setConfigurationImpl({
      id: "config-1",
      data: {
        id: "config-1",
        name: "config",
        layers: [],
        tools,
        scales: {},
        propertyIds: [],
      },
    });
  }

  let updateKey: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    (rootStore.state as any).main.girderUser = { _id: "u1", login: "u" };
    updateKey = vi
      .spyOn(main.api, "updateConfigurationKey")
      .mockResolvedValue(undefined as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (rootStore.state as any).main.girderUser = null;
    (main as any).setSelectedToolImpl(null);
  });

  it("pins a tool by replacing it and writing the tools key once", async () => {
    const original = tool("a");
    setTools([original, tool("b")]);

    await main.setToolPinned({ toolId: "a", pinned: true });

    expect(main.tools.map((t) => [t.id, !!t.pinned])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    // Replaced, not mutated: the old object (possibly held by a component)
    // is untouched.
    expect(original.pinned).toBeUndefined();
    expect(updateKey).toHaveBeenCalledTimes(1);
    expect(updateKey.mock.calls[0][1]).toBe("tools");
  });

  it("does not write when the pin state is unchanged or the tool is gone", async () => {
    setTools([tool("a", true)]);

    await main.setToolPinned({ toolId: "a", pinned: true });
    await main.setToolPinned({ toolId: "missing", pinned: true });

    expect(updateKey).not.toHaveBeenCalled();
  });

  it("keeps the selected tool selected, with its pin state updated", async () => {
    setTools([tool("a")]);
    main.setSelectedToolId("a");
    const selectedBefore = main.selectedTool;

    await main.setToolPinned({ toolId: "a", pinned: true });

    expect(main.selectedTool?.configuration.pinned).toBe(true);
    // Same tool-state object: pinning must not rebuild e.g. SAM state.
    expect(main.selectedTool?.state).toBe(selectedBefore?.state);
  });

  it("reorders tools, reusing the store's tool objects, with one write", async () => {
    const a = tool("a");
    const b = tool("b");
    const c = tool("c");
    setTools([a, b, c]);

    await main.setToolOrder(["c", "a", "b"]);

    expect(main.tools).toEqual([c, a, b]);
    expect(main.tools[0]).toBe(main.configuration!.tools[0]);
    expect(updateKey).toHaveBeenCalledTimes(1);
  });

  it("drops a stale order that no longer matches the toolset", async () => {
    setTools([tool("a"), tool("b"), tool("c")]);

    // A tool was removed mid-drag, added mid-drag, or the list repeats one.
    await main.setToolOrder(["b", "a"]);
    await main.setToolOrder(["b", "a", "c", "d"]);
    await main.setToolOrder(["b", "a", "d"]);
    await main.setToolOrder(["a", "a", "b"]);

    expect(main.tools.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(updateKey).not.toHaveBeenCalled();
  });

  it("an edit made with a pre-pin copy of the tool keeps the pin", async () => {
    const original = tool("a");
    setTools([original]);

    await main.setToolPinned({ toolId: "a", pinned: true });
    // e.g. AnnotationWorkerMenu's debounced save of the props.tool it held
    // before the pin landed.
    main.editToolInConfiguration({ ...original, name: "renamed" });

    expect(main.tools[0]).toMatchObject({ name: "renamed", pinned: true });
  });

  it("does not write an unchanged order", async () => {
    setTools([tool("a"), tool("b")]);

    await main.setToolOrder(["a", "b"]);

    expect(updateKey).not.toHaveBeenCalled();
  });
});

describe("tool job outcome scoping", () => {
  afterEach(() => {
    (rootStore.state as any).main.girderUser = null;
    (rootStore.state as any).main.configuration = null;
  });

  it("reports an outcome only in the user/dataset/collection it ran in", () => {
    const state = (rootStore.state as any).main;
    state.girderUser = { _id: "user-a", login: "a" };
    state.configuration = { id: "config-1", tools: [] };

    jobs.setToolJobOutcome({
      toolId: "tool-1",
      scope: jobs.toolJobScope,
      success: true,
    });
    expect(jobs.toolJobOutcome("tool-1")).toBe(true);

    // Another user on the same tab (after logout/login).
    state.girderUser = { _id: "user-b", login: "b" };
    expect(jobs.toolJobOutcome("tool-1")).toBeUndefined();

    // A duplicated collection keeps the same tool ids.
    state.girderUser = { _id: "user-a", login: "a" };
    state.configuration = { id: "config-copy", tools: [] };
    expect(jobs.toolJobOutcome("tool-1")).toBeUndefined();

    state.configuration = { id: "config-1", tools: [] };
    expect(jobs.toolJobOutcome("tool-1")).toBe(true);
  });
});

describe("logout clears batch runs", () => {
  it("does not show the previous session's batch after logging out", async () => {
    vi.spyOn(main.girderRest, "logout").mockResolvedValue(undefined as any);
    void runBatch(
      "workerTool",
      "config-1",
      "tool-1",
      2,
      () => new Promise(() => {}),
    );
    expect(batchRuns.shownRun("workerTool", "config-1")).not.toBeNull();

    await main.logout();

    expect(batchRuns.shownRun("workerTool", "config-1")).toBeNull();
  });
});

describe("scales getters normalize an unknown pixel size", () => {
  afterEach(() => {
    (rootStore.state as any).main.configuration = null;
    (rootStore.state as any).main.datasetView = null;
  });

  const otherAxes = {
    zStep: { value: 2, unit: "µm" },
    tStep: { value: 10, unit: "s" },
  };

  it("reads a stored null or legacy 1 m pixel size as the unknown marker", () => {
    const state = (rootStore.state as any).main;
    for (const pixelSize of [
      { value: null, unit: "mm" },
      { value: 1, unit: "m" },
    ]) {
      state.configuration = { id: "c", scales: { ...otherAxes, pixelSize } };
      // Workers receive main.scales: null crashed blob_metrics and 1 m was
      // used as a real size.
      expect(main.scales.pixelSize).toEqual({ value: 0, unit: "mm" });
      expect(main.configurationScales.pixelSize).toEqual({
        value: 0,
        unit: "mm",
      });
      expect(main.scales.zStep).toEqual(otherAxes.zStep);
    }
  });

  it("falls back to the unknown marker, not 1 m, with no configuration", () => {
    expect(main.scales.pixelSize).toEqual({ value: 0, unit: "mm" });
  });

  it("keeps a real size and lets a view override win", () => {
    const state = (rootStore.state as any).main;
    state.configuration = {
      id: "c",
      scales: { ...otherAxes, pixelSize: { value: 0.65, unit: "µm" } },
    };
    expect(main.scales.pixelSize).toEqual({ value: 0.65, unit: "µm" });
    state.datasetView = {
      id: "v",
      scales: { pixelSize: { value: 0.3, unit: "µm" } },
    };
    expect(main.scales.pixelSize).toEqual({ value: 0.3, unit: "µm" });
  });
});

describe("scales use the open dataset's own calibration", () => {
  // Cat's collection: one configuration seeded at 0.325 µm holding ND2s
  // calibrated at 0.65 µm.
  function openCalibratedDataset(policy?: "calibration" | "collection") {
    const state = (rootStore.state as any).main;
    state.dataset = {
      id: "d",
      anyImage: () => ({ tileinfo: { mm_x: 0.00065, mm_y: 0.00065 } }),
    };
    state.configuration = {
      id: "c",
      scales: { pixelSize: { value: 0.325, unit: "µm" } },
      pixelSizePolicy: policy,
    };
  }

  afterEach(() => {
    const state = (rootStore.state as any).main;
    state.configuration = null;
    state.datasetView = null;
    state.dataset = null;
  });

  it("draws a calibrated dataset with its file's pixel size, not the collection's", () => {
    openCalibratedDataset();
    expect(main.scales.pixelSize).toEqual({ value: 0.00065, unit: "mm" });
    expect(main.pixelSizeResolution.conflict).toBe("collectionIgnored");
    // The collection's own value is untouched for the collection editor.
    expect(main.configurationScales.pixelSize).toEqual({
      value: 0.325,
      unit: "µm",
    });
  });

  it("uses the collection's pixel size when the collection overrides calibration", () => {
    openCalibratedDataset("collection");
    expect(main.scales.pixelSize).toEqual({ value: 0.325, unit: "µm" });
    expect(main.pixelSizeResolution.conflict).toBe(
      "collectionOverridesCalibration",
    );
  });
});

describe("pixel size choices and per-dataset scales", () => {
  // Cat's collection again: seeded at 0.325 µm, the open file at 0.65 µm.
  const state = () => (rootStore.state as any).main;
  function openCalibratedDataset(policy?: "calibration" | "collection") {
    state().girderUser = { _id: "u", login: "u" };
    state().dataset = {
      id: "open",
      anyImage: () => ({ tileinfo: { mm_x: 0.00065, mm_y: 0.00065 } }),
    };
    state().configuration = {
      id: "c",
      scales: {
        pixelSize: { value: 0.325, unit: "µm" },
        zStep: { value: 1, unit: "µm" },
        tStep: { value: 1, unit: "s" },
      },
      pixelSizePolicy: policy,
      _accessLevel: 1,
    };
    state().datasetView = {
      id: "v",
      datasetId: "open",
      configurationId: "c",
      scales: {},
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(state(), {
      configuration: null,
      datasetView: null,
      dataset: null,
      girderUser: null,
    });
  });

  it("measures each dataset of a batch with its own pixel size", async () => {
    openCalibratedDataset();
    const calibrations = vi
      .spyOn(main.api, "getPixelCalibrations")
      .mockResolvedValue({
        fine: { value: 0.000325, unit: "mm" },
        uncalibrated: null,
      });
    const views = [
      // A read-only view the user did not make: the viewer opens it, so
      // the batch uses it too.
      {
        datasetId: "fine",
        configurationId: "c",
        scales: { zStep: { value: 3, unit: "µm" } },
        _accessLevel: 0,
      },
      // Two views of one pair: the one the user can write wins.
      {
        datasetId: "uncalibrated",
        configurationId: "c",
        scales: { pixelSize: { value: 9, unit: "µm" } },
        _accessLevel: 0,
      },
      {
        datasetId: "uncalibrated",
        configurationId: "c",
        scales: {},
        _accessLevel: 1,
      },
    ] as any;
    const scales = await main.resolveScalesForDatasets({
      configurationId: "c",
      datasetIds: ["open", "fine", "uncalibrated"],
      datasetViews: views,
    });
    // The open dataset keeps the store's scales and costs no request.
    expect(calibrations).toHaveBeenCalledWith(["fine", "uncalibrated"]);
    expect(scales.get("open")!.pixelSize).toEqual({
      value: 0.00065,
      unit: "mm",
    });
    expect(scales.get("fine")!.pixelSize).toEqual({
      value: 0.000325,
      unit: "mm",
    });
    expect(scales.get("fine")!.zStep).toEqual({ value: 3, unit: "µm" });
    // Uncalibrated: the collection's value fills in.
    expect(scales.get("uncalibrated")!.pixelSize).toEqual({
      value: 0.325,
      unit: "µm",
    });
  });

  it("reads the open dataset's calibration again while its view is still loading", async () => {
    openCalibratedDataset();
    // Mid-navigation: the next dataset's view has loaded, its dataset not.
    state().datasetView = {
      id: "v2",
      datasetId: "next",
      configurationId: "c",
      scales: {},
    };
    const calibrations = vi
      .spyOn(main.api, "getPixelCalibrations")
      .mockResolvedValue({ open: { value: 0.00065, unit: "mm" } });
    const scales = await main.resolveScalesForDatasets({
      configurationId: "c",
      datasetIds: ["open"],
      datasetViews: [],
    });
    expect(calibrations).toHaveBeenCalledWith(["open"]);
    expect(scales.get("open")!.pixelSize).toEqual({
      value: 0.00065,
      unit: "mm",
    });
  });

  it("leaves out a dataset whose image file could not be read", async () => {
    openCalibratedDataset();
    vi.spyOn(main.api, "getPixelCalibrations").mockResolvedValue({
      fine: { value: 0.000325, unit: "mm" },
      broken: "unreadable",
    });
    const scales = await main.resolveScalesForDatasets({
      configurationId: "c",
      datasetIds: ["fine", "broken"],
      datasetViews: [],
    });
    // Not the collection's 0.325 µm: its own size is unknown.
    expect([...scales.keys()]).toEqual(["fine"]);
  });

  it("measures each view with its own override, even two views of one dataset", async () => {
    openCalibratedDataset();
    const calibrations = vi
      .spyOn(main.api, "getPixelCalibrations")
      .mockResolvedValue({
        fine: { value: 0.000325, unit: "mm" },
        broken: "unreadable",
      });
    const scales = await main.resolveScalesForViews({
      configurationId: "c",
      datasetViews: [
        // The open view keeps the store's scales and costs no request.
        { id: "v", datasetId: "open", configurationId: "c", scales: {} },
        { id: "plain", datasetId: "fine", configurationId: "c", scales: {} },
        {
          id: "override",
          datasetId: "fine",
          configurationId: "c",
          scales: { pixelSize: { value: 2, unit: "µm" } },
        },
        { id: "lost", datasetId: "broken", configurationId: "c", scales: {} },
      ] as any,
    });
    // One request, each dataset once.
    expect(calibrations).toHaveBeenCalledWith(["fine", "broken"]);
    expect(scales.get("v")!.pixelSize).toEqual({
      value: 0.00065,
      unit: "mm",
    });
    expect(scales.get("plain")!.pixelSize).toEqual({
      value: 0.000325,
      unit: "mm",
    });
    expect(scales.get("override")!.pixelSize).toEqual({
      value: 2,
      unit: "µm",
    });
    // Its file could not be read: left out, not given the collection's.
    expect(scales.has("lost")).toBe(false);
  });

  it("does not resolve batch scales when the calibrations cannot be read", async () => {
    openCalibratedDataset();
    vi.spyOn(main.api, "getPixelCalibrations").mockRejectedValue(
      new Error("offline"),
    );
    await expect(
      main.resolveScalesForDatasets({
        configurationId: "c",
        datasetIds: ["fine"],
        datasetViews: [],
      }),
    ).rejects.toThrow("offline");
  });

  it("puts the policy back when saving it fails", async () => {
    openCalibratedDataset();
    vi.spyOn(main.api, "updateConfigurationKey").mockRejectedValue(
      new Error("Write access denied"),
    );
    await main.savePixelSizePolicy("collection");
    expect(state().configuration.pixelSizePolicy).toBeUndefined();
    expect(main.scales.pixelSize).toEqual({ value: 0.00065, unit: "mm" });
  });

  it("makes a saved collection pixel size apply to a calibrated file", async () => {
    openCalibratedDataset("calibration");
    const update = vi
      .spyOn(main.api, "updateConfigurationKeys")
      .mockResolvedValue({} as any);
    await main.saveCollectionPixelSize({
      pixelSize: { value: 0.5, unit: "µm" },
    });
    // The size and the policy that makes it apply, in one request.
    expect(update.mock.calls.map((call) => call[1])).toEqual([
      ["scales", "pixelSizePolicy"],
    ]);
    expect(main.scales.pixelSize).toEqual({ value: 0.5, unit: "µm" });

    // The file's own size needs no override.
    update.mockClear();
    const single = vi
      .spyOn(main.api, "updateConfigurationKey")
      .mockResolvedValue({} as any);
    openCalibratedDataset("calibration");
    await main.saveCollectionPixelSize({
      pixelSize: { value: 0.65, unit: "µm" },
    });
    expect(update).not.toHaveBeenCalled();
    expect(single.mock.calls.map((call) => call[1])).toEqual(["scales"]);
    expect(state().configuration.pixelSizePolicy).toBe("calibration");
  });

  it("saves a collection pixel size and its policy whole or not at all", async () => {
    openCalibratedDataset("calibration");
    const update = vi
      .spyOn(main.api, "updateConfigurationKeys")
      .mockRejectedValue(new Error("server down"));
    await expect(
      main.saveCollectionPixelSize({
        pixelSize: { value: 0.5, unit: "µm" },
        throwOnError: true,
      }),
    ).rejects.toThrow("server down");
    expect(update).toHaveBeenCalledTimes(1);
    // The policy goes back, so calibrated images keep their own size.
    expect(state().configuration.pixelSizePolicy).toBe("calibration");
  });

  it("only lets a user with write access edit the collection", () => {
    openCalibratedDataset();
    expect(main.canEditConfiguration).toBe(true);
    state().configuration._accessLevel = 0;
    expect(main.canEditConfiguration).toBe(false);
  });
});

describe("initialize: authRestored", () => {
  it("is set when there is no stored login", async () => {
    const client = main.girderRest;
    const token = client.token;
    Object.assign(client, { token: "" });
    (rootStore.state as any).main.authRestored = false;
    try {
      await main.initialize();
      expect(main.authRestored).toBe(true);
    } finally {
      Object.assign(client, { token });
    }
  });

  it("is set even when restoring the login fails", async () => {
    const client = main.girderRest;
    const token = client.token;
    Object.assign(client, { token: "stale" });
    (rootStore.state as any).main.authRestored = false;
    vi.spyOn(RestClient.prototype, "fetchUser").mockRejectedValue(
      new Error("401"),
    );
    try {
      await main.initialize();
      expect(main.authRestored).toBe(true);
      expect(main.isLoggedIn).toBe(false);
    } finally {
      Object.assign(client, { token });
      vi.restoreAllMocks();
    }
  });
});

describe("loadLargeImages", () => {
  const image = (id: string) => ({ _id: id, name: id }) as any;
  const state = () => (rootStore.state as any).main;

  beforeEach(() => {
    state().dataset = { id: "ds-1" };
    state().allLargeImages = [];
    state().allLargeImagesDatasetId = null;
    state().currentLargeImage = null;
    // Silenced here only: these tests log on purpose
    vi.mocked(logError).mockClear();
    vi.mocked(logError).mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Back to calling through to the real logError
    vi.mocked(logError).mockReset();
    state().dataset = null;
    state().allLargeImages = [];
    state().allLargeImagesDatasetId = null;
    state().currentLargeImage = null;
  });

  it("does not log when a large image is already current", async () => {
    const original = image("original");
    state().currentLargeImage = original;
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      original,
    ]);
    const getCurrent = vi.spyOn(girderResources, "getCurrentLargeImage");

    expect(await main.loadLargeImages()).toBeNull();

    expect(logError).not.toHaveBeenCalled();
    expect(getCurrent).not.toHaveBeenCalled();
    expect(main.allLargeImages).toEqual([original]);
    expect(toRaw(main.currentLargeImage)).toBe(original);
  });

  it("selects and returns the dataset's large image when none is current", async () => {
    const original = image("original");
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      original,
    ]);
    vi.spyOn(girderResources, "getCurrentLargeImage").mockResolvedValue(
      original,
    );

    expect(await main.loadLargeImages()).toBe(original);

    expect(toRaw(main.currentLargeImage)).toBe(original);
    expect(logError).not.toHaveBeenCalled();
  });

  it("logs when large images exist but none can be selected", async () => {
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      image("original"),
    ]);
    vi.spyOn(girderResources, "getCurrentLargeImage").mockResolvedValue(null);

    expect(await main.loadLargeImages()).toBeNull();

    expect(logError).toHaveBeenCalledWith(
      "Store",
      "Large images exist but none could be selected",
    );
  });

  it("logs and clears the list when the dataset has no large images", async () => {
    state().allLargeImages = [image("deleted")];
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([]);

    expect(await main.loadLargeImages()).toBeNull();

    expect(main.allLargeImages).toEqual([]);
    expect(logError).toHaveBeenCalledWith("Store", "No large images found");
  });

  it("replaces a held image that is not one of this dataset's", async () => {
    // A dataset switch does not reset the current image, so the outgoing
    // dataset's image must not count as this dataset's selection.
    const outgoing = image("outgoing");
    const own = image("own");
    state().currentLargeImage = outgoing;
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([own]);
    vi.spyOn(girderResources, "getCurrentLargeImage").mockResolvedValue(own);

    expect(await main.loadLargeImages()).toBe(own);

    expect(toRaw(main.currentLargeImage)).toBe(own);
    expect(logError).not.toHaveBeenCalled();
  });

  it("switches to and returns a newly created large image", async () => {
    const original = image("original");
    const computed = image("computed");
    state().allLargeImages = [original];
    state().allLargeImagesDatasetId = "ds-1";
    state().currentLargeImage = original;
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      original,
      computed,
    ]);
    // updateCurrentLargeImage is fired, not awaited; never resolving keeps
    // it from reaching refreshDataset.
    const setCurrent = vi
      .spyOn(girderResources, "setCurrentLargeImage")
      .mockReturnValue(new Promise(() => {}));

    expect(await main.loadLargeImages(true)).toBe(computed);

    expect(setCurrent).toHaveBeenCalledWith({
      datasetId: "ds-1",
      largeImage: computed,
    });
    expect(logError).not.toHaveBeenCalled();
  });

  it("returns null without logging when switching finds no new image", async () => {
    const original = image("original");
    state().allLargeImages = [original];
    state().allLargeImagesDatasetId = "ds-1";
    state().currentLargeImage = original;
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      original,
    ]);
    const setCurrent = vi.spyOn(girderResources, "setCurrentLargeImage");

    expect(await main.loadLargeImages(true)).toBeNull();

    expect(setCurrent).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it("treats no image as new when the held list is another dataset's", async () => {
    // A worker finishing while a dataset switch is still loading: the list
    // is the outgoing dataset's, so every image here would look new.
    const outgoing = image("outgoing");
    state().allLargeImages = [outgoing];
    state().allLargeImagesDatasetId = "ds-0";
    state().currentLargeImage = outgoing;
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([
      image("own"),
    ]);
    const setCurrent = vi.spyOn(girderResources, "setCurrentLargeImage");

    expect(await main.loadLargeImages(true)).toBeNull();

    expect(setCurrent).not.toHaveBeenCalled();
    expect(main.allLargeImagesDatasetId).toBe("ds-1");
    expect(logError).not.toHaveBeenCalled();
  });

  it("records the dataset the list was loaded for", async () => {
    vi.spyOn(girderResources, "getAllLargeImages").mockResolvedValue([]);

    await main.loadLargeImages();

    expect(main.allLargeImagesDatasetId).toBe("ds-1");
  });
});

describe("sync indicator: balanced saves", () => {
  // The indicator counts saves in flight, so each action must end exactly
  // the saves it starts: a missing end leaves "Saving" on forever, an extra
  // one hides another request that is still running.
  beforeEach(() => {
    Object.assign((rootStore.state as any).sync, {
      saving: false,
      savesInFlight: 0,
      lastError: null,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    jobs.clearStoredMessages("job1");
  });

  it("addMultiSourceMetadata ends its save when the upload succeeds", async () => {
    mockSuccessfulUploadAndTiles();

    await main.addMultiSourceMetadata({
      parentId: "folder1",
      metadata: "{}",
      transcode: false,
    });

    expect(sync.saving).toBe(false);
  });

  it("a failed colorByProperty write does not end another save in flight", async () => {
    const original = (girderResources as any).getConfiguration;
    (girderResources as any).getConfiguration = vi
      .fn()
      .mockRejectedValue(new Error("offline"));
    sync.setSaving(true); // another request, still running
    try {
      await main.saveColorByPropertyFor({
        datasetId: "ds1",
        configurationId: "not-the-loaded-one",
        state: null,
      });
    } finally {
      (girderResources as any).getConfiguration = original;
    }

    expect(sync.lastError?.message).toBe("offline");
    expect(sync.saving).toBe(true);
  });
});

// DatasetInfo and ConfigurationInfo navigate away only when these resolve to
// true, so the value has to mean "the dataset or collection itself is gone".
// The cleanup of its views is best effort: failing it flags the sync indicator
// but must not keep the user on the page of something already deleted, and a
// failed delete must not be reported as a success because the cleanup worked.
describe("delete actions report whether they deleted", () => {
  let originalIdentity: typeof main.girderUser;
  let setSaving: ReturnType<typeof vi.spyOn>;
  let createNotification: ReturnType<typeof vi.spyOn>;
  const boom = new Error("boom");
  const cleanupFailures: [string, () => void][] = [
    [
      "listing its views fails",
      () => vi.spyOn(main.api, "findDatasetViews").mockRejectedValue(boom),
    ],
    [
      "deleting one of its views fails",
      () => vi.spyOn(main.api, "deleteDatasetView").mockRejectedValue(boom),
    ],
  ];
  beforeEach(() => {
    originalIdentity = main.girderUser;
    (rootStore.state as any).main.girderUser = { _id: "u1" };
    vi.spyOn(main.api, "findDatasetViews").mockResolvedValue([
      { id: "view1" },
    ] as any);
    vi.spyOn(main.api, "deleteDatasetView").mockResolvedValue(undefined as any);
    vi.spyOn(main.api, "deleteDataset").mockResolvedValue(undefined as any);
    vi.spyOn(main.api, "deleteConfiguration").mockResolvedValue(
      undefined as any,
    );
    setSaving = vi.spyOn(sync, "setSaving").mockImplementation(() => {});
    createNotification = vi
      .spyOn(progress, "createNotification")
      .mockReturnValue("id" as any);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    (rootStore.state as any).main.girderUser = originalIdentity;
  });

  // A failed delete keeps the user on the page, behind an open confirm
  // dialog: its views must be untouched (the page still lists them) and the
  // reason must be shown where the user can see it.
  function expectFailedDeleteReported(what: string) {
    expect(main.api.findDatasetViews).not.toHaveBeenCalled();
    expect(main.api.deleteDatasetView).not.toHaveBeenCalled();
    expect(setSaving).toHaveBeenLastCalledWith(boom);
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: `Could not delete the ${what}`,
        message: "boom",
      }),
    );
  }

  it("a refused delete shows the reason Girder gave, not the HTTP status line", async () => {
    vi.spyOn(main.api, "deleteDataset").mockRejectedValue(
      Object.assign(new Error("Request failed with status code 403"), {
        response: { data: { message: "Admin access denied for folder." } },
      }),
    );
    await expect(main.deleteDataset({ id: "ds1" } as any)).resolves.toBe(false);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Admin access denied for folder." }),
    );
  });

  it("deleteDataset sends the delete first and clears the open dataset last", async () => {
    // Nothing may be awaited before the delete request (it must go out under
    // the session the user confirmed in), and the open dataset must survive
    // until the view cleanup is done: the page's confirm button stays
    // clickable until the action resolves and reads that dataset.
    const dataset = { id: "ds1" } as any;
    const state = (rootStore.state as any).main;
    state.dataset = dataset;
    let datasetDuringCleanup: unknown = "not called";
    vi.spyOn(main.api, "deleteDatasetView").mockImplementation((async () => {
      datasetDuringCleanup = state.dataset;
    }) as any);
    try {
      await expect(main.deleteDataset(state.dataset)).resolves.toBe(true);
      const order = (method: "deleteDataset" | "findDatasetViews") =>
        vi.mocked(main.api[method]).mock.invocationCallOrder[0];
      expect(order("deleteDataset")).toBeLessThan(order("findDatasetViews"));
      expect(toRaw(datasetDuringCleanup)).toBe(dataset);
      expect(state.dataset).toBeNull();
    } finally {
      state.dataset = null;
    }
  });

  it("deleteDataset resolves to true after deleting, and removes its views", async () => {
    await expect(main.deleteDataset({ id: "ds1" } as any)).resolves.toBe(true);
    expect(main.api.findDatasetViews).toHaveBeenCalledWith({
      datasetId: "ds1",
    });
    expect(main.api.deleteDatasetView).toHaveBeenCalledWith("view1");
    expect(setSaving).toHaveBeenLastCalledWith(false);
    expect(createNotification).not.toHaveBeenCalled();
  });

  it("deleteDataset resolves to false when the delete request fails", async () => {
    vi.spyOn(main.api, "deleteDataset").mockRejectedValue(boom);
    await expect(main.deleteDataset({ id: "ds1" } as any)).resolves.toBe(false);
    expectFailedDeleteReported("dataset");
  });

  it.each(cleanupFailures)(
    "deleteDataset still resolves to true when %s",
    async (_name, failCleanup) => {
      failCleanup();
      await expect(main.deleteDataset({ id: "ds1" } as any)).resolves.toBe(
        true,
      );
      expect(setSaving).toHaveBeenLastCalledWith(boom);
    },
  );

  it("deleteConfiguration resolves to true after deleting, and removes its views", async () => {
    await expect(
      main.deleteConfiguration({ id: "config1" } as any),
    ).resolves.toBe(true);
    expect(main.api.findDatasetViews).toHaveBeenCalledWith({
      configurationId: "config1",
    });
    expect(main.api.deleteDatasetView).toHaveBeenCalledWith("view1");
    expect(setSaving).toHaveBeenLastCalledWith(false);
    expect(createNotification).not.toHaveBeenCalled();
  });

  it("deleteConfiguration resolves to false when the delete request fails", async () => {
    vi.spyOn(main.api, "deleteConfiguration").mockRejectedValue(boom);
    await expect(
      main.deleteConfiguration({ id: "config1" } as any),
    ).resolves.toBe(false);
    expectFailedDeleteReported("collection");
  });

  it.each(cleanupFailures)(
    "deleteConfiguration still resolves to true when %s",
    async (_name, failCleanup) => {
      failCleanup();
      await expect(
        main.deleteConfiguration({ id: "config1" } as any),
      ).resolves.toBe(true);
      expect(setSaving).toHaveBeenLastCalledWith(boom);
    },
  );

  it("deleteDatasetView resolves to true after deleting", async () => {
    await expect(main.deleteDatasetView({ id: "view1" } as any)).resolves.toBe(
      true,
    );
    expect(main.api.deleteDatasetView).toHaveBeenCalledWith("view1");
  });
});

describe("layerStackImages and getFullLayerImages tile encoding", () => {
  let prevDataset: any;
  let prevConfiguration: any;
  let prevDatasetView: any;
  let prevDisplayTileEncoding: any;
  let prevHistogramsLoaded: number;

  function makeDataset(width: number, height: number) {
    const image = {
      item: "item1",
      frameIndex: 2,
      sizeX: width,
      sizeY: height,
      key: { c: 0, z: 0, t: 0, xy: 0 },
      keyOffset: 0,
    } as any;
    return {
      id: "ds1",
      width,
      height,
      xy: [0],
      z: [0],
      time: [0],
      channels: [0],
      images: () => [image],
      anyImage: () => image,
    };
  }

  function urlParams(template: string) {
    return new URL(template.replace("{z}/{x}/{y}", "0/0/0")).searchParams;
  }

  beforeEach(() => {
    const state = (rootStore.state as any).main;
    prevDataset = state.dataset;
    prevConfiguration = state.configuration;
    prevDatasetView = state.datasetView;
    prevDisplayTileEncoding = state.displayTileEncoding;
    prevHistogramsLoaded = main.api.histogramsLoaded;
    state.datasetView = null;
    state.displayTileEncoding = "auto";
    state.dataset = makeDataset(39776, 34119);
    state.configuration = {
      id: "cfg1",
      layers: [
        {
          id: "layer1",
          name: "DAPI",
          color: "#00ffff",
          channel: 0,
          xy: { type: "current", value: null },
          z: { type: "current", value: null },
          time: { type: "current", value: null },
          contrast: { mode: "absolute", blackPoint: 0, whitePoint: 255 },
          visible: true,
        },
      ],
    };
    main.api.histogramsLoaded = 1;
    vi.spyOn(main.api, "getResolvedLayerHistogram").mockReturnValue({
      min: 0,
      max: 255,
      hist: [1, 2],
      bin_edges: [0, 128, 255],
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    const state = (rootStore.state as any).main;
    state.dataset = prevDataset;
    state.configuration = prevConfiguration;
    state.datasetView = prevDatasetView;
    state.displayTileEncoding = prevDisplayTileEncoding;
    main.api.histogramsLoaded = prevHistogramsLoaded;
    localStorage.removeItem("displayTileEncoding");
  });

  it("uses JPEG in auto mode for large images and keeps fullUrls lossless PNG", () => {
    const [stack] = main.layerStackImages;
    const adjParams = urlParams(stack.urls[0]!);
    const fullParams = urlParams(stack.fullUrls[0]!);

    expect(main.effectiveDisplayTileEncoding).toBe("JPEG");
    expect(adjParams.get("encoding")).toBe("JPEG");
    expect(adjParams.get("jpegQuality")).toBe("90");
    expect(adjParams.get("jpegSubsampling")).toBe("0");

    expect(fullParams.get("encoding")).toBe("PNG");
    expect(fullParams.get("jpegQuality")).toBeNull();
    expect(fullParams.get("jpegSubsampling")).toBeNull();

    const prefetch = main.getFullLayerImages(0, 0, 0);
    const prefetchAdj = urlParams(prefetch.urls[0]);
    const prefetchFull = urlParams(prefetch.fullUrls[0]);

    expect(prefetchAdj.get("encoding")).toBe("JPEG");
    expect(prefetchAdj.get("jpegQuality")).toBe("90");
    expect(prefetchAdj.get("jpegSubsampling")).toBe("0");

    expect(prefetchFull.get("encoding")).toBe("PNG");
    expect(prefetchFull.get("jpegQuality")).toBeNull();
    expect(prefetchFull.get("jpegSubsampling")).toBeNull();
  });

  it("uses lossless PNG in auto mode for smaller images", () => {
    (rootStore.state as any).main.dataset = makeDataset(2048, 2048);

    const [stack] = main.layerStackImages;
    const adjParams = urlParams(stack.urls[0]!);
    const prefetchAdj = urlParams(main.getFullLayerImages(0, 0, 0).urls[0]);

    expect(main.effectiveDisplayTileEncoding).toBe("PNG");
    expect(adjParams.get("encoding")).toBe("PNG");
    expect(adjParams.get("jpegQuality")).toBeNull();
    expect(prefetchAdj.get("encoding")).toBe("PNG");
  });

  it("honors explicit png and jpeg settings and persists them", () => {
    // Large dataset forced to lossless PNG
    main.setDisplayTileEncoding("png");
    expect(localStorage.getItem("displayTileEncoding")).toBe('"png"');
    expect(main.effectiveDisplayTileEncoding).toBe("PNG");
    expect(urlParams(main.layerStackImages[0].urls[0]!).get("encoding")).toBe(
      "PNG",
    );

    // Small dataset forced to JPEG; fullUrls stays lossless PNG
    (rootStore.state as any).main.dataset = makeDataset(2048, 2048);
    main.setDisplayTileEncoding("jpeg");
    expect(localStorage.getItem("displayTileEncoding")).toBe('"jpeg"');
    expect(main.effectiveDisplayTileEncoding).toBe("JPEG");
    expect(urlParams(main.layerStackImages[0].urls[0]!).get("encoding")).toBe(
      "JPEG",
    );
    expect(
      urlParams(main.layerStackImages[0].fullUrls[0]!).get("encoding"),
    ).toBe("PNG");
  });
});
