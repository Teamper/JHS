// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";

import { JhsError } from "../../core/jhs-error.js";
import { THIRD_PARTY_CACHE_KEY } from "../../services/cache-service.js";
import { renderCarImportResult } from "../../ui/settings/car-number-import-view.js";
import { bindWebDavSyncControls } from "../../ui/settings/webdav-sync-controls.js";
import { normalizeCarNum } from "../../core/constants.js";
import { buildFallbackCarUrl, parseCarNumberText } from "../../core/feature-helpers.js";
import { getMovieStateEligibility } from "../../core/movie-identity.js";
import { normalizeQuickFilterKey } from "../../core/list-filters.js";
import { legacyActionToFlag } from "../../core/state-model.js";
import { JhsSelect } from "../../core/ui-primitives.js";
import { backupDataByWebDav, backupListBtnByWebDav, exportSettingData, importSettingData, openFileListDialog } from "./setting-backup.js";
import { mountOne115SyncPanel } from "./one115-sync-panel.js";
import { mountCloudBackupPanel } from "./cloud-backup-panel.js";
import { applyLayoutRangeValue, saveSettingForm } from "./setting-forms.js";
import { CONNECTION_CONFLICT, syncFullConnection } from "./full-settings-dialog.js";
import { bindSettingControl } from "../../ui/settings/setting-binding-controller.js";
import { bindSettingRows, renderSettingRow } from "../../ui/settings/setting-control-renderer.js";

/** @typedef {import("./settings-controller.js").SettingPlugin} SettingPlugin */
/** @typedef {import("./settings-controller.js").JQueryEvent} JQueryEvent */
/** @typedef {import("./settings-controller.js").JQueryInputEvent} JQueryInputEvent */
/** @typedef {import("./settings-controller.js").JQueryHandle} JQueryHandle */

/** 完整设置中由 descriptor 驱动的 live 开关：使用实例草稿，快捷设置仍使用真实服务。 */
    /** @param {JQueryHandle | HTMLElement} layerRoot
 * @param {SettingPlugin} owner
 */
