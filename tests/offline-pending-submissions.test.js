import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { StateService } from "../src/core/state-service.js";
import { storageFromForage } from "./helpers/atomic-storage.js";
import { createPan123Adapter } from "../src/integrations/pan123/manifest.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { UnifiedOfflineController } from "../src/features/external-bridge/unified-offline-controller.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";
import { OfflineSubmissionReceiptService } from "../src/services/offline-submission-receipt-service.js";
import { OfflineTaskQueryService } from "../src/services/offline-task-query-service.js";

const scopes = [];
afterEach(() => scopes.splice(0).forEach(scope => scope.dispose()));

const hash = index => index.toString(16).padStart(40, "0");
const record = index => ({ id: "attempt-" + index, providerId: "115", status: "pending", resource: "magnet:?xt=urn:btih:" + hash(index) });

function setup(offline) {
    const local = new Map(), storage = new Map();
    const receipts = new OfflineSubmissionReceiptService({
        getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key),
    });
    const scope = new LifecycleScope("history-offline-check");
    scopes.push(scope);
    const settings = { snapshot: () => ({ enable115Offline: true, enable123Offline: false }) };
    const state = { confirmOfflineSubmission: vi.fn(async () => true) };
    const token = vi.fn(async () => "test-token");
    const controller = new UnifiedOfflineController({
        window: { crypto: webcrypto, TextEncoder }, scope, offline, submissionReceipts: receipts,
        state, settings, pan123Credential: { getStoredToken: token },
    });
    const query = new OfflineTaskQueryService({
        storage: { get: async key => storage.get(key), set: async (key, value) => storage.set(key, value) },
        offline, settings, token, account115: async scope => (await offline.getAccountIdentity("one115", { scope })).accountId,
    });
    return { controller, receipts, scope, state, query, token, settings };
}

it.each([true, false])("confirms 10 pending 115 receipts with exactly one list POST across refresh and batch, prefetch=%s", async prefetch => {
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/one115-offline-tasks.json", import.meta.url), "utf8"));
    const records = Array.from({ length: 10 }, (_, i) => record(i + 1));
    const tasks = records.map((_, i) => ({ ...fixture.tasks[0], info_hash: hash(i + 1) }));
    const request = vi.fn(async ({ capability }) => ({ data: capability === "offline.list"
        ? { ...fixture, total: tasks.length, tasks }
        : { state: true, data: [{ user_id: "7", file_id: "88" }] } }));
    const adapter = createOne115Adapter({ request });
    const offline = new OfflineService({ getAdapter: () => adapter });
    const { controller, receipts, scope, query, state } = setup(offline);
    const accountBinding = (await controller.getSubmissionAccount("115", scope)).binding;
    for (const item of records) {
        receipts.write(await controller.getSubmissionReceiptKey(item.resource), "pending", { providerId: "115", attemptId: item.id, accountBinding });
    }
    const list = vi.spyOn(offline, "listTasks");
    const cloudState = prefetch ? await query.refresh(true, scope.signal) : undefined;
    list.mockClear();
    const result = await controller.checkPendingSubmissionsBatch(records, scope, { cloudState });
    expect(result).toMatchObject({ confirmed: 10, failures: 0 });
    expect(result.results.map(item => item.found)).toEqual(Array(10).fill(true));
    expect(list).toHaveBeenCalledTimes(prefetch ? 0 : 1);
    const posts = request.mock.calls.filter(([call]) => call.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0][0].url).toContain("ac=task_lists&page=1");
    expect(state.confirmOfflineSubmission).toHaveBeenCalledTimes(10);
    for (const item of records) {
        expect(receipts.read(await controller.getSubmissionReceiptKey(item.resource, item.providerId), 60000)).toMatchObject({ state: "submitted", attemptId: item.id, accountBinding });
    }
});

it("shares later pages, including misses, without reusing them across batches", async () => {
    const listTasks = vi.fn(async (_, { page }) => ({ items: [{ id: hash(page) }], total: 3 }));
    const { controller, scope } = setup({ listTasks });
    const records = [2, 3, 4, 5].map(record);
    const cloudState = { one115: { enabled: true, items: [{ id: hash(1) }], total: 3 } };
    const result = await controller.checkPendingSubmissionsBatch(records, scope, { cloudState });
    expect(result).toMatchObject({ confirmed: 2, failures: 0 });
    expect(result.results.map(item => item.found)).toEqual([true, true, false, false]);
    expect(listTasks.mock.calls.map(([, { page }]) => page)).toEqual([2, 3]);
    await controller.checkPendingSubmissionsBatch([record(4)], scope);
    expect(listTasks.mock.calls.map(([, { page }]) => page)).toEqual([2, 3, 1, 2, 3]);
});

