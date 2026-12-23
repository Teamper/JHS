// @vitest-environment jsdom

import { webcrypto } from "node:crypto";
import chain from "./fixtures/integrations/one115/verification-chain.json";
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedOfflineController } from "../src/features/external-bridge/unified-offline-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { OfflineService } from "../src/services/offline-service.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { recent115Verification } from "../src/core/one115-verification-diagnostic.js";
import { OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { JhsError } from "../src/core/jhs-error.js";

const resource = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
const scopes = [];

afterEach(() => {
    while (scopes.length) scopes.pop().dispose();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

function deferred() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}

function setup({
    providerId = "115",
    verifySetting = true,
    folderId = "999",
    submitResult = { success: true, taskId: "task-101" },
    afterSubmitImpl = async () => ({ status: "verified", code: "OK", largestVideoBytes: 2_000_000_000, removedTask: false, removedFileCount: 2 }),
    omitVerify = false,
} = {}) {
    Object.defineProperty(window, "crypto", { configurable: true, value: webcrypto });
    window.TextEncoder = TextEncoder;
    document.body.innerHTML = '<button class="jhs-offline-btn">离线</button>';
    const $ = jqueryFactory;
    const scope = new LifecycleScope("verify-trigger-test");
    scopes.push(scope);

    const settings = {
        enable123Offline: providerId === "123",
        enable115Offline: providerId === "115",
        offlineProviderMode: providerId,
        enable115OfflineVerify: verifySetting,
        oneOneFiveOfflineFolderId: folderId,
    };

    const offline = {
        getIntegrationHomeUrl: () => "https://115.com",
        getAccountIdentity: vi.fn(async () => ({ accountId: "12345" })),
        submitWithIntegration: vi.fn(async () => submitResult),
    };
    const verify = omitVerify ? undefined : { afterSubmit: vi.fn(afterSubmitImpl) };
    const notifications = { ok: vi.fn(), error: vi.fn(), info: vi.fn() };
    const history = [];
    const state = { patch: vi.fn(), appendOfflineHistory: vi.fn(async (record) => { history.push(record); }) };
    const diagnostics = { recordError: vi.fn() };

    let lockHeld = false;
    const locks = {
        request: vi.fn(async (_name, _opts, action) => {
            lockHeld = true;
            try { return await action({}); }
            finally { lockHeld = false; }
        }),
    };
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: locks });

    const ui = { jquery: $, confirm: vi.fn(), getOwningLayerIndex: () => null };
    const controller = new UnifiedOfflineController({
        document, window, route: "detail", site: "javdb",
        hostAdapter: { site: "javdb", locateListItems: () => [], readMovieRef: () => ({ carNum: "ABC-123" }) },
        offline, verify, state, settings: { snapshot: () => settings }, scope,
        pan123Credential: { getStoredToken: async () => "token-123" },
        dialog: { open: vi.fn(), close: vi.fn() },
        ui, notifications, diagnostics,
    });
    controller.registerProviders();

    return {
        $, scope, controller, offline, verify, notifications, state, history, diagnostics, ui, settings,
        isLockHeld: () => lockHeld,
        submit: (target = resource) => controller.submitResource({}, target, $("button.jhs-offline-btn"), { carNum: "ABC-123" }),
    };
}

