import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedOfflineController } from "../src/features/external-bridge/unified-offline-controller.js";
import { OfflineSubmissionReceiptService } from "../src/services/offline-submission-receipt-service.js";
import { OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { OfflineService } from "../src/services/offline-service.js";
import { HttpService } from "../src/services/http-service.js";
import { ExternalUrlPolicy } from "../src/services/external-url-policy.js";
import { UserscriptHttpAdapter } from "../src/platform/userscript/userscript-http-adapter.js";
import { createIntegrationRequestFacade } from "../src/app/integration-registry.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import panManifest, { createPan123Adapter } from "../src/integrations/pan123/manifest.js";
import oneManifest, { createOne115Adapter } from "../src/integrations/one115/manifest.js";

const resource = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789";
const downloadPaths = JSON.parse(readFileSync(new URL("./fixtures/integrations/one115/download-paths.json", import.meta.url), "utf8"));
const offlineSign = JSON.parse(readFileSync(new URL("./fixtures/integrations/one115/offline-sign.json", import.meta.url), "utf8"));
const contexts = [];
afterEach(() => { for (const c of contexts.splice(0)) { c.scope.dispose(); c.dom.window.close(); } });

function setup(providerId = "123", outcomes = ["timeout", "success"]) {
    const dom = new JSDOM('<button class="jhs-offline-btn">离线</button>', { url: "https://javdb.example/v/abc-1" });
    Object.defineProperty(dom.window, "crypto", { value: webcrypto });
    dom.window.TextEncoder = TextEncoder;
    const schedule = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 1500 ? 0 : ms, ...args);
    const $ = jqueryFactory(dom.window), history = [], mutationRequests = [], requests = [];
    const settings = { enable123Offline: providerId === "123", enable115Offline: providerId === "115", offlineProviderMode: providerId };
    const scope = new LifecycleScope("test:offline-outcome"), receipts = new OfflineSubmissionReceiptService(dom.window.localStorage);
    const pendingCallbacks = [], beforeMutation = vi.fn(), preparation = { failure: null };
    const preparePayload = (url) => {
        if (providerId === "123") return { code: 0, data: { list: [{ id: 42, files: [{ id: 101, size: 100 }] }] } };
        return new URL(url).pathname === "/offine/downpath" ? downloadPaths : offlineSign;
    };
    const gm = vi.fn(options => {
        requests.push(options);
        const isMutation = options.url.includes("/task/submit") || options.url.includes("ac=add_task_url") || options.url.includes("ac=add_task_bt");
        if (isMutation) mutationRequests.push(options);
        const outcome = isMutation ? outcomes.shift() : preparation.failure || "prepare";
        queueMicrotask(() => {
            if (outcome === "held") { pendingCallbacks.push(options); return; }
            if (outcome === "timeout") return options.ontimeout();
            if (outcome === "network") return options.onerror(new Error("connection lost"));
            if (outcome === "abort") return options.onabort();
            if (!isMutation && beforeMutation.mock.calls.length === 0) beforeMutation();
            const payload = typeof outcome === "object" ? outcome : outcome === "prepare"
                ? preparePayload(options.url)
                : outcome === "refused" ? providerId === "123" ? { code: 500, message: "quota exceeded" } : { state: false, error_msg: "quota exceeded" }
                : outcome === "exists" ? { state: false, error_msg: "该任务已存在" }
                : providerId === "123" ? { code: 0 } : { state: true, task_id: "task" };
            options.onload({ status: outcome === "server-error" ? 503 : 200, response: outcome === "malformed" ? "not-json" : payload, responseText: outcome === "malformed" ? "not-json" : JSON.stringify(payload), finalUrl: options.url });
        });
        return { abort() {} };
    });
    const http = new HttpService(new UserscriptHttpAdapter(gm, null), new ExternalUrlPolicy(), { settings: { snapshot: () => settings } });
    const facade = createIntegrationRequestFacade(http, providerId === "123" ? panManifest : oneManifest);
    const adapter = providerId === "123" ? createPan123Adapter(facade) : createOne115Adapter(facade);
    const offline = new OfflineService({ getAdapter: () => adapter });
    offline.listDirectory = vi.fn(async (_provider, directoryId) => ({ directoryId }));
    let lockHeld = false;
    const locks = { request: vi.fn(async (_key, _options, action) => {
        if (lockHeld) return action(null);
        lockHeld = true;
        try { return await action({}); } finally { lockHeld = false; }
    }) };
    Object.defineProperty(dom.window.navigator, "locks", { value: locks });
    const notices = { ok: vi.fn(), error: vi.fn(), info: vi.fn() }, dialogs = [];
    const dialog = {
        open: vi.fn(options => { options.content = $(options.content); dialogs.push(options); options.content.appendTo(dom.window.document.body); return dialogs.length; }),
        close: vi.fn(id => { dialogs[id - 1]?.content.remove(); dialogs[id - 1]?.end(); }),
    };
    const state = { appendOfflineHistory: vi.fn(async record => { expect(lockHeld).toBe(true); history.push(record); }) };
    const plugin = new UnifiedOfflineController({
        window: dom.window, document: dom.window.document, route: "detail", site: "javdb",
        hostAdapter: { site: "javdb", locateListItems: () => [], readMovieRef: () => ({ carNum: "ABC-1" }) },
        offline, submissionReceipts: receipts, state, settings: { snapshot: () => settings }, scope,
        pan123Credential: { getStoredToken: async () => "synthetic-token" }, dialog,
        ui: { jquery: $, confirm: vi.fn(), getOwningLayerIndex: () => null }, notifications: notices, diagnostics: { recordError: vi.fn() },
    });
    plugin.registerProviders();
    const context = { plugin, dom, $, scope, receipts, history, state, notices, dialogs, settings, mutationRequests, requests, pendingCallbacks, beforeMutation, preparation, locks,
        submit: retryOf => plugin.submitResource({}, resource, $("button.jhs-offline-btn"), { carNum: "ABC-1" }, retryOf),
        key: () => plugin.getSubmissionReceiptKey(resource, providerId),
    };
    contexts.push(context);
    return context;
}

