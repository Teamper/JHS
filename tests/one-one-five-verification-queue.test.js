import { afterEach, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { StateService } from "../src/core/state-service.js";
import { OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";

const key = "jhs_115_verify_queue_v1:local";
const hash = "A".repeat(40);
const payload = { attemptId: "history", resource: "magnet:?xt=urn:btih:" + hash, infoHash: hash,
    accountId: "private-account", carNum: "ABC-123", secret: "never store" };
const movie = { carNum: payload.carNum, actress: "Actor", title: "Title", accountId: payload.accountId };
const verified = { status: "verified", code: "VERIFIED", summary: "通过", renameCode: "RENAMED", renameSummary: "已改名" };
const owners = [];
afterEach(() => {
    owners.splice(0).forEach(scope => scope.dispose());
    vi.useRealTimers();
});

function memory() {
    const data = new Map(), listeners = new Map();
    return {
        data, getValue: key => data.get(key),
        setValue(key, value) {
            data.set(key, structuredClone(value));
            for (const fn of listeners.get(key) ?? []) fn(key, null, value, true);
        },
        removeValue(key) { data.delete(key); },
        listenValue(key, fn) {
            if (!listeners.has(key)) listeners.set(key, new Set());
            listeners.get(key).add(fn);
            return () => listeners.get(key).delete(fn);
        },
    };
}

function setup(storage = memory(), extra = {}) {
    const scope = new LifecycleScope("page");
    owners.push(scope);
    const offline = extra.offline ?? new OfflineService({});
    offline.getAccountIdentity = vi.fn(async () => ({ accountId: payload.accountId }));
    const verify = { afterSubmit: vi.fn().mockResolvedValue(verified) };
    const state = { patch: vi.fn(), updateOfflineVerification: vi.fn() };
    const notifications = { ok: vi.fn(), error: vi.fn() };
    const settings = { snapshot: () => ({ enable115Offline: true, enable115OfflineVerify: true, oneOneFiveOfflineFolderId: "22" }) };
    const queue = offline.createVerificationQueue({ storage, state, verify, settings, notifications, ...extra });
    queue.start(scope);
    return { queue, scope, verify, state, offline, notifications, storage };
}

it("binds verifier and marking callbacks to a single owner and ignores a late result after restart", async () => {
    const h = setup();
    h.scope.dispose();
    const first = new LifecycleScope("first"), next = new LifecycleScope("next");
    owners.push(first, next);
    let finish;
    const verify = { afterSubmit: vi.fn(() => new Promise(resolve => { finish = resolve; })) };
    const markDownloaded = vi.fn(async () => true);
    h.queue.start(first, { verify, markDownloaded });
    const running = h.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(verify.afterSubmit).toHaveBeenCalledOnce());
    const oldOptions = verify.afterSubmit.mock.calls[0][1];
    first.dispose();
    expect(oldOptions.scope.signal.aborted).toBe(true);
    expect(await running).toMatchObject({ status: "pending" });

    // Restored jobs use the new owner's dependencies, even if the first verifier is still waiting.
    const nextMark = vi.fn(async () => true);
    const stop = h.queue.start(next, { markDownloaded: nextMark });
    await vi.waitFor(() => expect(nextMark).toHaveBeenCalledOnce());
    expect(h.verify.afterSubmit).toHaveBeenCalledOnce();
    expect(await oldOptions.markDownloaded()).toBe(false);
    finish(verified);
    await vi.waitFor(() => expect(h.queue.listPending()).toEqual([]));
    expect(markDownloaded).not.toHaveBeenCalled();
    expect(nextMark).toHaveBeenCalledOnce();
    expect(h.state.updateOfflineVerification).toHaveBeenCalledOnce();
    stop();
    expect(next.disposed).toBe(false);
    expect(next.cleanups.size).toBe(0);
    h.queue.start(next);
    await h.queue.enqueue({ ...payload, attemptId: "other" }, movie);
    expect(h.state.patch).toHaveBeenCalledOnce();
    expect(nextMark).toHaveBeenCalledOnce();
});

it("does not attach an enqueue waiting on identity to a replacement owner", async () => {
    const h = setup();
    let finish;
    h.offline.getAccountIdentity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const running = h.queue.enqueue({ ...payload, accountId: undefined }, movie, { scope: h.scope });
    h.scope.dispose();
    const next = new LifecycleScope("replacement");
    owners.push(next);
    h.queue.start(next);
    finish({ accountId: payload.accountId });
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(h.queue.listPending()).toEqual([]);
    expect(h.verify.afterSubmit).not.toHaveBeenCalled();
});

it("persists only the bound job, releases it on navigation and resumes the checkpoint on a second page", async () => {
    const a = setup();
    a.verify.afterSubmit.mockResolvedValue({ status: "pending", code: "WAIT_TASK", summary: "下载中", phase: "download:8",
        nextPollAt: Date.now() + 60000, indexRetries: 0 });
    const running = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(a.queue.getPendingByCarNum("abc123")?.code).toBe("WAIT_TASK"));
    const rows = a.storage.getValue(key);
    expect(rows[0].expiresAt - rows[0].createdAt).toBe(1800000);
    expect(JSON.stringify(rows)).not.toMatch(/accountId|private-account|secret|never store/);
    expect(rows[0].accountBinding).toMatch(/^[a-f0-9]{64}$/);
    a.scope.dispose();
    expect((await running).status).toBe("pending");
    rows[0].nextPollAt = Date.now();
    const b = setup(a.storage);
    expect(b.offline.getVerificationStatus("ABC-123").code).toBe("WAIT_TASK");
    await vi.waitFor(() => expect(b.state.patch).toHaveBeenCalledOnce());
    expect(b.verify.afterSubmit).toHaveBeenCalledWith(expect.objectContaining({ phase: "download:8", accountId: payload.accountId }),
        expect.objectContaining({ singleStep: true, scope: expect.any(LifecycleScope) }));
    expect(b.state.patch).toHaveBeenCalledWith("ABC-123", { downloaded: true }, { type: "offline-mark-downloaded",
        record: { carNum: "ABC-123", actress: "Actor", names: "Actor", title: "Title" } });
    expect(b.state.updateOfflineVerification).toHaveBeenCalledWith(expect.objectContaining({ attemptId: "history",
        verification: expect.objectContaining({ marked: true, renameCode: "RENAMED" }) }));
    expect(b.queue.listPending()).toEqual([]);
    expect(b.notifications.ok).toHaveBeenCalledOnce();
});