describe("115 post-submit verification trigger", () => {
    it("uses the initiating detail code for an opaque ED2K file and marks only after rename", async () => {
        const h = setup({ submitResult: { success: true, accountId: "7", taskId: "5" } });
        const url = "ed2k://|file|video.mp4|157286400|" + "b".repeat(32) + "|/";
        const file = { fileId: "101", folderId: "999", name: "video.mp4", size: 157286400 };
        const adapter = {
            listTasks: async () => ({ items: [{ taskId: "5", resourceUrl: url, statusCode: 2, parentId: "999", directoryId: "101" }] }),
            getAccountIdentity: async () => ({ accountId: "7" }),
            listDirectory: async () => ({ items: [file], total: 1, nextOffset: 1, hasMore: false }),
            renameFile: vi.fn(async () => ({ success: true })),
        };
        const service = new OfflineService({ getAdapter: () => adapter });
        h.settings.oneOneFiveRenameTemplate = "${code}";
        h.controller.verify = service.createVerifier(h.controller.settings, new OneOneFiveMatchService(service));
        h.controller.hostAdapter.readMovieInfo = () => ({ carNum: "MSFH-011" });
        await h.controller.submitResource({}, url, h.$("button.jhs-offline-btn"));
        await vi.waitFor(() => expect(h.state.patch).toHaveBeenCalledOnce());
        expect(adapter.renameFile).toHaveBeenCalledWith("101", "MSFH-011.mp4", expect.objectContaining({ expectedName: "video.mp4" }));
        expect(adapter.renameFile.mock.invocationCallOrder[0]).toBeLessThan(h.state.patch.mock.invocationCallOrder[0]);
        expect(h.state.patch).toHaveBeenCalledWith("MSFH-011", { downloaded: true }, expect.any(Object));
        expect(h.ui.confirm).not.toHaveBeenCalled();
    });

    it("uses the signed submission account and ED2K evidence without a submission session", async () => {
        const h = setup({ submitResult: { success: true, accountId: "7", taskId: "5" } });
        await h.submit("ed2k://|file|ABC-123.mkv|157286400|" + "b".repeat(32) + "|/");
        expect(h.verify.afterSubmit.mock.calls[0][0]).toMatchObject({
            accountId: "7", taskId: "5", infoHash: "B".repeat(32), ed2kSize: 157286400,
        });
        expect(JSON.stringify(h.history)).not.toContain('"accountId"');
    });

    it("fires verify.afterSubmit asynchronously after 115 submission without prompting or marking until verified", async () => {
        const pending = deferred();
        let lockDuringVerify = null;
        const h = setup({
            afterSubmitImpl: () => {
                lockDuringVerify = h.isLockHeld();
                return pending.promise;
            },
        });

        await h.submit();
        expect(h.notifications.ok).toHaveBeenCalledWith("ABC-123 · 115 离线任务已创建，正在核验（请保持页面打开）");
        expect(h.ui.confirm).not.toHaveBeenCalled();
        expect(h.state.patch).not.toHaveBeenCalled();
        expect(h.history).toHaveLength(1);
        expect(h.verify.afterSubmit).toHaveBeenCalledOnce();
        expect(lockDuringVerify).toBe(false);

        const [payload, options] = h.verify.afterSubmit.mock.calls[0];
        expect(payload).toEqual({
            attemptId: h.history[0].id,
            taskId: "task-101",
            infoHash: "0123456789ABCDEF0123456789ABCDEF01234567",
            accountId: undefined,
            folderId: "999",
            carNum: "ABC-123",
        });
        expect(options.scope).toBeInstanceOf(LifecycleScope);
        expect(options.scope).not.toBe(h.scope);
        expect(options.scope.disposed).toBe(false);

        pending.resolve({ status: "verified", code: "OK", largestVideoBytes: 2_000_000_000, removedTask: false, removedFileCount: 2 });
        await vi.waitFor(() => expect(h.notifications.ok).toHaveBeenCalledTimes(2));
        expect(h.notifications.ok).toHaveBeenLastCalledWith(expect.stringContaining("已清理 2 个文件"));
        expect(options.scope.disposed).toBe(true);
        expect(h.ui.confirm).not.toHaveBeenCalled();
        expect(h.state.patch).toHaveBeenCalledExactlyOnceWith("ABC-123", { downloaded: true }, expect.any(Object));
    });

    it.each([
        ["pending", { status: "pending" }, "info", "核验超时"],
        ["undersized", { status: "undersized", removedTask: true, removedFileCount: 1 }, "error", "已移除任务"],
        ["failed", { status: "failed", removedTask: true, removedFileCount: 0 }, "error", "已移除任务"],
        ["unverified", { status: "unverified", removedTask: false, removedFileCount: 0 }, "info", "请前往云盘确认"],
    ])("surfaces concise non-blocking notification for %s outcome", async (_name, outcome, method, expectedText) => {
        const h = setup({ afterSubmitImpl: async () => outcome });
        await h.submit();
        await vi.waitFor(() => expect(h.notifications[method]).toHaveBeenCalledOnce());
        expect(h.notifications[method]).toHaveBeenCalledWith(expect.stringContaining(expectedText));
        expect(h.ui.confirm).not.toHaveBeenCalled();
        expect(h.state.patch).not.toHaveBeenCalled();
    });

    it("silently ignores disabled and ABORTED outcomes and aborts when controller scope disposes", async () => {
        const disabled = setup({ afterSubmitImpl: async () => ({ status: "disabled" }) });
        await disabled.submit();
        await Promise.resolve();
        expect(disabled.notifications.ok).toHaveBeenCalledOnce();
        expect(disabled.notifications.error).not.toHaveBeenCalled();
        expect(disabled.notifications.info).not.toHaveBeenCalled();

        const aborted = setup({ afterSubmitImpl: async () => { throw new JhsError("ABORTED", "cancelled"); } });
        await aborted.submit();
        await Promise.resolve();
        expect(aborted.notifications.error).not.toHaveBeenCalled();
        expect(aborted.diagnostics.recordError).not.toHaveBeenCalled();

        const pending = deferred();
        const disposed = setup({ afterSubmitImpl: () => pending.promise });
        await disposed.submit();
        const verifyScope = disposed.verify.afterSubmit.mock.calls[0][1].scope;
        disposed.scope.dispose();
        expect(verifyScope.disposed).toBe(true);
        pending.resolve({ status: "verified", removedFileCount: 1 });
        await Promise.resolve();
        expect(disposed.notifications.ok).toHaveBeenCalledOnce();
    });

    it("skips verification for 123pan, TASK_EXISTS, disabled setting, or missing verify service", async () => {
        const pan123 = setup({ providerId: "123", verifySetting: true });
        await pan123.submit();
        expect(pan123.verify.afterSubmit).not.toHaveBeenCalled();

        const verifyOff = setup({ providerId: "115", verifySetting: false });
        await verifyOff.submit();
        expect(verifyOff.verify.afterSubmit).not.toHaveBeenCalled();
        expect(verifyOff.ui.confirm).toHaveBeenCalledOnce();
        expect(pan123.ui.confirm).toHaveBeenCalledOnce();

        const exists = setup({
            providerId: "115",
            verifySetting: true,
        });
        exists.offline.submitWithIntegration.mockRejectedValueOnce(new JhsError("TASK_EXISTS", "任务已存在"));
        await exists.submit();
        expect(exists.verify.afterSubmit).not.toHaveBeenCalled();

        const noService = setup({ providerId: "115", verifySetting: true, omitVerify: true });
        await expect(noService.submit()).resolves.toBeUndefined();
    });
});

