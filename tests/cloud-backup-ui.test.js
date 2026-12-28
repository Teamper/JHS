// @vitest-environment jsdom
import jquery from "jquery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptCloudBackupEnvelope } from "../src/core/cloud-backup-envelope.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { CloudBackupService } from "../src/services/cloud-backup-service.js";
import { mountCloudBackupPanel } from "../src/features/settings/cloud-backup-panel.js";
import { importSettingData } from "../src/features/settings/setting-backup.js";
import { showDiffPreview } from "../src/ui/settings/setting-panels.js";
import * as templates from "../src/ui/settings/setting-templates.js";

function createDialogHarness() {
    let nextId = 1;
    const active = new Map();
    const dialog = {
        open: vi.fn((options) => {
            const id = nextId++;
            const shell = document.createElement("div");
            shell.id = `layui-layer${id}`;
            shell.className = "layui-layer jhs-dialog jhs-ui";
            const contentEl = options.content?.jquery ? options.content[0] : options.content;
            if (contentEl instanceof HTMLElement) shell.appendChild(contentEl);
            document.body.appendChild(shell);
            active.set(id, { shell, options });
            options.success?.(shell, id);
            return id;
        }),
        close: vi.fn((id) => {
            const entry = active.get(id);
            if (!entry) return;
            active.delete(id);
            entry.options.end?.();
            entry.shell.remove();
        }),
    };
    return dialog;
}