it("blocks mutations after a cross-page account change", async () => {
    const a = setup();
    a.verify.afterSubmit.mockResolvedValue({ status: "pending", code: "WAIT_TASK" });
    const first = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(a.verify.afterSubmit).toHaveBeenCalledOnce());
    a.scope.dispose();
    await first;
    a.storage.getValue(key)[0].nextPollAt = Date.now();
    const b = setup(a.storage);
    b.offline.getAccountIdentity.mockResolvedValue({ accountId: "different" });
    await vi.waitFor(() => expect(b.offline.getVerificationStatus("history").code).toBe("ACCOUNT_CHANGED"));
    expect(b.verify.afterSubmit).not.toHaveBeenCalled();
    expect(b.state.patch).not.toHaveBeenCalled();
});

it("allows a single worker and broadcasts completion to other tabs", async () => {
    let busy = false;
    const locks = { request: vi.fn(async (name, options, run) => {
        if (!options.ifAvailable) return run({});
        if (busy) return run(null);
        busy = true;
        try { return await run({}); } finally { busy = false; }
    }) };
    const storage = memory(), window = { navigator: { locks } };
    const a = setup(storage, { window }), b = setup(storage, { window });
    const outcome = await a.queue.enqueue(payload, movie);
    expect(outcome.marked).toBe(true);
    expect(a.verify.afterSubmit.mock.calls.length + b.verify.afterSubmit.mock.calls.length).toBe(1);
    expect(b.offline.getVerificationStatus("abc123").code).toBe("VERIFIED");
    expect(locks.request).toHaveBeenCalledWith("jhs_115_verify_queue_worker_v1:local", { ifAvailable: true }, expect.any(Function));
});