it("confirms both clouds independently for the same magnet and refreshes only its 123 status", async () => {
    const one = record(7);
    const pan = { ...one, id: "pan-attempt", providerId: "123", resourceId: "pan-resource" };
    const listTasks = vi.fn(async id => ({ total: 1, items: [id === "one115"
        ? { id: hash(7) } : { id: "pan-task", resourceId: pan.resourceId, statusCode: 2 }] }));
    const { controller, receipts, scope, settings, state } = setup({ listTasks, getAccountIdentity: async () => ({ accountId: "7" }) });
    settings.snapshot = () => ({ enable115Offline: true, enable123Offline: true });
    const oldKey = await controller.getSubmissionReceiptKey(one.resource);
    const key115 = await controller.getSubmissionReceiptKey(one.resource, "115");
    const key123 = await controller.getSubmissionReceiptKey(pan.resource, "123");
    receipts.write(oldKey, "pending", { providerId: "123", attemptId: pan.id, resolutionId: pan.resourceId,
        accountBinding: (await controller.getSubmissionAccount("123", scope)).binding });
    receipts.write(key115, "pending", { providerId: "115", attemptId: one.id,
        accountBinding: (await controller.getSubmissionAccount("115", scope)).binding });
    expect(await controller.checkPendingSubmission(one.resource, scope)).toBeNull();
    expect(listTasks).not.toHaveBeenCalled();
    expect(await controller.checkPendingSubmissionsBatch([one, pan], scope)).toMatchObject({ confirmed: 2, failures: 0 });
    expect(receipts.getRaw(oldKey)).toBeNull();
    expect(receipts.read(key115, 60000)).toMatchObject({ providerId: "115", state: "submitted", attemptId: one.id });
    expect(receipts.read(key123, 60000)).toMatchObject({ providerId: "123", state: "submitted", attemptId: pan.id });
    const before = receipts.getRaw(key115);
    state.updateOfflineVerification = vi.fn(async () => true);
    const submitted = [one, pan].map(item => ({ ...item, status: "submitted" }));
    expect(await controller.refreshSubmitted123Statuses(submitted, scope)).toMatchObject({ updated: 1, completed: 1 });
    expect(state.updateOfflineVerification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attemptId: pan.id }));
    expect(receipts.getRaw(key115)).toBe(before);
});

it("reuses ED2K and 123 evidence from live refresh only, keeping sensitive fields out of task storage", async () => {
    const resource = "ed2k://|file|a.bin|10|" + "b".repeat(32) + "|/";
    const listTasks = vi.fn(async (provider, { includeEvidence }) => ({ total: 1, items: [{ id: "task",
        ...(includeEvidence && (provider === "one115" ? { resourceUrl: resource } : { resourceId: "resolution" })) }] }));
    const { controller, receipts, scope, query, settings } = setup({ listTasks, getAccountIdentity: async () => ({ accountId: "7" }) });
    settings.snapshot = () => ({ enable115Offline: true, enable123Offline: true });
    const records = [{ ...record(1), resource }, { ...record(2), providerId: "123", resourceId: "resolution" }];
    const { binding: accountBinding } = await controller.getSubmissionAccount("123", scope);
    receipts.write(await controller.getSubmissionReceiptKey(records[1].resource), "pending", {
        attemptId: records[1].id, providerId: "123", resolutionId: "resolution", accountBinding,
    });
    const cloudState = await query.refresh(true, scope.signal);
    expect(JSON.stringify(await query.read())).not.toMatch(/resourceUrl|resourceId|test-token|ed2k|accountId/);
    expect(JSON.stringify(cloudState)).not.toMatch(/resourceUrl|resourceId|test-token|ed2k|accountId/);
    expect(await controller.checkPendingSubmissionsBatch(records, scope, { cloudState })).toMatchObject({ confirmed: 2, failures: 0 });
    expect(listTasks).toHaveBeenCalledTimes(2);
});