describe("offline mutation outcomes through the real transport boundary", () => {
    it("keys equivalent magnets by normalized info hash and suppresses a concurrent duplicate", async () => {
        const c = setup("115", ["held"]);
        const hex = `magnet:?xt=urn:btih:${"0".repeat(40)}`;
        const base32 = `MAGNET:?dn=another&xt=urn:btih:${"A".repeat(32)}&tr=udp%3A%2F%2Ftracker.example`;
        expect(await c.plugin.getSubmissionLockName(base32)).toBe(await c.plugin.getSubmissionLockName(hex));
        expect(await c.plugin.getSubmissionReceiptKey(base32)).toBe(await c.plugin.getSubmissionReceiptKey(hex));
        const pending = c.submit();
        await vi.waitFor(() => expect(c.pendingCallbacks).toHaveLength(1));
        const second = c.$("<button>离线</button>").appendTo(c.dom.window.document.body);
        await c.plugin.submitResource({}, resource + "&dn=another", second, { carNum: "ABC-1" });
        expect(c.mutationRequests).toHaveLength(1);
        c.pendingCallbacks[0].ontimeout();
        await pending;
    });

    it("verifies and promotes a pending receipt stored under the legacy raw URL key", async () => {
        const c = setup("115");
        const original = resource + "&dn=old title";
        const legacy = "jhs_offline_receipt_v1:" + await c.plugin.getSubmissionDigest(original);
        c.receipts.write(legacy, "pending", { attemptId: "old", providerId: "115" });
        c.plugin.offline.listTasks = vi.fn(async () => ({ total: 1, items: [{ id: new URL(resource).searchParams.get("xt").slice("urn:btih:".length) }] }));
        c.state.confirmOfflineSubmission = vi.fn(async () => true);
        await expect(c.plugin.checkPendingSubmission(original, c.scope, "old")).resolves.toMatchObject({ found: true });
        expect(c.state.confirmOfflineSubmission).toHaveBeenCalledWith(expect.objectContaining({ attemptId: "old", providerId: "115", resource: original }));
        expect(c.receipts.read(await c.key(), 1000)).toMatchObject({ state: "submitted", attemptId: "old" });
        expect(c.receipts.getRaw(legacy)).toBeNull();
    });

    it.each([
        ["115", "123", "pending", "canonical"],
        ["115", "123", "submitted", "raw"],
        ["123", "115", "pending", "raw"],
        ["123", "115", "submitted", "scoped"],
    ])("submits to %s without touching another %s %s receipt (%s)", async (target, other, state, format) => {
        const c = setup(target, ["success"]);
        const url = resource + "&dn=original";
        const oldKey = format === "raw" ? "jhs_offline_receipt_v1:" + await c.plugin.getSubmissionDigest(url)
            : await c.plugin.getSubmissionReceiptKey(url, format === "scoped" ? other : undefined);
        c.receipts.write(oldKey, state, { providerId: other, attemptId: "old" });
        const oldRaw = c.receipts.getRaw(oldKey);
        const provider = c.plugin.registry.providers.get(other);
        const wrongSubmit = vi.spyOn(provider, "submit");
        const confirm = vi.spyOn(c.plugin, "confirmRetry").mockResolvedValue(false);
        c.settings["enable" + other + "Offline"] = true;
        await c.plugin.submitResource({}, url, c.$("button"), { carNum: "ABC-1" });
        expect(confirm).not.toHaveBeenCalled();
        expect(wrongSubmit).not.toHaveBeenCalled();
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.history).toMatchObject([{ providerId: target, status: "submitted" }]);
        expect(c.receipts.getRaw(oldKey)).toBe(oldRaw);
        expect(c.receipts.read(await c.key(), 60000)).toMatchObject({ providerId: target, state: "submitted" });
        c.$("button").removeClass("loading");
        await c.submit();
        expect(confirm).toHaveBeenCalledExactlyOnceWith(c.plugin.registry.providers.get(target), false);
        expect(c.mutationRequests).toHaveLength(1);
    });

    it.each(["123", "115"])("creates a fresh %s attempt only after explaining a missing legacy account", async providerId => {
        const c = setup(providerId, ["success"]);
        const legacy = await c.plugin.getSubmissionReceiptKey(resource);
        c.receipts.write(legacy, "pending", { providerId, attemptId: "old", resolutionId: "old-id" });
        const original = c.receipts.getRaw(legacy);
        c.state.confirmOfflineSubmission = vi.fn();
        for (const accept of [false, true]) {
            const pending = c.submit();
            await vi.waitFor(() => expect(c.dialogs).toHaveLength(accept ? 2 : 1));
            const dialog = c.dialogs.at(-1);
            expect(dialog.content.text()).toContain("当前账号新建任务");
            expect(dialog.btn[1]).toBe("已核实，新建任务");
            expect(c.mutationRequests).toHaveLength(0);
            expect(c.receipts.getRaw(legacy)).toBe(original);
            if (accept) dialog.btn2();
            else dialog.cancel();
            await pending;
        }
        expect(c.mutationRequests).toHaveLength(1);
        const receipt = c.receipts.read(await c.key(), 60000);
        expect(receipt).toMatchObject({ providerId, state: "submitted", attemptId: c.history[0].id, accountBinding: expect.any(String) });
        expect(receipt.attemptId).not.toBe("old");
        expect(receipt.resolutionId).not.toBe("old-id");
        expect(c.receipts.getRaw(legacy)).toBeNull();
        expect(c.state.confirmOfflineSubmission).not.toHaveBeenCalled();
    });

    it.each(["before", "during", "legacy"])("stops a changed account %s retry confirmation and leaves the pending receipt intact", async when => {
        const c = setup("123", ["success"]);
        const key = await c.key();
        const binding = (await c.plugin.getSubmissionAccount("123", c.scope)).binding;
        c.receipts.write(key, "pending", { providerId: "123", attemptId: "old", accountBinding: when === "legacy" ? undefined : binding });
        const original = c.receipts.getRaw(key);
        const switchAccount = () => { c.plugin.pan123Credential.getStoredToken = async () => "different-token"; };
        if (when === "before") switchAccount();
        const retry = c.submit();
        if (when !== "before") {
            await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
            switchAccount();
            c.dialogs[0].btn2();
        }
        await retry;
        if (when === "before") expect(c.dialogs).toHaveLength(0);
        expect(c.notices.info).toHaveBeenCalledWith(expect.stringContaining("原账号核对"));
        expect(c.receipts.getRaw(key)).toBe(original);
        expect(c.mutationRequests).toHaveLength(0);
    });

    it("uses accumulated task counts and exact ED2K evidence when verifying a legacy 115 attempt", async () => {
        const c = setup("115");
        const hash = "0123456789abcdef".repeat(2), link = `ed2k://|file|fixture.bin|10|${hash}|/`;
        const listTasks = c.plugin.offline.listTasks = vi.fn()
            .mockResolvedValueOnce({ total: 5, items: [{ id: "1" }] })
            .mockResolvedValueOnce({ total: 5, items: [{ id: "2" }, { id: "3" }, { id: "4" }] })
            .mockResolvedValueOnce({ total: 5, items: [{ id: "5", resourceUrl: link.replace("fixture.bin", "renamed.bin") }] });
        c.state.confirmOfflineSubmission = vi.fn(async () => true);
        await expect(c.plugin.checkPendingSubmission(link, c.scope, "legacy-115", { providerId: "115" })).resolves.toMatchObject({ found: true });
        expect(listTasks.mock.calls.map(([, { page }]) => page)).toEqual([1, 2, 3]);
        expect(listTasks).toHaveBeenLastCalledWith("one115", expect.objectContaining({ includeEvidence: true }));
        expect(c.state.confirmOfflineSubmission).toHaveBeenCalledWith(expect.objectContaining({ attemptId: "legacy-115", providerId: "115", resource: link }));
    });

    it.each(["115", "123", "ed2k"])("automatically confirms a delayed %s task without another submission", async kind => {
        const c = setup(kind === "123" ? "123" : "115");
        const url = kind === "ed2k" ? `ed2k://|file|START-012.mp4|123456|${"ab".repeat(16)}|/` : resource;
        const hit = kind === "123" ? { id: "777", resourceId: "42" } : kind === "ed2k"
            ? { id: "777", resourceUrl: url } : { id: resource.split(":").at(-1) };
        const list = c.plugin.offline.listTasks = vi.fn()
            .mockResolvedValueOnce({ total: 1, items: [{ id: "wrong", name: "START-012" }] })
            .mockResolvedValueOnce({ total: 1, items: [hit] });
        c.state.confirmOfflineSubmission = vi.fn(async () => true);
        await c.plugin.submitResource({}, url, c.$("button"), { carNum: "START-012" });
        expect(c.notices.info).toHaveBeenCalledWith(expect.stringContaining("云盘响应超时，正在自动核验"));
        expect(list).toHaveBeenCalledTimes(2);
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.state.confirmOfflineSubmission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attemptId: c.history[0].id, resource: url }));
        expect(c.receipts.read(await c.plugin.getSubmissionReceiptKey(url, kind === "123" ? "123" : "115"), 1000)).toMatchObject({ state: "submitted" });
        expect(c.notices.ok).toHaveBeenCalledWith(expect.stringContaining("已核实"));
        expect(c.dialogs).toHaveLength(0);
    });

    it.each(["account", "receipt", "closed", "disabled"])("rejects automatic confirmation after %s changes", async change => {
        const c = setup("115");
        c.state.confirmOfflineSubmission = vi.fn();
        c.plugin.offline.listTasks = vi.fn(async () => {
            if (change === "account") c.plugin.offline.getAccountIdentity = async () => ({ accountId: "999" });
            if (change === "receipt") c.receipts.write(await c.key(), "pending", { providerId: "115", attemptId: "another" });
            if (change === "closed") c.scope.dispose();
            if (change === "disabled") c.settings.enable115Offline = false;
            return { total: 1, items: [{ id: resource.split(":").at(-1) }] };
        });
        await c.submit();
        expect(c.plugin.offline.listTasks).toHaveBeenCalledOnce();
        expect(c.state.confirmOfflineSubmission).not.toHaveBeenCalled();
        expect(c.receipts.read(await c.key(), 1000).state).toBe("pending");
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.notices.ok).not.toHaveBeenCalled();
    });

    it.each(["legacy", "bound", "changed"])("resumes a recent %s 115 attempt only once on list startup", async mode => {
        const c = setup("115");
        const key = await c.key();
        const binding = (await c.plugin.getSubmissionAccount("115", c.scope)).binding;
        c.receipts.restore(key, JSON.stringify({ state: "pending", attemptId: "old", providerId: "115", at: Date.now() - 60000,
            ...(mode !== "legacy" && { accountBinding: mode === "changed" ? "other" : binding }) }));
        c.state.getOfflineHistory = async () => [{ id: "old", providerId: "115", submissionOutcome: "unknown", resource, carNum: "START-012" }];
        c.state.confirmOfflineSubmission = vi.fn(async () => true);
        c.plugin.offline.listTasks = vi.fn(async () => ({ total: 1, items: [{ id: resource.split(":").at(-1) }] }));
        await c.plugin.resumePending115();
        await c.plugin.resumePending115();
        expect(c.plugin.offline.listTasks).toHaveBeenCalledTimes(mode === "changed" ? 0 : 1);
        expect(c.state.confirmOfflineSubmission).toHaveBeenCalledTimes(mode === "bound" ? 1 : 0);
        expect(c.notices.info).toHaveBeenCalledTimes(mode === "changed" ? 0 : 1);
        expect(c.mutationRequests).toHaveLength(0);
    });

    it.each(["123", "115"])("retains an unknown %s receipt and sends only after explicit confirmation", async providerId => {
        const c = setup(providerId);
        await c.submit();
        const key = await c.key(), original = c.receipts.getRaw(key);
        expect(JSON.parse(original)).toMatchObject({ state: "pending", providerId });
        expect(c.history[0]).toMatchObject({ status: "pending", submissionOutcome: "unknown", errorCode: "TIMEOUT" });
        const retry = c.submit();
        await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.dialogs[0].content.find("a").attr("href")).toMatch(/^https:/);
        c.dialogs[0].btn2();
        await retry;
        expect(c.mutationRequests).toHaveLength(2);
        expect(c.receipts.read(key, 1000)).toMatchObject({ state: "submitted" });
        expect(c.history[1]).toMatchObject({ status: "submitted" });
        expect(c.requests.filter(x => x.url.includes("/resolve") || x.method === "GET")).toHaveLength(providerId === "115" ? 3 : 2);
        if (providerId === "115") expect(c.mutationRequests.map(request => new URLSearchParams(request.data).get("uid"))).toEqual(["12", "12"]);
        expect(c.plugin._cleanupReleases.size).toBe(1); // Only the short-lived button timer remains.
    });

    it.each(["timeout", "network", "abort", "malformed", "server-error"])("keeps pending for dispatched %s instead of an automatic retry", async outcome => {
        const c = setup("123", [outcome]);
        await c.submit();
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.receipts.read(await c.key(), 1).state).toBe("pending");
        expect(c.history[0].submissionOutcome).toBe("unknown");
        expect(c.notices.error).not.toHaveBeenCalled();
    });

    it.each(["123", "115"])("restores the receipt after a definite %s refusal and permits a manual retry", async providerId => {
        const c = setup(providerId, ["refused", "success"]);
        await c.submit();
        expect(c.receipts.getRaw(await c.key())).toBeNull();
        expect(c.history[0]).toMatchObject({ status: "failed", submissionOutcome: "failed" });
        await c.submit();
        expect(c.mutationRequests).toHaveLength(2);
        expect(c.dialogs).toHaveLength(0);
    });

    it("treats TASK_EXISTS as an acknowledged existing task", async () => {
        const c = setup("115", ["exists"]);
        await c.submit();
        expect(c.receipts.read(await c.key(), 1000).state).toBe("submitted");
        expect(c.history[0]).toMatchObject({ status: "submitted", submissionOutcome: "exists", errorCode: "TASK_EXISTS" });
        expect(c.notices.ok).toHaveBeenCalledWith("ABC-1 · 云端任务已存在");
        expect(c.plugin.ui.confirm).not.toHaveBeenCalled();
    });

    it.each(["123", "115"])("releases a %s reservation when preparation fails before mutation", async providerId => {
        const c = setup(providerId, ["success"]);
        c.preparation.failure = "network";
        await c.submit();
        expect(c.mutationRequests).toHaveLength(0);
        expect(c.receipts.getRaw(await c.key())).toBeNull();
        expect(c.history[0]).toMatchObject({ status: "failed", submissionOutcome: "failed", errorCode: "NETWORK_ERROR" });
        c.preparation.failure = null;
        await c.submit();
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.dialogs).toHaveLength(0);
    });

    it.each(["123", "115"])("checks cancellation and settings again after %s preparation", async providerId => {
        for (const change of ["disabled", "removed"]) {
            const c = setup(providerId);
            c.beforeMutation.mockImplementation(() => { if (change === "disabled") c.settings[`enable${providerId}Offline`] = false; else c.$("button").remove(); });
            await c.submit();
            expect(c.mutationRequests).toHaveLength(0);
            expect(c.receipts.getRaw(await c.key())).toBeNull();
            expect(c.history).toHaveLength(0);
        }
    });

    it("keeps a dispatched cancellation durable without updating a closed surface", async () => {
        const c = setup("123", ["held"]);
        const pending = c.submit();
        await vi.waitFor(() => expect(c.pendingCallbacks).toHaveLength(1));
        c.scope.dispose();
        await pending;
        expect(c.receipts.read(await c.key(), 1).state).toBe("pending");
        expect(c.history[0]).toMatchObject({ status: "pending", errorCode: "ABORTED" });
        expect(c.notices.info).not.toHaveBeenCalled();
        expect(c.notices.error).not.toHaveBeenCalled();
        expect(c.$("button").text()).toBe("提交中");
        c.pendingCallbacks[0].onload({ status: 200, response: { code: 0 } });
        expect(c.receipts.read(await c.key(), 1).state).toBe("pending");
    });

    it("keeps confirmation reachable when recording the unknown history fails", async () => {
        const c = setup();
        c.state.appendOfflineHistory.mockRejectedValueOnce(new Error("disk"));
        await c.submit();
        const retry = c.submit();
        await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
        c.dialogs[0].yes();
        await retry;
        expect(c.mutationRequests).toHaveLength(1);
        expect(c.receipts.read(await c.key(), 1).state).toBe("pending");
    });

    it.each(["receipt", "provider", "scope"])("does not dispatch when %s changes during confirmation", async change => {
        const c = setup();
        await c.submit();
        const retry = c.submit();
        await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
        if (change === "receipt") c.receipts.write(await c.key(), "submitted", { attemptId: "other", providerId: "123" });
        if (change === "provider") c.settings.enable123Offline = false;
        if (change === "scope") c.scope.dispose();
        else c.dialogs[0].btn2();
        await retry;
        expect(c.mutationRequests).toHaveLength(1);
        if (change === "provider") expect(c.notices.info).toHaveBeenCalledWith("原服务不可用，请恢复后核实重试");
    });

    it("does not let retryOf bypass confirmation even without a receipt", async () => {
        const c = setup("123", ["success"]);
        const retry = c.submit("legacy-history-id");
        await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
        expect(c.mutationRequests).toHaveLength(0);
        c.dialogs[0].cancel();
        await retry;
        expect(c.receipts.getRaw(await c.key())).toBeNull();
    });

    it("allows a known failure history retry only when no protective receipt exists", async () => {
        const c = setup("123", ["success"]);
        const retry = () => c.plugin.submitResource({}, resource, c.$("button"), { carNum: "ABC-1" }, "failed-attempt", { previousOutcome: "failed" });
        await retry();
        expect(c.dialogs).toHaveLength(0);
        expect(c.mutationRequests).toHaveLength(1);
        c.$("button").removeClass("loading");
        c.receipts.write(await c.key(), "pending", { attemptId: "uncertain-attempt", providerId: "123" });
        const pending = retry();
        await vi.waitFor(() => expect(c.dialogs).toHaveLength(1));
        c.dialogs[0].cancel();
        await pending;
        expect(c.mutationRequests).toHaveLength(1);
    });

    it.each(["candidates", "enabled"])("does not notify a closed surface after awaiting %s", async stage => {
        const c = setup();
        if (stage === "candidates") c.plugin.registry.getCandidates = async () => { c.scope.dispose(); return []; };
        else c.plugin.registry.providers.get("123").isEnabled = vi.fn().mockResolvedValueOnce(true).mockImplementation(async () => { c.scope.dispose(); return false; });
        await c.submit();
        expect(c.notices.error).not.toHaveBeenCalled();
        expect(c.notices.info).not.toHaveBeenCalled();
        expect(c.requests).toHaveLength(0);
    });

    it("never switches an explicit history retry to a different provider", async () => {
        const c = setup("123", ["success"]);
        await c.plugin.submitResource({}, resource, c.$("button"), { carNum: "ABC-1" }, "legacy-history-id", { preferredProviderId: "115" });
        expect(c.mutationRequests).toHaveLength(0);
        expect(c.dialogs).toHaveLength(0);
        expect(c.notices.info).toHaveBeenCalledWith("原服务不可用，请恢复后核实重试");
    });

    it("does not dispatch if reserving a receipt fails", async () => {
        const c = setup();
        vi.spyOn(c.receipts, "write").mockImplementation(() => { throw new Error("disk"); });
        await c.submit();
        expect(c.mutationRequests).toHaveLength(0);
        expect(c.requests).toHaveLength(0);
        expect(c.history).toHaveLength(0);
    });
});