describe("115 file selection and dispatch guards", () => {
    function withSelection(providerId = "115") {
        const h = setup({ providerId, verifySetting: false });
        const settings = h.controller.settings.snapshot();
        settings.enable115OfflineFileSelection = true;
        h.controller.settings = Object.assign(new EventTarget(), { snapshot: () => settings });
        h.controller.dialog.open.mockImplementation(options => {
            options.success(null, 1);
            return 1;
        });
        return { ...h, settings };
    }

    it("cancels the metadata consumer on disable without recording a task", async () => {
        const h = withSelection();
        const deferredFiles = deferred();
        h.offline.load115OfflineFiles = vi.fn(() => deferredFiles.promise);
        const submit = h.submit();
        await vi.waitFor(() => expect(h.controller.dialog.open).toHaveBeenCalledOnce());
        expect(h.isLockHeld()).toBe(false);
        document.querySelector(".jhs-115-offline-files__online-btn").click();
        const { scope } = h.offline.load115OfflineFiles.mock.calls[0][1];
        h.settings.enable115OfflineFileSelection = false;
        h.controller.settings.dispatchEvent(new Event("settings.changed"));
        await submit;
        expect(scope.signal.aborted).toBe(true);
        expect(h.controller.dialog.close).toHaveBeenCalledOnce();
        deferredFiles.resolve([{ index: 0, name: "late.mp4", size: 10, recommended: true }]);
        await Promise.resolve();
        expect(h.offline.submitWithIntegration).not.toHaveBeenCalled();
        expect(h.history).toEqual([]);
    });

    it("forwards manual selection to verification without persisting filenames in history", async () => {
        const h = withSelection();
        h.settings.enable115OfflineVerify = true;
        const selection = {
            infoHash: resource.slice(-40).toUpperCase(), indices: [0],
            files: [{ index: 0, name: "user-selected.txt", size: 2, recommended: false }],
        };
        h.controller.choose115Files = vi.fn(async () => selection);
        await h.submit();
        expect(h.offline.submitWithIntegration.mock.calls[0][2].selection).toEqual(selection);
        expect(h.verify.afterSubmit.mock.calls[0][0].filesSelected).toBe(true);
        expect(JSON.stringify(h.history)).not.toContain("user-selected.txt");
    });

    it("aborts a whole-task dispatch if selection was enabled during login", async () => {
        const h = withSelection();
        h.settings.enable115OfflineFileSelection = false;
        h.offline.submitWithIntegration.mockImplementationOnce(async (_id, _url, options) => {
            h.settings.enable115OfflineFileSelection = true;
            options.onMutationDispatch();
        });
        await h.submit();
        expect(h.history).toEqual([]);
        expect(h.ui.confirm).not.toHaveBeenCalled();
        expect(h.diagnostics.recordError).not.toHaveBeenCalled();
    });

    it("rejects ambiguous magnets without offering to send either hash", async () => {
        const h = withSelection();
        await h.submit(resource + "&xt=urn:btih:" + "F".repeat(40));
        expect(h.controller.dialog.open).not.toHaveBeenCalled();
        expect(h.offline.submitWithIntegration).not.toHaveBeenCalled();
        expect(h.history).toEqual([]);
    });

    it.each([["123", resource], ["115", "ed2k://|file|video.mp4|123|" + "f".repeat(32) + "|/"]])(
        "keeps other submission paths unchanged for %s", async (provider, url) => {
            const h = withSelection(provider);
            await h.submit(url);
            expect(h.controller.dialog.open).not.toHaveBeenCalled();
            expect(h.offline.submitWithIntegration).toHaveBeenCalledOnce();
            expect(h.offline.submitWithIntegration.mock.calls[0][2]).not.toHaveProperty("selection");
        });
});