it("falls back to local storage and honors the initiating page's notification preference", async () => {
    const map = new Map();
    const localStorage = { getItem: k => map.get(k), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    const h = setup(null, { localStorage });
    const outcome = await h.queue.enqueue(payload, movie, { notifyOnComplete: false });
    expect(outcome.marked).toBe(true);
    expect(h.notifications.ok).not.toHaveBeenCalled();
    expect(map.has(key)).toBe(false);
    await vi.waitFor(() => expect([...map.keys()]).toEqual(["jhs_115_attempts_v1:local"]));
});

it.each([true, false])("derives the resource identity when reverifying history, ED2K=%s", async ed2k => {
    const h = setup();
    const resource = ed2k ? "ed2k://|file|ABC123.mp4|200000000|" + "b".repeat(32) + "|/" : payload.resource;
    await h.queue.reverify({ id: "again", resource, carNum: "ABC-123" }, { movie, scope: h.scope });
    expect(h.verify.afterSubmit.mock.calls[0][0]).toMatchObject({ attemptId: "again", existingTask: true,
        accountId: payload.accountId, folderId: "22", infoHash: ed2k ? "B".repeat(32) : hash,
        ...(ed2k && { ed2kSize: 200000000, ed2kName: "ABC123.mp4" }) });
    expect(h.verify.afterSubmit.mock.calls[0][0].readOnly).toBe(true);
    expect(h.state.patch).not.toHaveBeenCalled();
    expect(h.state.updateOfflineVerification).not.toHaveBeenCalled();
});

it("removes expired entries without invoking the verifier", async () => {
    const storage = memory();
    storage.setValue(key, [{ ...payload, origin: "local", accountId: undefined, expiresAt: Date.now() - 1 }]);
    const h = setup(storage);
    expect(h.queue.listPending()).toEqual([]);
    await vi.waitFor(() => expect(storage.getValue(key)).toBeUndefined());
    expect(h.verify.afterSubmit).not.toHaveBeenCalled();
});

it("updates the original attempt, redacts identity, and clears only successful tasks without warnings", async () => {
    let history = [];
    const state = new StateService({ get: () => structuredClone(history), set: (_, value) => { history = value; } }, {});
    state._withLock = run => run();
    state._notifyCommitted = vi.fn();
    for (const id of ["one", "two", "three"]) await state.appendOfflineHistory({ ...payload, id, providerId: "115", status: "submitted" });
    await state.updateOfflineVerification({ attemptId: "one", verification: { ...verified, accountId: "private", marked: false, basis: "folder" } });
    await state.updateOfflineVerification({ carNum: "abc123", verification: { status: "failed", code: "TASK_FAILED", summary: "失败" } });
    expect(history.map(item => item.status)).toEqual(["success", "submitted", "failed"]);
    expect(history[0].verification).toEqual({ ...verified, marked: false, updatedAt: expect.any(Number), basis: "folder" });
    expect(JSON.stringify(history)).not.toContain("accountId");
    expect(state._notifyCommitted).toHaveBeenLastCalledWith("offline-history-changed", { ids: ["three"] });
    await state.appendOfflineHistory({ ...payload, id: "ok", providerId: "115", status: "success" });
    await state.appendOfflineHistory({ ...payload, id: "rename", providerId: "115", status: "success", verification: { renameCode: "COLLISION" } });
    await state.appendOfflineHistory({ ...payload, id: "cleanup", providerId: "115", status: "success", verification: { cleanupWarning: true } });
    expect(await state.clearFinishedOfflineHistory()).toBe(1);
    expect(history.map(item => item.id)).toEqual(["one", "two", "three", "rename", "cleanup"]);
});

it("keeps a previously successful attempt while a live recheck is pending and writes back its final result", async () => {
    const data = new Map([["data_version", 4]]);
    const state = new StateService({ get: key => structuredClone(data.get(key)), set: (key, value) => data.set(key, value) }, {});
    const h = setup(memory(), { state });
    for (const id of ["history", "readonly", "done"]) {
        await state.appendOfflineHistory({ id, resource: payload.resource, providerId: "115", status: "success", verification: verified });
    }
    h.offline.beginVerification({ attemptId: "readonly" }, { ...verified, readOnly: true, marked: false });
    let complete;
    h.verify.afterSubmit.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const result = h.queue.enqueue(payload, movie, { reverify: true });
    await vi.waitFor(() => expect(h.verify.afterSubmit).toHaveBeenCalledOnce());
    const clear = () => state.clearFinishedOfflineHistory(id => h.offline.getVerificationStatus(id));
    expect(await clear()).toBe(1);
    expect((await state.getOfflineHistory()).map(row => row.id)).toEqual(["history", "readonly"]);
    complete({ ...verified, summary: "新的核验结果", marked: true });
    await result;
    expect((await state.getOfflineHistory())[0].verification.summary).toBe("新的核验结果");
    expect(await clear()).toBe(1);
    expect((await state.getOfflineHistory()).map(row => row.id)).toEqual(["readonly"]);
});

it.each(["blocked", "failed", "cancelled"])("protects successful history during the initial recheck lookup and releases on %s", async reason => {
    const data = new Map([["data_version", 4]]);
    const state = new StateService({ get: key => structuredClone(data.get(key)), set: (key, value) => data.set(key, value) }, {});
    const h = setup(memory(), { state });
    const record = await state.appendOfflineHistory({ id: "history", resource: payload.resource, providerId: "115", status: "success", verification: verified });
    await h.queue.history.remember(payload);
    let resume;
    h.offline.getAccountIdentity.mockImplementationOnce(() => new Promise((resolve, reject) => {
        resume = () => reason === "failed" ? reject(new Error("lookup failed")) : resolve({ accountId: "other" });
    }));
    const run = h.queue.reverify(record, { scope: h.scope });
    const clear = () => state.clearFinishedOfflineHistory(id => h.offline.getVerificationStatus(id));
    expect(h.offline.getVerificationStatus("HISTORY")).toMatchObject({ status: "pending", attemptId: "history" });
    expect(await clear()).toBe(0);
    if (reason === "cancelled") h.scope.dispose();
    resume();
    if (reason === "blocked") await expect(run).resolves.toMatchObject({ code: "ACCOUNT_CHANGED" });
    else await expect(run).rejects.toThrow();
    expect(await clear()).toBe(1);
    expect(h.verify.afterSubmit).not.toHaveBeenCalled();
});

it("returns a recovered 115 download to success and keeps a rejected submission failed", async () => {
    const data = new Map([["data_version", 4]]);
    const state = new StateService({ get: key => structuredClone(data.get(key)), set: (key, value) => data.set(key, value) }, {});
    await state.appendOfflineHistory({ id: "cloud", providerId: "115", status: "submitted", submissionOutcome: "submitted" });
    await state.appendOfflineHistory({ id: "rejected", providerId: "115", status: "failed", submissionOutcome: "failed" });
    await state.updateOfflineVerification({ attemptId: "cloud", verification: { status: "failed", code: "TASK_FAILED" } });
    for (const attemptId of ["cloud", "rejected"]) await state.updateOfflineVerification({ attemptId, verification: { ...verified, marked: true } });
    expect((await state.getOfflineHistory()).map(row => row.status)).toEqual(["success", "failed"]);
    expect((await state.getOfflineHistory())[1]).not.toHaveProperty("verification");
    expect(await state.clearFinishedOfflineHistory()).toBe(1);
    expect((await state.getOfflineHistory()).map(row => row.id)).toEqual(["rejected"]);
});

it("releases the fallback lease on disposal while a request is still in flight", async () => {
    const a = setup();
    a.verify.afterSubmit.mockImplementation((_, { scope }) => new Promise((resolve, reject) =>
        scope.signal.addEventListener("abort", () => reject(scope.signal.reason), { once: true })));
    const running = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(a.verify.afterSubmit).toHaveBeenCalledOnce());
    a.scope.dispose();
    expect((await running).status).toBe("pending");
    const b = setup(a.storage);
    await vi.waitFor(() => expect(b.state.patch).toHaveBeenCalledOnce());
    expect(a.state.patch).not.toHaveBeenCalled();
});