it.each(["resolve", "receipt", "dispatch"])("does not send a 123 mutation when authorization changes during %s", async when => {
    const c = setup("123", ["success"]);
    let token = "credential-A";
    c.plugin.pan123Credential.getStoredToken = async () => token;
    if (when === "resolve") c.beforeMutation.mockImplementation(() => { token = "credential-B"; });
    if (when === "receipt") {
        const save = c.receipts.write.bind(c.receipts);
        vi.spyOn(c.receipts, "write").mockImplementation((key, state, attempt, previous) => {
            save(key, state, attempt, previous);
            if (attempt.resolutionId) token = "credential-B";
        });
    }
    if (when === "dispatch") {
        const transport = UserscriptHttpAdapter.prototype.requestWithUserscript;
        const delayed = vi.spyOn(UserscriptHttpAdapter.prototype, "requestWithUserscript").mockImplementation(function (options) {
            if (options.url.includes("/task/submit")) token = "credential-B";
            return transport.call(this, options);
        });
        try { await c.submit(); } finally { delayed.mockRestore(); }
    } else await c.submit();
    expect(c.requests.filter(request => request.url.includes("/resolve"))).toHaveLength(1);
    expect(c.mutationRequests).toHaveLength(0);
    expect(c.receipts.getRaw(await c.key())).toBeNull();
    expect(c.history.some(record => record.status === "submitted")).toBe(false);
});

