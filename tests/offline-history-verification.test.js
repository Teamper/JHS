// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDialogController } from "../src/features/library/history-dialog-controller.js";
import { OfflineService } from "../src/services/offline-service.js";
import { IntegrationRegistry } from "../src/app/integration-registry.js";
import { JhsEventBus } from "../src/core/event-bus.js";
import { LayerDialogAdapter } from "../src/platform/userscript/layer-dialog-adapter.js";

const cleanups = [];
afterEach(() => {
    while (cleanups.length) cleanups.pop()();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

function createOfflineDialogHarness(offlineItems, { getOfflineController } = {}) {
    let dialogEntry = null;
    const dialog = {
        open: vi.fn((options) => {
            const root = document.createElement("section");
            root.className = "layui-layer";
            root.id = "layui-layer1";
            root.innerHTML = '<div class="layui-layer-title"></div><div class="layui-layer-content"></div>';
            root.querySelector(".layui-layer-content").innerHTML = options.content;
            document.body.append(root);
            dialogEntry = { root, options };
            options.success?.(root, 1);
            return 1;
        }),
        close: vi.fn(() => {
            if (!dialogEntry) return;
            const current = dialogEntry;
            dialogEntry = null;
            current.root.remove();
            current.options.end?.();
        }),
        confirm: vi.fn(),
    };
    const offlineService = new OfflineService(new IntegrationRegistry());
    const FakeTabulator = class {
        on() {}
        destroy() {}
        async setPage() {}
        getRows() { return []; }
        deselectRow() {}
        clearSort() {}
    };
    vi.stubGlobal("Tabulator", FakeTabulator);
    const controller = new HistoryDialogController({
        document,
        window,
        jquery,
        domUi: { enhanceSelect: vi.fn(), setSelectValue: vi.fn(), tableConstructor: FakeTabulator },
        dialog,
        notifications: { info: vi.fn(), error: vi.fn(), ok: vi.fn() },
        logger: { error: vi.fn(), warn: vi.fn() },
        clipboard: { copyText: vi.fn(async () => true) },
        movie: { matchesProviderUrl: () => false, externalSiteOrigin: () => "https://javdb.com" },
        settings: { snapshot: () => ({}) },
        state: {},
        repository: {
            state: async () => [],
            activity: async () => ({ entries: [] }),
            offline: async () => offlineItems,
        },
        site: "javdb",
        getOfflineController,
        offlineService,
    });
    cleanups.push(() => controller.dispose());
    return { controller, dialog, offlineService };
}

describe("offline history verification status pills", () => {
    it("renders cached verification pill, updates live on onVerificationUpdate, and unsubscribes on view switch and dialog close", async () => {
        const hash1 = "a".repeat(40);
        const hash2 = "b".repeat(40);
        const { controller, dialog, offlineService } = createOfflineDialogHarness([
            { id: "task-1", providerId: "115", carNum: "ABC-001", status: "submitted", resource: `magnet:?xt=urn:btih:${hash1}`, createdAt: 1750000000000 },
            { id: "task-2", providerId: "115", carNum: "ABC-002", status: "submitted", resource: `magnet:?xt=urn:btih:${hash2}`, createdAt: 1750000001000 },
        ]);

        const completeHash1 = offlineService.beginVerification(
            { infoHash: hash1 },
            { status: "pending", code: "VERIFYING", summary: "核验中…", largestVideoBytes: 0, removedTask: false, removedFileCount: 0 },
        );
        completeHash1({ status: "verified", code: "VERIFIED", summary: "核验通过（主视频 2.10 GB）", largestVideoBytes: 2.1 * 1024 ** 3, removedTask: false, removedFileCount: 0 });

        const subscribeSpy = vi.spyOn(offlineService, "onVerificationUpdate");
        let capturedUnsubscribe = null;
        subscribeSpy.mockImplementation((listener) => {
            const unsub = OfflineService.prototype.onVerificationUpdate.call(offlineService, listener);
            const wrapped = vi.fn(unsub);
            capturedUnsubscribe = wrapped;
            return wrapped;
        });

        controller.openHistory();
        await controller.showHistoryView("offline");
        await vi.waitFor(() => expect(controller.historyRoot.find(".jhs-offline-verify-pill")).toHaveLength(1));
        expect(controller.historyRoot.find(".jhs-offline-verify-pill").text()).toBe("核验通过（主视频 2.10 GB）");
        expect(controller.historyRoot.find(".jhs-offline-verify-pill").hasClass("jhs-pill--success")).toBe(true);

        const completeHash2 = offlineService.beginVerification(
            { infoHash: hash2 },
            { status: "pending", code: "VERIFYING", summary: "核验中…", largestVideoBytes: 0, removedTask: false, removedFileCount: 0 },
        );
        expect(controller.historyRoot.find(".jhs-offline-verify-pill")).toHaveLength(2);
        expect(controller.historyRoot.text()).toContain("核验中…");

        completeHash2({ status: "pending", code: "WAIT_INDEX", summary: "3 秒后自动复查" }, true);
        expect(controller.historyRoot.text()).toContain("3 秒后自动复查");
        completeHash2({ status: "unverified", code: "VIDEO_UNDERSIZED", summary: "主视频未达到体积门槛，已保留文件", largestVideoBytes: 50, removedTask: false, removedFileCount: 0 });
        expect(controller.historyRoot.text()).toContain("主视频未达到体积门槛，已保留文件");
        expect(controller.historyRoot.find(".jhs-offline-verify-pill.jhs-pill--warn")).toHaveLength(1);
        const attention = controller.historyRoot.find(".jhs-offline-attention");
        expect(attention.text()).toBe("需处理 1");
        attention.trigger("click");
        expect(controller.historyRoot.find(".jhs-record-card").filter((_, row) => row.style.display !== "none")).toHaveLength(1);
        expect(controller.historyRoot.find(".is-attention").text()).toContain("ABC-002");

        // Switching away from offline tab unsubscribes via LifecycleScope.
        await controller.showHistoryView("activity");
        expect(capturedUnsubscribe).toHaveBeenCalledOnce();

        // Re-opening offline tab creates a fresh subscription, released when dialog closes.
        await controller.showHistoryView("offline");
        const secondUnsub = capturedUnsubscribe;
        dialog.close(1);
        expect(secondUnsub).toHaveBeenCalledOnce();
    });

    it("uses jhs-pill--danger/wrap for failed or undersized status and confirms before deleting pending records", async () => {
        const hash = "c".repeat(40);
        const { controller, dialog, offlineService } = createOfflineDialogHarness([
            { id: "pending-1", providerId: "115", carNum: "XYZ-001", status: "pending", submissionOutcome: "unknown", resource: `magnet:?xt=urn:btih:${hash}`, createdAt: 1750000000000 },
        ]);
        const finish = offlineService.beginVerification(
            { infoHash: hash },
            { status: "pending", code: "VERIFYING", summary: "核验中…", largestVideoBytes: 0, removedTask: false, removedFileCount: 0 },
        );
        finish({ status: "undersized", code: "VIDEO_UNDERSIZED", summary: "主视频体积不足", largestVideoBytes: 10, removedTask: true, removedFileCount: 1 });

        controller.openHistory();
        await controller.showHistoryView("offline");
        await vi.waitFor(() => expect(controller.historyRoot.find(".jhs-offline-verify-pill")).toHaveLength(1));
        const pill = controller.historyRoot.find(".jhs-offline-verify-pill");
        expect(pill.hasClass("jhs-pill--danger")).toBe(true);
        expect(pill.hasClass("jhs-pill--wrap")).toBe(true);

        controller.historyRoot.find(".jhs-delete-offline").trigger("click");
        await vi.waitFor(() => expect(dialog.confirm).toHaveBeenCalledOnce());
        expect(dialog.confirm.mock.calls[0][1]).toMatchObject({ tone: "danger", confirmText: "移除" });
    });

    it("falls back to persisted item.verification snapshot after refresh and shows 已完成 when verified", async () => {
        const hash1 = "d".repeat(40);
        const hash2 = "e".repeat(40);
        const { controller, offlineService } = createOfflineDialogHarness([
            {
                id: "persisted-1",
                providerId: "115",
                carNum: "DEF-001",
                status: "submitted",
                resource: `magnet:?xt=urn:btih:${hash1}`,
                createdAt: 1750000000000,
                verification: { status: "verified", code: "VERIFIED", summary: "已核验并重命名（2.40 GB）", updatedAt: 1750000005000 },
            },
            {
                id: "persisted-2",
                providerId: "115",
                carNum: "DEF-002",
                status: "submitted",
                resource: `magnet:?xt=urn:btih:${hash2}`,
                createdAt: 1750000001000,
                verification: { status: "unverified", code: "TASK_NOT_FOUND", summary: "未找到任务", updatedAt: 1750000005000 },
            },
        ]);

        // Live in-memory verification overrides persisted snapshot for persisted-2.
        offlineService.beginVerification(
            { attemptId: "persisted-2", infoHash: hash2 },
            { status: "pending", code: "VERIFYING", summary: "实时核验中…", largestVideoBytes: 0, removedTask: false, removedFileCount: 0 },
        );

        controller.openHistory();
        await controller.showHistoryView("offline");
        await vi.waitFor(() => expect(controller.historyRoot.find(".jhs-offline-verify-pill")).toHaveLength(2));
        const text = controller.historyRoot.text();
        expect(text).toContain("已核验并重命名（2.40 GB）");
        expect(text).toContain("115 · 已完成");
        expect(text).toContain("实时核验中…");
        expect(text).not.toContain("未找到任务");
    });

    it.each(["refresh", "switch", "close", "detach"])("owns single 115 verification independently of row rendering on %s", async action => {
        const items = [{ id: "attempt", providerId: "115", carNum: "ABC-001", status: "pending", submissionOutcome: "unknown", resource: "fixture" }];
        const events = new JhsEventBus("offline-history-test");
        cleanups.push(() => events.channel.close());
        let resume;
        const account = new Promise(resolve => { resume = resolve; });
        const enqueue = vi.fn();
        const offline = { hasProvider: () => true, canOpenProvider: () => false, checkPendingSubmission: vi.fn(async (_, scope) => {
            await events.emit("offline-history-changed", {}, { broadcast: false });
            await account;
            scope.assertActive();
            enqueue();
            return { found: true };
        }) };
        const { controller, dialog } = createOfflineDialogHarness(items, { getOfflineController: () => offline });
        if (action === "detach") controller.dialog = new LayerDialogAdapter(dialog);
        controller.events = events;
        controller.openHistory();
        const root = controller.historyRoot;
        await vi.waitFor(() => expect(controller.dialogScope).toBeTruthy());
        root.find('[data-history-view="offline"]').trigger("click");
        const button = () => root.find(".jhs-retry-offline");
        await vi.waitFor(() => expect(button()).toHaveLength(1));
        const first = button()[0];
        button().trigger("click");
        await vi.waitFor(() => expect(button()[0]).not.toBe(first));
        expect(button().prop("disabled")).toBe(true);
        button().trigger("click");
        expect(offline.checkPendingSubmission).toHaveBeenCalledOnce();
        const scope = offline.checkPendingSubmission.mock.calls[0][1];
        if (action === "switch") await controller.showHistoryView("activity");
        if (action === "close") dialog.close();
        if (action === "detach") {
            root[0].remove();
            await vi.waitFor(() => expect(controller.dialogId).toBeNull());
            expect(controller.dialogScope).toBeNull();
            expect(controller.offlineVerifyScope).toBeNull();
            controller.openHistory();
            expect(dialog.open).toHaveBeenCalledTimes(2);
            expect(controller.historyRoot[0].isConnected).toBe(true);
        }
        expect(scope.disposed).toBe(action !== "refresh");
        resume();
        await Promise.allSettled([offline.checkPendingSubmission.mock.results[0].value]);
        await vi.waitFor(() => expect(controller.offlineCheck).toBeNull());
        expect(enqueue).toHaveBeenCalledTimes(action === "refresh" ? 1 : 0);
        expect(controller.notifications.error).not.toHaveBeenCalled();
        if (action === "refresh") expect(button().prop("disabled")).toBe(false);
    });

    it("checks uncertain submissions only and shows retry exclusively for definitive failures", async () => {
        const items = [
            { id: "one", providerId: "115", carNum: "ABC-001", status: "success", verification: { status: "verified", renameCode: "COLLISION" } },
            { id: "two", providerId: "123", carNum: "ABC-002", status: "pending", submissionOutcome: "unknown", resource: "dummy" },
            { id: "three", providerId: "123", carNum: "ABC-003", status: "failed", submissionOutcome: "failed" },
            { id: "four", providerId: "123", carNum: "ABC-004", status: "success" },
        ];
        const offline = { hasProvider: () => true, canOpenProvider: () => false, retryOfflineRecord: vi.fn(), checkPendingSubmission: vi.fn(async () => ({ found: false })) };
        const { controller } = createOfflineDialogHarness(items, { getOfflineController: () => offline });
        controller.openHistory();
        await controller.showHistoryView("offline");
        const root = controller.historyRoot;
        expect(root.find(".jhs-offline-attention").text()).toBe("需处理 3");
        expect(root.find(".jhs-retry-offline").map((_, v) => v.textContent).get()).toEqual(["重试","核验提交结果"]);
        root.find('.jhs-retry-offline[data-id="two"]').trigger("click");
        await vi.waitFor(() => expect(offline.checkPendingSubmission).toHaveBeenCalledOnce());
        expect(offline.retryOfflineRecord).not.toHaveBeenCalled();
        root.find('.jhs-retry-offline[data-id="three"]').trigger("click");
        await vi.waitFor(() => expect(offline.retryOfflineRecord).toHaveBeenCalledOnce());
    });

    it("renders 重新核验 button for eligible 115 records and invokes reverifyOfflineRecord without resubmitting", async () => {
        const hash1 = "1".repeat(40);
        const hash2 = "2".repeat(40);
        const items = [
            { id: "done-1", providerId: "115", carNum: "RVF-001", status: "submitted", submissionOutcome: "exists", resource: `magnet:?xt=urn:btih:${hash1}`, createdAt: 1750000000000 },
            { id: "unk-1", providerId: "115", carNum: "RVF-002", status: "pending", submissionOutcome: "unknown", resource: `magnet:?xt=urn:btih:${hash2}`, createdAt: 1750000001000 },
        ];
        const offline = {
            registry: { providers: new Map([["115", { openUrl: () => "https://115.com" }]]) },
            submitResource: vi.fn(),
            reverifyOfflineRecord: vi.fn(async () => true),
        };
        const { controller } = createOfflineDialogHarness(items, { getOfflineController: () => offline });

        controller.openHistory();
        await controller.showHistoryView("offline");
        await vi.waitFor(() => expect(controller.historyRoot.find(".jhs-reverify-offline")).toHaveLength(1));
        expect(controller.historyRoot.find(".jhs-reverify-offline").attr("data-id")).toBe("done-1");

        controller.historyRoot.find(".jhs-reverify-offline").trigger("click");
        await vi.waitFor(() => expect(offline.reverifyOfflineRecord).toHaveBeenCalledOnce());
        expect(offline.reverifyOfflineRecord).toHaveBeenCalledWith(items[0]);
        expect(offline.submitResource).not.toHaveBeenCalled();
    });

    it.each(["success", "failed"])("reserves a 115 %s attempt before reading history and releases it after recheck", async status => {
        const item = { id: "check-1", status, providerId: "115", resource: "fixture", carNum: "ABC-123",
            ...(status === "failed" && { verification: { status: "failed", code: "TASK_FAILED" } }) };
        let finishRead, finishCheck;
        const offline = { reverifyOfflineRecord: vi.fn(() => new Promise(resolve => { finishCheck = resolve; })) };
        const { controller, offlineService } = createOfflineDialogHarness([item], { getOfflineController: () => offline });
        controller.openHistory();
        await vi.waitFor(() => expect(controller.dialogScope).toBeTruthy());
        await controller.showHistoryView("offline");
        vi.spyOn(controller.historyRepository, "offline").mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
        controller.historyRoot.find(".jhs-reverify-offline").trigger("click");
        const current = () => offlineService.getVerificationStatus(item.id);
        expect(current()).toMatchObject({ status: "pending" });
        finishRead([item]);
        await vi.waitFor(() => expect(finishCheck).toBeDefined());
        expect(current()).toMatchObject({ status: "pending" });
        await controller.renderOfflineHistory();
        const recheck = () => controller.historyRoot.find(".jhs-reverify-offline");
        expect(recheck().prop("disabled")).toBe(true);
        finishCheck();
        await vi.waitFor(() => expect(current()).toBeNull());
        await vi.waitFor(() => expect(recheck().prop("disabled")).toBe(false));
    });

    it("reports active downloads separately from 123 tasks lacking evidence", async () => {
        const offline = { refreshSubmitted123Statuses: vi.fn(async () => ({ updated: 0, running: 1, unresolved: 1 })) };
        const { controller } = createOfflineDialogHarness([1,2].map(i => ({ id: "record-" + i, providerId: "123", status: "submitted" })), { getOfflineController: () => offline });
        controller.offlineTasks = { refresh: async () => ({}) };
        controller.openHistory();
        await controller.showHistoryView("offline");
        await controller.verifyPendingOffline(controller.historyRoot.find(".jhs-verify-offline")[0]);
        expect(controller.notifications.info).toHaveBeenCalledWith(expect.stringContaining("123 排队或下载中 1 项，1 项 123 任务未能确认"));
    });
    it("refreshes submitted 123 task statuses reusing the same cloud refresh and re-renders offline history (#7)", async () => {
        const cloud = { oneTwoThree: { enabled: true, needsLogin: false } };
        let items = [
            { id: "p123-sub", providerId: "123", carNum: "PAN-001", status: "submitted", resource: "magnet:?xt=urn:btih:" + "1".repeat(40), createdAt: 1750000000000 },
            { id: "p123-done", providerId: "123", carNum: "PAN-002", status: "success", resource: "magnet:?xt=urn:btih:" + "2".repeat(40), createdAt: 1750000001000 },
            { id: "p115-sub", providerId: "115", carNum: "ONE-001", status: "submitted", resource: "magnet:?xt=urn:btih:" + "3".repeat(40), createdAt: 1750000002000 },
        ];
        const offline = {
            checkPendingSubmissionsBatch: vi.fn(async () => ({ confirmed: 0, failures: 0 })),
            refreshSubmitted123Statuses: vi.fn(async (submitted) => {
                items = items.map(item => item.id === submitted[0].id ? { ...item, status: "success" } : item);
                return { updated: 1, failures: 0 };
            }),
        };
        const { controller } = createOfflineDialogHarness(items, { getOfflineController: () => offline });
        controller.offlineTasks = { refresh: vi.fn(async () => cloud) };
        controller.historyRepository.offline = async () => items;

        controller.openHistory();
        await controller.showHistoryView("offline");
        await vi.waitFor(() => expect(controller.historyRoot.find(".jhs-verify-offline")).toHaveLength(1));
        expect(controller.historyRoot.text()).toContain("已提交");

        controller.historyRoot.find(".jhs-verify-offline").trigger("click");
        await vi.waitFor(() => expect(offline.refreshSubmitted123Statuses).toHaveBeenCalledOnce());
        expect(controller.offlineTasks.refresh).toHaveBeenCalledOnce();
        expect(offline.refreshSubmitted123Statuses).toHaveBeenCalledWith(
            [expect.objectContaining({ id: "p123-sub", providerId: "123", status: "submitted" })],
            expect.anything(),
            { cloudState: cloud },
        );
        await vi.waitFor(() => expect(controller.notifications.info).toHaveBeenCalledWith("已核验确认 0 项，更新 123 状态 1 项"));
        await vi.waitFor(() => expect(controller.historyRoot.text()).not.toContain("123 · 已提交"));
    });
});