it("checks live opt-in before marking and does not replay a verified task if history storage fails", async () => {
    let enabled = true;
    const h = setup(memory(), { settings: { snapshot: () => ({ enable115Offline: enabled, enable115OfflineVerify: enabled }) } });
    h.verify.afterSubmit.mockImplementation(async () => { enabled = false; return verified; });
    h.state.updateOfflineVerification.mockRejectedValue(new Error("quota"));
    expect((await h.queue.enqueue(payload, movie)).summary).toContain("历史记录保存失败");
    expect(h.state.patch).not.toHaveBeenCalled();
    expect(h.queue.listPending()).toEqual([]);
    expect(h.verify.afterSubmit).toHaveBeenCalledOnce();
});

it("runs the real verifier through a download wait, page handoff and independent index wait", async () => {
    const storage = memory();
    const settings = { snapshot: () => ({ enable115Offline: true, enable115OfflineVerify: true }) };
    const create = () => {
        const offline = new OfflineService({});
        const verify = offline.createVerifier(settings);
        const h = setup(storage, { settings, offline, verify });
        offline.getAccountIdentity = vi.fn(async () => ({ accountId: payload.accountId }));
        return { ...h, offline };
    };
    const a = create();
    const task = { infoHash: hash, parentId: "22", directoryId: "", statusCode: "0" };
    a.offline.listTasks = vi.fn(async () => ({ items: [task] }));
    const running = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(storage.getValue(key)?.[0].phase).toBe("download:1"));
    expect(storage.getValue(key)[0].indexRetries).toBe(0);
    a.scope.dispose();
    await running;
    task.statusCode = "2";
    storage.getValue(key)[0].nextPollAt = Date.now();
    const b = create();
    b.offline.listTasks = vi.fn(async () => ({ items: [task] }));
    await vi.waitFor(() => expect(storage.getValue(key)[0].indexRetries).toBe(1));
    expect(b.offline.getVerificationStatus("ABC123").code).toBe("WAIT_INDEX");
    task.directoryId = "33";
    b.offline.listDirectory = vi.fn(async () => ({ directoryId: "33", parentId: "22", total: 1, nextOffset: 1,
        hasMore: false, items: [{ fileId: "55", folderId: "33", name: "ABC123.mp4", size: 200000000 }] }));
    storage.setValue(key, [{ ...storage.getValue(key)[0], nextPollAt: Date.now() }]);
    await vi.waitFor(() => expect(b.state.patch).toHaveBeenCalledOnce());
    expect(b.offline.getVerificationStatus("ABC-123")).toMatchObject({ code: "VERIFIED", marked: true });
    expect(b.queue.listPending()).toHaveLength(0);
});