it.each(["115", "123"])("checks live %s settings before requesting and before confirming single and batch receipts", async providerId => {
    const item = { ...record(1), providerId, resourceId: "1" };
    let enabled = false;
    const listTasks = vi.fn(async () => {
        enabled = false;
        return { total: 1, items: [{ id: hash(1), resourceId: "1" }] };
    });
    const getAccountIdentity = vi.fn(async () => ({ accountId: "7" }));
    const { controller, scope, settings, state, receipts, token } = setup({ listTasks, getAccountIdentity });
    settings.snapshot = () => ({ enable115Offline: enabled, enable123Offline: enabled });
    const key = await controller.getSubmissionReceiptKey(item.resource, providerId);
    const account = await controller.getSubmissionAccount(providerId, scope);
    receipts.write(key, "pending", { attemptId: item.id, accountBinding: account.binding, providerId, resolutionId: "1" });
    getAccountIdentity.mockClear();
    token.mockClear();
    const single = () => controller.checkPendingSubmission(item.resource, scope, item.id, { providerId, resolutionId: "1" });
    const batch = () => controller.checkPendingSubmissionsBatch([item], scope);
    expect(await single()).toBeNull();
    expect(await batch()).toMatchObject({ confirmed: 0 });
    expect(getAccountIdentity).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
    expect(listTasks).not.toHaveBeenCalled();
    enabled = true;
    await expect(single()).rejects.toMatchObject({ code: "ABORTED" });
    enabled = true;
    expect(await batch()).toMatchObject({ confirmed: 0 });
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
    expect(receipts.read(key, 0).state).toBe("pending");
});

it("does not confirm pending 123 submissions on ambiguous cross-page matches", async () => {
    const item = record(1);
    const listTasks = vi.fn(async (_, { page }) => ({ page, total: 2, items: [{ id: String(page), resourceId: "resource" }] }));
    const { controller, scope, settings, state, receipts } = setup({ listTasks });
    settings.snapshot = () => ({ enable123Offline: true });
    const key = await controller.getSubmissionReceiptKey(item.resource, "123");
    const account = await controller.getSubmissionAccount("123", scope);
    receipts.write(key, "pending", { attemptId: item.id, accountBinding: account.binding, providerId: "123", resolutionId: "resource" });
    expect(await controller.checkPendingSubmission(item.resource, scope, item.id)).toMatchObject({ found: false });
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
    expect(receipts.read(key, 0).state).toBe("pending");
});

it("shares a list rejection and never promotes retained, disabled, or signed-out tasks", async () => {
    const listTasks = vi.fn(async () => { throw new Error("temporary failure"); });
    const { controller, scope, state } = setup({ listTasks });
    const pending = [record(1), record(2)];
    expect(await controller.checkPendingSubmissionsBatch(pending, scope)).toMatchObject({ confirmed: 0, failures: 2 });
    expect(listTasks).toHaveBeenCalledOnce();
    for (const flags of [{ failures: 1, reason: "busy" }, { enabled: false }, { needsLogin: true }]) {
        const cloudState = { one115: { items: [{ id: hash(1) }, { id: hash(2) }], ...flags } };
        expect(await controller.checkPendingSubmissionsBatch(pending, scope, { cloudState })).toMatchObject({ confirmed: 0, failures: 2 });
    }
    expect(listTasks).toHaveBeenCalledOnce();
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
});

it.each(["after-refresh", "during-query", "between-records"])("blocks evidence after an account switch %s", async when => {
    let accountId = "7";
    const listTasks = vi.fn(async () => {
        if (when === "during-query") accountId = "8";
        return { total: 2, items: [{ id: hash(1) }, { id: hash(2) }] };
    });
    const { controller, scope, query, state } = setup({ listTasks, getAccountIdentity: async () => ({ accountId }) });
    const cloudState = when === "after-refresh" ? await query.refresh(true, scope.signal) : undefined;
    if (when === "after-refresh") accountId = "8";
    if (when === "between-records") state.confirmOfflineSubmission.mockImplementationOnce(async () => { accountId = "8"; return true; });
    const result = await controller.checkPendingSubmissionsBatch([record(1), record(2)], scope, { cloudState });
    expect(result.confirmed).toBe(when === "between-records" ? 1 : 0);
    expect(result.failures).toBe(2 - result.confirmed);
    expect(state.confirmOfflineSubmission).toHaveBeenCalledTimes(result.confirmed);
    expect(listTasks).toHaveBeenCalledOnce();
});