it.each(["unbound", "switched", "during-query", "during-lock"])("refuses a 123 resource ID as cross-account proof (%s)", async when => {
    const c = setup("123");
    let token = "credential-A";
    c.plugin.pan123Credential.getStoredToken = async () => token;
    const list = c.plugin.offline.listTasks = vi.fn(async () => ({ total: 0, items: [] }));
    c.state.confirmOfflineSubmission = vi.fn(async () => true);
    await c.submit();
    const key = await c.key(), receipt = c.receipts.read(key, 0);
    expect(receipt).toMatchObject({ accountBinding: expect.stringMatching(/^[0-9a-f]{64}$/), resolutionId: "42", state: "pending" });
    expect(c.receipts.getRaw(key)).not.toContain("credential-A");
    expect(JSON.stringify(c.history)).not.toMatch(/accountBinding|credential-A/);
    if (when === "unbound") {
        delete receipt.accountBinding;
        c.receipts.restore(key, JSON.stringify(receipt));
    }
    if (when === "switched") token = "credential-B";
    if (when === "during-lock") c.locks.request.mockImplementation(async (_, _options, callback) => {
        token = "credential-B";
        return callback({});
    });
    list.mockClear().mockImplementation(async () => {
        if (when === "during-query") token = "credential-B";
        return { total: 1, items: [{ resourceId: "42", id: "match" }] };
    });
    await expect(c.plugin.checkPendingSubmission(resource, c.scope, receipt.attemptId)).rejects.toMatchObject({
        code: when === "unbound" ? "SUBMISSION_ACCOUNT_UNVERIFIED" : "SUBMISSION_ACCOUNT_CHANGED",
    });
    expect(list).toHaveBeenCalledTimes(when.startsWith("during") ? 1 : 0);
    expect(c.state.confirmOfflineSubmission).not.toHaveBeenCalled();
    expect(c.receipts.read(key, 0).state).toBe("pending");
    expect(c.mutationRequests).toHaveLength(1);
});

