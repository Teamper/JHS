// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDialogController } from "../src/features/library/history-dialog-controller.js";
import { OfflineService } from "../src/services/offline-service.js";
import { IntegrationRegistry } from "../src/app/integration-registry.js";

const cleanups = [];
afterEach(() => {
    while (cleanups.length) cleanups.pop()();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

function createOfflineDialogHarness(offlineItems) {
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

        completeHash2({ status: "unverified", code: "VIDEO_UNDERSIZED", summary: "主视频未达到体积门槛，已保留文件", largestVideoBytes: 50, removedTask: false, removedFileCount: 0 });
        expect(controller.historyRoot.text()).toContain("主视频未达到体积门槛，已保留文件");
        expect(controller.historyRoot.find(".jhs-offline-verify-pill.jhs-pill--warn")).toHaveLength(1);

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
});