it("aborts the batch when a late page arrives after disposal", async () => {
    const listTasks = vi.fn(async (_, { scope }) => {
        scope.dispose();
        return { total: 1, items: [{ id: hash(1) }] };
    });
    const { controller, scope, state } = setup({ listTasks });
    await expect(controller.checkPendingSubmissionsBatch([record(1), record(2)], scope)).rejects.toMatchObject({ name: "AbortError" });
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
    expect(listTasks).toHaveBeenCalledOnce();
});

it("does not replace an updated receipt or confirm the same attempt twice", async () => {
    const one = record(1), two = record(2);
    const listTasks = vi.fn(async () => {
        receipts.write(key, "pending", { providerId: "115", attemptId: "another" });
        return { total: 2, items: [{ id: hash(1) }, { id: hash(2) }] };
    });
    const { controller, receipts, scope, state } = setup({ listTasks });
    const key = await controller.getSubmissionReceiptKey(one.resource);
    receipts.write(key, "pending", { providerId: "115", attemptId: one.id });
    const result = await controller.checkPendingSubmissionsBatch([one, two, two], scope);
    expect(result.confirmed).toBe(1);
    expect(state.confirmOfflineSubmission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attemptId: two.id }));
    expect(receipts.read(key, 0)).toMatchObject({ attemptId: "another", state: "pending" });
    expect(listTasks).toHaveBeenCalledOnce();
});

it("never uses a 123 refresh from a different token to confirm a receipt", async () => {
    const listTasks = vi.fn(async () => ({ items: [{ id: "task", resourceId: "resolution" }], total: 1 }));
    const { controller, query, scope, state, token, settings } = setup({ listTasks });
    settings.snapshot = () => ({ enable115Offline: false, enable123Offline: true });
    const cloudState = await query.refresh(true, scope.signal);
    token.mockResolvedValue("different-token");
    const item = { ...record(1), providerId: "123", resourceId: "resolution" };
    expect(await controller.checkPendingSubmissionsBatch([item], scope, { cloudState })).toMatchObject({ confirmed: 0, failures: 1 });
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
    expect(listTasks).toHaveBeenCalledOnce();
});

async function submitted123(count, offline) {
    const env = setup(offline);
    env.settings.snapshot = () => ({ enable123Offline: true, enable115Offline: false });
    const data = new Map();
    const state = new StateService(storageFromForage({
        getItem: async key => structuredClone(data.get(key)),
        setItem: async (key, value) => data.set(key, structuredClone(value)),
    }), {});
    env.state.updateOfflineVerification = vi.fn(input => state.updateOfflineVerification(input));
    env.state.getOfflineHistory = () => state.getOfflineHistory();
    const { binding } = await env.controller.getSubmissionAccount("123", env.scope);
    const records = [];
    for (let i = 1; i <= count; i++) {
        const item = { ...record(i), providerId: "123", status: "submitted", submissionOutcome: "submitted", resourceId: String(i) };
        records.push(await state.appendOfflineHistory(item));
        env.receipts.write(await env.controller.getSubmissionReceiptKey(item.resource), "submitted",
            { providerId: "123", attemptId: item.id, accountBinding: binding, resolutionId: item.resourceId });
    }
    return { ...env, records };
}

it("completes the receipt compare-and-set after the dialog closes during the history write", async () => {
    const item = { ...record(1), providerId: "123", resourceId: "1" };
    const { controller, receipts, scope, settings, state } = setup({ listTasks: async () => ({ total: 1, items: [{ id: "x", resourceId: "1" }] }) });
    settings.snapshot = () => ({ enable123Offline: true });
    const key = await controller.getSubmissionReceiptKey(item.resource, "123");
    const account = await controller.getSubmissionAccount("123", scope);
    receipts.write(key, "pending", { providerId: "123", attemptId: item.id, accountBinding: account.binding, resolutionId: item.resourceId });
    const dialog = new LifecycleScope("check");
    state.confirmOfflineSubmission.mockImplementationOnce(async () => { dialog.dispose(); return true; });
    await expect(controller.checkPendingSubmission(item.resource, dialog, item.id, { providerId: "123", resolutionId: "1" })).rejects.toThrow();
    expect(state.confirmOfflineSubmission).toHaveBeenCalledOnce();
    expect(receipts.read(key, 60000)).toMatchObject({ state: "submitted", attemptId: item.id, resolutionId: "1", accountBinding: account.binding });
});