it.each([
    ["文件已存在", "OPERATION_FAILED", "拒绝创建"],
    ["任务不存在", "OPERATION_FAILED", "拒绝创建"],
    ["folder does not exist", "NOT_FOUND", "目录"],
    ["空间不足", "QUOTA_EXCEEDED", "空间不足"],
    ["请求过于频繁", "RATE_LIMITED", "频繁"],
    ["需要验证", "CF_BLOCKED", "安全验证"],
])("a dispatched 115 refusal %s never promotes, probes or verifies", async (error_msg, errorCode, text) => {
    const c = setup("115", [{ state: false, error_msg }]);
    c.settings.enable115OfflineVerify = true;
    c.plugin.verificationQueue = { enqueue: vi.fn() };
    c.plugin.offline.listTasks = vi.fn();
    await c.submit();
    expect(c.receipts.getRaw(await c.key())).toBeNull();
    expect(c.history[0]).toMatchObject({ status: "failed", submissionOutcome: "failed", errorCode, errorMessage: expect.stringContaining(text) });
    expect(c.notices.error).toHaveBeenCalledWith(expect.stringContaining(text));
    expect(c.notices.ok).not.toHaveBeenCalled();
    expect(c.plugin.offline.listTasks).not.toHaveBeenCalled();
    expect(c.plugin.verificationQueue.enqueue).not.toHaveBeenCalled();
});