function createPanelDeps(overrides = {}) {
    const scope = new LifecycleScope("test:cloud-backup-panel");
    const dialog = createDialogHarness();
    const notifications = { ok: vi.fn(), info: vi.fn(), error: vi.fn() };
    const logger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
    const cloudBackup = {
        getStatus: vi.fn(async () => ({ authenticated: true, accountId: "1001", target: { folderId: "12", folderName: "备份目录" }, availabilityError: null })),
        listFolders: vi.fn(async () => ({ accountId: "1001", directoryId: "0", parentId: "0", items: [], hasMore: false })),
        saveTargetFolder: vi.fn(async ({ folderId, folderName }) => ({ folderId, folderName, updatedAt: Date.now() })),
        clearTargetFolder: vi.fn(async () => {}),
        createBackup: vi.fn(async () => ({
            record: { key: "k1", accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-1234abcd.json", size: 512, state: "pending", message: "上传响应已返回，远端文件尚待核实", updatedAt: Date.now() },
            filename: "JHS-backup-20260401T000000Z-1234abcd.json",
            size: 512,
            folderId: "12",
            accountId: "1001",
        })),
        listHistory: vi.fn(async () => ({ accountId: "1001", target: { folderId: "12", folderName: "备份目录" }, remoteFiles: [], uploadRecords: [] })),
        reconcileRecord: vi.fn(async (key) => ({ key, accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-1234abcd.json", size: 512, state: "success", message: "已核实上传完成", updatedAt: Date.now() })),
        ...overrides.cloudBackup,
    };
    return {
        scope,
        dialog,
        notifications,
        logger,
        cloudBackup,
        jquery,
        document,
        window,
        isActive: () => !scope.disposed,
        ...overrides,
        cloudBackup,
    };
}

let activeScopes = [];

beforeEach(() => {
    document.body.innerHTML = "";
    activeScopes = [];
});

afterEach(() => {
    for (const s of activeScopes) s.dispose();
    activeScopes = [];
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

describe("115 cloud backup settings panel UI", () => {
    it("renders mount container in data-panel template without duplicate IDs", () => {
        const html = templates.buildSettingDialogHtml("data-panel");
        document.body.innerHTML = html;
        expect(document.querySelector("#data-panel #cloud-backup-panel")).toBeTruthy();
        expect(templates.resolveSettingPanel("cloud-backup-panel")).toEqual({ group: "data-panel", section: "cloud-backup-panel" });
    });

    it.each([
        [
            "unauthenticated",
            { authenticated: false, accountId: "", target: null, availabilityError: "请先登录 115 或检查网络" },
            { statusIncludes: "请先登录 115 网页版", targetIncludes: "尚未绑定", pickDisabled: true, createDisabled: true, historyDisabled: true },
        ],
        [
            "authenticated without target",
            { authenticated: true, accountId: "888", target: null, availabilityError: null },
            { statusIncludes: "888", targetIncludes: "尚未选择备份目录", pickDisabled: false, createDisabled: true, historyDisabled: false },
        ],
        [
            "authenticated with target",
            { authenticated: true, accountId: "888", target: { folderId: "42", folderName: '我的备份 <img src=x onerror=1>' }, availabilityError: null },
            { statusIncludes: "888", targetIncludes: '我的备份 <img src=x onerror=1>', pickDisabled: false, createDisabled: false, historyDisabled: false },
        ],
    ])("renders status summary accurately when %s", async (_name, status, expected) => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        const deps = createPanelDeps({ cloudBackup: { getStatus: vi.fn(async () => status) } });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);

        await vi.waitFor(() => {
            expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain(expected.statusIncludes);
        });
        expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain(expected.targetIncludes);
        expect(document.querySelector("#cloud-backup-target-text img")).toBeNull();
        expect(document.querySelector("#cloud-backup-pick-dir-btn").disabled).toBe(expected.pickDisabled);
        expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(expected.createDisabled);
        expect(document.querySelector("#cloud-backup-history-btn").disabled).toBe(expected.historyDisabled);
        expect(document.querySelector("#cloud-backup-panel .jhs-setting-help")?.textContent).toContain("明文 JSON");
    });

    it("browses folders from root, navigates up, binds target folder, and escapes malicious folder names", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        const listFolders = vi.fn(async (id) => {
            if (id === "0") return { accountId: "1001", directoryId: "0", parentId: "0", items: [{ directoryId: "12", name: '隐私备份 <img src=x onerror="alert(1)">', parentId: "0" }], hasMore: false };
            if (id === "12") return { accountId: "1001", directoryId: "12", parentId: "0", items: [{ directoryId: "99", name: "2026", parentId: "12" }], hasMore: false };
            return { accountId: "1001", directoryId: id, parentId: "12", items: [], hasMore: false };
        });
        let boundTarget = null;
        const deps = createPanelDeps({
            cloudBackup: {
                getStatus: vi.fn(async () => ({ authenticated: true, accountId: "1001", target: boundTarget, availabilityError: null })),
                listFolders,
                saveTargetFolder: vi.fn(async ({ folderId, folderName }) => {
                    boundTarget = { folderId, folderName, updatedAt: 100 };
                    return boundTarget;
                }),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-pick-dir-btn").disabled).toBe(false));

        document.querySelector("#cloud-backup-pick-dir-btn").click();
        await vi.waitFor(() => expect(document.querySelectorAll(".jhs-cloud-backup-dir-item")).toHaveLength(1));
        expect(document.querySelector(".jhs-cloud-backup-dir-item img")).toBeNull();
        expect(document.querySelector(".jhs-cloud-backup-dir-item__name")?.textContent).toBe('隐私备份 <img src=x onerror="alert(1)">');

        // Enter subfolder "12", then go back up, then re-enter and select current directory
        document.querySelector(".jhs-cloud-backup-dir-item button")?.click();
        await vi.waitFor(() => expect(listFolders).toHaveBeenCalledWith("12", expect.anything()));
        await vi.waitFor(() => expect(document.querySelector(".jhs-cloud-backup-dir-item__name")?.textContent).toBe("2026"));

        document.querySelector("#cloud-backup-dir-up-btn")?.click();
        await vi.waitFor(() => expect(document.querySelector(".jhs-cloud-backup-dir-item__name")?.textContent).toContain("隐私备份"));

        document.querySelector(".jhs-cloud-backup-dir-item button")?.click();
        await vi.waitFor(() => expect(document.querySelector(".jhs-cloud-backup-dir-path")?.textContent).toContain("隐私备份"));

        // Layer locates the shell through the original content on its delayed close.
        const finishClose = deps.dialog.close.getMockImplementation();
        deps.dialog.close.mockImplementationOnce(() => {});
        const picker = document.querySelector(".jhs-cloud-backup-dir-dialog");
        document.querySelector("#cloud-backup-dir-select-current-btn")?.click();
        await vi.waitFor(() => expect(deps.cloudBackup.saveTargetFolder).toHaveBeenCalledWith(
            { folderId: "12", folderName: '隐私备份 <img src=x onerror="alert(1)">' },
            expect.objectContaining({ expectedAccountId: "1001", expectedTarget: null }),
        ));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));
        expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("隐私备份");
        expect(deps.dialog.close).toHaveBeenCalledOnce();
        const [id] = deps.dialog.close.mock.calls[0];
        expect(picker.closest(`#layui-layer${id}`)).toBeTruthy();
        finishClose(id);
        expect(document.querySelector(".layui-layer")).toBeNull();
        expect(picker.parentNode).toBeNull();
    });

    it("confirms the plaintext destination without a password and submits only once", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        const deps = createPanelDeps();
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));

        document.querySelector("#cloud-backup-create-btn").click();
        const form = document.querySelector(".layui-layer form");
        expect(form).toBeTruthy();
        expect(form.querySelector("input")).toBeNull();
        expect(form.textContent).toContain("明文 JSON");
        expect(form.textContent).toContain("备份目录");
        expect(deps.cloudBackup.createBackup).not.toHaveBeenCalled();
        let resolveUpload;
        deps.cloudBackup.createBackup.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));
        form.dispatchEvent(new Event("submit", { cancelable: true }));
        form.dispatchEvent(new Event("submit", { cancelable: true }));
        expect(deps.cloudBackup.createBackup).toHaveBeenCalledOnce();
        expect(deps.cloudBackup.createBackup.mock.calls[0][0]).not.toHaveProperty("passphrase");

        resolveUpload({
            record: { key: "k1", accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-1234abcd.json", size: 2048, state: "pending", message: "远端文件尚待核实", updatedAt: Date.now() },
            filename: "JHS-backup-20260401T000000Z-1234abcd.json",
            size: 2048,
            folderId: "12",
            accountId: "1001",
        });

        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false));
        expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("待核验");
        expect(document.querySelector('#cloud-backup-result [data-cloud-backup-reconcile="k1"]')).toBeTruthy();
    });

    it("offers a local copy and a new confirmation after rejection without replaying the upload", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel"></div>';
        const deps = createPanelDeps();
        activeScopes.push(deps.scope);
        const download = vi.fn(), backupBytes = new ArrayBuffer(42);
        deps.utilities = { download };
        deps.cloudBackup.createBackup.mockResolvedValueOnce({
            backupBytes,
            filename: "backup.json", size: 42, record: { state: "failed", message: "115 存储端拒绝上传（HTTP 403）" },
        });
        mountCloudBackupPanel(document, deps);
        const create = document.querySelector("#cloud-backup-create-btn");
        await vi.waitFor(() => expect(create.disabled).toBe(false));
        create.click();
        const form = document.querySelector(".layui-layer form");
        form.dispatchEvent(new Event("submit", { cancelable: true }));
        const result = document.querySelector("#cloud-backup-result");
        await vi.waitFor(() => expect(result.textContent).toContain("HTTP 403"));
        expect(result.textContent).not.toContain("待核验");
        const [save, retry] = result.querySelectorAll("button");
        expect(download).not.toHaveBeenCalled();
        expect(save.textContent).toBe("保存备份到本地");
        save.click();
        expect(download).toHaveBeenCalledWith(backupBytes, "backup.json");
        retry.click();
        expect(document.querySelector(".layui-layer form")?.textContent).toContain("确认上传");
        expect(document.querySelector('.layui-layer input[type="password"]')).toBeNull();
        expect(deps.cloudBackup.createBackup).toHaveBeenCalledOnce();
        deps.scope.dispose();
        save.click();
        expect(download).toHaveBeenCalledOnce();
    });

    it("renders backup history safely against HTML injection and reconciles pending records", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        const hostileName = '<img onerror=1 src=x>';
        let reconciled = false;
        const deps = createPanelDeps({
            cloudBackup: {
                listHistory: vi.fn(async () => ({
                    accountId: "1001",
                    target: { folderId: "12", folderName: "备份目录" },
                    remoteFiles: [
                        { fileId: "f1", name: hostileName, size: 1024, folderId: "12" },
                        { fileId: "f2", name: "JHS-backup-20260401T000000Z-deadbeef.json", size: 4096, folderId: "12" },
                    ],
                    uploadRecords: [
                        reconciled
                            ? { key: "rec-pending", accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-deadbeef.json", size: 4096, state: "success", message: "已核实上传完成", updatedAt: Date.now() }
                            : { key: "rec-pending", accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-deadbeef.json", size: 4096, state: "pending", message: "上传结果待核实", updatedAt: Date.now() },
                    ],
                })),
                reconcileRecord: vi.fn(async (key) => {
                    reconciled = true;
                    return { key, accountId: "1001", folderId: "12", folderName: "备份目录", filename: "JHS-backup-20260401T000000Z-deadbeef.json", size: 4096, state: "success", message: "已核实上传完成", updatedAt: Date.now() };
                }),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history-btn").disabled).toBe(false));

        document.querySelector("#cloud-backup-history-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(false));
        expect(document.querySelector("#cloud-backup-history img")).toBeNull();
        expect(document.querySelector("#cloud-backup-history")?.textContent).toContain(hostileName);
        expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("待核验");

        const reconcileBtn = document.querySelector('#cloud-backup-history [data-cloud-backup-reconcile="rec-pending"]');
        expect(reconcileBtn).toBeTruthy();
        reconcileBtn.click();
        await vi.waitFor(() => expect(deps.cloudBackup.reconcileRecord).toHaveBeenCalledWith("rec-pending", expect.anything()));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("已完成"));
        expect(document.querySelector('#cloud-backup-history [data-cloud-backup-reconcile="rec-pending"]')).toBeNull();
    });

    it("ignores late async responses after panel scope disposal", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let resolveStatus;
        let resolveHistory;
        const deps = createPanelDeps({
            cloudBackup: {
                getStatus: vi.fn(() => new Promise(resolve => { resolveStatus = resolve; })),
                listHistory: vi.fn(() => new Promise(resolve => { resolveHistory = resolve; })),
            },
        });
        mountCloudBackupPanel(document, deps);
        expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("正在检查");

        // Dispose before status resolves
        deps.scope.dispose();
        resolveStatus({ authenticated: true, accountId: "999", target: { folderId: "1", folderName: "late-folder" }, availabilityError: null });
        await Promise.resolve();
        await Promise.resolve();
        expect(document.querySelector("#cloud-backup-target-text")?.textContent).not.toContain("late-folder");
        expect(deps.notifications.ok).not.toHaveBeenCalled();
        expect(deps.notifications.error).not.toHaveBeenCalled();
        expect(resolveHistory).toBeUndefined();
    });

    it("rejects late history update after disposal", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let resolveHistory;
        const deps = createPanelDeps({
            cloudBackup: {
                listHistory: vi.fn(() => new Promise(resolve => { resolveHistory = resolve; })),
            },
        });
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history-btn").disabled).toBe(false));

        document.querySelector("#cloud-backup-history-btn").click();
        deps.scope.dispose();
        resolveHistory({ accountId: "1001", target: null, remoteFiles: [{ fileId: "f1", name: "JHS-backup-20260401T000000Z-11112222.json", size: 100 }], uploadRecords: [] });
        await Promise.resolve();
        await Promise.resolve();
        expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
    });

    it("passes expectedAccountId and expectedTarget snapshot to save, clear, and createBackup", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let target = { folderId: "12", folderName: "旧目录", updatedAt: 12345 };
        const deps = createPanelDeps({
            cloudBackup: {
                getStatus: vi.fn(async () => ({ authenticated: true, accountId: "1001", target, availabilityError: null })),
                listFolders: vi.fn(async () => ({ accountId: "1001", directoryId: "0", parentId: "0", items: [{ directoryId: "99", name: "新目录", parentId: "0" }], hasMore: false })),
                saveTargetFolder: vi.fn(async ({ folderId, folderName }) => {
                    target = { folderId, folderName, updatedAt: 22222 };
                    return target;
                }),
                clearTargetFolder: vi.fn(async () => { target = null; }),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));

        // createBackup receives snapshot
        document.querySelector("#cloud-backup-create-btn").click();
        document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() => expect(deps.cloudBackup.createBackup).toHaveBeenCalledWith(expect.objectContaining({
            expectedAccountId: "1001",
            expectedTarget: { folderId: "12", updatedAt: 12345 },
        })));
        await vi.waitFor(() => expect(document.querySelector(".layui-layer")).toBeNull());

        // saveTargetFolder receives previous snapshot
        document.querySelector("#cloud-backup-pick-dir-btn").click();
        await vi.waitFor(() => expect(document.querySelectorAll(".jhs-cloud-backup-dir-item")).toHaveLength(1));
        document.querySelectorAll(".jhs-cloud-backup-dir-item button")[1].click();
        await vi.waitFor(() => expect(deps.cloudBackup.saveTargetFolder).toHaveBeenCalledWith(
            { folderId: "99", folderName: "新目录" },
            expect.objectContaining({ expectedAccountId: "1001", expectedTarget: { folderId: "12", updatedAt: 12345 } }),
        ));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("新目录"));

        // clearTargetFolder receives updated snapshot
        document.querySelector("#cloud-backup-clear-dir-btn").click();
        await vi.waitFor(() => expect(deps.cloudBackup.clearTargetFolder).toHaveBeenCalledWith(expect.objectContaining({
            expectedAccountId: "1001",
            expectedTarget: { folderId: "99", updatedAt: 22222 },
        })));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("尚未选择"));
    });

    it("invalidates in-flight history when clearing target or switching A -> B -> A", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let status = { authenticated: true, accountId: "1001", target: { folderId: "12", folderName: "目录A", updatedAt: 1 }, availabilityError: null };
        const pendingHistory = [];
        const deps = createPanelDeps({
            cloudBackup: {
                getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                listHistory: vi.fn(() => new Promise((resolve, reject) => pendingHistory.push({ resolve, reject }))),
                clearTargetFolder: vi.fn(async () => { status = { ...status, target: null }; }),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history-btn").disabled).toBe(false));

        // Round 1: start history on A (1001 / folder 12)
        document.querySelector("#cloud-backup-history-btn").click();
        expect(pendingHistory).toHaveLength(1);

        // Switch 1001 -> 2002 -> 1001
        status = { authenticated: true, accountId: "2002", target: { folderId: "77", folderName: "B目录", updatedAt: 2 }, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("2002"));

        status = { authenticated: true, accountId: "1001", target: { folderId: "12", folderName: "目录A", updatedAt: 1 }, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("1001"));

        // Late round-1 A response must be ignored
        pendingHistory[0].resolve({
            accountId: "1001",
            target: { folderId: "12", folderName: "目录A", updatedAt: 1 },
            remoteFiles: [{ fileId: "stale-f", name: "JHS-backup-stale.json", size: 100, folderId: "12" }],
            uploadRecords: [],
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
        expect(document.querySelector("#cloud-backup-history")?.textContent).not.toContain("stale-f");

        // Start round-2 history, then clear target; late reject must not notify error or render
        document.querySelector("#cloud-backup-history-btn").click();
        expect(pendingHistory).toHaveLength(2);
        document.querySelector("#cloud-backup-clear-dir-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("尚未选择"));
        pendingHistory[1].reject(new Error("late history error"));
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.notifications.error).not.toHaveBeenCalled();
        expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
    });

    it("closes dialogs and wipes failed bytes on account switch, while keeping failed bytes across same-account folder switch", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let status = { authenticated: true, accountId: "1001", target: { folderId: "12", folderName: "原目录", updatedAt: 1 }, availabilityError: null };
        const download = vi.fn();
        const backupBytes = new ArrayBuffer(16);
        const deps = createPanelDeps({
            utilities: { download },
            cloudBackup: {
                getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                createBackup: vi.fn(async () => ({
                    backupBytes,
                    filename: "failed-backup.json",
                    size: 16,
                    folderId: "12",
                    accountId: "1001",
                    record: { key: "k-fail", accountId: "1001", folderId: "12", filename: "failed-backup.json", size: 16, state: "failed", message: "HTTP 403" },
                })),
                listHistory: vi.fn(async () => ({
                    accountId: "1001",
                    target: status.target,
                    remoteFiles: [{ fileId: "f1", name: "JHS-backup-old-dir.json", size: 128, folderId: "12" }],
                    uploadRecords: [],
                })),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));

        // Load history and produce a failed backup with bytes
        document.querySelector("#cloud-backup-history-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("old-dir"));

        document.querySelector("#cloud-backup-create-btn").click();
        document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("HTTP 403"));
        expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("原目标：原目录");

        // Same-account folder switch clears directory history, keeps failed backup copy
        status = { authenticated: true, accountId: "1001", target: { folderId: "88", folderName: "新目录", updatedAt: 2 }, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("新目录"));
        expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
        const saveBtn = document.querySelector("#cloud-backup-result button");
        expect(saveBtn?.textContent).toBe("保存备份到本地");
        saveBtn.click();
        expect(download).toHaveBeenCalledTimes(1);

        // Open confirm dialog, then switch account -> closes dialog, clears result & blocks stale save click
        document.querySelector("#cloud-backup-create-btn").click();
        expect(document.querySelector(".layui-layer form")).toBeTruthy();
        status = { authenticated: true, accountId: "2002", target: { folderId: "55", folderName: "他账号目录", updatedAt: 9 }, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("2002"));
        expect(document.querySelector(".layui-layer")).toBeNull();
        expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(true);
        saveBtn.click();
        expect(download).toHaveBeenCalledTimes(1);
    });

    it("keeps original binding and re-verifies status when saveTargetFolder fails", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        const getStatus = vi.fn(async () => ({ authenticated: true, accountId: "1001", target: { folderId: "12", folderName: "原目录", updatedAt: 5 }, availabilityError: null }));
        const deps = createPanelDeps({
            cloudBackup: {
                getStatus,
                listFolders: vi.fn(async () => ({ accountId: "1001", directoryId: "0", parentId: "0", items: [{ directoryId: "99", name: "新目录", parentId: "0" }], hasMore: false })),
                saveTargetFolder: vi.fn(async () => { throw new Error("绑定目录已发生变化，请重新确认"); }),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-pick-dir-btn").disabled).toBe(false));
        const callsBefore = getStatus.mock.calls.length;

        document.querySelector("#cloud-backup-pick-dir-btn").click();
        await vi.waitFor(() => expect(document.querySelectorAll(".jhs-cloud-backup-dir-item")).toHaveLength(1));
        document.querySelectorAll(".jhs-cloud-backup-dir-item button")[1].click();
        await vi.waitFor(() => expect(document.querySelector(".jhs-cloud-backup-dir-dialog .jhs-field-error")?.textContent).toContain("绑定目录已发生变化"));
        expect(document.querySelector("#cloud-backup-target-text")?.textContent).toContain("原目录");
        await vi.waitFor(() => expect(getStatus.mock.calls.length).toBeGreaterThan(callsBefore));
    });

    it("distinguishes unavailable from signedOut, preserves failed backupBytes on unavailable, and paginates empty-filtered folder pages", async () => {
        document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
        let status = { authenticated: true, authState: "ready", accountId: "1001", target: { folderId: "12", folderName: "目录A", updatedAt: 1 }, availabilityError: null };
        const backupBytes = new ArrayBuffer(8);
        const listFolders = vi.fn(async (_id, { offset = 0 } = {}) => offset === 0
            ? { accountId: "1001", directoryId: "0", parentId: "0", items: [], nextOffset: 100, hasMore: true, total: 150 }
            : { accountId: "1001", directoryId: "0", parentId: "0", items: [{ directoryId: "55", name: "第二页目录", parentId: "0" }], nextOffset: 150, hasMore: false, total: 150 });
        const confirm = vi.fn((_msg, _opts, onConfirm) => onConfirm(99));
        const deps = createPanelDeps({
            dialog: { ...createDialogHarness(), confirm },
            utilities: { download: vi.fn() },
            cloudBackup: {
                getStatus: vi.fn(async () => ({ ...status })),
                listFolders,
                createBackup: vi.fn(async () => ({
                    backupBytes, filename: "failed.json", size: 8, folderId: "12", accountId: "1001",
                    record: { key: "k-f", accountId: "1001", folderId: "12", filename: "failed.json", size: 8, state: "failed", message: "HTTP 500" },
                })),
            },
        });
        activeScopes.push(deps.scope);
        mountCloudBackupPanel(document, deps);
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));

        // Produce failed backupBytes, then switch to unavailable -> must preserve result card and NOT show 未登录.
        document.querySelector("#cloud-backup-create-btn").click();
        document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false));

        status = { authenticated: false, authState: "unavailable", accountId: "", target: status.target, availabilityError: "网络超时" };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("不可用"));
        expect(document.querySelector("#cloud-backup-login-link").hidden).toBe(true);
        expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false);

        // Restore ready -> directory picker paginates even when page 1 has 0 items.
        status = { authenticated: true, authState: "ready", accountId: "1001", target: { folderId: "12", folderName: "目录A", updatedAt: 1 }, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-pick-dir-btn").disabled).toBe(false));
        document.querySelector("#cloud-backup-pick-dir-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-dir-load-more-btn")?.hidden).toBe(false));
        expect(document.activeElement?.id).toBe("cloud-backup-dir-select-current-btn");
        document.querySelector("#cloud-backup-dir-load-more-btn").click();
        await vi.waitFor(() => expect(document.querySelector(".jhs-cloud-backup-dir-item__name")?.textContent).toBe("第二页目录"));

        // Clear target requires confirmation dialog when dialog.confirm is available.
        document.querySelector("#cloud-backup-clear-dir-btn").click();
        expect(confirm).toHaveBeenCalledOnce();
        expect(confirm.mock.calls[0][0]).toContain("不会删除 115 云端文件");
        await vi.waitFor(() => expect(deps.cloudBackup.clearTargetFolder).toHaveBeenCalledOnce());

        // Signed out shows https://115.com login link.
        status = { authenticated: false, authState: "signedOut", accountId: "", target: null, availabilityError: null };
        document.querySelector("#cloud-backup-refresh-btn").click();
        await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("未登录"));
        const loginLink = document.querySelector("#cloud-backup-login-link");
        expect(loginLink.hidden).toBe(false);
        expect(loginLink.getAttribute("href")).toBe("https://115.com");
    });

    it("handles all four account transition paths for failed backup bytes and identity-bound state", async () => {
        // Case 1: A -> B
        {
            document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
            let status = { authenticated: true, authState: "ready", accountId: "A", target: { folderId: "1", folderName: "A目录", updatedAt: 1 }, availabilityError: null };
            const download = vi.fn();
            const deps = createPanelDeps({
                utilities: { download },
                cloudBackup: {
                    getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                    createBackup: vi.fn(async () => ({
                        backupBytes: new ArrayBuffer(12),
                        filename: "a-failed.json",
                        size: 12,
                        folderId: "1",
                        accountId: "A",
                        record: { key: "k-a", accountId: "A", folderId: "1", filename: "a-failed.json", size: 12, state: "failed", message: "HTTP 500" },
                    })),
                    listHistory: vi.fn(async () => ({
                        accountId: "A",
                        target: status.target,
                        remoteFiles: [{ fileId: "fa", name: "JHS-backup-a.json", size: 100, folderId: "1" }],
                        uploadRecords: [],
                    })),
                },
            });
            activeScopes.push(deps.scope);
            mountCloudBackupPanel(document, deps);
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));
            document.querySelector("#cloud-backup-history-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("JHS-backup-a.json"));
            document.querySelector("#cloud-backup-create-btn").click();
            document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false));
            const staleSaveBtn = document.querySelector("#cloud-backup-result button");
            document.querySelector("#cloud-backup-create-btn").click();
            expect(document.querySelector(".layui-layer form")).toBeTruthy();

            status = { authenticated: true, authState: "ready", accountId: "B", target: { folderId: "2", folderName: "B目录", updatedAt: 2 }, availabilityError: null };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("B"));
            expect(document.querySelector(".layui-layer")).toBeNull();
            expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
            expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(true);
            staleSaveBtn.click();
            expect(download).not.toHaveBeenCalled();
            deps.scope.dispose();
        }

        // Case 2: A -> unavailable -> A (preserves failed backup bytes and original target label)
        {
            document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
            let status = { authenticated: true, authState: "ready", accountId: "A", target: { folderId: "1", folderName: "A原目录", updatedAt: 1 }, availabilityError: null };
            const download = vi.fn();
            const backupBytes = new ArrayBuffer(20);
            const deps = createPanelDeps({
                utilities: { download },
                cloudBackup: {
                    getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                    createBackup: vi.fn(async () => ({
                        backupBytes,
                        filename: "a-failed-keep.json",
                        size: 20,
                        folderId: "1",
                        accountId: "A",
                        record: { key: "k-keep", accountId: "A", folderId: "1", filename: "a-failed-keep.json", size: 20, state: "failed", message: "HTTP 502" },
                    })),
                },
            });
            activeScopes.push(deps.scope);
            mountCloudBackupPanel(document, deps);
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));
            document.querySelector("#cloud-backup-create-btn").click();
            document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("原目标：A原目录"));

            status = { authenticated: false, authState: "unavailable", accountId: "", target: null, availabilityError: "网络抖动" };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("不可用"));
            expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false);
            expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("原目标：A原目录");
            document.querySelector("#cloud-backup-result button").click();
            expect(download).toHaveBeenCalledTimes(1);
            expect(download).toHaveBeenLastCalledWith(backupBytes, "a-failed-keep.json");

            status = { authenticated: true, authState: "ready", accountId: "A", target: { folderId: "1", folderName: "A原目录", updatedAt: 1 }, availabilityError: null };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("已就绪"));
            expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(false);
            expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("原目标：A原目录");
            document.querySelector("#cloud-backup-result button").click();
            expect(download).toHaveBeenCalledTimes(2);
            expect(download).toHaveBeenLastCalledWith(backupBytes, "a-failed-keep.json");
            deps.scope.dispose();
        }

        // Case 3: A -> unavailable -> B (must clear A's failed bytes, history, result and block A's save callback)
        {
            document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
            let status = { authenticated: true, authState: "ready", accountId: "A", target: { folderId: "1", folderName: "A目录", updatedAt: 1 }, availabilityError: null };
            const download = vi.fn();
            const deps = createPanelDeps({
                utilities: { download },
                cloudBackup: {
                    getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                    createBackup: vi.fn(async () => ({
                        backupBytes: new ArrayBuffer(24),
                        filename: "a-secret-backup.json",
                        size: 24,
                        folderId: "1",
                        accountId: "A",
                        record: { key: "k-a2", accountId: "A", folderId: "1", filename: "a-secret-backup.json", size: 24, state: "failed", message: "HTTP 403" },
                    })),
                    listHistory: vi.fn(async () => ({
                        accountId: "A",
                        target: status.target,
                        remoteFiles: [{ fileId: "fa2", name: "JHS-backup-a-private.json", size: 200, folderId: "1" }],
                        uploadRecords: [],
                    })),
                },
            });
            activeScopes.push(deps.scope);
            mountCloudBackupPanel(document, deps);
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));
            document.querySelector("#cloud-backup-history-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("a-private"));
            document.querySelector("#cloud-backup-create-btn").click();
            document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("a-secret-backup.json"));
            const staleSaveBtn = document.querySelector("#cloud-backup-result button");

            // Transient unavailable phase
            status = { authenticated: false, authState: "unavailable", accountId: "", target: null, availabilityError: "服务暂时不可用" };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("不可用"));

            // Indirect switch to B
            status = { authenticated: true, authState: "ready", accountId: "B", target: { folderId: "2", folderName: "B目录", updatedAt: 2 }, availabilityError: null };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-text")?.textContent).toContain("B"));

            expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
            expect(document.querySelector("#cloud-backup-history")?.textContent).not.toContain("a-private");
            expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(true);
            expect(document.querySelector("#cloud-backup-result")?.textContent).not.toContain("a-secret-backup.json");
            expect(document.querySelector(".layui-layer")).toBeNull();
            staleSaveBtn.click();
            expect(download).not.toHaveBeenCalled();
            deps.scope.dispose();
        }

        // Case 4: A -> unavailable -> signedOut (must clear all identity-bound state and block A's save callback)
        {
            document.body.innerHTML = '<div id="cloud-backup-panel" class="jhs-setting-section"></div>';
            let status = { authenticated: true, authState: "ready", accountId: "A", target: { folderId: "1", folderName: "A目录", updatedAt: 1 }, availabilityError: null };
            const download = vi.fn();
            const deps = createPanelDeps({
                utilities: { download },
                cloudBackup: {
                    getStatus: vi.fn(async () => ({ ...status, target: status.target ? { ...status.target } : null })),
                    createBackup: vi.fn(async () => ({
                        backupBytes: new ArrayBuffer(32),
                        filename: "a-signedout-backup.json",
                        size: 32,
                        folderId: "1",
                        accountId: "A",
                        record: { key: "k-a3", accountId: "A", folderId: "1", filename: "a-signedout-backup.json", size: 32, state: "failed", message: "HTTP 403" },
                    })),
                    listHistory: vi.fn(async () => ({
                        accountId: "A",
                        target: status.target,
                        remoteFiles: [{ fileId: "fa3", name: "JHS-backup-a-signout.json", size: 200, folderId: "1" }],
                        uploadRecords: [],
                    })),
                },
            });
            activeScopes.push(deps.scope);
            mountCloudBackupPanel(document, deps);
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-create-btn").disabled).toBe(false));
            document.querySelector("#cloud-backup-history-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-history")?.textContent).toContain("a-signout"));
            document.querySelector("#cloud-backup-create-btn").click();
            document.querySelector(".layui-layer form").dispatchEvent(new Event("submit", { cancelable: true }));
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-result")?.textContent).toContain("a-signedout-backup.json"));
            const staleSaveBtn = document.querySelector("#cloud-backup-result button");

            status = { authenticated: false, authState: "unavailable", accountId: "", target: null, availabilityError: "网络中断" };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("不可用"));

            status = { authenticated: false, authState: "signedOut", accountId: "", target: null, availabilityError: null };
            document.querySelector("#cloud-backup-refresh-btn").click();
            await vi.waitFor(() => expect(document.querySelector("#cloud-backup-status-badge")?.textContent).toBe("未登录"));

            expect(document.querySelector("#cloud-backup-history")?.hidden).toBe(true);
            expect(document.querySelector("#cloud-backup-result")?.hidden).toBe(true);
            expect(document.querySelector(".layui-layer")).toBeNull();
            staleSaveBtn.click();
            expect(download).not.toHaveBeenCalled();
            deps.scope.dispose();
        }
    });
});

