// @vitest-environment jsdom

import { webcrypto } from "node:crypto";
import jquery from "jquery";
import { bind115OfflineFolder } from "../src/services/offline-submission-receipt-service.js";
import { selectPortableSettings, mergePortableSettings } from "../src/core/migration.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsRegistry } from "../src/app/settings-registry.js";
import { registerDefaultSettings } from "../src/app/settings-catalog.js";
import { FullSettingsSession } from "../src/ui/settings/full-settings-session.js";
import { renderCloudSettings } from "../src/features/settings/resource-settings-controller.js";
import { ResourceSettingsService } from "../src/services/resource-settings-service.js";
import { SettingsService } from "../src/services/settings-service.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

const cleanups = [];
afterEach(() => {
    while (cleanups.length) cleanups.pop()();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

function createRegistryWithCloudVerify() {
    const registry = new SettingsRegistry();
    registerDefaultSettings(registry);
    // Register the 4 backend cloud verification descriptors if the concurrent backend task hasn't merged yet.
    const maybeRegister = (descriptor) => {
        if (!registry.get(descriptor.key)) registry.register(descriptor);
    };
    maybeRegister({ key: "enable115OfflineVerify", owner: "OfflineFeature", label: "115 离线后校验", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
    maybeRegister({ key: "oneOneFiveVerifyMinSizeMB", owner: "OfflineFeature", label: "最小视频体积 (MB)", section: "cloud", type: "number", defaultValue: 150, min: 1, max: 102400, step: 1, effect: "live", surfaces: ["full"] });
    maybeRegister({ key: "enable115CleanupFailedTasks", owner: "OfflineFeature", label: "自动清理失败任务", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
    maybeRegister({ key: "enable115CleanupJunkFiles", owner: "OfflineFeature", label: "自动清理无关文件", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
    return registry;
}

async function setup(initial = {}, services = {}) {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("$", jquery);
    vi.stubGlobal("jQuery", jquery);
    document.body.innerHTML = '<main><div id="cloud-settings-catalog"></div></main>';
    const stored = { enable115Offline: false, enable115OfflineVerify: false, oneOneFiveVerifyMinSizeMB: 150, enable115CleanupFailedTasks: false, enable115CleanupJunkFiles: false, ...initial };
    const storage = { get: async () => ({ ...stored }), set: vi.fn(async (_k, v) => { Object.assign(stored, v); }) };
    const settings = new SettingsService(storage);
    await settings.load();
    const registry = createRegistryWithCloudVerify();
    const defaults = Object.fromEntries(registry.list().filter((d) => d.defaultValue !== undefined).map((d) => [d.key, d.defaultValue]));
    const session = new FullSettingsSession(settings, defaults);
    const resources = new ResourceSettingsService(session);
    const owner = {
        jquery,
        document,
        fullSettings: session,
        fullResources: resources,
        notifications: { error: vi.fn() },
        _cloudSettingBinding: null,
        _settingsDialog: { session, scope: new LifecycleScope("full-settings") },
        getRuntimeService: (name) => ({ settingsRegistry: registry, ...services })[name],
        checkOneOneFiveLogin: vi.fn(),
    };
    cleanups.push(() => {
        owner._cloudSettingBinding?.dispose?.();
        owner._settingsDialog.scope.dispose();
        session.dispose();
    });
    renderCloudSettings(owner, jquery("main"), { ...resources.getCloudSettings(), ...session.snapshot() });
    return { owner, settings, session, registry, storage };
}

describe("cloud verification settings UI dependency handling", () => {
    it("retains the chosen root's account binding when disabling 115 in the same draft", async () => {
        const offline = {
            getAccountIdentity: vi.fn(async () => ({ accountId: "7" })),
            listDirectory: vi.fn(async () => ({ directoryId: "0", items: [], hasMore: false })),
        };
        const dialog = { open: vi.fn(options => { options.success(null, 5); return 5; }), close: vi.fn() };
        const { owner, session, settings } = await setup({ enable115Offline: true }, { offline, dialog });
        jquery("#jhs-pick-offline-folder").trigger("click");
        await vi.waitFor(() => expect(jquery("#cloud-backup-dir-select-current-btn").prop("disabled")).toBe(false));
        jquery("#cloud-backup-dir-select-current-btn").trigger("click");
        const binding = await bind115OfflineFolder("7", "0");
        await vi.waitFor(() => expect(session.snapshot().oneOneFiveOfflineFolderBinding).toBe(binding));
        jquery("#enable115Offline").prop("checked", false).trigger("change");
        await vi.waitFor(() => expect(session.snapshot().enable115Offline).toBe(false));
        offline.getAccountIdentity.mockClear();
        await owner._cloudSettingBinding.flush({ throwOnFailure: true });
        expect(offline.getAccountIdentity).not.toHaveBeenCalled();
        await settings.patch(session.capture());
        expect(settings.snapshot()).toMatchObject({ enable115Offline: false, oneOneFiveOfflineFolderId: "0", oneOneFiveOfflineFolderBinding: binding });
    });
    it("puts a paged 115 selection in the draft, rejects account changes at save and keeps manual IDs", async () => {
        const offline = {
            getAccountIdentity: vi.fn(async () => ({ accountId: "12" })),
            listDirectory: vi.fn(async (provider, id, { offset }) => ({
                directoryId: id, hasMore: offset === 0, nextOffset: 100,
                items: offset ? [{ isFolder: true, name: "选定目录", directoryId: "12345678901234567890" }] : [],
            })),
        };
        const dialog = { open: vi.fn(options => { options.success(null, 5); return 5; }), close: vi.fn() };
        const { owner, session, storage } = await setup({ enable115Offline: true }, { offline, dialog });
        jquery("#jhs-pick-offline-folder").trigger("click");
        await vi.waitFor(() => expect(jquery("#cloud-backup-dir-load-more-btn").prop("hidden")).toBe(false));
        jquery("#cloud-backup-dir-load-more-btn").trigger("click");
        await vi.waitFor(() => expect(jquery(".jhs-cloud-backup-dir-item__name").text()).toBe("选定目录"));
        jquery(".jhs-cloud-backup-dir-item button").last().trigger("click");
        await vi.waitFor(() => expect(session.snapshot().oneOneFiveOfflineFolderId).toBe("12345678901234567890"));
        expect(storage.set).not.toHaveBeenCalled();
        expect(session.snapshot().oneOneFiveOfflineFolderBinding).toBe(await bind115OfflineFolder("12", "12345678901234567890"));
        expect(jquery("#one-one-five-folder-hint").text()).toContain("选定目录");
        offline.getAccountIdentity.mockResolvedValue({ accountId: "13" });
        await expect(owner._cloudSettingBinding.flush({ throwOnFailure: true })).rejects.toThrow("账号已切换");
        jquery("#oneOneFiveOfflineFolderId").val("789").trigger("input").trigger("change");
        await owner._cloudSettingBinding.flush({ throwOnFailure: true });
        expect(session.snapshot().oneOneFiveOfflineFolderId).toBe("789");
        expect(session.snapshot().oneOneFiveOfflineFolderBinding).toBe(await bind115OfflineFolder("13", "789"));
        session.discard();
        expect(jquery("#oneOneFiveOfflineFolderId").val()).toBe("");
        expect(storage.set).not.toHaveBeenCalled();
    });
    it("keeps the directory binding local and only accepts the original account for an unchanged folder", async () => {
        const offline = { getAccountIdentity: vi.fn(async () => ({ accountId: "123456789" })) };
        const { owner, session, settings, registry } = await setup({ enable115Offline: true }, { offline });
        jquery("#oneOneFiveOfflineFolderId").val("77").trigger("input").trigger("change");
        await owner._cloudSettingBinding.flush({ throwOnFailure: true });
        const patch = session.capture();
        expect(patch).toMatchObject({ oneOneFiveOfflineFolderId: "77", oneOneFiveOfflineFolderBinding: await bind115OfflineFolder("123456789", "77") });
        expect(JSON.stringify(patch)).not.toContain("123456789");
        expect(registry.validateSync("oneOneFiveOfflineFolderBinding", patch.oneOneFiveOfflineFolderBinding)).toBe(true);
        await settings.patch(patch);
        session.commit(patch);
        const stored = settings.snapshot();
        expect(selectPortableSettings(stored)).not.toHaveProperty("oneOneFiveOfflineFolderBinding");
        expect(mergePortableSettings(stored, { oneOneFiveOfflineFolderId: "77", oneOneFiveOfflineFolderBinding: "other" }))
            .toMatchObject(patch);
        expect(mergePortableSettings(stored, { oneOneFiveOfflineFolderId: "88", oneOneFiveOfflineFolderBinding: "other" }))
            .not.toHaveProperty("oneOneFiveOfflineFolderBinding");
        jquery("#oneOneFiveOfflineFolderId").val("").trigger("input").trigger("change");
        await owner._cloudSettingBinding.flush({ throwOnFailure: true });
        expect(session.snapshot().oneOneFiveOfflineFolderBinding).toBe("");
    });
    it("indents and disables dependent controls when either enable115Offline or enable115OfflineVerify is off", async () => {
        const { session, storage } = await setup({ enable115Offline: false, enable115OfflineVerify: false });
        const dependentKeys = ["oneOneFiveVerifyMinSizeMB", "enable115CleanupFailedTasks", "enable115CleanupJunkFiles"];

        for (const key of dependentKeys) {
            const row = document.querySelector(`[data-jhs-setting="${key}"]`);
            const input = document.getElementById(key);
            expect(row.classList.contains("jhs-setting-row--indent")).toBe(true);
            expect(input.disabled).toBe(true);
            expect(input.getAttribute("aria-disabled")).toBe("true");
        }

        jquery("#enable115OfflineVerify").prop("checked", true).trigger("change");
        expect(session.snapshot().enable115OfflineVerify).toBe(true);
        for (const key of dependentKeys) {
            expect(document.getElementById(key).disabled).toBe(true);
        }

        jquery("#enable115Offline").prop("checked", true).trigger("change");
        expect(session.snapshot().enable115Offline).toBe(true);
        for (const key of dependentKeys) {
            const input = document.getElementById(key);
            expect(input.disabled).toBe(false);
            expect(input.getAttribute("aria-disabled")).toBe("false");
        }

        // Draft edits remain uncommitted to persistent SettingsService until bottom-bar save.
        expect(storage.set).not.toHaveBeenCalled();
        expect(session.dirtyKeys()).toEqual(expect.arrayContaining(["enable115Offline", "enable115OfflineVerify"]));

        jquery("#enable115OfflineVerify").prop("checked", false).trigger("change");
        for (const key of dependentKeys) {
            expect(document.getElementById(key).disabled).toBe(true);
        }

        jquery("#enable115OfflineVerify").prop("checked", true).trigger("change");
        for (const key of dependentKeys) {
            expect(document.getElementById(key).disabled).toBe(false);
        }

        session.discard();
        for (const key of dependentKeys) {
            expect(document.getElementById(key).disabled).toBe(true);
        }
    });

    it("enables dependent controls initially when both switches are active in stored settings", async () => {
        await setup({ enable115Offline: true, enable115OfflineVerify: true });
        for (const key of ["oneOneFiveVerifyMinSizeMB", "enable115CleanupFailedTasks", "enable115CleanupJunkFiles"]) {
            expect(document.getElementById(key).disabled).toBe(false);
        }
    });

    it("folds selection and verification settings inside a collapsed disclosure while preserving cloud row counts and primary inputs", async () => {
        await setup();
        expect(document.querySelectorAll("#cloud-settings-catalog .jhs-setting-row")).toHaveLength(15);
        const group115 = document.querySelector('[data-jhs-cloud-group="115"]');
        expect(group115.querySelectorAll(".jhs-setting-row")).toHaveLength(13);
        const disclosure = group115.querySelector("details.jhs-setting-disclosure");
        expect(disclosure).not.toBeNull();
        expect(disclosure.open).toBe(false);
        expect(disclosure.querySelectorAll(".jhs-setting-row")).toHaveLength(5);
        for (const key of ["enable115OfflineFileSelection", "enable115OfflineVerify", "oneOneFiveVerifyMinSizeMB", "enable115CleanupFailedTasks", "enable115CleanupJunkFiles"]) {
            expect(disclosure.querySelector(`[data-jhs-setting="${key}"]`)).not.toBeNull();
        }
        for (const primaryId of ["oneOneFiveOfflineFolderId", "oneOneFiveRenameTemplate", "oneOneFiveCacheMinutes"]) {
            const el = document.getElementById(primaryId);
            expect(el).not.toBeNull();
            expect(el.closest("details")).toBeNull();
        }
    });

    it("enforces the full cloud dependency matrix, live rename template preview, and inline folder ID hint", async () => {
        const { session } = await setup({ enable123Offline: false, enable115Offline: false, enable115OfflineVerify: false, enable115Match: false });
        expect(document.getElementById("offlineProviderMode").disabled).toBe(true);
        expect(document.getElementById("oneOneFiveOfflineFolderId").disabled).toBe(true);
        expect(document.getElementById("enable115LoginRedirect").disabled).toBe(true);
        expect(document.getElementById("oneOneFiveConcurrency").disabled).toBe(true);
        expect(document.getElementById("oneOneFiveCacheMinutes").disabled).toBe(true);
        expect(document.getElementById("enableSubtitle115Upload").disabled).toBe(true);
        expect(document.getElementById("oneOneFiveRenameTemplate").disabled).toBe(true);

        // Enabling 115 match unlocks match dependents and rename template while keeping offline dependents disabled.
        jquery("#enable115Match").prop("checked", true).trigger("change");
        expect(document.getElementById("offlineProviderMode").disabled).toBe(true);
        expect(document.getElementById("oneOneFiveConcurrency").disabled).toBe(false);
        expect(document.getElementById("oneOneFiveCacheMinutes").disabled).toBe(false);
        expect(document.getElementById("enableSubtitle115Upload").disabled).toBe(false);
        expect(document.getElementById("oneOneFiveRenameTemplate").disabled).toBe(false);
        expect(document.getElementById("oneOneFiveOfflineFolderId").disabled).toBe(true);

        // Inline folder ID validation hint.
        jquery("#enable115Offline").prop("checked", true).trigger("change");
        expect(document.getElementById("offlineProviderMode").disabled).toBe(false);
        expect(document.getElementById("oneOneFiveOfflineFolderId").disabled).toBe(false);
        jquery("#oneOneFiveOfflineFolderId").val("abc123").trigger("input");
        expect(document.getElementById("oneOneFiveOfflineFolderId").getAttribute("aria-invalid")).toBe("true");
        expect(document.getElementById("one-one-five-folder-hint").textContent).toContain("只能包含数字");

        // Live rename template preview & gentle warning when ${code} is omitted.
        jquery("#oneOneFiveRenameTemplate").val("${title}").trigger("input");
        expect(document.getElementById("one-one-five-rename-preview").textContent).toContain("示例影片");
        expect(document.getElementById("one-one-five-rename-preview").textContent).toContain("${code}");
        expect(session.snapshot().enable115Match).toBe(true);

        // Full help description restored for offlineProviderMode & enable115Match.
        expect(document.querySelector('[data-jhs-setting="offlineProviderMode"] .jhs-setting-row__description')?.textContent).toBeTruthy();
        expect(document.querySelector('[data-jhs-setting="enable115Match"] .jhs-setting-row__description')?.textContent).toBeTruthy();
    });
});
