// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { LayerDialogAdapter } from "../src/platform/userscript/layer-dialog-adapter.js";
import { SettingsRegistry } from "../src/app/settings-registry.js";
import { registerDefaultSettings } from "../src/app/settings-catalog.js";
import { normalizeCloudSetting, ResourceSettingsService } from "../src/services/resource-settings-service.js";
import { OFFLINE_FILES_CSS, open115OfflineFilesDialog } from "../src/ui/detail/one115-offline-files-dialog.js";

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

function createDialogHarness() {
    const dialogs = new Map();
    let nextId = 0;
    const layer = {
        open: vi.fn((options) => {
            const id = ++nextId;
            const root = document.createElement("section");
            root.className = "layui-layer";
            root.id = `layui-layer${id}`;
            root.innerHTML = '<div class="layui-layer-title"></div><div class="layui-layer-content"></div>';
            root.querySelector(".layui-layer-title").textContent = String(options.title || "");
            const content = options.content?.jquery ? options.content[0] : options.content;
            if (typeof content === "string") root.querySelector(".layui-layer-content").innerHTML = content;
            else if (content) root.querySelector(".layui-layer-content").append(content);
            document.body.append(root);
            dialogs.set(id, { root, options });
            options.success?.(root, id);
            return id;
        }),
        close: vi.fn((id) => {
            const item = dialogs.get(id);
            if (!item) return;
            dialogs.delete(id);
            item.root.remove();
            item.options.end?.();
        }),
        confirm() {},
        alert() {},
    };
    const ui = { jquery, setupEscClose: vi.fn() };
    return { dialog: new LayerDialogAdapter(layer), layer, dialogs, ui };
}