it.each([true, false])("isolates jobs, completions and locks across origins when the other site is enabled=%s", async enabled => {
    const storage = memory();
    const locks = { request: vi.fn(async (_key, _options, run) => run({})) };
    const win = origin => ({ location: { origin }, navigator: { locks } });
    const javdb = "https://javdb.com", javbus = "https://www.javbus.com";
    const a = setup(storage, { window: win(javdb) });
    a.verify.afterSubmit.mockResolvedValue({ status: "pending", code: "WAIT_TASK", nextPollAt: Date.now() + 60000 });
    const first = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(a.queue.listPending()[0]?.code).toBe("WAIT_TASK"));
    const dbKey = "jhs_115_verify_queue_v1:" + javdb;
    expect(storage.getValue(dbKey)[0].origin).toBe(javdb);
    const b = setup(storage, { window: win(javbus), settings: { snapshot: () => ({
        enable115Offline: enabled, enable115OfflineVerify: enabled,
    }) } });
    expect(b.queue.listPending()).toEqual([]);
    expect(b.offline.getVerificationStatus(payload.attemptId)).toBeNull();
    await b.queue.enqueue(payload, movie);
    expect(b.verify.afterSubmit).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(b.state.patch).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(b.state.updateOfflineVerification).toHaveBeenCalledOnce();
    expect(a.offline.getVerificationStatus(payload.attemptId).code).toBe("WAIT_TASK");
    expect(a.queue.listPending()).toHaveLength(1);
    for (const origin of [javdb, javbus]) {
        expect(locks.request).toHaveBeenCalledWith("jhs_115_verify_queue_worker_v1:" + origin, { ifAvailable: true }, expect.any(Function));
    }
    a.scope.dispose();
    expect(await first).toMatchObject({ status: "pending" });
    storage.getValue(dbKey)[0].nextPollAt = Date.now();
    const restored = setup(storage, { window: win(javdb) });
    await vi.waitFor(() => expect(restored.state.patch).toHaveBeenCalledOnce());
    expect(restored.queue.listPending()).toEqual([]);
    expect(b.state.updateOfflineVerification).toHaveBeenCalledOnce();
});

