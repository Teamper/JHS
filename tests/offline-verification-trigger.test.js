// @vitest-environment jsdom

import { webcrypto } from "node:crypto";
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedOfflineController } from "../src/features/external-bridge/unified-offline-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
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
    const state = { appendOfflineHistory: vi.fn(async (record) => { history.push(record); }) };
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
        $, scope, controller, offline, verify, notifications, state, history, diagnostics, ui,
        isLockHeld: () => lockHeld,
        submit: (target = resource) => controller.submitResource({}, target, $("button.jhs-offline-btn"), { carNum: "ABC-123" }),
    };
}

describe("115 post-submit verification trigger", () => {
    it("fires verify.afterSubmit asynchronously after 115 submission without blocking the lock or receipt/confirm", async () => {
        const pending = deferred();
        let lockDuringVerify = null;
        const h = setup({
            afterSubmitImpl: () => {
                lockDuringVerify = h.isLockHeld();
                return pending.promise;
            },
        });

        await h.submit();
        expect(h.notifications.ok).toHaveBeenCalledWith("115 离线离线任务已创建".replace("离线离线", "离线"));
        expect(h.ui.confirm).toHaveBeenCalledOnce();
        expect(h.history).toHaveLength(1);
        expect(h.verify.afterSubmit).toHaveBeenCalledOnce();
        expect(lockDuringVerify).toBe(false);

        const [payload, options] = h.verify.afterSubmit.mock.calls[0];
        expect(payload).toEqual({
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
    });

    it.each([
        ["undersized", { status: "undersized", removedTask: true, removedFileCount: 1 }, "error", "已移除任务"],
        ["failed", { status: "failed", removedTask: true, removedFileCount: 0 }, "error", "已移除任务"],
        ["unverified", { status: "unverified", removedTask: false, removedFileCount: 0 }, "info", "请前往云盘确认"],
    ])("surfaces concise non-blocking notification for %s outcome", async (_name, outcome, method, expectedText) => {
        const h = setup({ afterSubmitImpl: async () => outcome });
        await h.submit();
        await vi.waitFor(() => expect(h.notifications[method]).toHaveBeenCalledOnce());
        expect(h.notifications[method]).toHaveBeenCalledWith(expect.stringContaining(expectedText));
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
