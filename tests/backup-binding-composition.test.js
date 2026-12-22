// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { mountCloudBackupPanel } from "../src/features/settings/cloud-backup-panel.js";
import { CloudBackupService } from "../src/services/cloud-backup-service.js";

it("does not clear a binding replaced in another tab since the panel was opened", async () => {
    const scope = new LifecycleScope("stale-panel");
    const values = new Map();
    const shared = {
        offline: {
            getAccountIdentity: async () => ({ accountId: "1001" }),
            listDirectory: async (_, directoryId) => ({ directoryId, items: [], hasMore: false }),
        },
        storage: {
            getValue: async key => structuredClone(values.get(key)),
            setValue: async (key, value) => values.set(key, structuredClone(value)),
            listValues: async () => [...values.keys()],
        },
        locks: { request: (_, run) => run() },
    };
    const cloudBackup = new CloudBackupService(shared);
    const otherTab = new CloudBackupService(shared);
    const target = { folderId: "12", folderName: "原目录" };
    await cloudBackup.saveTargetFolder(target);
    const host = document.createElement("div");
    host.id = "cloud-backup-panel";
    document.body.append(host);
    const notifications = { error: vi.fn(), ok: vi.fn(), info: vi.fn() };
    try {
        mountCloudBackupPanel(document, { document, window, scope, cloudBackup, notifications, logger: { error: vi.fn() } });
        await vi.waitFor(() => expect(host.querySelector("#cloud-backup-target-text").textContent).toContain("原目录"));
        await otherTab.saveTargetFolder({ folderId: "15", folderName: "新目录" });
        const rebound = await otherTab.saveTargetFolder(target);
        host.querySelector("#cloud-backup-clear-dir-btn").click();
        await vi.waitFor(() => expect(notifications.error).toHaveBeenCalled());
        expect(notifications.ok).not.toHaveBeenCalled();
        expect((await otherTab.getStatus()).target).toEqual(rebound);
    } finally {
        scope.dispose();
        host.remove();
    }
});