it("does not guess the owner of a legacy shared job or process another site's tagged row", async () => {
    const storage = memory(), origin = "https://javdb.com";
    const legacy = { attemptId: "legacy", expiresAt: Date.now() + 60000 };
    storage.setValue("jhs_115_verify_queue_v1", [legacy, { ...legacy, attemptId: "expired", expiresAt: Date.now() - 1 }]);
    storage.setValue("jhs_115_verify_queue_v1:" + origin, [{ ...legacy, origin: "https://www.javbus.com" }]);
    const h = setup(storage, { window: { location: { origin } } });
    expect(h.queue.listPending()).toEqual([]);
    expect(storage.getValue("jhs_115_verify_queue_v1")).toEqual([legacy]);
    expect(h.verify.afterSubmit).not.toHaveBeenCalled();
    expect(h.state.updateOfflineVerification).not.toHaveBeenCalled();
});

function cloud(storage = memory()) {
    const account = { id: "7" };
    const deleted = vi.fn(), renamed = vi.fn(), marked = vi.fn(async () => true);
    const request = vi.fn(async options => {
        const { pathname } = new URL(options.url);
        if (pathname === "/offine/downpath") return { data: { state: true, data: [{ user_id: account.id, file_id: "10" }] } };
        if (pathname === "/lixian/") return { data: { state: true, page_count: 1, total: 1, tasks: [
            { info_hash: hash, task_id: "task-" + account.id, status: 2, file_id: "33", wp_path_id: "10" },
        ] } };
        if (pathname === "/files") return { data: { state: true, count: 2, cid: "33", data: [
            { fid: "41", n: "example@ABC-123_restored.mp4", s: 200000000, cid: "33" },
            { fid: "51", n: "ABC-123.nfo", s: 4096, cid: "33" },
        ] } };
        if (pathname === "/rb/delete") { deleted(); return { data: { state: true } }; }
        throw new Error(options.url);
    });
    const adapter = createOne115Adapter({ request });
    const offline = new OfflineService({ getAdapter: () => adapter });
    offline.renameFile = renamed;
    const settings = { snapshot: () => ({ enable115Offline: true, enable115OfflineVerify: true,
        enable115CleanupJunkFiles: true, oneOneFiveRenameTemplate: "${code}", oneOneFiveOfflineFolderId: "999" }) };
    const verify = offline.createVerifier(settings, new OneOneFiveMatchService(offline));
    const scope = new LifecycleScope("real-115");
    owners.push(scope);
    const queue = offline.createVerificationQueue({ storage, verify, settings, markDownloaded: marked });
    queue.start(scope);
    const history = { id: payload.attemptId, carNum: movie.carNum, resource: payload.resource, providerId: "115" };
    return { queue, history, offline, scope, storage, account, deleted, renamed, marked, request, verify };
}