it.each(["match", "account", "attempt", "missing-id", "duplicates"])("repairs a split 123 receipt only on fresh unique evidence (%s)", async reason => {
    const items = [{ id: "task", resourceId: "1", statusCode: 2 }];
    if (reason === "duplicates") items.push({ ...items[0], id: "other" });
    const { controller, records, state, receipts, scope } = await submitted123(1, { listTasks: async () => ({ total: items.length, items }) });
    const key = await controller.getSubmissionReceiptKey(records[0].resource);
    const canonical = await controller.getSubmissionReceiptKey(records[0].resource, "123");
    const previous = receipts.read(key, 60000);
    if (reason === "account") previous.accountBinding = "other";
    if (reason === "attempt") previous.attemptId = "other";
    if (reason === "missing-id") delete previous.resolutionId;
    receipts.write(key, "pending", previous);
    const result = await controller.refreshSubmitted123Statuses(records, scope);
    if (reason === "match") {
        expect(result.completed).toBe(1);
        expect(receipts.read(canonical, 60000)).toMatchObject({ state: "submitted", attemptId: records[0].id });
        expect(receipts.getRaw(key)).toBeNull();
        expect((await state.getOfflineHistory())[0].status).toBe("success");
    } else {
        expect(result.unresolved).toBe(1);
        expect(receipts.read(key, 60000).state).toBe("pending");
        expect(state.updateOfflineVerification).not.toHaveBeenCalled();
    }
});

it.each([true, false])("updates submitted 123 tasks with a single account-scoped page, prefetched=%s", async prefetch => {
    const list = [
        { task_id: 100, resource_id: 1, status: 2 }, { task_id: 101, resourceId: "2", status: "3" },
        { task_id: 102, resource_id: 3, status: 1 }, { task_id: 103, resource_id: 4, status: 2 },
        { task_id: 104, resource_id: 4, status: 3 }, { task_id: 5, status: 2 },
        { task_id: 105, resource_id: 5, status: [2] },
    ];
    const request = vi.fn(async () => ({ data: { code: 0, data: { list, total: list.length } } }));
    const adapter = createPan123Adapter({ request });
    const offline = new OfflineService({ getAdapter: () => adapter });
    const { controller, scope, query, records, state } = await submitted123(5, offline);
    const cloudState = prefetch ? await query.refresh(true, scope.signal) : undefined;
    expect(JSON.stringify(await query.read())).not.toMatch(/resourceId|test-token|accountBinding/);
    const extra = [record(6), { ...record(7), providerId: "123", status: "failed" }];
    const summary = await controller.refreshSubmitted123Statuses([...records, ...extra], scope, { cloudState });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toMatchObject({ capability: "offline.list", method: "POST" });
    expect(summary).toEqual({ updated: 2, completed: 1, failed: 1, running: 1, unresolved: 2 });
    const history = await state.getOfflineHistory();
    expect(history[0]).toMatchObject({ status: "success", submissionOutcome: "submitted", verification: { status: "verified" } });
    expect(history[1]).toMatchObject({ status: "failed", submissionOutcome: "submitted", verification: { code: "TASK_FAILED", summary: "123 云盘下载失败" } });
    expect(history.slice(2)).toEqual(records.slice(2));
    expect(state.confirmOfflineSubmission).not.toHaveBeenCalled();
});