it.each([false, true])("continues a confirmed timeout with the original 115 payload once, selected=%s", async selected => {
    const c = setup("115", ["timeout"]);
    c.settings.enable115OfflineVerify = true;
    c.settings.oneOneFiveOfflineFolderId = "991";
    c.settings.enable115OfflineFileSelection = selected;
    const hash = resource.split(":").at(-1);
    c.plugin.choose115Files = vi.fn(async () => ({ infoHash: hash, files: [{ index: 0 }], indices: [0] }));
    c.plugin.offline.listTasks = vi.fn(async () => {
        c.settings.oneOneFiveOfflineFolderId = "222";
        return { items: [{ id: hash }], total: 1 };
    });
    c.state.confirmOfflineSubmission = vi.fn(async () => true);
    const enqueue = vi.fn(async () => ({ status: "verified", marked: true }));
    c.plugin.verificationQueue = { enqueue };
    await c.submit();
    expect(c.history).toHaveLength(1);
    const attemptId = c.history[0].id;
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        attemptId, resource, carNum: "ABC-1", accountId: "12", infoHash: hash, folderId: "991", filesSelected: selected, existingTask: true,
    }), expect.objectContaining({ carNum: "ABC-1" }), expect.objectContaining({ markDownloaded: expect.any(Function) }));
    expect(c.state.confirmOfflineSubmission.mock.invocationCallOrder[0]).toBeLessThan(enqueue.mock.invocationCallOrder[0]);
    expect(c.receipts.read(await c.key(), 1000)).toMatchObject({ attemptId, state: "submitted", accountBinding: expect.any(String) });
    expect(await c.plugin.checkPendingSubmission(resource, c.scope, attemptId)).toBeNull();
    expect(enqueue).toHaveBeenCalledOnce();
    expect(c.mutationRequests).toHaveLength(1);
    expect(c.plugin.ui.confirm).not.toHaveBeenCalled();
});