export function hydrateLiveSettings(owner, layerRoot) {
    const root = owner.jquery(layerRoot);
    const hosts = root.find("[data-jhs-setting-section]");
    const registry = owner.getRuntimeService("settingsRegistry"), settings = owner.fullSettings, hostAdapter = owner.getRuntimeService("host");
    const staticKeys = new Set([ "needClosePage", "themeMode", "mobileMode", "enableClog", "containerColumns", "containerWidth" ]);
    const descriptors = registry.list({ surfaces: [ "full" ] }).filter((/** @type {import('../../app/settings-registry.js').SettingDescriptor} */ descriptor) => (descriptor.effect || "live") === "live" && descriptor.section !== "cloud" && !staticKeys.has(descriptor.key));
    descriptors.forEach((/** @type {import('../../app/settings-registry.js').SettingDescriptor} */ descriptor) => {
        const host = hosts.filter(`[data-jhs-setting-section="${descriptor.section || "detail"}"]`).first();
        if (!host.length) return;
        const { row } = renderSettingRow(descriptor, { jquery: owner.jquery, deferred: true, value: settings.snapshot()[descriptor.key] ?? descriptor.defaultValue });
        host.append(row);
    });
    const onWriteError = () => owner.notifications.error("设置保存失败，已恢复原设置");
    const dynamicBinding = hosts.length ? bindSettingRows(root, descriptors, { settings, onWriteError }) : null;
    /** @type {Array<NonNullable<ReturnType<typeof bindSettingControl>>>} */
    const staticBindings = [];
    const registerStatic = (/** @type {any} */ config) => {
        const binding = bindSettingControl({ settings, root, onWriteError, ...config });
        if (binding) staticBindings.push(binding);
    };
    registerStatic({
        selector: "#needClosePageBasic",
        key: "needClosePage",
        getValue: () => root.find("#needClosePageBasic").is(":checked") ? "yes" : "no",
        setValue: (/** @type {any} */ value) => root.find("#needClosePageBasic").prop("checked", value === "yes" || value === true),
        fallback: "yes",
    });
    registerStatic({
        selector: "#themeMode",
        key: "themeMode",
        getValue: () => root.find("#themeMode").val(),
        setValue: (/** @type {any} */ value) => { const el = root.find("#themeMode"); if (el[0]) JhsSelect.setValue(el[0], String(value ?? ""), false); else el.val(String(value ?? "")); },
        fallback: registry.get("themeMode")?.defaultValue,
    });
    registerStatic({
        selector: "#mobileMode",
        key: "mobileMode",
        getValue: () => root.find("#mobileMode").val(),
        setValue: (/** @type {any} */ value) => { const el = root.find("#mobileMode"); if (el[0]) JhsSelect.setValue(el[0], String(value ?? ""), false); else el.val(String(value ?? "")); },
        fallback: registry.get("mobileMode")?.defaultValue,
    });
    registerStatic({
        selector: "#enableClog",
        key: "enableClog",
        getValue: () => root.find("#enableClog").is(":checked") ? "yes" : "no",
        setValue: (/** @type {any} */ value) => root.find("#enableClog").prop("checked", value === "yes"),
        fallback: "yes",
    });
    registerStatic({
        selector: "#containerColumns",
        key: "containerColumns",
        getValue: () => Number(root.find("#containerColumns").val()) || 5,
        setValue: (/** @type {any} */ value) => applyLayoutRangeValue(root, null, "containerColumns", value, owner.utils.isMobileMode()),
        fallback: registry.get("containerColumns")?.defaultValue,
    });
    registerStatic({
        selector: "#containerWidth",
        key: "containerWidth",
        getValue: () => Number(root.find("#containerWidth").val()) + 70,
        setValue: (/** @type {any} */ value) => applyLayoutRangeValue(root, null, "containerWidth", value, owner.utils.isMobileMode()),
        fallback: registry.get("containerWidth")?.defaultValue,
    });
    registerStatic({
        selector: "#defaultQuickFilterTab",
        key: "defaultQuickFilterTab",
        getValue: () => normalizeQuickFilterKey(root.find("#defaultQuickFilterTab").val()),
        setValue: (/** @type {any} */ value) => { const el = root.find("#defaultQuickFilterTab"); const normalized = normalizeQuickFilterKey(value); if (el[0]) JhsSelect.setValue(el[0], normalized, false); else el.val(normalized); },
        fallback: "waitCheck",
    });
    if (!dynamicBinding && !staticBindings.length) return null;
    return {
        sync: (/** @type {Record<string, any>} */ snapshot) => {
            dynamicBinding?.sync?.(snapshot);
            for (const binding of staticBindings) binding.sync?.(snapshot);
        },
        flush: async (/** @type {{emit?: boolean}} */ options) => {
            await dynamicBinding?.flush?.(options);
            await Promise.all(staticBindings.map((binding) => binding.flush?.(options)));
        },
        dispose: () => {
            dynamicBinding?.dispose?.();
            for (const binding of staticBindings) binding.dispose();
        },
        setters: dynamicBinding?.setters ?? {},
    };
}