describe("importSettingData with CloudBackupEnvelopeV1", () => {
    it("opens the diff preview directly for plain 115 JSON backups", async () => {
        const data = { data_version: 4, setting: { themeMode: "dark" } };
        const dialog = createDialogHarness(), preview = vi.fn();
        const diff = { stores: {} };
        vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
        await importSettingData(preview, {
            document, window, jquery, dialog,
            backup: { exportData: async () => ({}), diffData: () => diff },
            domUi: { loading: () => ({ close: vi.fn() }) },
            notifications: { error: vi.fn() }, logger: { error: vi.fn() },
        });
        const input = document.querySelector('input[type="file"]');
        const file = new File([JSON.stringify(data)], "JHS-backup-20261222T063221Z-6bad3e48.json");
        Object.defineProperty(input, "files", { value: [file] });
        input.dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(preview).toHaveBeenCalledWith(diff, data, null, { settingsMode: "cloud-overlay" }));
        expect(dialog.open).not.toHaveBeenCalled();
    });

    it("prompts for passphrase, handles wrong passphrase retry, decrypts and passes sanitized payload to diff preview", async () => {
        const passphrase = "my-secret-passphrase";
        const envelope = await encryptCloudBackupEnvelope({
            data_version: 4,
            setting: { themeMode: "dark", webDavPassword: "leaked", customToken: "secret" },
            car_list: [{ carNum: "ABC-123", isFavorite: true }],
        }, passphrase, { iterations: 100000 });
        const rawText = JSON.stringify(envelope);

        const cloudBackup = new CloudBackupService({
            offline: { getAccountIdentity: async () => ({ accountId: "1" }), listDirectory: async () => ({ items: [] }) },
            backup: { exportData: async () => ({ data_version: 4 }) },
            storage: { getValue: async () => undefined, setValue: async () => {}, listValues: async () => [] },
            locks: { request: (_, fn) => fn() },
        });
        const dialog = createDialogHarness();
        const scope = new LifecycleScope("test:import-cloud");
        activeScopes.push(scope);

        const reader = { result: rawText, readyState: 2, readAsText: vi.fn(), abort: vi.fn(), onload: null, onerror: null };
        vi.spyOn(window, "FileReader").mockImplementation(function () { return reader; });
        vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

        const currentData = { data_version: 4, setting: { themeMode: "light" }, car_list: [] };
        const diff = { summary: { added: 0, removed: 0, modified: 2, unchanged: 1 }, stores: {} };
        const backup = {
            exportData: vi.fn(async () => currentData),
            diffData: vi.fn(() => diff),
        };
        const preview = vi.fn();
        const onClose = vi.fn();
        const loadingClose = vi.fn();

        await importSettingData(preview, {
            document,
            window,
            jquery,
            dialog,
            cloudBackup,
            backup,
            getScope: async () => scope,
            domUi: { loading: () => ({ close: loadingClose }) },
            notifications: { ok: vi.fn(), error: vi.fn() },
            logger: { error: vi.fn() },
        }, onClose);

        const fileInput = document.querySelector('input[type="file"]');
        Object.defineProperty(fileInput, "files", { value: [new File([rawText], "JHS-backup-test.json")] });
        fileInput.dispatchEvent(new Event("change"));
        await reader.onload?.({ currentTarget: reader });

        // Passphrase modal should open
        expect(dialog.open).toHaveBeenCalledOnce();
        const modalForm = document.querySelector(".jhs-cloud-backup-restore-form");
        expect(modalForm).toBeTruthy();
        const passInput = modalForm.querySelector('input[type="password"]');
        expect(passInput.autocomplete).toBe("current-password");
        expect(onClose).not.toHaveBeenCalled();

        // Wrong passphrase -> stays open and shows error
        passInput.value = "wrong-passphrase";
        modalForm.dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() => expect(modalForm.querySelector(".jhs-field-error")?.hidden).toBe(false));
        expect(modalForm.querySelector(".jhs-field-error")?.textContent).toContain("口令错误");
        expect(preview).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();

        // Correct passphrase via Enter key -> decrypts, sanitizes, and opens diff preview
        passInput.value = passphrase;
        passInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
        await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());

        const [receivedDiff, decryptedPayload, restoredArg] = preview.mock.calls[0];
        expect(receivedDiff).toBe(diff);
        expect(restoredArg).toBeNull();
        expect(decryptedPayload).toEqual({
            data_version: 4,
            setting: { themeMode: "dark" },
            car_list: [{ carNum: "ABC-123", isFavorite: true }],
        });
        expect(document.querySelector(".jhs-cloud-backup-restore-form")).toBeNull();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it("ignores late decryption after owner scope disposal during cloud backup import", async () => {
        const envelope = await encryptCloudBackupEnvelope({ data_version: 4, setting: { themeMode: "dark" } }, "secret-pass", { iterations: 100000 });
        const rawText = JSON.stringify(envelope);

        let resolveDecrypt;
        const cloudBackup = {
            prepareRestoreFromText: vi.fn(() => new Promise(resolve => { resolveDecrypt = resolve; })),
        };
        const dialog = createDialogHarness();
        const scope = new LifecycleScope("test:import-dispose");

        const reader = { result: rawText, readyState: 2, readAsText: vi.fn(), abort: vi.fn(), onload: null, onerror: null };
        vi.spyOn(window, "FileReader").mockImplementation(function () { return reader; });
        vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

        const preview = vi.fn();
        const onClose = vi.fn();
        const loadingClose = vi.fn();

        await importSettingData(preview, {
            document,
            window,
            jquery,
            dialog,
            cloudBackup,
            backup: { exportData: vi.fn(), diffData: vi.fn() },
            getScope: async () => scope,
            domUi: { loading: () => ({ close: loadingClose }) },
            notifications: { ok: vi.fn(), error: vi.fn() },
            logger: { error: vi.fn() },
        }, onClose);

        const fileInput = document.querySelector('input[type="file"]');
        Object.defineProperty(fileInput, "files", { value: [new File([rawText], "JHS-backup-test.json")] });
        fileInput.dispatchEvent(new Event("change"));
        await reader.onload?.({ currentTarget: reader });

        const modalForm = document.querySelector(".jhs-cloud-backup-restore-form");
        const passInput = modalForm.querySelector('input[type="password"]');
        passInput.value = "secret-pass";
        modalForm.dispatchEvent(new Event("submit", { cancelable: true }));

        await vi.waitFor(() => expect(cloudBackup.prepareRestoreFromText).toHaveBeenCalledOnce());
        scope.dispose();
        resolveDecrypt({ data_version: 4, setting: { themeMode: "dark" } });
        await Promise.resolve();
        await Promise.resolve();

        expect(preview).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();
        expect(loadingClose).toHaveBeenCalled();
        expect(document.querySelector(".jhs-cloud-backup-restore-form")).toBeNull();
    });

    it("sanitizes plaintext cloud backup settings before preview and before commit in showDiffPreview", async () => {
        const rawText = JSON.stringify({
            data_version: 4,
            setting: {
                themeMode: "dark",
                enable115CleanupJunkFiles: true,
                oneOneFiveOfflineFolderId: "remote-folder-id",
                webDavPassword: "leaked",
            },
            car_list: [{ carNum: "XYZ-001", isFavorite: true }],
        });
        const scope = new LifecycleScope("test:plaintext-cloud-import");
        activeScopes.push(scope);
        const dialog = createDialogHarness();
        const reader = { result: rawText, readyState: 2, readAsText: vi.fn(), abort: vi.fn(), onload: null, onerror: null };
        vi.spyOn(window, "FileReader").mockImplementation(function () { return reader; });
        vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

        const currentData = {
            data_version: 4,
            setting: { themeMode: "light", enable115CleanupJunkFiles: false, oneOneFiveOfflineFolderId: "local-folder-id" },
            car_list: [],
        };
        const diff = { summary: { added: 0, removed: 0, modified: 2, unchanged: 1 }, stores: { setting: { status: "modified", oldCount: 3, newCount: 3, added: [], removed: [], modified: { themeMode: ["light", "dark"] } } } };
        const backup = {
            exportData: vi.fn(async () => currentData),
            diffData: vi.fn(() => diff),
            importData: vi.fn(async () => {}),
        };
        const preview = vi.fn();

        await importSettingData(preview, {
            document,
            window,
            jquery,
            dialog,
            backup,
            getScope: async () => scope,
            domUi: { loading: () => ({ close: vi.fn() }) },
            notifications: { ok: vi.fn(), error: vi.fn() },
            logger: { error: vi.fn() },
        });

        const fileInput = document.querySelector('input[type="file"]');
        Object.defineProperty(fileInput, "files", { value: [new File([rawText], "JHS-backup-20260401T000000Z-1234abcd.json")] });
        fileInput.dispatchEvent(new Event("change"));
        await reader.onload?.({ currentTarget: reader });

        await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
        const [, sanitizedPayload, , previewOptions] = preview.mock.calls[0];
        expect(previewOptions).toEqual({ settingsMode: "cloud-overlay" });
        expect(sanitizedPayload).toEqual({
            data_version: 4,
            setting: { themeMode: "dark" },
            car_list: [{ carNum: "XYZ-001", isFavorite: true }],
        });
        expect(backup.diffData.mock.calls[0][1].setting).toEqual({
            themeMode: "dark",
            enable115CleanupJunkFiles: false,
            oneOneFiveOfflineFolderId: "local-folder-id",
        });

        // Also verify showDiffPreview itself sanitizes unsanitized payloads when settingsMode is cloud-overlay.
        const unsanitized = {
            data_version: 4,
            setting: {
                themeMode: "dark",
                enable115CleanupJunkFiles: true,
                oneOneFiveOfflineFolderId: "remote-folder-id",
            },
        };
        showDiffPreview(diff, unsanitized, null, dialog, {
            jquery,
            backup,
            settings: { snapshot: () => currentData.setting },
            utilities: { getResponsiveArea: area => area },
            notifications: { ok: vi.fn(), info: vi.fn(), error: vi.fn() },
            logger: { error: vi.fn(), warn: vi.fn() },
            domUi: { loading: () => ({ close: vi.fn() }) },
            window,
            scope,
        }, null, { settingsMode: "cloud-overlay" });

        const openOptions = dialog.open.mock.calls.at(-1)[0];
        await openOptions.btn2(dialog.open.mock.calls.length);
        expect(backup.importData).toHaveBeenCalledWith(
            { data_version: 4, setting: { themeMode: "dark" } },
            expect.objectContaining({ settingsMode: "cloud-overlay" }),
        );
    });
});