describe("list-owned 115 verification", () => {
    function pair() {
        const list = setup();
        const detail = setup({ submitResult: { success: true, accountId: "7", taskId: "5" } });
        const messages = [];
        const values = new Map();
        const storage = {
            listenValue: vi.fn((key, listener) => { storage.receive = listener; return 0; }),
            unlistenValue: vi.fn(),
            getValue: key => values.get(key),
            setValue: (key, value) => { values.set(key, value); messages.push(() => storage.receive(key, undefined, value, true)); },
            removeValue: key => values.delete(key),
        };
        Object.assign(list.controller, { route: "list", storage });
        const frame = document.createElement("iframe");
        document.body.append(frame);
        Object.assign(detail.controller, { window: frame.contentWindow, storage });
        list.controller.start();
        return { list, detail, frame, messages, values, storage };
    }

    it("finishes ED2K verification and rename on the list after the initiating frame disappears", async () => {
        const { list, detail, frame, messages, values, storage } = pair();
        const url = "ed2k://|file|video.mp4|157286400|" + "b".repeat(32) + "|/";
        const adapter = {
            listTasks: async () => ({ items: [{ taskId: "5", resourceUrl: url, statusCode: 2, parentId: "999", directoryId: "101" }] }),
            getAccountIdentity: async () => ({ accountId: "7" }),
            listDirectory: async () => ({ items: [{ fileId: "101", folderId: "999", name: "video.mp4", size: 157286400 }], total: 1, nextOffset: 1, hasMore: false }),
            renameFile: vi.fn(async () => ({ success: true })),
        };
        const service = new OfflineService({ getAdapter: () => adapter });
        list.settings.oneOneFiveRenameTemplate = "${code}";
        list.controller.verify = service.createVerifier(list.controller.settings, new OneOneFiveMatchService(service));
        await detail.submit(url);
        expect(messages).toHaveLength(1);
        expect([...values.values()][0]).not.toContain("ed2k://");
        detail.controller.dispose();
        frame.remove();
        list.controller.hostAdapter.readMovieInfo = () => ({ carNum: "OTHER-789" });
        messages[0]();
        messages[0](); // A replayed manager notification must not start a second job.
        await vi.waitFor(() => expect(list.state.patch).toHaveBeenCalledOnce());
        expect(list.state.patch.mock.calls[0][0]).toBe("ABC-123");
        expect(adapter.renameFile).toHaveBeenCalledExactlyOnceWith("101", "ABC-123.mp4", expect.anything());
        expect(values.size).toBe(0);
        expect(detail.verify.afterSubmit).not.toHaveBeenCalled();
        expect(list.offline.submitWithIntegration).not.toHaveBeenCalled();
        list.controller.dispose();
        expect(storage.unlistenValue).toHaveBeenCalledWith(0);
    });

    it("ignores delivery after the owner is disposed", async () => {
        const { list, detail, messages } = pair();
        await detail.submit();
        list.controller.dispose();
        messages[0]();
        messages[0](); // A replayed manager notification must not start a second job.
        expect(list.verify.afterSubmit).not.toHaveBeenCalled();
        expect(list.state.patch).not.toHaveBeenCalled();
    });

    it("falls back to local verification when no listener is available", async () => {
        const { list, detail, messages } = pair();
        list.controller.dispose();
        await detail.submit();
        expect(messages).toHaveLength(0);
        expect(detail.verify.afterSubmit).toHaveBeenCalledOnce();
    });

    it("queues multiple rapid handoffs via per-task keys without overwriting and drains on visibilitychange", async () => {
        const list = setup();
        const detail = setup({ submitResult: { success: true, accountId: "7", taskId: "5" } });
        const values = new Map();
        const listeners = new Map();
        const storage = {
            listenValue: vi.fn((key, listener) => {
                listeners.set(key, listener);
                return key;
            }),
            unlistenValue: vi.fn((id) => listeners.delete(id)),
            getValue: (key) => values.get(key),
            setValue: (key, value) => {
                values.set(key, value);
                const listener = listeners.get(key);
                if (listener) listener(key, undefined, value, true);
            },
            removeValue: (key) => values.delete(key),
            listValues: () => [...values.keys()],
        };
        const received = [];
        list.controller.verify.afterSubmit = vi.fn(async (payload) => {
            received.push(payload.carNum);
            return { status: "verified", marked: true };
        });
        Object.assign(list.controller, { route: "list", storage });
        const frame = document.createElement("iframe");
        document.body.append(frame);
        Object.assign(detail.controller, { window: frame.contentWindow, storage });
        list.controller.start();

        // Simulate two rapid submissions back-to-back before drain notifications are processed.
        const owner = document.documentElement.getAttribute("data-jhs-115-owner");
        expect(owner).toMatch(/^[a-f0-9-]{36}$/i);
        const origSetValue = storage.setValue;
        const deferredNotifies = [];
        storage.setValue = (key, value) => {
            values.set(key, value);
            if (key.endsWith(".notify")) deferredNotifies.push(() => listeners.get(key)?.(key, undefined, value, true));
        };
        const btn1 = detail.$('<button class="jhs-offline-btn">离线</button>').appendTo(document.body);
        const btn2 = detail.$('<button class="jhs-offline-btn">离线</button>').appendTo(document.body);
        await detail.controller.submitResource({}, "magnet:?xt=urn:btih:" + "1".repeat(40), btn1, { carNum: "AAA-111" });
        await detail.controller.submitResource({}, "magnet:?xt=urn:btih:" + "2".repeat(40), btn2, { carNum: "BBB-222" });
        expect([...values.keys()].filter(k => k.includes(".item.")).length).toBe(2);

        // Drain via visibilitychange (no notify fired yet).
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.waitFor(() => expect([...received].sort()).toEqual(["AAA-111", "BBB-222"]));
        expect([...values.keys()].filter(k => k.includes(".item.")).length).toBe(0);

        // Replaying deferred notifies must be idempotent.
        for (const fire of deferredNotifies) fire();
        await Promise.resolve();
        expect([...received].sort()).toEqual(["AAA-111", "BBB-222"]);

        // Dispose removes owner attribute and notify key.
        storage.setValue = origSetValue;
        list.controller.dispose();
        expect(document.documentElement.getAttribute("data-jhs-115-owner")).toBeNull();
        expect(values.size).toBe(0);
    });
});