function attachLocalFile(input, file) {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("enable115OfflineFileSelection setting contract", () => {
    it("registers the boolean full-settings cloud descriptor defaulting to false", () => {
        const registry = new SettingsRegistry();
        registerDefaultSettings(registry);
        const descriptor = registry.get("enable115OfflineFileSelection");
        expect(descriptor).toMatchObject({
            key: "enable115OfflineFileSelection",
            owner: "OfflineFeature",
            label: "离线前选择文件",
            section: "cloud",
            type: "boolean",
            defaultValue: false,
            effect: "live",
            surfaces: ["full"],
        });
        expect(descriptor.description).toContain("磁力");
        expect(descriptor.description).toContain("未选择不会提交");
        expect(normalizeCloudSetting("enable115OfflineFileSelection", "false")).toBe(false);
        expect(normalizeCloudSetting("enable115OfflineFileSelection", "true")).toBe(true);
    });

    it("reads and persists enable115OfflineFileSelection via ResourceSettingsService", async () => {
        const state = {};
        const settings = {
            snapshot: () => ({ ...state }),
            set: vi.fn(async (key, value) => { state[key] = value; }),
            update: vi.fn(),
            patch: vi.fn(async (patch) => { Object.assign(state, patch); }),
        };
        const service = new ResourceSettingsService(settings);
        expect(service.getCloudSettings().enable115OfflineFileSelection).toBe(false);
        await service.saveCloudSettings({ ...service.getCloudSettings(), enable115OfflineFileSelection: true });
        expect(service.getCloudSettings().enable115OfflineFileSelection).toBe(true);
        await service.saveCloudSetting("enable115OfflineFileSelection", false);
        expect(service.getCloudSettings().enable115OfflineFileSelection).toBe(false);
    });
});

describe("one115 offline files dialog", () => {
    it("exports OFFLINE_FILES_CSS using --jhs-* tokens and mobile rules", () => {
        expect(typeof OFFLINE_FILES_CSS).toBe("string");
        expect(OFFLINE_FILES_CSS).toContain(".jhs-115-offline-files");
        expect(OFFLINE_FILES_CSS).toContain("var(--jhs-");
        expect(OFFLINE_FILES_CSS).toContain("@media");
    });

    it("never calls loadOnline until user explicitly clicks it and discloses public cache privacy", async () => {
        const scope = new LifecycleScope("offline-files-explicit");
        scopes.push(scope);
        const h = createDialogHarness();
        const loadOnline = vi.fn(async () => []);
        const loadLocal = vi.fn(async () => []);

        const promise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope, loadOnline, loadLocal,
        });

        const layerRoot = h.dialogs.get(1).root;
        expect(loadOnline).not.toHaveBeenCalled();
        expect(loadLocal).not.toHaveBeenCalled();
        expect(layerRoot.textContent).toContain("sukebei.nyaa.si");
        expect(layerRoot.textContent).toContain("磁力哈希");
        expect(layerRoot.textContent).toContain("不上传");
        expect(layerRoot.querySelector(".jhs-115-offline-files__confirm-btn").disabled).toBe(true);
        expect(layerRoot.querySelector(".jhs-115-offline-files__confirm-btn").textContent).toContain("提交");
        expect(h.ui.setupEscClose).toHaveBeenCalledWith(1);

        layerRoot.querySelector(".jhs-115-offline-files__cancel-btn").click();
        expect(await promise).toBeNull();
        expect(loadOnline).not.toHaveBeenCalled();
        expect(scope.disposed).toBe(false);
    });

    it("renders file list safely without XSS, pre-checks recommended indices, supports selection helpers, and returns original indices", async () => {
        const scope = new LifecycleScope("offline-files-select");
        scopes.push(scope);
        const h = createDialogHarness();
        const unsafeName = '<img src=x onerror="window.__xss=1">main.mp4';
        const loadOnline = vi.fn(async () => [
            { index: 0, name: "promo.txt", size: 512, recommended: false },
            { index: 4, name: unsafeName, size: 2 * 1024 ** 3, recommended: true },
            { index: 9, name: "sub.srt", size: 1536, recommended: true },
        ]);

        const promise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope, loadOnline, loadLocal: vi.fn(),
        });

        const layerRoot = h.dialogs.get(1).root;
        layerRoot.querySelector(".jhs-115-offline-files__online-btn").click();
        await vi.waitFor(() => expect(layerRoot.querySelectorAll(".jhs-115-offline-files__checkbox")).toHaveLength(3));

        expect(loadOnline).toHaveBeenCalledTimes(1);
        expect(layerRoot.querySelector('img[src="x"]')).toBeNull();
        expect(layerRoot.textContent).toContain(unsafeName);
        expect(layerRoot.textContent).toContain("512 B");
        expect(layerRoot.textContent).toContain("2 GB");
        expect(layerRoot.textContent).toContain("1.50 KB");
        expect(layerRoot.textContent).toContain("推荐");

        const checkboxes = [...layerRoot.querySelectorAll(".jhs-115-offline-files__checkbox")];
        const confirmBtn = layerRoot.querySelector(".jhs-115-offline-files__confirm-btn");
        expect(checkboxes.map((el) => el.checked)).toEqual([false, true, true]);
        expect(confirmBtn.disabled).toBe(false);
        expect(confirmBtn.textContent).toBe("提交所选（2）");

        // Select all -> clear -> confirm disabled -> select all -> only recommended -> toggle one -> submit
        layerRoot.querySelector(".jhs-115-offline-files__select-all-btn").click();
        expect(checkboxes.map((el) => el.checked)).toEqual([true, true, true]);
        expect(confirmBtn.textContent).toBe("提交所选（3）");

        layerRoot.querySelector(".jhs-115-offline-files__clear-btn").click();
        expect(checkboxes.map((el) => el.checked)).toEqual([false, false, false]);
        expect(confirmBtn.disabled).toBe(true);
        confirmBtn.click();
        expect(h.dialogs.size).toBe(1);

        layerRoot.querySelector(".jhs-115-offline-files__select-all-btn").click();
        layerRoot.querySelector(".jhs-115-offline-files__recommended-btn").click();
        expect(checkboxes.map((el) => el.checked)).toEqual([false, true, true]);

        checkboxes[0].checked = true;
        checkboxes[0].dispatchEvent(new Event("change", { bubbles: true }));
        checkboxes[2].checked = false;
        checkboxes[2].dispatchEvent(new Event("change", { bubbles: true }));
        expect(confirmBtn.textContent).toBe("提交所选（2）");

        confirmBtn.click();
        expect(await promise).toEqual([0, 4]);
        expect(h.layer.close).toHaveBeenCalledTimes(1);
    });

    it("loads local .torrent file without calling loadOnline and handles empty recommended list", async () => {
        const scope = new LifecycleScope("offline-files-local");
        scopes.push(scope);
        const h = createDialogHarness();
        const loadOnline = vi.fn(async () => []);
        const torrentFile = new File(["d4:infodee"], "sample.torrent", { type: "application/x-bittorrent" });
        const loadLocal = vi.fn(async (file) => [
            { index: 2, name: `${file.name}.mkv`, size: 1024 ** 2, recommended: false },
        ]);

        const promise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope, loadOnline, loadLocal,
        });

        const layerRoot = h.dialogs.get(1).root;
        attachLocalFile(layerRoot.querySelector('input[type="file"]'), torrentFile);
        await vi.waitFor(() => expect(layerRoot.querySelectorAll(".jhs-115-offline-files__checkbox")).toHaveLength(1));

        expect(loadOnline).not.toHaveBeenCalled();
        expect(loadLocal).toHaveBeenCalledWith(torrentFile);
        const checkbox = layerRoot.querySelector(".jhs-115-offline-files__checkbox");
        const confirmBtn = layerRoot.querySelector(".jhs-115-offline-files__confirm-btn");
        expect(checkbox.checked).toBe(false);
        expect(confirmBtn.disabled).toBe(true);

        checkbox.checked = true;
        checkbox.dispatchEvent(new Event("change", { bubbles: true }));
        confirmBtn.click();
        expect(await promise).toEqual([2]);
    });

    it("shows friendly retryable errors without leaking raw exception details or falling back to all files", async () => {
        const scope = new LifecycleScope("offline-files-error");
        scopes.push(scope);
        const h = createDialogHarness();
        const secretError = new Error("INTERNAL_TOKEN_LEAK https://secret.example/stack");
        const loadOnline = vi.fn()
            .mockRejectedValueOnce(secretError)
            .mockResolvedValueOnce([{ index: 7, name: "recovered.mp4", size: 4096, recommended: true }]);

        const promise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope, loadOnline, loadLocal: vi.fn(),
        });

        const layerRoot = h.dialogs.get(1).root;
        layerRoot.querySelector(".jhs-115-offline-files__online-btn").click();
        await vi.waitFor(() => expect(layerRoot.querySelector('[role="alert"]')).not.toBeNull());

        expect(layerRoot.textContent).not.toContain("INTERNAL_TOKEN_LEAK");
        expect(layerRoot.textContent).not.toContain("secret.example");
        expect(layerRoot.querySelector(".jhs-115-offline-files__confirm-btn").disabled).toBe(true);

        layerRoot.querySelector('[role="alert"] button').click();
        await vi.waitFor(() => expect(layerRoot.textContent).toContain("recovered.mp4"));
        expect(loadOnline).toHaveBeenCalledTimes(2);

        layerRoot.querySelector(".jhs-115-offline-files__confirm-btn").click();
        expect(await promise).toEqual([7]);
    });

    it("ignores stale responses when superseded by local load, returns null on cancel/close/dispose, and never double-closes", async () => {
        const h = createDialogHarness();

        // Superseded online response ignored when local load finishes first
        const staleOnline = deferred();
        const scopeRace = new LifecycleScope("offline-files-race");
        scopes.push(scopeRace);
        const racePromise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope: scopeRace,
            loadOnline: () => staleOnline.promise,
            loadLocal: async () => [{ index: 3, name: "local.mp4", size: 2048, recommended: true }],
        });
        const raceRoot = h.dialogs.get(1).root;
        raceRoot.querySelector(".jhs-115-offline-files__online-btn").click();
        attachLocalFile(raceRoot.querySelector('input[type="file"]'), new File(["x"], "local.torrent"));
        await vi.waitFor(() => expect(raceRoot.textContent).toContain("local.mp4"));
        staleOnline.resolve([{ index: 99, name: "stale.mp4", size: 9999, recommended: true }]);
        await Promise.resolve();
        await Promise.resolve();
        expect(raceRoot.textContent).toContain("local.mp4");
        expect(raceRoot.textContent).not.toContain("stale.mp4");
        raceRoot.querySelector(".jhs-115-offline-files__confirm-btn").click();
        expect(await racePromise).toEqual([3]);

        // External scope.dispose closes dialog and resolves null, ignoring late loadOnline result
        const latePending = deferred();
        const scopeDispose = new LifecycleScope("offline-files-dispose");
        const disposePromise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope: scopeDispose,
            loadOnline: () => latePending.promise,
            loadLocal: vi.fn(),
        });
        const disposeRoot = h.dialogs.get(2).root;
        disposeRoot.querySelector(".jhs-115-offline-files__online-btn").click();
        scopeDispose.dispose();
        expect(await disposePromise).toBeNull();
        expect(h.dialogs.size).toBe(0);
        latePending.resolve([{ index: 1, name: "late.mp4", size: 100, recommended: true }]);
        await Promise.resolve();

        // Already-disposed scope resolves null without opening a dialog
        const alreadyDisposed = new LifecycleScope("offline-files-pre-disposed");
        alreadyDisposed.dispose();
        const openCount = h.layer.open.mock.calls.length;
        expect(await open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope: alreadyDisposed,
            loadOnline: vi.fn(), loadLocal: vi.fn(),
        })).toBeNull();
        expect(h.layer.open).toHaveBeenCalledTimes(openCount);
    });

    it("never triggers online Sukebei query when a local .torrent parses to an empty list", async () => {
        const scope = new LifecycleScope("offline-files-local-empty");
        scopes.push(scope);
        const h = createDialogHarness();
        const loadOnline = vi.fn(async () => []);
        const loadLocal = vi.fn(async () => []);
        const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

        const promise = open115OfflineFilesDialog({
            jquery, document, dialog: h.dialog, ui: h.ui, scope, loadOnline, loadLocal,
        });

        const layerRoot = h.dialogs.get(1).root;
        attachLocalFile(layerRoot.querySelector('input[type="file"]'), new File(["d4:infodee"], "empty.torrent"));
        await vi.waitFor(() => expect(layerRoot.textContent).toContain("未读取到可选文件"));

        const actionBtn = layerRoot.querySelector(".jhs-115-offline-files__body button");
        expect(actionBtn?.textContent).toBe("重新选择本地文件");
        actionBtn.click();
        expect(loadOnline).not.toHaveBeenCalled();
        expect(clickSpy).toHaveBeenCalledOnce();

        layerRoot.querySelector(".jhs-115-offline-files__cancel-btn").click();
        expect(await promise).toBeNull();
    });
});