it.each(["batch", "resume", "legacy"])("restores only locally bound verification evidence on a later 115 check (%s)", async mode => {
    const c = setup("115");
    c.settings.enable115OfflineVerify = true;
    c.settings.oneOneFiveOfflineFolderId = "991";
    c.plugin.offline.listTasks = vi.fn(async () => ({ items: [], total: 0 }));
    const enqueue = vi.fn();
    c.plugin.verificationQueue = { enqueue };
    c.state.getOfflineHistory = async () => c.history;
    c.state.confirmOfflineSubmission = vi.fn(async () => true);
    await c.submit();
    const key = await c.key(), receipt = c.receipts.read(key, 0);
    if (mode === "legacy") delete receipt.accountBinding;
    c.receipts.restore(key, JSON.stringify({ ...receipt, at: Date.now() - 60000 }));
    c.settings.oneOneFiveOfflineFolderId = "222";
    c.plugin.offline.listTasks.mockResolvedValue({ items: [{ id: resource.split(":").at(-1) }], total: 1 });
    if (mode === "batch") await c.plugin.checkPendingSubmissionsBatch(c.history, c.scope);
    else await c.plugin.resumePending115();
    if (mode === "legacy") {
        expect(c.state.confirmOfflineSubmission).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
    } else {
        expect(enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            attemptId: c.history[0].id, folderId: "991", accountId: "12", filesSelected: false, resource,
        }), expect.anything(), expect.anything());
    }
});