/** @param {SettingPlugin} owner */
export function bindClick(owner, layerRoot = null) {
    const panels = owner._settingPanels;
    if (!panels) return;
    const dependencies = owner.getFormDependencies(), webdav = owner.getRuntimeService("webdav"), dialog = owner.getRuntimeService("dialog"), diagnostics = owner.getRuntimeService("diagnostics"), storage = owner.getRuntimeService("storage"), translation = owner.getRuntimeService("translation"), previewDiff = (/** @type {any} */ diff, /** @type {unknown} */ imported, restored = null, /** @type {{ settingsMode?: "cloud-overlay" } | null} */ options = null) => panels.showDiffPreview(diff, imported, restored, dialog, dependencies, null, options);
    const root = layerRoot ? owner.jquery(layerRoot) : owner.jquery(owner.document);
    const instance = owner._settingsDialog;
    const connectionConflict = () => {
        if (!root.data("jhsWebDavConnectionConflict")) return false;
        owner.activateSettingPanel?.(root, "data-panel");
        root.find("#jhs-webdav-connection-conflict button").first().trigger("focus");
        owner.notifications.error(CONNECTION_CONFLICT);
        return true;
    };
    const connectionFields = () => ({
        url: String(root.find("#webDavUrl").val() || "").trim(),
        username: String(root.find("#webDavUsername").val() || ""),
        password: String(root.find("#webDavPassword").val() || ""),
    });
    const checkConnection = async () => {
        if (connectionConflict() || dependencies.isActive?.() === false) return false;
        if (!instance || !webdav?.getProfile) return true;
        return syncFullConnection(owner, instance, "check");
    };
    bindWebDavSyncControls(root, { ...dependencies, dialog });
    mountOne115SyncPanel(root, dependencies);
    mountCloudBackupPanel(root, { ...dependencies, dialog }, { immediate: false });
    const registry = dependencies.settingsRegistry, session = dependencies.draftSettings;
    const disclosure = new Map();
    const search = root.find("#jhs-settings-search"), empty = root.find("#jhs-settings-search-empty");
    const clearSearch = () => search.val("").trigger("input").trigger("focus");
    const openDisclosure = (/** @type {Element} */ element, /** @type {Element} */ group) => {
        for (let details = element.closest("details"); details && group.contains(details); details = details.parentElement?.closest("details") ?? null) {
            if (!disclosure.has(details)) disclosure.set(details, details.open);
            details.open = true;
        }
    };
    search.on("keydown.jhsSettingNav", (/** @type {JQueryEvent} */ event) => {
        if (event.key !== "Escape" || !(/** @type {HTMLInputElement} */ (event.currentTarget)).value) return;
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
    }).on("input.jhsSettingNav", (/** @type {JQueryInputEvent} */ event) => {
        const query = event.currentTarget.value.trim().toLowerCase();
        for (const [element, open] of disclosure) element.open = open;
        disclosure.clear();
        root.toggleClass("jhs-settings-searching", Boolean(query));
        root.find(".jhs-reset-setting-group").prop("disabled", Boolean(query));
        root.find("[data-jhs-search-hidden]").removeAttr("data-jhs-search-hidden");
        if (!query) {
            empty.prop("hidden", true);
            root.find(".jhs-setting-search-help").prop("hidden", true);
            root.find(".content-panel").each((/** @type {number} */ _, /** @type {HTMLElement} */ group) => {
                group.hidden = !group.classList.contains("active");
            });
            return;
        }
        let found = false;
        root.find(".content-panel").each((/** @type {number} */ _, /** @type {HTMLElement} */ group) => {
            let matched = false;
            const sections = [...group.querySelectorAll(".jhs-setting-section")].reverse();
            for (const section of sections) {
                const heading = section.querySelector("h3,h4,summary");
                const sectionMatch = heading?.textContent?.toLowerCase().includes(query);
                const rows = [...section.querySelectorAll(".jhs-setting-row,.jhs-option-row")].filter(row => row.closest(".jhs-setting-section") === section);
                let visible = Boolean(sectionMatch || ((!rows.length || section.hasAttribute("data-jhs-search-text")) && section.textContent?.toLowerCase().includes(query))
                    || sections.some(child => child !== section && section.contains(child) && !child.hasAttribute("data-jhs-search-hidden")));
                for (const row of rows) {
                    const disclosureSummaryMatch = Boolean(row.closest("details.jhs-setting-disclosure")?.querySelector("summary")?.textContent?.toLowerCase().includes(query));
                    const show = Boolean(sectionMatch || disclosureSummaryMatch || row.textContent?.toLowerCase().includes(query));
                    row.toggleAttribute("data-jhs-search-hidden", !show);
                    visible ||= show;
                    if (show) openDisclosure(row, group);
                }
                section.toggleAttribute("data-jhs-search-hidden", !visible);
                if (visible && section.matches("details")) openDisclosure(section, group);
                matched ||= visible;
            }
            group.toggleAttribute("data-jhs-search-hidden", !matched);
            group.hidden = !matched;
            found ||= matched;
        });
        empty.prop("hidden", found);
        root.find(".jhs-setting-search-help").prop("hidden", !found);
    });
    root.find("#jhs-clear-settings-search").on("click.jhsSettingNav", clearSearch);
    const showInvalidField = (/** @type {HTMLElement} */ field) => {
        const group = field.closest(".content-panel");
        if (group) owner.activateSettingPanel(root, group.id);
        owner.jquery(field).parents("details").prop("open", true);
        field.focus();
        if ("reportValidity" in field && typeof field.reportValidity === "function") field.reportValidity();
    };
    const discardButton = root.find("#discardSettingsBtn");
    /** @param {string} selector @param {string} failure @param {(event: JQueryEvent) => unknown} run */
    const bindAction = (selector, failure, run) => root.find(selector).on("click", async (/** @type {JQueryEvent} */ event) => {
        const release = acquireButtonBusy(event.currentTarget);
        if (!release) return;
        try { await run(event); }
        catch (error) {
            if (dependencies.isActive?.() !== false) { owner.logger.error(failure, error); owner.notifications.error(failure); }
        } finally { release(); }
    });
    root.on("click.jhsSettingNav", ".jhs-reset-setting-group", async (/** @type {JQueryEvent} */ event) => {
        if (root.hasClass("jhs-settings-searching") || discardButton.data("jhsBusy") || root.find("#saveBtn").data("jhsBusy")) return;
        const release = acquireButtonBusy(event.currentTarget);
        if (!release) return;
        const group = owner.jquery(event.currentTarget).closest(".content-panel");
        const patch = /** @type {Record<string, any>} */ ({});
        try {
            for (const descriptor of registry.list()) {
                if (descriptor.sensitive || descriptor.defaultValue === undefined) continue;
                const key = descriptor.key;
                const field = descriptor.formSelector ? group.find(descriptor.formSelector)
                    : group.find('[data-jhs-setting="' + key + '"],#' + key);
                if (!field.length) continue;
                if (!descriptor.formSelector) { patch[key] = descriptor.defaultValue; continue; }
                if (descriptor.type === "boolean") field.prop("checked", descriptor.defaultValue === true || descriptor.defaultValue === "yes");
                else if (descriptor.siteId) field.val(dependencies.movie.externalSiteOrigin(descriptor.siteId));
                else field.val(descriptor.formScale ? descriptor.defaultValue / descriptor.formScale : descriptor.defaultValue);
                field.trigger("change");
            }
            if (session && group.is("#browse-panel")) patch.detailShortcuts = session.defaults.detailShortcuts;
            if (session && group.is("#advanced-panel")) patch.disabledPlugins = session.defaults.disabledPlugins;
            if (session && group.is("#resources-panel")) {
                for (const key of ["screenshotMode", "screenshotProviders", "magnetBuiltInSources", "customMagnetSources", "magnetTagRules", "magnetFilterRules", "enableMediaLibrary", "translationPrompt", "translationConcurrency"]) {
                    if (Object.hasOwn(session.defaults, key)) patch[key] = session.defaults[key];
                }
                root.find("#advanced-resource-json").val("").removeAttr("aria-invalid");
                root.data("jhsSettingsDraft")?.commitPending("#advanced-resource-json", "");
            }
            await session?.patch(patch);
            if (dependencies.isActive?.() === false) return;
            session?.emit?.(Object.keys(patch), true);
            const snapshot = session?.snapshot() ?? {};
            owner._fullSettingBinding?.sync(snapshot);
            owner._cloudSettingBinding?.sync(snapshot);
            updatePreview();
            JhsSelect.refreshAll(group[0]);
            root.data("jhsSettingsDraft")?.refresh();
        } catch (error) {
            if (dependencies.isActive?.() !== false) { owner.logger.error("恢复默认设置失败", error); owner.notifications.error("恢复默认设置失败，请重试"); }
        } finally { release(); }
    });
    discardButton.on("click", async () => {
        if (discardButton.data("jhsBusy") || root.find("#saveBtn").data("jhsBusy")) return;
        discardButton.data("jhsBusy", true).prop("disabled", true).attr("aria-busy", "true");
        try {
            session?.discard();
            owner._fullSettingBinding?.sync(session?.snapshot() ?? {});
            owner._cloudSettingBinding?.sync(session?.snapshot() ?? {});
            root.find(".keyword-input,#car-number-import").val("");
            root.find("#advanced-resource-json").val("").removeAttr("aria-invalid");
            root.find("#car-number-import").trigger("input");
            const generation = root.data("jhsSettingsGeneration");
            await Promise.all([owner.hydrateSettingForm(root, generation), owner.loadResourceSettings(root, generation)]);
            if (dependencies.isActive?.() !== false) root.data("jhsSettingsDraft")?.refresh();
        } catch (error) { owner.logger.error("恢复当前设置失败", error); owner.notifications.error("恢复设置失败，请重试"); }
        finally { discardButton.removeData("jhsBusy").prop("disabled", false).removeAttr("aria-busy"); }
    });
    root.find("#jhs-settings-category").on("change.jhsSettingNav", (/** @type {JQueryInputEvent} */ event) => owner.activateSettingPanel(root, event.currentTarget.value));
    root.find("#saveBtn").attr("data-jhs-settings-ready", "false").prop("disabled", !0).attr("title", "加载中…");
    root.find(".side-menu-item").off(".jhsSettingNav").on("click.jhsSettingNav", (/** @type {JQueryEvent} */ event) => {
        owner.activateSettingPanel(root, owner.jquery(event.currentTarget).data("panel"));
    }).on("keydown.jhsSettingNav", (/** @type {JQueryEvent} */ event) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const buttons = root.find(".side-menu-item"), index = buttons.index(event.currentTarget);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : ["ArrowRight", "ArrowDown"].includes(event.key) ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
        buttons.eq(next).trigger("click").trigger("focus");
    });
    root.find("#importBtn").on("click", (/** @type {JQueryEvent} */ event) => {
        const release = acquireButtonBusy(event.currentTarget);
        if (release) void importSettingData(previewDiff, { ...dependencies, dialog }, release);
    });
    bindAction("#exportBtn", "导出失败，请重试", () => exportSettingData(dependencies));
    root.find("#clear-car-number-import").on("click", () => {
        root.find("#car-number-import").val("").trigger("input").trigger("focus");
        root.find("#car-number-import-preview").empty().prop("hidden", true);
    });
    root.find("#preview-car-number-import").on("click", (() => owner.previewCarNumbers(root)));
    root.find("#confirm-car-number-import").on("click", (async (/** @type {JQueryEvent} */ e) => owner.confirmCarNumbers(e, root)));
    root.find("#testWebDavConnection").on("click", async (/** @type {JQueryEvent} */ event) => {
        const release = acquireButtonBusy(event.currentTarget);
        if (!release) return;
        try {
            if (!await checkConnection() || dependencies.isActive?.() === false) return;
            const generation = instance?.connectionGeneration;
            await webdav.testConnection(connectionFields(), dependencies.scope);
            if (dependencies.isActive() && generation === instance?.connectionGeneration) owner.notifications.ok("WebDAV 连接成功，目录可读");
        } catch (error) {
            if (dependencies.isActive()) {
                const code = /** @type {any} */ (error)?.code;
                owner.notifications.error(code === "AUTH_REQUIRED" ? "WebDAV 登录失败，请核对账号与读取权限" : error instanceof Error ? error.message : "WebDAV 测试失败");
            }
        } finally { release(); }
    });
    bindAction("#webdavBackupBtn", "备份失败，请重试", () => owner.hasUnsavedConnection(root)
        ? owner.notifications.info("请先保存连接设置") : backupDataByWebDav(owner.folderName, webdav, dependencies));
    bindAction("#webdavBackupListBtn", "读取备份列表失败，请重试", () => owner.hasUnsavedConnection(root)
        ? owner.notifications.info("请先保存连接设置") : backupListBtnByWebDav(owner.folderName, (/** @type {import('./setting-backup.js').BackupFile[]} */ files, /** @type {any} */ client, /** @type {string} */ label) => openFileListDialog(files, client, label, owner.folderName, previewDiff, dialog, dependencies), webdav, dependencies));
    root.find("#saveBtn").on("click", (async (/** @type {JQueryEvent} */ event) => {
        const button = owner.jquery(event.currentTarget);
        if (discardButton.data("jhsBusy") || button.data("jhsBusy") || "true" !== button.attr("data-jhs-settings-ready") || connectionConflict()) return;
        const release = acquireButtonBusy(event.currentTarget);
        if (!release) return;
        button.data("jhsBusy", true);
        const fullBinding = owner._fullSettingBinding, cloudBinding = owner._cloudSettingBinding;
        try {
            // Settle input normalization into this instance draft before capturing a save.
            await fullBinding?.flush?.({ throwOnFailure: true });
            await cloudBinding?.flush?.({ throwOnFailure: true });
            if (dependencies.isActive?.() === false) return;
            root.data("jhsSettingsDraft")?.refresh();
            const json = root.find("#advanced-resource-json");
            if (root.data("jhsDirtyResourceJson")) {
                try {
                    const submitted = String(json.val() || "");
                    await owner.fullResources.importConfig(submitted);
                    if (dependencies.isActive?.() !== false) {
                        json.removeAttr("aria-invalid");
                        root.data("jhsSettingsDraft")?.commitPending("#advanced-resource-json", submitted);
                    }
                }
                catch (error) {
                    if (dependencies.isActive?.() === false) return;
                    owner.activateSettingPanel(root, "resources-panel");
                    json.closest("details").prop("open", true); json.attr("aria-invalid", "true").trigger("focus");
                    owner.notifications.error(error instanceof TypeError || error instanceof JhsError ? error.message : "资源配置格式不正确，请检查 JSON");
                    owner.logger.error("资源配置校验失败", error); return;
                }
                if (dependencies.isActive?.() === false) return;
                await owner.loadResourceSettings(root, root.data("jhsSettingsGeneration"));
            }
            for (const container of ["#reviewKeywordContainer", "#filterKeywordContainer"]) {
                if (String(root.find(`${container} .keyword-input`).val() || "").trim()) root.find(`${container} .add-tag-btn`).trigger("click");
            }
            root.data("jhsSettingsDraft")?.refresh();
            const changed = new Set([...(root.data("jhsDirtyManualKeys") || []), ...(dependencies.draftSettings?.dirtyKeys() || [])]);
            const invalid = root.find("input,select,textarea").toArray().find((/** @type {HTMLInputElement} */ input) => {
                const key = input.closest("[data-jhs-setting]")?.getAttribute("data-jhs-setting") || (input.id === "circuitBreakerCooldownSec" ? "circuitBreakerCooldown" : input.id);
                return changed.has(key) && !input.disabled && input.willValidate && !input.checkValidity();
            });
            if (invalid) { showInvalidField(invalid); return; }
            // Capture the same three fields as the form, before any async validation or origin prompt.
            // Sending a partial patch would let the profile service merge another server's credentials.
            const profile = connectionFields();
            const guarded = webdav?.saveProfile && {
                getProfile: webdav.getProfile && (() => webdav.getProfile()),
                saveProfile: async (/** @type {any} */ _patch, /** @type {any} */ update) => {
                    if (!await checkConnection() || dependencies.isActive?.() === false) throw new JhsError("CONTENT_REJECTED", CONNECTION_CONFLICT);
                    root.data("jhsWebDavSaving", true);
                    try {
                        const saved = await webdav.saveProfile(profile, update);
                        const draft = root.data("jhsSettingsDraft");
                        if (draft) draft.connectionRevision = undefined;
                        return saved;
                    } finally { root.removeData("jhsWebDavSaving"); }
                },
            };
            const result = await saveSettingForm(guarded ? { ...dependencies, webdav: guarded } : dependencies, root);
            if (result?.canceled) return;
            if (dependencies.isActive?.() === false) return;
            if (guarded && instance && ["webDavUrl", "webDavUsername", "webDavPassword"].some(key => changed.has(key))) {
                await syncFullConnection(owner, instance);
                if (dependencies.isActive?.() === false) return;
            }
            owner.notifications.ok(result?.requiresNavigation ? "已保存，部分设置下次打开页面生效" : "已保存设置");
        } catch (error) {
            if (dependencies.isActive?.() === false) return;
            if (error && typeof error === 'object' && 'partialFailure' in error) owner.notifications.error("部分设置保存失败，请重试");
            else {
                const fieldSelector = error instanceof JhsError ? error.details?.field : null;
                if (typeof fieldSelector === "string") {
                    const field = root.find(fieldSelector)[0];
                    if (field) showInvalidField(field);
                }
                owner.notifications.error(error instanceof TypeError || error instanceof JhsError ? error.message : "设置保存失败，请重试");
            }
            owner.logger.error("设置保存失败", error);
        } finally {
            release();
            button.removeData("jhsBusy").prop("disabled", "true" !== button.attr("data-jhs-settings-ready"));
            const instance = owner._settingsDialog;
            if (instance?.pendingClose && instance.root?.[0] === root[0]) {
                instance.pendingClose = false;
                void owner.requestSettingsClose(instance);
            }
        }
    }));
    bindAction("#runHealthCheckBtn", "健康检查失败，请重试", () => panels.renderDataHealthPanel(dependencies));
    root.find("#repairHealthBtn").on("click", ((/** @type {JQueryEvent} */ e) => {
        owner.utils.q(e, "修复本地数据？系统会先创建恢复点", (() => panels.repairDataHealthWithBackup(owner.getFormDependencies())), null, { confirmText: "修复", cancelText: "取消" });
    }));
    root.find("#pm-export-diagnostics").on("click", () => {
        const snapshot = owner.getRuntimeService("diagnostics").exportSnapshot();
        owner.domUi.download(JSON.stringify(snapshot, null, 2), "JHS-diagnostics.json");
    });
    bindAction("#pm-copy-issue-report", "复制诊断报告失败，请重试", () =>
        owner.getRuntimeService("clipboard").copyIssueReport(dependencies.isActive));
    root.find("#pm-clear-log").on("click", (() => {
        owner.getRuntimeService("diagnostics").clearErrors(), root.find("#plugin-error-log").text("暂无错误记录"), owner.notifications.ok("已清空错误日志");
    }));
    bindAction("#createSnapshotBtn", "恢复点创建失败，请重试", async () => {
        const loadingHandle = owner.domUi.loading();
        try {
            await owner.getRuntimeService("backup").createSnapshot("手动恢复点", "manual");
        } catch (error) {
            owner.logger.error("快照创建失败", error), owner.notifications.error("恢复点创建失败，请重试");
            return;
        } finally { try { loadingHandle.close?.(); } catch (error) { owner.logger.warn?.("快照加载提示关闭失败", error); } }
        if (dependencies.isActive?.() === false) return;
        owner.notifications.ok("已创建恢复点");
        try { await panels.renderSnapshotPanel(owner.getFormDependencies()); }
        catch (error) { owner.logger.error("快照已创建，列表刷新失败", error), owner.notifications.info("已创建恢复点，请重新打开设置"); }
    });
    bindAction(".clean-btn", "清理缓存失败，请重试", async e => {
        const key = owner.jquery(e.currentTarget).data("key");
        if (key === "jhs_actress_info") {
            await owner.getRuntimeService("cache").clearNamespace("actress-info");
            storage.removeLocal(key);
            await owner.getRuntimeService("state").clearActressProfileBackfillAttempts();
        } else {
            key === THIRD_PARTY_CACHE_KEY ? (await owner.getRuntimeService("cache").clearThirdPartyCache(), await owner.getRuntimeService("cache").clearNamespace("external-detail-v1")) : "_circuitBreaker" === key ? diagnostics.resetAllCircuitBreakers() : "_domainStats" === key ? diagnostics.clearDomainStats() : "jhs_translate" === key ? await translation.clearCache() : "jhs_screenShot" === key ? (await owner.getRuntimeService("cache").clearNamespace("screenshot"), await storage.removeLocal(key)) : storage.removeLocal(key);
        }
        "jhs_dmm_video" === key && storage.removeLocal("jhs_other_site_dmm");
        if (dependencies.isActive?.() !== false) {
            owner.notifications.ok("已清理所选缓存");
            root.find("#cache-data-display").addClass("jhs-is-hidden");
        }
    });
    bindAction("#clean-all", "清理缓存失败，请重试", async () => {
        for (const item of owner.cacheItems) if (item.key !== "jhs_translate") storage.removeLocal(item.key);
        await translation.clearCache();
        const cache = owner.getRuntimeService("cache");
        await cache.clearAll();
        await owner.getRuntimeService("state").clearActressProfileBackfillAttempts();
        await cache.clearThirdPartyCache();
        storage.removeLocal("jhs_other_site_dmm");
        if (dependencies.isActive?.() !== false) {
            root.find("#cache-data-display").addClass("jhs-is-hidden");
            owner.notifications.ok("已清理全部缓存");
        }
    });
    root.find("#hide-cache-data").on("click", () => root.find("#cache-data-display").addClass("jhs-is-hidden"));
    bindAction(".view-btn", "读取缓存失败，请重试", async e => {
        const key = owner.jquery(e.currentTarget).data("key");
        let raw;
        if (key === THIRD_PARTY_CACHE_KEY) raw = JSON.stringify(await owner.getRuntimeService("cache").getThirdPartyCache());
        else if ("_circuitBreaker" === key) raw = JSON.stringify(diagnostics.getNetworkDiagnostics().circuitBreakers);
        else if ("_domainStats" === key) raw = JSON.stringify(diagnostics.getNetworkDiagnostics().domainStats);
        else if ("jhs_translate" === key) raw = JSON.stringify(await translation.inspectCache());
        else if ("jhs_actress_info" === key) raw = JSON.stringify(await owner.getRuntimeService("cache").inspectNamespace("actress-info"));
        else raw = storage.getLocal(key);
        if (dependencies.isActive?.() === false) return;
        const display = root.find("#cache-data-display"), pre = display.find("pre");
        if (display.removeClass("jhs-is-hidden"), raw) try {
            const parsed = JSON.parse(raw);
            pre.text(JSON.stringify(parsed, null, 2));
        } catch {
            pre.text(raw);
        } else pre.text("暂无数据");
    });
    const numberInput = root.find("#highlightedTagNumber"), colorInput = root.find("#highlightedTagColor"), labelPreview = root.find("#highlightedTagLabel");
    function updatePreview() {
        const count = numberInput.val(), color = colorInput.val();
        labelPreview.css("border", `${count}px solid ${color}`);
    }
    numberInput.on("input", updatePreview), colorInput.on("input", updatePreview);
    // Static live controls are bound through SettingBindingHub in
    // hydrateLiveSettings(); no direct settings.set() handlers here.
}

