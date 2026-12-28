// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import jquery from "jquery";
import { createToastNotifications } from "../src/core/toast-notifications.js";
import { deliverFeedback } from "../src/core/logger.js";
import { renderSnapshotPanel, showDiffPreview } from "../src/ui/settings/setting-panels.js";

function createDependencies(storage, noticeFailure = new Error("toast unavailable")) {
    const output = vi.fn(() => { throw noticeFailure; });
    const notifications = { ...createToastNotifications(output, deliverFeedback), error: vi.fn() };
    const logger = { error: vi.fn(), warn: vi.fn() };
    const close = vi.fn();
    const timers = [];
    const window = { setTimeout: vi.fn((callback, delay) => { timers.push({ callback, delay }); return timers.length; }), location: { reload: vi.fn() } };
    const utilities = { getResponsiveArea: () => ["700px", "auto"], q: vi.fn((_event, _message, confirm) => { utilities.confirmPromise = confirm(); }) };
    return { jquery, backup: storage, utilities, notifications, logger, domUi: { loading: () => ({ close }) }, window, timers, close, output };
}

function installSnapshotTable(deps) {
    deps.domUi.tableConstructor = class {
        constructor(_target, options) {
            const row = document.createElement("div");
            let rendered;
            row.innerHTML = options.columns.at(-1).formatter({ getData: () => options.data[0], getElement: () => row }, null, (callback) => { rendered = callback; });
            document.querySelector("#snapshot-list").append(row);
            rendered();
        }
    };
}

describe("settings backup post-commit boundary", () => {
    beforeEach(() => { document.body.innerHTML = '<div id="snapshot-list"></div>'; });

    it("reloads after a committed import even when its success notice fails", async () => {
        const storage = { createSnapshot: vi.fn(async () => {}), importData: vi.fn(async () => {}) };
        const deps = createDependencies(storage);
        let options;
        const dialog = { open: vi.fn((value) => { options = value; return 7; }), close: vi.fn() };
        const diff = { summary: { added: 1, removed: 0, modified: 0, unchanged: 0 }, stores: { appData: { status: "added", oldCount: 0, newCount: 1, added: [1], removed: [], modified: [] } } };
        const backup = { data_version: 3, setting: { themeMode: "dark" } };
        showDiffPreview(diff, backup, null, dialog, deps);

        await options.btn2(7);

        expect(storage.createSnapshot).not.toHaveBeenCalled();
        expect(storage.importData).toHaveBeenCalledExactlyOnceWith(backup, expect.objectContaining({ signal: expect.any(AbortSignal), assertActive: expect.any(Function) }));
        expect(deps.output).toHaveBeenCalledOnce();
        expect(deps.notifications.error).not.toHaveBeenCalled();
        expect(deps.timers).toHaveLength(1);
        expect(deps.timers[0].delay).toBe(1000);
        expect(deps.close).toHaveBeenCalledOnce();
    });

    it("reloads after a committed snapshot restore even when its success notice fails", async () => {
        const data = { data_version: 4, car_list: [] };
        const storage = { getSnapshotList: vi.fn(async () => [{ id: "synthetic-snapshot", name: "synthetic", source: "manual" }]),
            getSnapshot: vi.fn(async () => ({ data })), importData: vi.fn(async () => {}) };
        const deps = createDependencies(storage);
        deps.dialog = { open: vi.fn(() => 3), close: vi.fn() };
        deps.previewBackupRestore = vi.fn(async () => ({ summary: { modified: 1 }, baseline: "base", preserved: ["favorite_actresses"],
            stores: { car_list: { status: "modified", oldCount: 1, newCount: 0, removed: [{}], added: [], modified: [] } } }));
        installSnapshotTable(deps);
        await renderSnapshotPanel(deps);

        document.querySelector(".snap-restore").click();
        await vi.waitFor(() => expect(deps.dialog.open).toHaveBeenCalledOnce());
        expect(storage.getSnapshot).toHaveBeenCalledExactlyOnceWith("synthetic-snapshot");
        expect(storage.importData).not.toHaveBeenCalled();
        const preview = deps.dialog.open.mock.calls[0][0];
        expect(preview.content).toContain("将清空鉴定记录");
        expect(preview.content).toContain("保留本机数据（收藏演员）");
        await preview.btn2(3);
        expect(deps.previewBackupRestore).toHaveBeenCalledWith(storage, data, expect.any(Function), { localSnapshot: true });
        expect(storage.importData).toHaveBeenCalledExactlyOnceWith(data, expect.objectContaining({ baseline: "base", snapshotSource: "auto-restore", localSnapshot: true }));
        expect(deps.notifications.error).not.toHaveBeenCalled();
        expect(deps.timers).toHaveLength(1);
        expect(deps.close).toHaveBeenCalledTimes(2);
    });

    it("refreshes the list after a committed snapshot deletion when its success notice fails", async () => {
        let deleted = false;
        const storage = {
            getSnapshotList: vi.fn(async () => deleted ? [] : [{ id: "synthetic-snapshot", name: "synthetic", source: "manual" }]),
            deleteSnapshot: vi.fn(async () => { deleted = true; }),
        };
        const deps = createDependencies(storage);
        installSnapshotTable(deps);
        await renderSnapshotPanel(deps);

        document.querySelector(".snap-delete").click();
        await deps.utilities.confirmPromise;

        expect(storage.deleteSnapshot).toHaveBeenCalledExactlyOnceWith("synthetic-snapshot");
        expect(deps.notifications.error).not.toHaveBeenCalled();
        expect(jquery("#snapshot-list").text()).toContain("暂无恢复点");
    });

    it("reports a real import persistence failure and does not schedule a reload", async () => {
        const storage = { createSnapshot: vi.fn(async () => {}), importData: vi.fn(async () => { throw new Error("synthetic write failure"); }) };
        const deps = createDependencies(storage);
        let options;
        const dialog = { open: vi.fn((value) => { options = value; return 7; }), close: vi.fn() };
        const diff = { summary: { added: 1, removed: 0, modified: 0, unchanged: 0 }, stores: { appData: { status: "added", oldCount: 0, newCount: 1, added: [1], removed: [], modified: [] } } };
        showDiffPreview(diff, { data_version: 3 }, null, dialog, deps);

        await options.btn2(7);

        expect(deps.notifications.error).toHaveBeenCalledWith("数据导入失败，请检查文件");
        expect(deps.logger.error).toHaveBeenCalledWith(expect.objectContaining({ message: "synthetic write failure" }));
        expect(deps.timers).toHaveLength(0);
        expect(deps.close).toHaveBeenCalledOnce();
    });
});