it("renames the recovered 115 file before marking its movie downloaded without another submit", async () => {
    const c = setup("115", ["timeout"]);
    const url = "ed2k://|file|video.mp4|157286400|" + "b".repeat(32) + "|/";
    const file = { fileId: "101", folderId: "999", name: "video.mp4", size: 157286400 };
    const adapter = {
        listTasks: async () => ({ items: [{ taskId: "5", resourceUrl: url, statusCode: 2, parentId: "999", directoryId: "101" }] }),
        getAccountIdentity: async () => ({ accountId: "12" }),
        listDirectory: async () => ({ items: [file], total: 1, nextOffset: 1, hasMore: false }),
        renameFile: vi.fn(async () => ({ success: true })),
    };
    const service = new OfflineService({ getAdapter: () => adapter });
    Object.assign(c.settings, { enable115OfflineVerify: true, oneOneFiveOfflineFolderId: "999", oneOneFiveRenameTemplate: "${code}" });
    c.plugin.verify = service.createVerifier(c.plugin.settings, new OneOneFiveMatchService(service));
    c.plugin.offline.listTasks = vi.fn(adapter.listTasks);
    c.state.confirmOfflineSubmission = vi.fn(async () => true);
    c.state.patch = vi.fn();
    await c.plugin.submitResource({}, url, c.$("button"), { carNum: "MSFH-011" });
    await vi.waitFor(() => expect(c.state.patch).toHaveBeenCalledOnce());
    expect(adapter.renameFile).toHaveBeenCalledExactlyOnceWith("101", "MSFH-011.mp4", expect.objectContaining({ expectedName: "video.mp4" }));
    expect(adapter.renameFile.mock.invocationCallOrder[0]).toBeLessThan(c.state.patch.mock.invocationCallOrder[0]);
    expect(c.state.patch).toHaveBeenCalledWith("MSFH-011", { downloaded: true }, expect.any(Object));
    expect(c.mutationRequests).toHaveLength(1);
});

it("retains the 123 resolution under the bound submission receipt without exporting the token", async () => {
    const c = setup("123", ["success"]);
    await c.submit();
    const receipt = c.receipts.read(await c.key(), 60000);
    expect(receipt).toMatchObject({ state: "submitted", attemptId: c.history[0].id, resolutionId: "42", accountBinding: expect.any(String) });
    expect(c.history[0]).toMatchObject({ resourceId: "42", submissionOutcome: "submitted", status: "submitted" });
    expect(JSON.stringify(c.history)).not.toMatch(/accountBinding|synthetic-token/);
});