/** @param {SettingPlugin} owner */
export function previewCarNumbers(owner, root = owner.jquery(owner.document)) {
    const parsed = parseCarNumberText(root.find("#car-number-import").val()), actionType = root.find("#car-number-import-status").val();
    const revision = ++owner._carImportRevision, raw = String(root.find("#car-number-import").val() || "");
    owner.pendingCarImport = actionType && parsed.values.length ? { ...parsed, actionType, revision, raw } : null;
    const message = !raw.trim() ? "请先填写番号" : !parsed.values.length ? "未识别到有效番号" : !actionType ? "请选择导入状态" : "";
    root.find("#car-number-import-help").text("展开明细可查看有效番号和异常项");
    renderCarImportResult(owner.jquery, root.find("#car-number-import-preview"), parsed, root.find("#car-number-import-status option:selected").text(), message);
    root.find("#confirm-car-number-import").prop("disabled", !owner.pendingCarImport).text(owner.pendingCarImport ? `导入 ${parsed.values.length} 条` : "导入记录");
}

/** @param {SettingPlugin} owner */
export async function confirmCarNumbers(owner, /** @type {JQueryEvent} */ event, root = owner.jquery(owner.document)) {
    if (!owner.pendingCarImport) return owner.notifications.info("请先解析预览");
    const pending = owner.pendingCarImport;
    if (pending.running) return;
    const button = root.find("#confirm-car-number-import");
    const release = acquireButtonBusy(button[0]);
    if (!release) return;
    const restore = () => {
        release();
        if (root[0]?.isConnected) button.prop("disabled", !owner.pendingCarImport);
    };
    owner.utils.q(event, `导入 ${pending.values.length} 条记录？将添加所选状态`, (async () => {
        if (pending.running || owner.pendingCarImport !== pending || pending.revision !== owner._carImportRevision || String(root.find("#car-number-import").val() || "") !== pending.raw || root.find("#car-number-import-status").val() !== pending.actionType || !root[0]?.isConnected) { restore(); return; }
        pending.running = true;
        let existing;
        try { existing = new Map((await owner.getRuntimeService("state").getCarList()).map((/** @type {import('../../core/state-service.js').StateRecord} */ item) => [normalizeCarNum(item.carNum), item])); }
        catch (error) {
            pending.running = false;
            owner.logger.warn("番号导入读取失败", error);
            restore();
            return owner.notifications.error("读取现有记录失败，请重试");
        }
        const summary = { added: 0, updated: 0, failed: 0, skipped: pending.invalid.length }, flag = legacyActionToFlag(pending.actionType);
        const state = owner.getRuntimeService("state");
        const records = pending.values.map((rawCarNum) => {
            const carNum = normalizeCarNum(rawCarNum), current = existing.get(carNum);
            if (!carNum || !getMovieStateEligibility(carNum).eligible) {
                summary.skipped++;
                pending.invalid.push(String(rawCarNum));
                return null;
            }
            return { carNum, url: current?.url || buildFallbackCarUrl(carNum), names: current?.names || "", publishTime: current?.publishTime || "" };
        }).filter(record => record !== null);
        pending.values = records.map(record => record.carNum);
        // 分块批量 patch：逐条 patch 会放大为 O(n) 次全库事务
        const CHUNK = 75;
        for (let index = 0; index < records.length; index += CHUNK) {
            const chunk = records.slice(index, index + CHUNK);
            try {
                await state.patch(chunk.map((record) => record.carNum), { [/** @type {string} */ (flag)]: true }, { type: "manual-car-number-import", records: chunk });
                chunk.forEach((record) => existing.has(record.carNum) ? summary.updated++ : summary.added++);
            } catch (error) {
                summary.failed += chunk.length;
                owner.logger.warn("番号批量导入块失败", error);
            }
        }
        if (owner.pendingCarImport === pending) owner.pendingCarImport = null;
        const message = `已导入 ${summary.added + summary.updated} 条${summary.skipped ? `，跳过 ${summary.skipped} 条无效番号` : ""}${summary.failed ? `，失败 ${summary.failed} 条，请核对后重试` : ""}`;
        if (pending.revision === owner._carImportRevision && root[0]?.isConnected) {
            button.text("导入记录");
            renderCarImportResult(owner.jquery, root.find("#car-number-import-preview"), pending, "", message, summary);
        }
        restore();
        if (root[0]?.isConnected) (summary.failed ? owner.notifications.error : owner.notifications.ok).call(owner.notifications,message);
    }), restore, { confirmText: "导入", cancelText: "取消" });
}