describe("115 submission through local state using the real provider and services", () => {
    it.each(["ed2k", "magnet", "stale readback", "account switched", "mark failed"])("%s", async scenario => {
        const h = setup();
        const ed2k = scenario === "ed2k";
        const link = ed2k ? "ed2k://|file|original.mp4|157286400|" + "b".repeat(32) + "|/" : resource;
        const task = { ...chain.task, url: link };
        const calls = [];
        let name = chain.details.data[0].file_name;
        const adapter = createOne115Adapter({ request: async ({ url, body, onDispatch }) => {
            const endpoint = new URL(url);
            const step = endpoint.searchParams.get("ac") || endpoint.pathname;
            calls.push(step);
            onDispatch?.();
            if (step === "space") return { data: chain.sign };
            if (step === "/offine/downpath") return { data: scenario === "account switched" && calls.includes("task_lists")
                ? { state: true, data: [{ user_id: "8" }] } : chain.paths };
            if (step === "add_task_url") {
                expect(new URLSearchParams(body).get("url")).toBe(link);
                return { data: chain.submission };
            }
            if (step === "task_lists") return { data: endpoint.searchParams.get("page") === "1"
                ? chain.firstPage : { state: true, tasks: [task], page_count: 2 } };
            if (step === "/files") return { data: endpoint.searchParams.get("cid") === "999" ? chain.folder : { state: false } };
            if (step === "/files/file") return { data: { state: true, data: [{ ...chain.details.data[0], file_name: name }] } };
            if (step === "/files/edit") {
                expect(Object.fromEntries(new URLSearchParams(body))).toEqual({ fid: "101", file_name: "ABC-123.mp4" });
                if (scenario !== "stale readback") name = new URLSearchParams(body).get("file_name");
                return { data: { state: true } };
            }
            throw new Error("Unexpected request " + step);
        } });
        const offline = new OfflineService({ getAdapter: () => adapter });
        Object.assign(h.settings, { oneOneFiveRenameTemplate: "${code}", enable115CleanupJunkFiles: true });
        h.controller.offline = offline;
        h.controller.verify = offline.createVerifier(h.controller.settings, new OneOneFiveMatchService(offline));
        h.state.appendOfflineHistory.mockImplementation(async record => {
            h.history.push(record);
            document.querySelector(".jhs-offline-btn").remove();
        });
        h.state.patch.mockImplementation(async () => {
            calls.push("mark");
            if (scenario === "mark failed") throw new Error("state write failed");
        });
        await h.submit(link);
        const status = () => offline.getVerificationStatus(h.history[0].id);
        await vi.waitFor(() => expect(status()?.code).toBe(scenario === "account switched" ? "ACCOUNT_CHANGED" : "VERIFIED"), { timeout: 5000 });
        expect(calls.filter(step => step === "add_task_url")).toHaveLength(1);
        expect(calls.filter(step => step === "task_lists")).toHaveLength(2);
        expect(calls).not.toContain("/rb/delete");
        expect(h.ui.confirm).not.toHaveBeenCalled();
        if (scenario === "account switched") {
            expect(h.state.patch).not.toHaveBeenCalled();
            expect(calls).not.toContain("/files/edit");
            return;
        }
        expect(calls.filter(step => step === "/files/edit")).toHaveLength(1);
        const afterEdit = calls.slice(calls.lastIndexOf("/files/edit") + 1);
        const expectedReadbacks = scenario === "stale readback"
            ? ["/files/file", "/offine/downpath", "/files/file", "/offine/downpath", "/files/file", "/offine/downpath", "/files/file", "/offine/downpath"]
            : ["/files/file", "/offine/downpath"];
        expect(afterEdit).toEqual([...expectedReadbacks, "mark"]);
        expect(h.state.patch).toHaveBeenCalledOnce();
        const expected = { marked: scenario !== "mark failed", renameCode: scenario === "stale readback" ? "UNCONFIRMED" : "RENAMED" };
        expect(status()).toMatchObject(expected);
        expect(recent115Verification(ed2k ? "ed2k" : "magnet")).toMatchObject(expected);
    });
});