function longTaskList() {
    const reads = [];
    const list = async (_, { page }) => {
        reads.push(page);
        return { pageCount: 7, reportedPage: page, total: 7, hasMore: page < 7, items: [
            { taskId: "task-" + page, infoHash: page === 4 ? hash : String(page).repeat(40), statusCode: 2, directoryId: "33", parentId: "10" },
        ] };
    };
    return { reads, list };
}

it("reverifies a previous hash-only submission past the fifth page without submitting it again", async () => {
    const h = cloud();
    const { reads, list } = longTaskList();
    h.offline.listTasks = list;
    const submit = vi.spyOn(h.offline, "submitWithIntegration");
    await h.queue.history.remember({ ...payload, accountId: "7", taskId: hash, taskIdIsHash: true, folderId: "10", filesSelected: false });
    const record = { ...h.history, status: "submitted", filesSelected: false, verification: { code: "TASK_UNVERIFIED" } };
    expect(await h.queue.reverify(record, { scope: h.scope })).toMatchObject({ status: "verified", marked: true });
    expect(reads).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 4]);
    expect(submit).not.toHaveBeenCalled();
    expect(h.marked).toHaveBeenCalledOnce();
});

it("resumes a long hash lookup after a page reload and fetches the matching task again before marking", async () => {
    const { reads, list } = longTaskList();
    const a = cloud();
    a.offline.listTasks = list;
    const running = a.queue.enqueue({ ...payload, taskId: hash, taskIdIsHash: true, accountId: "7", folderId: "10", filesSelected: false }, movie);
    const current = () => a.storage.getValue(key)?.[0];
    await vi.waitFor(() => expect(current()?.taskScan?.page).toBe(3));
    expect(JSON.stringify(current().taskScan)).not.toMatch(/task-|private-account|magnet|directoryId|infoHash/);
    expect(a.marked).not.toHaveBeenCalled();
    a.scope.dispose();
    expect(await running).toMatchObject({ status: "pending" });
    current().nextPollAt = Date.now();
    const b = cloud(a.storage);
    b.offline.listTasks = list;
    await vi.waitFor(() => expect(current()?.taskScan?.page).toBe(6));
    expect(b.marked).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(b.marked).toHaveBeenCalledOnce(), { timeout: 3500 });
    expect(reads).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 4]);
    expect(current()).toBeUndefined();
});

it.each([true, undefined, "unknown"])("keeps rechecks read-only for selected or unknown history (%s) after restart", async filesSelected => {
    const a = cloud();
    const submitted = { ...payload, taskId: "task-7", accountId: "7", folderId: "10", filesSelected: true };
    expect(await a.queue.enqueue(submitted, movie)).toMatchObject({ status: "verified", removedFileCount: 0 });
    expect(a.deleted).not.toHaveBeenCalled();
    a.scope.dispose();
    const b = cloud(a.storage);
    const run = () => b.queue.reverify({ ...b.history, filesSelected }, { scope: b.scope });
    expect(await run()).toMatchObject({ status: "verified", marked: false, removedFileCount: 0 });
    b.account.id = "8";
    expect(await run()).toMatchObject({ code: "ACCOUNT_CHANGED" });
    expect(b.deleted).not.toHaveBeenCalled();
    expect(b.renamed).not.toHaveBeenCalled();
    expect(b.marked).not.toHaveBeenCalled();
});

it("retains each original task and account even after another attempt at the same resource", async () => {
    const h = cloud();
    const original = { ...payload, taskId: "task-7", accountId: "7", folderId: "10", filesSelected: false };
    await h.queue.enqueue(original, movie);
    h.account.id = "8";
    await h.queue.enqueue({ ...original, attemptId: "second", taskId: "task-8", accountId: "8" }, movie);
    h.deleted.mockClear(); h.renamed.mockClear(); h.marked.mockClear();
    const verify = vi.spyOn(h.verify, "afterSubmit");
    const history = { ...h.history, filesSelected: false, taskId: "task-8", folderId: "999" };
    expect(await h.queue.reverify(history, { scope: h.scope })).toMatchObject({ code: "ACCOUNT_CHANGED" });
    expect(verify).not.toHaveBeenCalled();
    expect(h.deleted).not.toHaveBeenCalled();
    expect(h.renamed).not.toHaveBeenCalled();
    expect(h.marked).not.toHaveBeenCalled();
    h.account.id = "7";
    expect(await h.queue.reverify(history, { scope: h.scope })).toMatchObject({ marked: true });
    expect(verify.mock.calls[0][0]).toMatchObject({ taskId: "task-7", folderId: "10", filesSelected: false, accountId: "7" });
    expect(h.deleted).toHaveBeenCalledOnce();
});