it.each(["second-page", "duplicate", "single-duplicate", "bound", "switch"])("bounds manual 123 pagination and rejects ambiguous or stale results (%s)", async reason => {
    const listTasks = vi.fn(async (_provider, { page }) => {
        const items = Array.from({ length: 100 }, (_, i) => ({ id: String(page * 100 + i), resourceId: String(100 + page * 100 + i), statusCode: 2 }));
        if (reason.endsWith("duplicate") || reason === "bound" && page === 1) items[0].resourceId = "1";
        if (reason === "single-duplicate" && page === 2) items[0].statusCode = 3;
        if (page === 2 && !["bound", "single-duplicate"].includes(reason)) items[1].resourceId = reason === "duplicate" ? "2" : "1";
        if (reason === "switch" && page === 2) token.mockResolvedValue("changed");
        return { page, items, total: reason === "bound" ? 1200 : 200 };
    });
    const { controller, scope, records, token, state } = await submitted123(reason === "duplicate" ? 2 : 1, { listTasks });
    const summary = await controller.refreshSubmitted123Statuses(records, scope);
    expect(listTasks.mock.calls.map(([, request]) => request.page)).toEqual(reason === "bound" ? [1,2,3,4,5,6,7,8,9,10] : [1,2]);
    expect(summary.updated).toBe(["second-page", "duplicate"].includes(reason) ? 1 : 0);
    expect(summary.unresolved).toBe(records.length - summary.updated);
    if (reason === "duplicate") expect(state.updateOfflineVerification).toHaveBeenCalledWith(expect.objectContaining({ attemptId: records[1].id }));
});

it.each(["binding", "attempt", "resource", "provider", "changed", "stale", "retained", "duplicate", "missing-total"])("does not update 123 history with unreliable evidence (%s)", async reason => {
    const listTasks = vi.fn(async () => ({ total: reason === "missing-total" ? undefined : 1, items: [{ id: "task", resourceId: "1", status: "已完成" }] }));
    const { controller, scope, query, records, state, receipts, token } = await submitted123(1, { listTasks });
    const key = await controller.getSubmissionReceiptKey(records[0].resource);
    const receipt = receipts.read(key, 60000);
    if (reason === "binding") delete receipt.accountBinding;
    if (reason === "attempt") receipt.attemptId = "other";
    if (reason === "resource") receipt.resolutionId = "other";
    if (reason === "provider") receipt.providerId = "115";
    if (reason === "duplicate") records.push({ ...records[0], id: "other" });
    receipts.restore(key, JSON.stringify(receipt));
    const cloudState = await query.refresh(true, scope.signal);
    if (reason === "changed") token.mockResolvedValue("other");
    if (reason === "stale") {
        token.mockResolvedValue("other");
        const account = await controller.getSubmissionAccount("123", scope);
        receipts.restore(key, JSON.stringify({ ...receipt, accountBinding: account.binding }));
    }
    if (reason === "retained") cloudState.pan123.failures = 1;
    expect(await controller.refreshSubmitted123Statuses(records, scope, { cloudState })).toEqual({
        updated: 0, completed: 0, failed: 0, running: 0, unresolved: records.length,
    });
    expect(listTasks).toHaveBeenCalledOnce();
    expect(state.updateOfflineVerification).not.toHaveBeenCalled();
});

it.each(["account", "scope", "setting"])("discards a late 123 status page after the %s changes", async change => {
    const listTasks = vi.fn(async () => {
        if (change === "account") token.mockResolvedValue("another");
        else if (change === "setting") settings.snapshot = () => ({ enable123Offline: false });
        else scope.dispose();
        return { total: 1, items: [{ id: "task", resourceId: "1", status: "已完成" }] };
    });
    const { controller, scope, records, state, token, settings } = await submitted123(1, { listTasks });
    const pending = controller.refreshSubmitted123Statuses(records, scope);
    if (change === "scope") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else expect(await pending).toMatchObject({ updated: 0, unresolved: 1 });
    expect(state.updateOfflineVerification).not.toHaveBeenCalled();
});

it("does not overwrite a newer 123 history result when the dialog still has an old submitted row", async () => {
    const listTasks = vi.fn(async () => ({ total: 1, items: [{ id: "task", resourceId: "1", status: "失败" }] }));
    const { controller, records, state, scope } = await submitted123(1, { listTasks });
    await state.updateOfflineVerification({ attemptId: records[0].id, verification: { status: "verified", code: "VERIFIED" } });
    state.updateOfflineVerification.mockClear();
    expect(await controller.refreshSubmitted123Statuses(records, scope)).toMatchObject({ updated: 0, unresolved: 1 });
    expect(state.updateOfflineVerification).not.toHaveBeenCalled();
    expect((await state.getOfflineHistory())[0].status).toBe("success");
});