it("cannot promote an imported history item to a bound attempt by checking it twice", async () => {
    const h = cloud();
    const original = h.queue.settings.snapshot;
    h.queue.settings.snapshot = () => ({ ...original(), oneOneFiveOfflineFolderId: "10" });
    const item = { ...h.history, filesSelected: false, accountId: "7", accountBinding: "forged" };
    for (let i = 0; i < 2; i++) expect(await h.queue.reverify(item, { scope: h.scope })).toMatchObject({ marked: false });
    expect(h.deleted).not.toHaveBeenCalled();
    expect(h.renamed).not.toHaveBeenCalled();
    expect(h.marked).not.toHaveBeenCalled();
});

it("never accepts a hot cached account for a positive result without cleanup", async () => {
    const h = cloud();
    await h.offline.getAccountIdentity("one115");
    h.account.id = "8";
    const result = await h.queue.enqueue({ ...payload, accountId: "7", filesSelected: true }, movie);
    expect(result).toMatchObject({ status: "unverified", code: "ACCOUNT_CHANGED" });
    expect(h.deleted).not.toHaveBeenCalled();
    expect(h.renamed).not.toHaveBeenCalled();
    expect(h.marked).not.toHaveBeenCalled();
});

it("never grants cleanup when old history omits the selection flag even with a local receipt", async () => {
    const h = cloud();
    await h.queue.history.remember({ ...payload, accountId: "7", taskId: "task-7", folderId: "10", filesSelected: false });
    expect(await h.queue.reverify(h.history, { scope: h.scope })).toMatchObject({ status: "verified", marked: false });
    expect(h.deleted).not.toHaveBeenCalled();
    expect(h.renamed).not.toHaveBeenCalled();
    expect(h.marked).not.toHaveBeenCalled();
});

it("rejects an explicitly foreign payload before writing any queue or attempt", async () => {
    const h = setup();
    await expect(h.queue.enqueue({ ...payload, origin: "https://other.example" }, movie)).rejects.toThrow(/来源/);
    expect(h.storage.data.size).toBe(0);
    expect(h.verify.afterSubmit).not.toHaveBeenCalled();
});

it("migrates untagged origin-local jobs read-only and resolves only the same site's listeners", async () => {
    const local = new Map(), legacy = "jhs_115_verify_queue_v1";
    const localStorage = { getItem: k => local.get(k), setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k) };
    const a = setup(null, { localStorage });
    a.verify.afterSubmit.mockResolvedValueOnce({ status: "pending", code: "WAIT_TASK", nextPollAt: Date.now() + 100000 });
    const first = a.queue.enqueue(payload, movie);
    await vi.waitFor(() => expect(a.queue.listPending()[0].code).toBe("WAIT_TASK"));
    a.scope.dispose();
    await first;
    const [item] = JSON.parse(local.get(key));
    delete item.origin;
    item.nextPollAt = Date.now();
    local.set(legacy, JSON.stringify([item]));
    local.delete(key);
    const b = setup(null, { localStorage });
    await vi.waitFor(() => expect(b.verify.afterSubmit).toHaveBeenCalledOnce());
    expect(b.verify.afterSubmit.mock.calls[0][0]).toMatchObject({ readOnly: true, origin: "local" });
    expect(b.state.patch).not.toHaveBeenCalled();
    expect(local.has(legacy)).toBe(false);
});
