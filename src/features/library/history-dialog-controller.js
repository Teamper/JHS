// @ts-check
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { acquireButtonBusy } from "../../core/button-busy.js";
import { offlineErrorLabel } from "../../core/offline-error-label.js";
import { isOfflineSubmissionPending, needsOfflineAttention, OFFLINE_PROVIDER_INTEGRATIONS } from "../../core/offline-submission-state.js";
import { getIcon } from "../../core/icons.js";
import { formatUiDateTime } from "../../core/ui-date-time.js";
import { normalizeHttpUrl } from "../../core/feature-helpers.js";
import { OwnedPopover } from "../../core/owned-popover.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";
import { extractInfoHash, parseEd2kFile } from "../../core/info-hash.js";

const ACTIVITY_LABELS = Object.freeze({
    "personal-rating": "更新个人评分", "detail-remark": "编辑作品备注", "manual-car-number-import": "批量导入番号",
    "record-delete": "移除记录", "new-video-decision": "更新新作品处理状态", "new-video-remove": "移除新作品",
    "history-state": "更新影片状态", "history-batch-state": "批量更新状态", "history-edit": "编辑记录",
    "javdb-list-import": "导入影片", "list-card-state": "更新影片状态", "list-batch-state": "批量更新状态",
    "actor-page-block": "屏蔽演员影片", "actor-page-batch-state": "批量更新状态", "offline-mark-downloaded": "标记已下载",
    "new-video-batch-state": "批量更新新作品", "detail-state": "更新影片状态", "legacy-save": "更新影片状态", "legacy-update": "更新影片状态",
});

import { b, d, g, h, k, m, normalizeCarNum, p, u, v, y, escapeHtml } from "../../core/constants.js";
import { hasAnyState, legacyActionToFlag, normalizeStateFlags } from "../../core/state-model.js";
import { HistorySelectionModel } from "./history-selection-model.js";
import { HISTORY_CONDITIONS, HISTORY_TASKS, recentFavorites, matchesHistoryTask, historyFlags, readHistoryPresets } from "./history-filters.js";
import { HistoryRepository } from "./history-repository.js";
import { createJhsTable } from "../../ui/table/create-jhs-table.js";

/** @typedef {Record<string, any>} HistoryRecord */
/** @typedef {any} JQueryHandle */
/** @typedef {any} TableHandle */

/**
 * Pure DOM builders for the History table and edit dialog. Imported/legacy data
 * fields (carNum, names, url, remark) are treated as text — never interpolated
 * into HTML or attributes — so hostile backup records stay inert.
 */
/** Build the carNum cell: clickable prefix button + remainder. @param {string} [carNum] @param {Document} [documentRuntime] */
export function buildCarNumCell(carNum, documentRuntime = document) {
    const value = String(carNum || ""), i = value.indexOf("-");
    if (-1 === i) return documentRuntime.createTextNode(value);
    const wrapper = documentRuntime.createElement("span"), button = documentRuntime.createElement("button");
    button.type = "button";
    button.className = "jhs-btn jhs-btn--ghost jhs-btn--sm table-link-param";
    button.setAttribute("data-jhs-privacy-kind", "code");
    button.textContent = value.substring(0, i + 1);
    button.setAttribute("aria-label", `按此前缀筛选：${button.textContent}`);
    button.title = `按此前缀筛选：${button.textContent}`;
    wrapper.className = "jhs-history-car-number";
    wrapper.appendChild(button), wrapper.appendChild(documentRuntime.createTextNode(value.substring(i + 1)));
    return wrapper;
}

/** Build the actress names cell with one clickable button per name. @param {string} [names] @param {Document} [documentRuntime] */
export function buildNamesCell(names, documentRuntime = document) {
    const wrapper = documentRuntime.createElement("span");
    String(names || "").split(" ").filter((name) => "" !== name.trim()).forEach((name) => {
        const button = documentRuntime.createElement("button");
        button.type = "button";
        button.className = "jhs-btn jhs-btn--ghost jhs-btn--sm table-link-param";
        button.setAttribute("data-jhs-privacy-kind", "actor");
        button.textContent = name;
        wrapper.appendChild(button);
    });
    return wrapper;
}

/** Build the per-row action buttons; carNum/url go into dataset, never into HTML attributes. @param {Record<string, any>} record @param {Document} [documentRuntime] */
export function buildActionButtons(record, documentRuntime = document) {
    const container = documentRuntime.createElement("div");
    container.className = "action-btns";
    container.dataset.carNum = String(record.carNum || "");
    container.dataset.href = record.url ? String(record.url) : "";
    const detail = documentRuntime.createElement("button");
    detail.type = "button", detail.className = "jhs-btn jhs-btn--secondary history-detailBtn";
    const detailSpan = documentRuntime.createElement("span"); detailSpan.textContent = "查看"; detail.appendChild(detailSpan);
    container.appendChild(detail);
    const subBtns = documentRuntime.createElement("div");
    subBtns.className = "sub-btns";
    const toggle = documentRuntime.createElement("button");
    toggle.type = "button", toggle.className = "jhs-btn jhs-btn--ghost sub-btns-toggle";
    toggle.setAttribute("aria-haspopup", "menu"), toggle.setAttribute("aria-expanded", "false");
    const toggleSpan = documentRuntime.createElement("span"); toggleSpan.className="jhs-history-more-label"; toggleSpan.textContent = "更多操作"; toggle.appendChild(toggleSpan);
    toggle.setAttribute("aria-label","更多操作"); toggle.title="更多操作";
    const icon=documentRuntime.createElement("span"); icon.className="jhs-history-more-icon"; icon.innerHTML=getIcon("chevron-down"); toggle.appendChild(icon);
    subBtns.appendChild(toggle);
    const menu = documentRuntime.createElement("div");
    menu.className = "sub-btns-menu jhs-popover", menu.setAttribute("role", "menu");
    /** @type {Array<[string, string, string]>} */
    const menuItems = [ [ "history-editBtn", "编辑", "" ], [ "history-deleteBtn", "移除", "jhs-btn--danger-soft" ], [ "history-hasWatchBtn", "已观看", "" ], [ "history-hasDownBtn", "已下载", "" ], [ "history-favoriteBtn", "收藏", "" ], [ "history-filterBtn", "屏蔽", "" ] ];
    const flags = normalizeStateFlags(record.stateFlags);
    const active = new Map([["history-hasWatchBtn", flags.watched], ["history-hasDownBtn", flags.downloaded], ["history-favoriteBtn", flags.favorite], ["history-filterBtn", flags.blocked]]);
    for (const [ cls, label, variant ] of menuItems) {
        if (record.ratingOnly && cls === "history-deleteBtn") continue;
        const item = /** @type {HTMLButtonElement} */ (documentRuntime.createElement("button"));
        item.type = "button", item.className = `jhs-btn ${variant || "jhs-btn--ghost"} ${cls}`, item.setAttribute("role", "menuitem");
        if (active.has(cls)) {
            item.setAttribute("aria-pressed", String(active.get(cls)));
            item.textContent = active.get(cls) ? "取消" + label : label;
        } else item.textContent = label;
        menu.appendChild(item);
    }
    subBtns.appendChild(menu), container.appendChild(subBtns);
    return container;
}

/** Static edit-record form; values are back-filled via .val()/.text() so imported data stays inert. @param {{favorite?: boolean, downloaded?: boolean, watched?: boolean, blocked?: boolean}} flags */
export function buildEditRecordForm(flags, ratings = true) {
    return `\n            <div class="jhs-form-dialog jhs-ui">\n                <div class="jhs-form-field">\n                    <label class="jhs-form-label" for="edit-carNum">番号</label>\n                    <input type="text" id="edit-carNum" class="jhs-field jhs-history-edit-field" readonly>\n                </div>\n                <div class="jhs-form-field">\n                    <label class="jhs-form-label" for="edit-names">演员（用空格分隔）</label>\n                    <textarea id="edit-names" class="jhs-textarea jhs-history-edit-field"></textarea>\n                </div>\n                <fieldset class="jhs-form-field"><legend class="jhs-form-label">状态</legend>\n                    <label class="jhs-option-row"><input type="checkbox" id="edit-favorite" class="jhs-checkbox" ${flags.favorite ? "checked" : ""}>收藏</label>\n                    <label class="jhs-option-row"><input type="checkbox" id="edit-downloaded" class="jhs-checkbox" ${flags.downloaded ? "checked" : ""}>已下载</label>\n                    <label class="jhs-option-row"><input type="checkbox" id="edit-watched" class="jhs-checkbox" ${flags.watched ? "checked" : ""}>已观看</label>\n                    <label class="jhs-option-row"><input type="checkbox" id="edit-blocked" class="jhs-checkbox" ${flags.blocked ? "checked" : ""}>屏蔽</label>\n                </fieldset>\n                <div class="jhs-form-field">\n                    <label class="jhs-form-label" for="edit-url">链接</label>\n                    <input type="text" id="edit-url" class="jhs-field jhs-history-edit-field">\n                </div>\n                <div class="jhs-form-field"><label class="jhs-form-label" for="edit-publishTime">发行日期</label><input type="date" id="edit-publishTime" class="jhs-field"></div>${ratings ? `<div class="jhs-form-field"><label class="jhs-form-label" for="edit-rating">个人评分</label><select id="edit-rating" class="jhs-select-source"><option value="">未评分</option>${[1,2,3,4,5].map(value => `<option value="${value}">${value}★</option>`).join("")}</select></div>` : ""}\n                <div class="jhs-form-field">\n                    <label class="jhs-form-label" for="edit-remark">备注</label>\n                    <textarea id="edit-remark" class="jhs-textarea jhs-history-edit-field"></textarea>\n                </div>\n            </div>\n        `;
}

export class HistoryDialogController {
    /** @param {{document: Document, window: Window & typeof globalThis, jquery: (value: any) => any, domUi: any, dialog: any, notifications: any, logger: any, clipboard: any, movie: any, settings: any, state: any, events?: any, repository?: HistoryRepository, selectionModel?: HistorySelectionModel, site: string, getOfflineController?: () => any, offlineTasks?: any, offlineService?: any, getListPage?: () => any, fc2WorkspaceAvailable?: boolean, getFc2Workspace?: () => Promise<any>, isAvailable?: (command: string) => boolean, onRate?: (movies: any[]) => any, onLists?: (movies: any[]) => any}} options */
    constructor(options) {
        this.document = options.document;
        this.window = options.window;
        this.jquery = options.jquery;
        this.domUi = options.domUi;
        this.dialog = options.dialog;
        this.notifications = options.notifications;
        this.logger = options.logger;
        this.clipboard = options.clipboard;
        this.movie = options.movie;
        this.settings = options.settings;
        this.state = options.state;
        this.events = options.events;
        /** @type {LifecycleScope | null} */ this.dialogScope = null;
        this.isAvailable = options.isAvailable ?? (() => true);
        this.onRate = options.onRate;
        this.onLists = options.onLists;
        this.site = options.site;
        this.getOfflineController = options.getOfflineController;
        this.offlineTasks = options.offlineTasks;
        this.offlineService = options.offlineService ?? null;
        this.attentionOnly = false;
        this.exactHistoryCode = "";
        this.submittedSearch = "";
        this.historyQueryGeneration = 0;
        /** @type {LifecycleScope | null} */ this.offlineCheck = null;
        /** @type {LifecycleScope | null} */ this.offlineVerifyScope = null;
        this.getListPage = options.getListPage;
        this.fc2WorkspaceAvailable = options.fc2WorkspaceAvailable ?? false;
        this.getFc2Workspace = options.getFc2Workspace ?? null;
        /** @type {TableHandle | null} */ this.tableObj = null;
        /** @type {JQueryHandle | null} */ this.historyRoot = null;
        this.historySelectionModel = options.selectionModel ?? new HistorySelectionModel();
        /** @type {HistoryRepository} */ this._historyRepository = options.repository ?? new HistoryRepository({ state: this.state });
        /** @type {HistoryRecord[]} */ this.historySorters = [];
        /** @type {Set<number>} */ this.confirmations = new Set();
        this.historyFilteredCount = 0;
        this.historySelectionSyncing = !1;
        /** @type {{ table: any, selected: Set<string>, requests: number, lastPage: number | null, ready: boolean } | null} */ this.historyPendingSelection = null;
        /** @type {any} */ this.historyScrollRestore = null;
        this.allCount = 0;
        this.filterCount = 0;
        this.favoriteCount = 0;
        this.hasDownCount = 0;
        this.hasWatchCount = 0;
        this.waitCheckCount = 0;
        this.dialogId = null;
        this.disposed = false;
        this.historyDialogGeneration = 0;
        this.historyViewGeneration = 0;
    }
    /** @param {any} offline @param {string} providerId */
    _getLegacyOfflineProvider(offline, providerId) {
        return offline?.registry?.providers?.get?.(providerId);
    }
    /** @param {any} offline @param {string} providerId */
    _hasOfflineProvider(offline, providerId) {
        if (!offline || !providerId) return false;
        return typeof offline.hasProvider === "function"
            ? Boolean(offline.hasProvider(providerId))
            : Boolean(this._getLegacyOfflineProvider(offline, providerId));
    }
    /** @param {any} offline @param {string} providerId */
    _canOpenOfflineProvider(offline, providerId) {
        if (!offline || !providerId) return false;
        return typeof offline.canOpenProvider === "function"
            ? Boolean(offline.canOpenProvider(providerId))
            : typeof this._getLegacyOfflineProvider(offline, providerId)?.openUrl === "function";
    }
    /** @param {any} offline @param {string} providerId */
    async _openOfflineProvider(offline, providerId) {
        if (!offline || !providerId) return undefined;
        return typeof offline.openProvider === "function"
            ? await offline.openProvider(providerId)
            : await this._getLegacyOfflineProvider(offline, providerId)?.openUrl?.();
    }
    /** @param {string} value */
    getSourceLabel(value) {
        if (!value) return "";
        const movie = this.movie, settings = this.settings.snapshot();
        if (movie.matchesProviderUrl("av123", value)) return PRODUCT_NAMES.av123;
        try {
            const origin = new URL(value).origin;
            if (origin === movie.externalSiteOrigin("javDbBtn", settings)) return PRODUCT_NAMES.javdb;
            if (origin === movie.externalSiteOrigin("javBusBtn", settings)) return PRODUCT_NAMES.javbus;
        } catch { /* Use the legacy site-name lookup for unparseable URLs. */ }
        return value.includes("javdb") ? PRODUCT_NAMES.javdb : value.includes("javbus") ? PRODUCT_NAMES.javbus : value.includes("123av") ? PRODUCT_NAMES.av123 : "其他";
    }
    get historyRepository() {
        return this._historyRepository;
    }
    refresh() { return this.reloadTable(!1, { preservePage: !0 }); }
    /** @param {HTMLElement} button @param {string} failure @param {() => Promise<unknown> | unknown} action */
    async runButtonAction(button, failure, action) {
        const release = acquireButtonBusy(button);
        if (!release) return;
        const root = this.historyRoot;
        try { await action(); }
        catch (error) {
            this.logger.error(failure, error);
            if (!this.disposed && this.historyRoot === root) this.notifications.error(failure);
        } finally { release(); }
    }
    /** @param {JQueryHandle} root @param {number} generation */
    bindHistoryRefresh(root, generation) {
        this.dialogScope?.dispose();
        const scope = this.dialogScope = new LifecycleScope("history-dialog-events");
        if (!this.events) return;
        const views = new Set();
        for (const [event, view] of [["car-state-changed", "state"], ["personal-rating-changed", "state"],
            ["activity-log-changed", "activity"], ["offline-history-changed", "offline"]]) {
            scope.addCleanup(this.events.on(event, () => {
                if (!views.size) queueMicrotask(() => {
                    const active = root.find('[data-history-view][aria-selected="true"]').attr("data-history-view");
                    const refresh = views.has(active);
                    views.clear();
                    if (!refresh || scope.disposed || generation !== this.historyDialogGeneration) return;
                    const pending = active === "state" ? this.refresh() : active === "activity" ? this.renderActivityHistory() : this.renderOfflineHistory();
                    void pending.catch(error => this.logger.error("刷新鉴定记录失败", error));
                });
                views.add(view);
            }));
        }
    }
    // History notifications replace the rows, but only leaving this view cancels a check.
    beginOfflineCheck() {
        const scope = this.offlineCheck = new LifecycleScope("history-offline-check");
        this.historyRoot?.find(".jhs-verify-offline, .jhs-retry-offline[data-check]").prop("disabled", true);
        return scope;
    }
    cancelOfflineCheck() {
        const scope = this.offlineCheck;
        this.offlineCheck = null;
        scope?.dispose();
        if (scope) this.historyRoot?.find(".jhs-verify-offline, .jhs-retry-offline[data-check]").prop("disabled", false).removeAttr("aria-busy");
    }
    cancelOfflineVerifySubscription() {
        const scope = this.offlineVerifyScope;
        this.offlineVerifyScope = null;
        scope?.dispose();
    }
    captureHistoryRefresh() {
        const root = this.historyRoot, generation = this.historyViewGeneration, table = this.tableObj;
        return () => table === this.tableObj && this.isCurrentHistoryView(root, generation) ? this.reloadTable(!0, { preservePage: !0 }) : Promise.resolve();
    }
    /** @param {JQueryHandle} root @param {string} [selected] */
    renderHistoryPresets(root, selected = "") {
        const field = root.find("#historyPreset");
        field.find("option").slice(1).remove();
        for (const preset of readHistoryPresets(this.settings.snapshot().historyFilterPresets)) {
            field.append(this.jquery("<option></option>").val(preset.name).text(preset.name));
        }
        field.val(selected);
        root.find("[data-history-forget]").prop("disabled", !selected);
        this.domUi.refreshSelect?.(field);
    }
    /** @param {JQueryHandle} root @param {Record<string,boolean>} flags @param {string} name */
    setHistoryConditions(root, flags, name) {
        root.find("[data-history-flag]").each((/** @type {number} */ _, /** @type {HTMLSelectElement} */ select) => {
            const value = flags[select.dataset.historyFlag || ""];
            this.domUi.setSelectValue(this.jquery(select), value === undefined ? "" : value ? "yes" : "no", false);
        });
        root.find("#historyPresetName").val(name);
        this.domUi.setSelectValue(root.find("#historyPreset"), name, false);
        root.find("[data-history-forget]").prop("disabled", !name);
        root.find(".jhs-history-conditions summary").text(Object.keys(flags).length ? `组合筛选 · ${Object.keys(flags).length}` : "组合筛选");
    }
    /** @param {JQueryHandle} root @param {() => Promise<any>} applySearch */
    bindHistoryConditions(root, applySearch) {
        const selected = () => String(root.find("#historyPreset").val() || "");
        const nameField = root.find("#historyPresetName");
        root.on("change.jhsHistory", "[data-history-flag]", () => {
            const count = Object.keys(historyFlags(root)).length;
            root.find(".jhs-history-conditions summary").text(count ? `组合筛选 · ${count}` : "组合筛选");
            return applySearch();
        }).on("change.jhsHistory", "#historyPreset", async () => {
            const preset = readHistoryPresets(this.settings.snapshot().historyFilterPresets).find(item => item.name === selected());
            root.find("[data-history-forget]").prop("disabled", !preset);
            nameField.val(preset?.name || "");
            if (!preset) return;
            const filter = root.find("#dataType"), sort = root.find("#historySort");
            if (![...filter[0].options].some(option => option.value === preset.filter)
                || ![...sort[0].options].some(option => option.value === preset.sort)) {
                this.notifications.info("当前功能已停用，无法应用此方案");
                return;
            }
            this.setHistoryConditions(root, preset.flags, preset.name);
            this.exactHistoryCode = preset.exact === true ? normalizeCarNum(preset.query) || "" : "";
            this.domUi.setSelectValue(filter, preset.filter, false);
            this.domUi.setSelectValue(sort, preset.sort, false);
            root.find("#searchCarNum").val(preset.query);
            const [field, dir] = preset.sort.split(":");
            this.historySorters = field ? [{ field, dir }] : [];
            if (field) this.tableObj?.setSort(field, dir);
            else this.tableObj?.clearSort();
            await applySearch();
        }).on("click.jhsHistory", "[data-history-save],[data-history-forget]", (/** @type {any} */ event) => {
            const button = event.currentTarget, forget = button.hasAttribute("data-history-forget");
            const name = forget ? selected() : String(nameField.val() || "").trim();
            if (!name) { nameField.trigger("focus"); this.notifications.info("请先填写方案名称"); return; }
            const first = this.historySorters[0];
            const query = String(root.find("#searchCarNum").val() || "").trim();
            const preset = { name, filter: String(root.find("#dataType").val() || "all"), query,
                ...(this.exactHistoryCode && normalizeCarNum(query) === this.exactHistoryCode && { exact: true }),
                flags: historyFlags(root), sort: first ? `${first.field}:${first.dir}` : "" };
            const commit = () => this.runButtonAction(button, "更新筛选方案失败，请重试", async () => {
                if (this.disposed || this.historyRoot !== root) return;
                await this.settings.update((/** @type {Record<string,any>} */ draft) => {
                    const presets = readHistoryPresets(draft.historyFilterPresets).filter(item => item.name !== name);
                    if (!forget) presets.push(preset);
                    draft.historyFilterPresets = presets;
                });
                if (this.disposed || this.historyRoot !== root) return;
                this.renderHistoryPresets(root, forget ? "" : name);
                nameField.val(forget ? "" : name);
                this.notifications.ok(forget ? "已删除方案" : "筛选方案已保存到本机");
            });
            const replace = readHistoryPresets(this.settings.snapshot().historyFilterPresets).some(item => item.name === name);
            if (forget || replace) this.confirmHistory(`${forget ? "删除" : "覆盖"}方案「${escapeHtml(name)}」？`, commit, { confirmText: forget ? "删除" : "覆盖" });
            else void commit();
        });
    }
    /** @param {string | {query:string}} [request] */
    openHistory(request = "all") {
        if (this.disposed) return undefined;
        const query = typeof request === "object" ? String(request?.query || "").trim() : "";
        const filter = typeof request === "string" ? request : "all";
        if (this.dialogId != null) {
            if (this.historyRoot && (filter !== "all" || query)) {
                this.exactHistoryCode = normalizeCarNum(query) || "";
                this.submittedSearch = query;
                const stateTab = this.historyRoot.find('[data-history-view="state"]');
                this.setHistoryConditions(this.historyRoot, {}, "");
                this.historyRoot.find("#searchCarNum").val(query);
                this.domUi.setSelectValue(this.historyRoot.find("#dataType"), filter, false);
                stateTab.trigger("click");
            }
            return this.dialogId;
        }
        const generation = ++this.historyDialogGeneration;
        this.attentionOnly = false;
        this.exactHistoryCode = normalizeCarNum(query) || "";
        this.submittedSearch = query;
        const finish = () => {
            if (generation !== this.historyDialogGeneration) return;
            this.historyDialogGeneration++;
            this.historyViewGeneration++;
            this.dialogId = null;
            this.cancelOfflineCheck();
            this.cancelOfflineVerifySubscription();
            this.closeHistoryConfirmations();
            this.dialogScope?.dispose();
            this.dialogScope = null;
            this.historyScrollRestore = null;
            this.resetHistorySelection();
            this.historyRoot?.off(".jhsHistory");
            this.historyRoot = null;
            this.tableObj?.destroy();
            this.tableObj = null;
        };
        this.historySorters = [{ field: "updateDate", dir: "desc" }];
        const extraActions = [["unfavorite", "取消收藏"], ["unblock", "取消屏蔽"], ["unwatch", "取消已观看"], ["undownload", "取消已下载"], ["copy", "复制选中番号"], ["clear", "取消选择"]];
        const batchActions = [
            ["delete", "danger-soft", "移除"], ["hasWatch", "secondary", "标记观看"],
            ["hasDown", "secondary", "标记下载"], ["favorite", "secondary", "标记收藏"], ["filter", "danger-soft", "标记屏蔽"]
        ].map(([action, tone, label]) => `<button type="button" class="jhs-btn jhs-btn--${tone} multiple-history-${action}Btn">${label}</button>`).join("");
        let e = `\n            <div class="jhs-history-layout jhs-history-dialog"> \n                 <div id="filterBox">\n                    <select id="dataType" class="jhs-select-source" aria-label="按影片状态筛选记录">\n                        <option value="all" selected>所有</option>\n                        <option value="waitCheck">待鉴定</option><option value="remark">有备注</option>\n                        <option value="filter">${u}</option>\n                        <option value="favorite">${b}</option>\n                        <option value="hasDown">${y}</option>\n                        <option value="hasWatch">${k}</option>\n                    </select>\n                    <input id="searchCarNum" type="text" placeholder="搜索番号、演员或备注" class="jhs-field">\n                    <button type="button" id="clearSearchbtn" class="jhs-btn jhs-btn--secondary">重置</button>\n                </div>\n                <div id="allSelectBox">\n                    ${batchActions}${extraActions.map(([action, label]) => `<button type="button" class="jhs-btn jhs-btn--${action === "clear" ? "ghost" : "secondary"}" data-history-batch="${action}">${label}</button>`).join("")}\n                </div>\n                <div id="table-container"></div>\n            </div>\n        `;
        e = e.replace('<div id="filterBox"', '<div id="historyViewTabs" class="jhs-segmented" role="tablist" aria-label="记录视图"><button type="button" class="jhs-btn jhs-segmented__item active" role="tab" aria-selected="true" tabindex="0" data-history-view="state">影片状态</button><button type="button" class="jhs-btn jhs-segmented__item" role="tab" aria-selected="false" tabindex="-1" data-history-view="activity">操作记录</button><button type="button" class="jhs-btn jhs-segmented__item" role="tab" aria-selected="false" tabindex="-1" data-history-view="offline">离线任务</button></div><div id="filterBox"');
        this.dialogId = this.dialog.open({
            type: 1,
            title: "鉴定记录",
            ui: { size: "xl", body: "table", onDetach: finish },
            content: e,
            scrollbar: !1,
            shadeClose: !0,
            anim: -1,
            success: async (/** @type {any} */ e) => {
                if (this.disposed || generation !== this.historyDialogGeneration) return;
                const root = this.jquery(e);
                this.historyViewGeneration++;
                root.find("#dataType").append('<option value="rated">已评分</option><option value="unrated">未评分</option>');
                this.historyRoot = root, root.find("#allSelectBox").prepend('<span id="historySelectionSummary" class="jhs-history-selection-summary" role="status" aria-live="polite"></span>'),
                root.find("#filterBox").append('<select id="historySort" class="jhs-select-source" aria-label="记录排序"><option value="">按表头排序</option><option value="updateDate:desc">更新时间 新→旧</option><option value="updateDate:asc">更新时间 旧→新</option><option value="createDate:desc">创建时间 新→旧</option><option value="createDate:asc">创建时间 旧→新</option><option value="publishTime:desc">发行时间 新→旧</option><option value="publishTime:asc">发行时间 旧→新</option><option value="carNum:asc">番号 A→Z</option><option value="carNum:desc">番号 Z→A</option><option value="names:asc">演员 A→Z</option><option value="names:desc">演员 Z→A</option><option value="url:asc">来源 A→Z</option><option value="url:desc">来源 Z→A</option><option value="remark:asc">备注 A→Z</option><option value="remark:desc">备注 Z→A</option></select>');
                root.on("change.jhsHistory", "#historySort", (/** @type {any} */ event) => {
                    const [field, dir] = String(this.jquery(event.currentTarget).val()).split(":");
                    if (field) { this.historySorters = [{ field, dir }]; this.tableObj?.setSort(field, dir); }
                    else { this.historySorters = []; this.tableObj?.clearSort(); }
                });
                root.find("#historySort").append('<option value="personalRating:desc">评分 高→低</option><option value="personalRating:asc">评分 低→高</option>');
                root.find("#filterBox").append(HISTORY_CONDITIONS);
                root.find("#searchCarNum").val(query);
                this.renderHistoryPresets(root);
                for (const [label, callback] of /** @type {Array<[string, ((movies: any[]) => any) | undefined]>} */ ([["批量评分", this.onRate], ["管理清单", this.onLists]])) {
                    if (!callback) continue;
                    const button = this.document.createElement("button");
                    button.type = "button";
                    button.className = "jhs-btn jhs-btn--secondary";
                    button.textContent = label;
                    button.dataset.enhancementCommand = label === "批量评分" ? "library.rating.open" : "library.lists.open";
                    button.addEventListener("click", () => this.runButtonAction(button, `${label}操作失败，请重试`, async () => {
                        const viewGeneration = this.historyViewGeneration;
                        const movies = await this.getHistoryBatchSelection();
                        if (this.isCurrentHistoryView(root, viewGeneration)) await callback(movies);
                    }));
                    root.find("#allSelectBox").append(button);
                }
                this.syncEnhancementAvailability();
                this.resetHistorySelection(!1), this.domUi.enhanceSelect(root);
                this.domUi.setSelectValue?.(root.find("#dataType"), filter, false);
                await this.loadTableData();
                if (this.disposed || root !== this.historyRoot || generation !== this.historyDialogGeneration) return;
                this.bindHistoryRefresh(root, generation);
                const search = root.find("#searchCarNum");
                const readSearch = () => String(search.val() ?? "").trim();
                const applySearch = () => {
                    this.submittedSearch = readSearch();
                    if (normalizeCarNum(this.submittedSearch) !== this.exactHistoryCode) this.exactHistoryCode = "";
                    return this.refreshHistorySearch();
                };
                this.bindHistoryConditions(root, applySearch);
                root.on("click.jhsHistory", "#clearSearchbtn", ((/** @type {any} */ e) => this.runButtonAction(e.currentTarget, "刷新鉴定记录失败，请重试", async () => {
                    search.val("");
                    this.setHistoryConditions(root, {}, "");
                    this.attentionOnly = false;
                    this.domUi.setSelectValue(root.find("#dataType"), "all", false);
                    this.domUi.setSelectValue(root.find("#historySort"), "", false);
                    this.historySorters = [];
                    this.tableObj?.clearSort();
                    await applySearch();
                }))).on("focusout.jhsHistory keydown.jhsHistory", "#searchCarNum", (async (/** @type {any} */ e) => {
                    if (e.key === "Enter") e.preventDefault();
                    else if (e.type !== "focusout" || readSearch() === this.submittedSearch) return;
                    await applySearch();
                })).on("click.jhsHistory", ".table-link-param", (async (/** @type {any} */ e) => {
                    search.val(this.jquery(e.currentTarget).text());
                    await applySearch();
                })).on("change.jhsHistory", "#dataType", (async () => {
                    await applySearch();
                })).on("click.jhsHistory", "[data-history-view]", (async (/** @type {any} */ event) => {
                    const tab = this.jquery(event.currentTarget), view = tab.data("history-view");
                    root.find("[data-history-view]").removeClass("active").attr({ "aria-selected": "false", tabindex: "-1" });
                    tab.addClass("active").attr({ "aria-selected": "true", tabindex: "0" });
                    await this.showHistoryView(view);
                })).on("keydown.jhsHistory", "#historyViewTabs [role='tab']", (/** @type {any} */ event) => {
                    const tabs = root.find("#historyViewTabs [role='tab']"), index = tabs.index(event.currentTarget);
                    if (index < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (index + 1) % tabs.length : (index - 1 + tabs.length) % tabs.length;
                    tabs.eq(next).trigger("focus").trigger("click");
                }).on("click.jhsHistory", ".jhs-linked-history-code", (/** @type {any} */ event) => {
                    const button = event.currentTarget;
                    void this.runButtonAction(button, "打开历史详情失败，请重试", () => this.handleClickDetail(event, { carNum: button.dataset.carNum }));
                }).on("click.jhsHistory", ".jhs-clear-finished-offline", (/** @type {any} */ event) => {
                    const generation = this.historyViewGeneration, button = event.currentTarget;
                    this.confirmHistory("清除全部成功且无异常的离线记录？失败、待核验和需处理记录会保留。", () => this.runButtonAction(button, "清除离线记录失败，请重试", async () => {
                        if (!this.isCurrentHistoryView(root, generation)) return;
                        await this.state.clearFinishedOfflineHistory((/** @type {string} */ id) => this.offlineService?.getVerificationStatus?.(id));
                        if (this.isCurrentHistoryView(root, generation)) await this.renderOfflineHistory();
                    }), { confirmText: "清除", tone: "danger" });
                }).on("click.jhsHistory", ".jhs-verify-offline", (/** @type {any} */ event) => {
                    void this.verifyPendingOffline(event.currentTarget);
                }).on("click.jhsHistory", ".jhs-undo-activity", ((/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "撤销失败，请稍后重试", async () => {
                    const viewGeneration = this.historyViewGeneration;
                    const button = this.jquery(event.currentTarget);
                    const id = button.attr("data-transaction"), members = button.data("batchMembers");
                    let result;
                    try { result = await (members ? this.historyRepository.undo(id, members) : this.historyRepository.undo(id)); }
                    catch (error) {
                        if (/** @type {any} */ (error)?.code !== "ACTIVITY_BATCH_CHANGED") throw error;
                        if (this.isCurrentHistoryView(root, viewGeneration)) {
                            this.notifications.info("导入批次已变化，已刷新操作记录，请重新确认");
                            await this.renderActivityHistory();
                        }
                        return;
                    }
                    if (this.isCurrentHistoryView(root, viewGeneration)) {
                        this.notifications.info(`撤销完成：${result.reverted.length} 项成功，${result.conflicts.length} 项冲突`);
                        await this.renderActivityHistory();
                    }
                }))).on("click.jhsHistory", ".jhs-copy-offline", ((/** @type {any} */ event) =>
                    this.runButtonAction(event.currentTarget, "复制资源失败，请重试", () => this.clipboard.copyText("离线资源", this.jquery(event.currentTarget).data("resource")))))
                .on("click.jhsHistory", ".jhs-retry-offline", ((/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "重试离线提交失败", async () => {
                    const viewGeneration = this.historyViewGeneration;
                    const id = this.jquery(event.currentTarget).attr("data-id"), item = (await this.historyRepository.offline()).find((/** @type {HistoryRecord} */ entry) => entry.id === id), offline = this.getOfflineController?.();
                    if (!this.isCurrentHistoryView(root, viewGeneration)) return;
                    if (!item || !offline) return;
                    if (isOfflineSubmissionPending(item)) {
                        if (this.offlineCheck) return;
                        const scope = this.beginOfflineCheck();
                        try {
                            const check = await offline.checkPendingSubmission(item.resource, scope, item.id, { providerId: item.providerId, resolutionId: item.resourceId });
                            if (!scope.disposed && root[0]?.isConnected) this.notifications.info(check?.found ? "已核实云端任务" : "暂未确认，请打开云盘核对。未重新提交。");
                        } catch (error) {
                            if (!scope.disposed) throw error;
                        } finally {
                            if (this.offlineCheck === scope) this.cancelOfflineCheck();
                        }
                    } else if (item.status === "failed") await offline.retryOfflineRecord(item, event, this.jquery(event.currentTarget));
                    if (this.isCurrentHistoryView(root, viewGeneration)) await this.renderOfflineHistory();
                }))).on("click.jhsHistory", ".jhs-reverify-offline", ((/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "重新核验失败，请稍后重试", async () => {
                    const viewGeneration = this.historyViewGeneration;
                    const id = this.jquery(event.currentTarget).attr("data-id");
                    const release = this.offlineService?.reserveVerification?.(id);
                    try {
                        const item = (await this.historyRepository.offline()).find((/** @type {HistoryRecord} */ entry) => entry.id === id);
                        const offline = this.getOfflineController?.();
                        if (!this.isCurrentHistoryView(root, viewGeneration) || !item || typeof offline?.reverifyOfflineRecord !== "function") return;
                        await offline.reverifyOfflineRecord(item);
                    } finally {
                        release?.();
                        // A refresh during account lookup may have rendered the temporary reservation.
                        if (root === this.historyRoot && root[0]?.isConnected && this.offlineVerifyScope) await this.renderOfflineHistory();
                    }
                }))).on("click.jhsHistory", ".jhs-open-offline", ((/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "打开离线服务失败", async () => {
                    const viewGeneration = this.historyViewGeneration;
                    const id = this.jquery(event.currentTarget).attr("data-id"), item = (await this.historyRepository.offline()).find((/** @type {HistoryRecord} */ entry) => entry.id === id);
                    if (!item || !this.isCurrentHistoryView(root, viewGeneration)) return;
                    const offline = this.getOfflineController?.();
                    const url = await this._openOfflineProvider(offline, item.providerId);
                    if (typeof url === "string" && url && this.isCurrentHistoryView(root, viewGeneration)) this.window.open(url, "_blank", "noopener,noreferrer");
                }))).on("click.jhsHistory", ".jhs-delete-offline", ((/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "移除离线记录失败，请重试", async () => {
                    const viewGeneration = this.historyViewGeneration;
                    const button = this.jquery(event.currentTarget);
                    const id = button.attr("data-id");
                    const remove = async () => {
                        if (!this.isCurrentHistoryView(root, viewGeneration)) return;
                        await this.historyRepository.removeOffline(id);
                        if (this.isCurrentHistoryView(root, viewGeneration)) await this.renderOfflineHistory();
                    };
                    if (button.attr("data-pending") === "1") {
                        this.confirmHistory("该离线记录提交结果待确认，移除后可能无法追踪任务状态，确定移除？", () => {
                            void remove().catch(error => {
                                this.logger.error("移除离线记录失败，请重试", error);
                                if (this.isCurrentHistoryView(root, viewGeneration)) this.notifications.error("移除离线记录失败，请重试");
                            });
                        }, { confirmText: "移除", tone: "danger" });
                        return;
                    }
                    await remove();
                }))), this.bindHistoryActions(root);
            },
            end: finish
        });
        return this.dialogId;
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.historyDialogGeneration++, this.historyViewGeneration++;
        this.cancelOfflineCheck();
        this.cancelOfflineVerifySubscription();
        this.closeHistoryConfirmations();
        this.dialogScope?.dispose();
        this.dialogScope = null;
        if (this.dialogId != null) this.dialog.close(this.dialogId);
        this.dialogId = null;
        this.historyRoot?.off(".jhsHistory");
        this.historyRoot = null;
        this.tableObj?.destroy();
        this.tableObj = null;
        this.historySelectionModel.clear();
        this.historyScrollRestore = null;
    }
    /** @param {string} view */
    async showHistoryView(view) {
        if (this.disposed || !this.historyRoot) return;
        this.cancelOfflineCheck();
        this.cancelOfflineVerifySubscription();
        this.closeHistoryConfirmations();
        this.historyViewGeneration++;
        const stateView = "state" === view;
        this.historyRoot?.find("#table-container").toggleClass("jhs-record-list jhs-scrollbar", !stateView);
        this.resetHistorySelection();
        this.historyRoot.find("#allSelectBox").hide();
        this.historyRoot.find("#filterBox").show().toggleClass("jhs-history-record-search", !stateView);
        this.historyRoot.find("#searchCarNum").attr("placeholder", stateView ? "搜索番号、演员或备注" : "按番号筛选");
        this.tableObj?.destroy();
        this.tableObj = null;
        return stateView ? this.loadTableData() : "activity" === view ? this.renderActivityHistory() : this.renderOfflineHistory();
    }
    /** @param {JQueryHandle | null} root @param {number} generation */
    isCurrentHistoryView(root, generation) {
        return !this.disposed && root != null && root === this.historyRoot && root[0]?.isConnected && generation === this.historyViewGeneration;
    }
    refreshHistorySearch() {
        const view = this.historyRoot?.find('[data-history-view][aria-selected="true"]').data("history-view");
        return view === "activity" ? this.renderActivityHistory() : view === "offline" ? this.renderOfflineHistory() : this.reloadTable();
    }
    /** @param {string} code */
    linkHistoryCode(code) {
        const carNum = normalizeCarNum(code);
        return carNum ? this.jquery('<button type="button" class="jhs-btn jhs-btn--ghost jhs-btn--sm jhs-linked-history-code" data-jhs-privacy-kind="code"></button>').text(carNum).attr("data-car-num", carNum)
            : this.document.createTextNode("未关联番号");
    }
    async renderActivityHistory() {
        const root = this.historyRoot, generation = ++this.historyViewGeneration;
        if (!root || this.disposed) return;
        const log = await this.historyRepository.activity();
        if (!this.isCurrentHistoryView(root, generation)) return;
        const host = root.find("#table-container").empty().addClass("jhs-record-list jhs-scrollbar");
        const keyword = String(root.find("#searchCarNum").val() || "").trim().toUpperCase();
        const entries = log.entries.filter((/** @type {HistoryRecord} */ entry) => !keyword || entry.changes.some((/** @type {HistoryRecord} */ change) => change.carNum.includes(keyword)));
        if (!entries.length) return void host.html('<div class="jhs-state jhs-state--empty">暂无匹配操作记录</div>');
        entries.slice().reverse().forEach((/** @type {HistoryRecord} */ entry) => {
            const reverted = entry.changes.filter((/** @type {HistoryRecord} */ change) => "reverted" === change.undoState).length, conflicts = entry.changes.filter((/** @type {HistoryRecord} */ change) => "conflict" === change.undoState).length;
            const label = ACTIVITY_LABELS[/** @type {keyof typeof ACTIVITY_LABELS} */ (entry.type)] || "更新影片状态";
            const undo = this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-undo-activity">撤销可恢复项</button>')
                .attr("data-transaction", entry.id)
                .prop("disabled", entry.undoAvailable === false || entry.commitState !== "committed" || reverted === entry.changes.length);
            if (entry.batchMembers) undo.data("batchMembers", entry.batchMembers);
            host.append(this.jquery('<article class="jhs-card jhs-record-card"></article>').append(
                this.jquery("<strong></strong>").text(`${label} · ${entry.changes.length} 项`),
                this.jquery("<p></p>").text(`${formatUiDateTime(entry.createdAt)} · 已撤销 ${reverted} · 冲突 ${conflicts}${entry.undoAvailable === false ? " · 其他设备的操作仅供查看" : ""}`),
                this.jquery("<p></p>").append(entry.changes.map((/** @type {HistoryRecord} */ change) => this.linkHistoryCode(change.carNum))),
                undo));
        });
    }
    async renderOfflineHistory() {
        const root = this.historyRoot, generation = ++this.historyViewGeneration;
        if (!root || this.disposed) return;
        this.cancelOfflineVerifySubscription();
        const history = await this.historyRepository.offline();
        if (!this.isCurrentHistoryView(root, generation)) return;
        const verifyScope = this.offlineVerifyScope = new LifecycleScope("history-offline-verify");
        const releaseVerifyScope = this.dialogScope?.addCleanup(() => {
            if (this.offlineVerifyScope === verifyScope) this.cancelOfflineVerifySubscription();
        });
        verifyScope.addCleanup(() => releaseVerifyScope?.());
        const host = root.find("#table-container").empty().addClass("jhs-record-list jhs-scrollbar");
        if (!history.length) return void host.html('<div class="jhs-state jhs-state--empty">暂无离线任务</div>');
        const toolbar = this.jquery('<div class="jhs-toolbar"></div>').append('<button type="button" class="jhs-btn jhs-btn--ghost jhs-clear-finished-offline">清除成功记录</button>');
        if (this.offlineTasks) {
            const verify = this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-verify-offline">核验并刷新状态</button>');
            if (this.offlineCheck) verify.prop("disabled", true).attr("aria-busy", "true");
            toolbar.prepend(verify);
        }
        const attention = this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-offline-attention"></button>');
        toolbar.prepend(attention);
        host.append(toolbar);
        const keyword = String(root.find("#searchCarNum").val() || "").trim().toUpperCase();
        const records = history.filter((/** @type {HistoryRecord} */ item) => !keyword || item.carNum?.includes(keyword));
        const empty = this.jquery('<div class="jhs-state jhs-state--empty">暂无匹配离线任务</div>');
        /** @type {Map<any, (verification:any)=>void>} */ const refreshRows = new Map();
        const syncAttention = () => {
            const rows = host.children(".jhs-record-card"), count = rows.filter(".is-attention").length;
            attention.text(`需处理 ${count}`).attr("aria-pressed", String(this.attentionOnly)).toggleClass("jhs-btn--primary", this.attentionOnly).toggleClass("jhs-btn--secondary", !this.attentionOnly);
            rows.not(".is-attention").toggle(!this.attentionOnly);
            rows.filter(".is-attention").show();
            empty.toggle(!(this.attentionOnly ? count : rows.length));
        };
        verifyScope.listen(attention[0], "click", () => { this.attentionOnly = !this.attentionOnly; syncAttention(); });
        /** @type {Map<string, Set<any>>} */
        const slotsByKey = new Map();
        const renderVerifySlot = (/** @type {any} */ slot, /** @type {any} */ status) => {
            slot.empty();
            if (!status) return;
            const summary = String(status.summary || status.renameSummary || (status.renameCode === "COLLISION" ? "存在同名文件，未改名" : status.code) || "").trim();
            if (!summary) return;
            const tone = status.status === "failed" || status.status === "undersized" ? "jhs-pill--danger"
                : needsOfflineAttention({}, status) ? "jhs-pill--warn"
                : status.status === "verified" ? "jhs-pill--success"
                : status.status === "pending" ? "jhs-pill--info"
                : status.status === "disabled" || status.status === "cancelled" ? ""
                : "jhs-pill--warn";
            slot.append(this.jquery(`<span class="jhs-pill ${tone} jhs-pill--wrap jhs-offline-verify-pill"></span>`).text(summary));
        };
        const keysForItem = (/** @type {HistoryRecord} */ item) => {
            const hash = item.resource ? parseEd2kFile(item.resource)?.hash ?? extractInfoHash(item.resource) : null;
            return [...new Set([item.id, item.infoHash, hash, item.taskId, item.resourceId]
                .map(value => String(value || "").trim().toUpperCase())
                .filter(Boolean))];
        };
        records.slice().reverse().forEach((/** @type {HistoryRecord} */ item) => {
            const offline = this.getOfflineController?.();
            const hasProvider = this._hasOfflineProvider(offline, item.providerId);
            const canOpen = this._canOpenOfflineProvider(offline, item.providerId);
            const unknown = isOfflineSubmissionPending(item);
            const canReverify = item.providerId === "115"
                && !unknown
                && (item.status === "submitted" || item.status === "success" || item.submissionOutcome === "exists" || item.submissionOutcome === "submitted" || item.verification?.code === "TASK_FAILED")
                && offline
                && typeof offline.reverifyOfflineRecord === "function";
            const actions = this.jquery("<div class=\"jhs-toolbar\"></div>").append(this.jquery("<button type=\"button\" class=\"jhs-btn jhs-btn--secondary jhs-copy-offline\">复制资源</button>").attr("data-resource", item.resource));
            if (canReverify) actions.append(this.jquery("<button type=\"button\" class=\"jhs-btn jhs-btn--secondary jhs-reverify-offline\">重新核验</button>").attr("data-id", item.id));
            if (offline && hasProvider && (unknown || item.status === "failed")) actions.prepend(this.jquery("<button type=\"button\" class=\"jhs-btn jhs-btn--secondary jhs-retry-offline\"></button>").text(unknown ? "核验提交结果" : "重试").attr("data-id", item.id));
            if (unknown) actions.find(".jhs-retry-offline").attr("data-check", "").prop("disabled", !!this.offlineCheck);
            if (canOpen) actions.append(this.jquery("<button type=\"button\" class=\"jhs-btn jhs-btn--secondary jhs-open-offline\">打开服务</button>").attr("data-id", item.id));
            actions.append(this.jquery("<button type=\"button\" class=\"jhs-btn jhs-btn--danger-soft jhs-delete-offline\">移除记录</button>").attr("data-id", item.id).attr("data-pending", unknown ? "1" : "0"));
            const providerName = item.providerId === "115" ? PRODUCT_NAMES.one115 : item.providerId === "123" ? PRODUCT_NAMES.pan123 : item.providerName || "离线服务";
            const verifySlot = this.jquery('<span class="jhs-offline-verify-slot"></span>');
            let verification = null;
            if (item.providerId === "115") {
                const keys = keysForItem(item);
                const live = keys.map(key => this.offlineService?.getVerificationStatus?.(key))
                    .find(entry => entry && (!entry.attemptId || entry.attemptId === item.id)) ?? null;
                verification = live ?? item.verification;
                renderVerifySlot(verifySlot, verification);
                for (const key of keys) {
                    let bucket = slotsByKey.get(key);
                    if (!bucket) {
                        bucket = new Set();
                        slotsByKey.set(key, bucket);
                    }
                    bucket.add(verifySlot);
                }
            } else if (item.verification) {
                verification = item.verification;
                renderVerifySlot(verifySlot, verification);
            }
            const statuses = { submitted: "已提交", success: "已完成", failed: "提交失败", pending: "待提交" };
            const cloudDownloadFailed = item.status === "failed" && item.verification?.code === "TASK_FAILED";
            const status = unknown ? "提交结果待确认"
                : item.status === "success" || verification?.status === "verified" ? "已完成"
                : cloudDownloadFailed ? "云端下载失败"
                : item.submissionOutcome === "exists" ? "云端任务已存在"
                : statuses[/** @type {keyof typeof statuses} */ (item.status)] || "状态待确认";
            const headerRow = this.jquery('<div class="jhs-toolbar jhs-toolbar--between"></div>').append(this.jquery("<strong></strong>").text(`${providerName} · ${status}`), verifySlot);
            host.append(this.jquery("<article class=\"jhs-card jhs-record-card\"></article>").append(headerRow, this.jquery("<p></p>").append(this.linkHistoryCode(item.carNum), this.document.createTextNode(` · ${formatUiDateTime(item.createdAt)}${item.retryOf ? " · 重试任务" : ""}`)), this.jquery("<p></p>").text(unknown ? "请先核验提交结果，或打开云盘核对" : (item.errorMessage && !/https?:\/\//i.test(item.errorMessage) ? item.errorMessage : "") || (cloudDownloadFailed ? (item.verification?.summary || "云端离线下载失败") : item.status === "failed" ? offlineErrorLabel(item.errorCode) : item.resource)), actions));
            const article = headerRow.parent();
            const renderStatus = (/** @type {any} */ current) => {
                article.toggleClass("is-attention", needsOfflineAttention(item, current));
                headerRow.find("strong").text(`${providerName} · ${current?.status === "verified" && !unknown ? "已完成" : status}`);
                actions.find(".jhs-reverify-offline").prop("disabled", current?.status === "pending");
            };
            refreshRows.set(verifySlot, renderStatus);
            renderStatus(verification);
        });
        host.append(empty);
        syncAttention();
        const unsubscribe = this.offlineService?.onVerificationUpdate?.((/** @type {any} */ update) => {
            if (verifyScope.disposed || this.disposed || !this.isCurrentHistoryView(root, generation)) return;
            const updateKeys = (update?.attemptId ? [update.attemptId] : [update?.infoHash, update?.taskId])
                .map(value => String(value || "").trim().toUpperCase())
                .filter(Boolean);
            if (!updateKeys.length) return;
            const matched = new Set();
            for (const key of updateKeys) {
                for (const slot of slotsByKey.get(key) ?? []) matched.add(slot);
            }
            for (const slot of matched) {
                renderVerifySlot(slot, update);
                refreshRows.get(slot)?.(update);
            }
            if (matched.size) syncAttention();
        });
        if (typeof unsubscribe === "function") verifyScope.addCleanup(unsubscribe);
    }
    /** @param {HTMLButtonElement} button */
    async verifyPendingOffline(button) {
        if (this.offlineCheck) return;
        const release = acquireButtonBusy(button);
        if (!release) return;
        const scope = this.beginOfflineCheck();
        const root = this.historyRoot;
        try {
            const [cloud, history] = /** @type {[Record<string, any>, HistoryRecord[]]} */ (await Promise.all([this.offlineTasks.refresh(true, scope.signal), this.historyRepository.offline()]));
            scope.assertActive();
            const controller = this.getOfflineController?.();
            const pendingItems = history.filter((/** @type {HistoryRecord} */ item) => isOfflineSubmissionPending(item));
            const submitted123 = history.filter((/** @type {HistoryRecord} */ item) => item.providerId === "123" && item.status === "submitted");
            let confirmed = 0, failures = 0, refreshed123 = 0, running123 = 0, refresh123Failures = 0;
            if (controller && typeof controller.checkPendingSubmissionsBatch === "function") {
                const batchResult = await controller.checkPendingSubmissionsBatch(pendingItems, scope, { cloudState: cloud });
                scope.assertActive();
                confirmed = Number(batchResult?.confirmed) || 0;
                failures = Number(batchResult?.failures) || 0;
            } else {
                for (const item of pendingItems) {
                    scope.assertActive();
                    const provider = OFFLINE_PROVIDER_INTEGRATIONS.get(item.providerId);
                    if (!controller || !provider || cloud[provider]?.enabled !== true || cloud[provider]?.needsLogin) { failures++; continue; }
                    try {
                        const result = await controller.checkPendingSubmission(item.resource, scope, item.id, { providerId: item.providerId, resolutionId: item.resourceId });
                        if (result?.found) confirmed++;
                        else if (!result) failures++;
                    } catch (error) {
                        scope.assertActive();
                        failures++;
                        this.logger.warn("离线任务核验失败", error);
                    }
                }
            }
            if (submitted123.length && typeof controller?.refreshSubmitted123Statuses === "function") {
                try {
                    const statusResult = await controller.refreshSubmitted123Statuses(submitted123, scope, { cloudState: cloud });
                    scope.assertActive();
                    refreshed123 = Number(statusResult?.updated ?? statusResult?.confirmed ?? statusResult?.changed?.length) || 0;
                    running123 = Number(statusResult?.running) || 0;
                    refresh123Failures = Number(statusResult?.unresolved ?? statusResult?.failures) || 0;
                } catch (error) {
                    scope.assertActive();
                    refresh123Failures = submitted123.length;
                    this.logger.warn("123 离线任务状态刷新失败", error);
                }
            }
            if (!scope.disposed && this.historyRoot === root) {
                const parts = [`已核验确认 ${confirmed} 项`];
                if (failures) parts.push(`${failures} 项暂时无法核验`);
                if (refreshed123) parts.push(`更新 123 状态 ${refreshed123} 项`);
                if (running123) parts.push(`123 排队或下载中 ${running123} 项`);
                if (refresh123Failures) parts.push(`${refresh123Failures} 项 123 任务未能确认，请核对原账号和任务（最多查 10 页）`);
                this.notifications.info(parts.join("，"));
                await this.renderOfflineHistory();
            }
        } catch (error) {
            if (!scope.disposed) { this.logger.warn("读取离线任务失败", error); this.notifications.error("离线任务核验失败，请重试"); }
        } finally {
            if (this.offlineCheck === scope) this.cancelOfflineCheck();
            release();
        }
    }
    async reloadTable(resetSelection = !0, { preservePage = !1 } = {}) {
        const table = this.tableObj, holder = preservePage && this.historyRoot?.find(".tabulator-tableholder")[0];
        const position = this.historyScrollRestore = holder ? { table, holder, top: holder.scrollTop, left: holder.scrollLeft } : null;
        const preserved = !resetSelection && !this.isHistoryAllFiltered() && this.historySelectionModel.selected.size > 0
            ? { table, selected: new Set(this.historySelectionModel.selected), requests: 0, lastPage: null, ready: !1 }
            : null;
        resetSelection ? this.resetHistorySelection() : (this.historyPendingSelection = preserved);
        try {
            await table?.setPage(preservePage ? table.getPage?.() || 1 : 1);
            if (preserved && this.historyPendingSelection === preserved && this.tableObj === table) {
                this.syncHistoryPageSelection({ consumePending: !0 });
            }
        }
        catch (error) {
            if (this.historyScrollRestore === position) this.historyScrollRestore = null;
            if (this.historyPendingSelection === preserved) this.historyPendingSelection = null;
            throw error;
        }
    }
    /** @param {unknown} carNum */
    normalizeHistoryCarNum(carNum) {
        return normalizeCarNum(carNum) || String(carNum || "").trim().toUpperCase();
    }
    isHistoryAllFiltered() {
        return "all-filtered" === this.historySelectionModel.mode;
    }
    /** 清空 History 的全选、排除项和当前页选择。 */
    resetHistorySelection(deselectRows = !0) {
        this.historyPendingSelection = null;
        this.historySelectionModel.clear();
        if (deselectRows && this.tableObj) {
            this.historySelectionSyncing = !0;
            try {
                this.tableObj.deselectRow();
            } finally {
                this.historySelectionSyncing = !1;
            }
        }
        this.updateHistorySelectionUi();
    }
    createHistorySelectAllCheckbox() {
        const checkbox = this.document.createElement("input");
        return checkbox.type = "checkbox", checkbox.className = "jhs-checkbox jhs-history-select-all", checkbox.setAttribute("aria-label", "选择当前筛选条件下的全部记录"),
        checkbox.addEventListener("change", () => {
            if (this.getHistorySelectionSummary().count) this.resetHistorySelection();
            else if (checkbox.checked && this.historyFilteredCount > 0) { this.historySelectionModel.selectAllFiltered(); this.syncHistoryPageSelection(); }
            else this.resetHistorySelection();
        }), checkbox;
    }
    /** @param {{ consumePending?: boolean }} [options] */
    syncHistoryPageSelection({ consumePending = !1 } = {}) {
        if (!this.tableObj) return void this.updateHistorySelectionUi();
        if (!this.isHistoryAllFiltered()) {
            const pending = this.historyPendingSelection;
            if (!pending || pending.table !== this.tableObj) return void this.updateHistorySelectionUi();
            if (!consumePending && !pending.ready && pending.lastPage !== null) return void this.updateHistorySelectionUi();
            const currentRows = /** @type {HistoryRecord[]} */ (this.tableObj.getData?.() || []);
            const selectedRows = currentRows.filter((item) => pending.selected.has(this.normalizeHistoryCarNum(item.carNum)));
            const selectedIds = selectedRows.map((item) => item.carNum);
            this.historyPendingSelection = null;
            this.historySelectionModel.selected.clear();
            for (const item of selectedRows) {
                const key = this.normalizeHistoryCarNum(item.carNum);
                if (key) this.historySelectionModel.selected.add(key);
            }
            this.historySelectionSyncing = !0;
            try {
                this.tableObj.deselectRow();
                if (selectedIds.length) this.tableObj.selectRow(selectedIds);
            } finally {
                this.historySelectionSyncing = !1;
            }
            return void this.updateHistorySelectionUi();
        }
        if (!this.getHistorySelectionSummary().count) return this.resetHistorySelection();
        const currentRows = /** @type {HistoryRecord[]} */ (this.tableObj.getData?.() || []), selectedIds = currentRows.filter((item => this.historySelectionModel.has(item))).map((item => item.carNum));
        this.historySelectionSyncing = !0;
        try {
            this.tableObj.deselectRow(), selectedIds.length && this.tableObj.selectRow(selectedIds);
        } finally {
            this.historySelectionSyncing = !1;
        }
        this.updateHistorySelectionUi();
    }
    /** @param {TableHandle} row @param {boolean} selected */
    updateHistoryRowSelection(row, selected) {
        if (this.historySelectionSyncing) return void this.updateHistorySelectionUi();
        const item = row?.getData?.();
        item && this.historySelectionModel.set(item, selected), this.updateHistorySelectionUi();
    }
    getHistorySelectionSummary() {
        if (this.isHistoryAllFiltered()) {
            const excluded = this.historySelectionModel.excluded.size, selected = Math.max(0, this.historyFilteredCount - excluded);
            return {
                count: selected,
                text: excluded ? `已选择当前筛选结果 ${selected} 条，已排除 ${excluded} 条` : `已选择当前筛选结果 ${selected} 条`
            };
        }
        const count = this.historySelectionModel.selected.size;
        return {
            count,
            text: `已选择当前页 ${count} 条`
        };
    }
    updateHistorySelectionUi() {
        if (!this.historyRoot) return;
        if (this.isHistoryAllFiltered() && !this.getHistorySelectionSummary().count) this.historySelectionModel.clear();
        const summary = this.getHistorySelectionSummary(), batchBox = this.historyRoot.find("#allSelectBox"), filterBox = this.historyRoot.find("#filterBox");
        this.historyRoot.find("#historySelectionSummary").text(summary.text), summary.count > 0 ? (filterBox.hide(), batchBox.show()) : (filterBox.show(), batchBox.hide());
        this.historyRoot.find(".jhs-history-select-all").each(((/** @type {number} */ index, /** @type {HTMLInputElement} */ element) => {
            element.checked = this.isHistoryAllFiltered(), element.indeterminate = this.isHistoryAllFiltered() ? this.historySelectionModel.excluded.size > 0 : summary.count > 0;
        }));
    }
    /** 解析批量操作实际要处理的当前页或完整筛选结果。 */
    async getHistoryBatchSelection() {
        if (!this.isHistoryAllFiltered()) return this.tableObj?.getSelectedData?.() || [];
        const root = this.historyRoot, generation = this.historyViewGeneration, query = this.historyQueryGeneration;
        const rows = await this.getFilteredHistoryData(this.historySorters), available = new Set(rows.map((/** @type {HistoryRecord} */ item) => this.normalizeHistoryCarNum(item.carNum)));
        if (!this.isCurrentHistoryView(root, generation) || query !== this.historyQueryGeneration || !this.isHistoryAllFiltered()) return [];
        for (const carNum of this.historySelectionModel.excluded) available.has(carNum) || this.historySelectionModel.excluded.delete(carNum);
        return this.historyFilteredCount = rows.length, this.historySelectionModel.values(rows);
    }
    /** @param {JQueryHandle} root */
    /** @param {any} e @param {HistoryRecord | null} [record] */
    handleRowAction(e, record = null) {
            e.preventDefault(), e.stopPropagation();
            const button = e.currentTarget;
            if (button.disabled) return;
            const root = this.historyRoot, generation = this.historyViewGeneration;
            if (!this.isCurrentHistoryView(root, generation)) return;
            const refresh = this.captureHistoryRefresh(), t = this.jquery(button), n = t.closest(".action-btns"), a = String(record?.carNum || n.attr("data-car-num") || ""), i = String(record?.url || n.attr("data-href") || ""), s = (/** @type {string} */ actionType) =>
                this.runButtonAction(button, "状态更新失败，请重试", async () => {
                    const flag = legacyActionToFlag(actionType);
                    if (!flag) throw new TypeError(`无效历史状态操作: ${actionType}`);
                    await this.historyRepository.toggle(a, flag, { type: "history-state", record: { carNum: a, url: i } }), await refresh();
                });
            if (t.hasClass("history-filterBtn")) {
                const record = this.tableObj?.getRow(a)?.getData(), isBlocked = normalizeStateFlags(record?.stateFlags).blocked;
                isBlocked ? void s(d) : this.confirmHistory(`屏蔽「${escapeHtml(a)}」？`, () => s(d), { confirmText: "屏蔽", tone: "danger" });
            } else t.hasClass("history-favoriteBtn") ? void s(h) : t.hasClass("history-hasDownBtn") ? void s(g) : t.hasClass("history-hasWatchBtn") ? void s(p) : t.hasClass("history-deleteBtn") ? this.handleDelete(e, a) : t.hasClass("history-detailBtn") && void this.runButtonAction(button, "打开历史详情失败，请重试", () => this.handleClickDetail(e, { carNum: a, url: i }));
    }
    /** @param {JQueryHandle} root */
    bindHistoryActions(root) {
        root.on("click.jhsHistory", "[data-history-batch]", (/** @type {any} */ event) => this.runButtonAction(event.currentTarget, "操作失败，请重试", async () => {
            const generation = this.historyViewGeneration, refresh = this.captureHistoryRefresh();
            const action = event.currentTarget.dataset.historyBatch;
            if (action === "clear") return this.resetHistorySelection();
            const records = await this.getHistoryBatchSelection();
            if (!records.length || !this.isCurrentHistoryView(root, generation)) return;
            const codes = records.map((/** @type {HistoryRecord} */ record) => record.carNum);
            if (action === "copy") return await this.clipboard.copyText("选中番号", codes.join("\n"));
            const flags = { unfavorite: "favorite", unblock: "blocked", unwatch: "watched", undownload: "downloaded" };
            const flag = flags[/** @type {keyof typeof flags} */ (action)], button = event.currentTarget;
            this.confirmHistory(`${button.textContent}所选 ${codes.length} 条记录？`, () => this.runButtonAction(button, "状态更新失败，请重试", async () => {
                const result = await this.historyRepository.patch(codes, { [flag]: false }, { type: "history-batch-state", existingOnly: true });
                if (!this.isCurrentHistoryView(root, generation)) return;
                this.notifications.ok(`已更新 ${result.changed.length} 条记录`);
                await refresh();
            }), { confirmText: button.textContent, tone: "danger" });
        }));
        root.on("click.jhsHistory", ".history-deleteBtn, .history-filterBtn, .history-favoriteBtn, .history-hasDownBtn, .history-hasWatchBtn, .history-detailBtn", this.handleRowAction.bind(this));
        root.on("click.jhsHistory", ".multiple-history-deleteBtn, .multiple-history-filterBtn, .multiple-history-favoriteBtn, .multiple-history-hasDownBtn, .multiple-history-hasWatchBtn", async (/** @type {any} */ e) => {
            e.preventDefault(), e.stopPropagation();
            const button = e.currentTarget, generation = this.historyViewGeneration;
            const refresh = this.captureHistoryRefresh(), t = this.jquery(button);
            /** @type {HistoryRecord[] | undefined} */ let selection;
            await this.runButtonAction(button, "读取所选记录失败，请重试", async () => { selection = await this.getHistoryBatchSelection(); });
            if (!selection || !this.isCurrentHistoryView(root, generation)) return;
            const n = selection;
            let a = "", i = "";
            t.hasClass("multiple-history-filterBtn") ? (a = "屏蔽", i = d) : t.hasClass("multiple-history-favoriteBtn") ? (a = "收藏",
            i = h) : t.hasClass("multiple-history-hasDownBtn") ? (a = "已下载", i = g) : t.hasClass("multiple-history-hasWatchBtn") ? (a = "已观看",
            i = p) : t.hasClass("multiple-history-deleteBtn") && (a = "移除", i = "delete");
            if (!n.length) return void this.notifications.info("请先选择要处理的记录");
            const selectionText = this.isHistoryAllFiltered() ? this.historySelectionModel.excluded.size ? `当前筛选结果中已选择 ${n.length} 条，排除 ${this.historySelectionModel.excluded.size} 条` : `当前筛选结果中已选择全部 ${n.length} 条` : `当前页已选择 ${n.length} 条`;
            this.confirmHistory(`${selectionText}<br>${"delete" === i ? "移除这些记录？" : `标记为${a}？`}`, () => this.runButtonAction(button, "记录更新失败，请重试", async () => {
                if (!this.isCurrentHistoryView(root, generation)) return;
                let e = this.domUi.loading();
                try {
                    if ("delete" === i) {
                        const removable = n.filter(record => !record.ratingOnly);
                        if (!removable.length) return void this.notifications.info("所选影片只有个人评分，可在评分控件中清除");
                        const codes = removable.map(record => record.carNum), t = await this.historyRepository.remove(codes);
                        if (!t.changed.length) return void this.notifications.error("所选记录已不存在");
                        this.notifications.ok(`已移除 ${t.changed.length} 条记录`);
                    } else {
                        const flag = legacyActionToFlag(i);
                        if (!flag) throw new TypeError(`无效历史批量操作: ${i}`);
                        await this.historyRepository.patch(n.map((item => item.carNum)), { [flag]: !0 }, { type: "history-batch-state", records: n }), this.notifications.ok(`已标记${a}`);
                    }
                    await refresh();
                } finally {
                    e.close();
                }
            }), { confirmText: "delete" === i ? "移除" : `标记${a}`, ...("delete" === i || i === d ? { tone: "danger" } : {}) });
        });
    }
    /** 返回应用当前搜索、状态筛选和排序后的完整 History 数据。 */
    /** @param {HistoryRecord[]} [sorters] @returns {Promise<HistoryRecord[]>} */
    async getFilteredHistoryData(sorters = this.historySorters) {
        const root = this.historyRoot, generation = this.historyViewGeneration, query = this.historyQueryGeneration;
        if (!root || this.disposed) return [];
        /** @type {HistoryRecord[]} */
        let a = await this.historyRepository.list();
        if (!this.isCurrentHistoryView(root, generation) || query !== this.historyQueryGeneration) return [];
        const i = String(root.find("#dataType").val() || "all");
        const recent = i === "recentFavorite" ? recentFavorites((await this.state.getListActivity())?.entries ?? []) : new Set();
        if (!this.isCurrentHistoryView(root, generation) || query !== this.historyQueryGeneration) return [];
        if (!this.isAvailable("library.rating.open")) a = a.filter(record => !record.ratingOnly);
        this.allCount = a.length, this.filterCount = 0, this.favoriteCount = 0, this.hasDownCount = 0,
        this.hasWatchCount = 0, this.waitCheckCount = 0, a.forEach((/** @type {HistoryRecord} */ e) => {
            const flags = normalizeStateFlags(e.stateFlags);
            flags.blocked && this.filterCount++, flags.favorite && this.favoriteCount++, flags.downloaded && this.hasDownCount++, flags.watched && this.hasWatchCount++, hasAnyState(flags) || this.waitCheckCount++;
        }), root.find('#dataType option[value="all"]').text(`所有（${this.allCount}）`), root.find('#dataType option[value="waitCheck"]').text(`待鉴定（${this.waitCheckCount}）`),
        root.find('#dataType option[value="filter"]').text(`${u}（${this.filterCount}）`),
        root.find('#dataType option[value="favorite"]').text(`${b}（${this.favoriteCount}）`), root.find('#dataType option[value="hasDown"]').text(`${y}（${this.hasDownCount}）`),
        root.find('#dataType option[value="hasWatch"]').text(`${k}（${this.hasWatchCount}）`);
        const extraCounts = new Map([["rated", 0], ["unrated", 0], ["remark", 0]]);
        for (const record of a) {
            for (const key of HISTORY_TASKS.keys()) if ((key !== "recentFavorite" || i === key) && matchesHistoryTask(key, record, recent)) {
                extraCounts.set(key, (extraCounts.get(key) || 0) + 1);
            }
            const key = record.personalRating == null ? "unrated" : "rated";
            extraCounts.set(key, (extraCounts.get(key) || 0) + 1);
            if (record.remark) extraCounts.set("remark", (extraCounts.get("remark") || 0) + 1);
            if (record.personalRating != null) {
                const star = "star-" + record.personalRating;
                extraCounts.set(star, (extraCounts.get(star) || 0) + 1);
            }
        }
        root.find("#dataType option").each((/** @type {number} */ _index, /** @type {HTMLOptionElement} */ option) => {
            const task = HISTORY_TASKS.get(option.value);
            if (task) {
                option.textContent = option.value === "recentFavorite" && i !== option.value ? task : `${task}（${extraCounts.get(option.value) || 0}）`;
                return;
            }
            const label = option.value === "remark" ? "有备注" : option.value === "rated" ? "已评分" : option.value === "unrated" ? "未评分" : option.value.startsWith("star-") ? option.value.slice(5) + "★" : "";
            if (label) option.textContent = label + "（" + (extraCounts.get(option.value) || 0) + "）";
        });
        this.domUi.refreshSelect?.(root.find("#dataType"));
        /** @type {Record<string, keyof import("../../core/state-model.js").StateFlags>} */
        const flagByFilter = { filter: "blocked", favorite: "favorite", hasDown: "downloaded", hasWatch: "watched" };
        const selectedFlag = flagByFilter[i];
        let s = "all" === i ? a : "waitCheck" === i ? a.filter((e => !hasAnyState(e.stateFlags))) : selectedFlag ? a.filter((e => normalizeStateFlags(e.stateFlags)[selectedFlag])) : a;
        if (i === "rated") s = s.filter(record => record.personalRating != null);
        if (i === "unrated") s = s.filter(record => record.personalRating == null);
        if (i === "remark") s = s.filter(record => Boolean(record.remark));
        if (i.startsWith("star-")) s = s.filter(record => record.personalRating === Number(i.slice(5)));
        if (HISTORY_TASKS.has(i)) s = s.filter(record => matchesHistoryTask(i, record, recent));
        const flags = Object.entries(historyFlags(root));
        if (flags.length) s = s.filter(record => flags.every(([name, value]) => (record.stateFlags?.[name] === true) === value));
        const o = String(root.find("#searchCarNum").val() || "").trim();
        if (o && this.exactHistoryCode && normalizeCarNum(o) === this.exactHistoryCode) {
            s = s.filter(record => normalizeCarNum(record.carNum) === this.exactHistoryCode);
        } else if (o) {
            const query = o.toLowerCase(), code = query.replace(/-(?:uc|4k|c)$/u, "");
            s = s.filter(record => record.carNum.toLowerCase().includes(code)
                || String(record.names || "").toLowerCase().includes(query)
                || String(record.remark || "").toLowerCase().includes(query));
        }
        if (sorters && sorters.length > 0) {
            const e = /** @type {HistoryRecord} */ (sorters[0]), t = e.field, a = e.dir;
            s.sort(((/** @type {HistoryRecord} */ e, /** @type {HistoryRecord} */ n) => {
                const i = e[t], s = n[t], o = null == i || "" === i, r = null == s || "" === s;
                return o && !r ? 1 : !o && r ? -1 : o && r ? 0 : i < s ? "asc" === a ? -1 : 1 : i > s ? "asc" === a ? 1 : -1 : 0;
            }));
        }
        return s;
    }
    /** @param {number} e @param {number} t @param {HistoryRecord[]} n */
    async getDataList(e, t, n) {
        const root = this.historyRoot, generation = this.historyViewGeneration;
        // Tabulator discards late pages, but cannot roll back our counts or selection state.
        const request = ++this.historyQueryGeneration;
        const pendingSelection = this.historyPendingSelection?.table === this.tableObj ? this.historyPendingSelection : null;
        if (!this.isHistoryAllFiltered() && !pendingSelection) this.resetHistorySelection();
        const position = this.historyScrollRestore;
        if (position) {
            const query = JSON.stringify([t, n]);
            // Only the immediate automatic clamp may keep the original scroll position.
            if (position.requests && (position.requests !== 1 || position.lastPage !== e || position.query !== query)) this.historyScrollRestore = null;
            else position.requests = (position.requests || 0) + 1, position.query = query;
        }
        if (pendingSelection) {
            if (pendingSelection.requests && (pendingSelection.requests !== 1 || pendingSelection.lastPage !== e)) {
                this.historyPendingSelection = null;
                this.isHistoryAllFiltered() || this.resetHistorySelection();
            } else pendingSelection.requests = (pendingSelection.requests || 0) + 1;
        }
        this.historySorters = Array.isArray(n) ? n.map((/** @type {HistoryRecord} */ sorter) => ({
            ...sorter
        })) : [];
        const rows = await this.getFilteredHistoryData(this.historySorters), r = rows.length, l = Math.max(1, Math.ceil(r / t)), c = (e - 1) * t, m = c + t;
        if (request !== this.historyQueryGeneration || !this.isCurrentHistoryView(root, generation)) return { maxPage: 1, dataList: [], totalCount: 0 };
        this.historyFilteredCount = r;
        if (position && this.historyScrollRestore === position) e > l ? position.lastPage = l : position.ready = !0;
        if (pendingSelection && this.historyPendingSelection === pendingSelection) {
            if (e > l) pendingSelection.lastPage = l;
            else {
                pendingSelection.lastPage = null;
                pendingSelection.ready = !0;
            }
        }
        return {
            maxPage: l,
            dataList: rows.slice(c, m),
            totalCount: r
        };
    }
    /** @param {TableHandle} row */
    renderHistoryDetails(row) {
        const element = row.getElement(), target = element.querySelector(".tabulator-responsive-collapse");
        if (!target) return;
        const record = row.getData(), details = this.document.createElement("dl"); details.className="jhs-history-details";
        const fields = [["来源", this.getSourceLabel(record.url)], ["创建时间",formatUiDateTime(record.createDate)], ["发行时间",record.publishTime], ["备注",record.remark]];
        if (!row.getTable().getColumn("names")?.isVisible()) fields.unshift(["演员",record.names]);
        if (!row.getTable().getColumn("updateDate")?.isVisible()) fields.push(["更新时间",formatUiDateTime(record.updateDate)]);
        for (const [label,value] of fields) { if (!value) continue; const pair=this.document.createElement("div"), dt=this.document.createElement("dt"), dd=this.document.createElement("dd"); dt.textContent=label; dd.textContent=String(value); pair.append(dt,dd); details.append(pair); }
        if (this.isAvailable("library.rating.open") && row.getTable().getColumn("personalRating")?.isVisible() === false) {
            const pair = this.document.createElement("div"), label = this.document.createElement("dt"), value = this.document.createElement("dd");
            label.textContent = "个人评分";
            value.append(this.buildRatingButton(record));
            pair.append(label,value);
            details.append(pair);
        }
        target.replaceChildren(details);
    }
    /** @param {HistoryRecord} record */
    buildRatingButton(record) {
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
        button.textContent = record.personalRating ? `${record.personalRating} 星` : "未评分";
        button.setAttribute("aria-label", `设置 ${record.carNum} 的个人评分`);
        button.disabled = !this.onRate || !this.isAvailable("library.rating.open");
        button.addEventListener("click", () => this.runButtonAction(button, "打开个人评分失败，请重试", () => this.onRate?.([record])));
        return button;
    }
    syncEnhancementAvailability() {
        const root = this.historyRoot;
        if (!root || this.disposed) return;
        const ratings = this.isAvailable("library.rating.open");
        const filter = root.find("#dataType"), sort = root.find("#historySort"), filterValue = filter.val(), sortValue = sort.val();
        root.find('#dataType option[data-task],#dataType option[value="rated"],#dataType option[value="unrated"],#dataType option[value^="star-"],#historySort option[value^="personalRating:"]').remove();
        for (const [value, label] of HISTORY_TASKS) if (ratings || value !== "watchedUnrated") {
            filter.append(this.jquery("<option data-task></option>").val(value).text(label));
        }
        filter.val(filterValue);
        if (ratings) {
            filter.append('<option value="rated">已评分</option><option value="unrated">未评分</option>');
            for (const stars of [1, 2, 3, 4, 5]) filter.append(this.jquery("<option></option>").val("star-" + stars).text(stars + "★"));
            filter.val(filterValue);
            sort.append('<option value="personalRating:desc">评分 高→低</option><option value="personalRating:asc">评分 低→高</option>').val(sortValue);
        }
        this.domUi.refreshSelect?.(filter);
        this.domUi.refreshSelect?.(sort);
        root.find("[data-enhancement-command]").each((/** @type {number} */ _index, /** @type {HTMLElement} */ node) => { node.hidden = !this.isAvailable(node.dataset.enhancementCommand || ""); });
        if (!ratings && /^(rated|unrated|watchedUnrated|star-[1-5])$/u.test(String(filterValue))) this.domUi.setSelectValue(root.find("#dataType"), "all");
        if (!ratings && String(sortValue).startsWith("personalRating:")) {
            this.domUi.setSelectValue(root.find("#historySort"), "");
            this.tableObj?.clearSort();
        }
        const column = this.tableObj?.getColumn("personalRating");
        if (column) ratings ? column.show() : column.hide();
        if (this.tableObj) void this.refresh();
    }
    async loadTableData() {
        const root = this.historyRoot, generation = this.historyViewGeneration;
        if (!root || this.disposed) return;
        root.find("#table-container").removeClass("jhs-record-list");
        const table = createJhsTable(/** @type {any} */ (this.window).Tabulator, root.find("#table-container").get(0), {
            layout: "fitColumns",
            placeholder: "暂无数据",
            virtualDom: !0,
            pagination: !0,
            paginationMode: "remote",
            paginationOutOfRange: "last",
            sortMode: "remote",
            ajaxURL: "queryRealm",
            dataLoader: !1,
            ajaxRequestFunc: async (/** @type {any} */ e, /** @type {any} */ t, /** @type {HistoryRecord} */ n) => {
                if (!this.isCurrentHistoryView(root, generation)) return { maxPage: 0, dataList: [], totalCount: 0 };
                const a = n.page, i = n.size, s = n.sort;
                return await this.getDataList(a, i, s);
            },
            dataReceiveParams: {
                last_page: "maxPage",
                last_row: "totalCount",
                data: "dataList"
            },
            paginationSize: 50,
            paginationSizeSelector: [ 50, 100, 1e3 ],
            paginationCounter: (/** @type {any} */ e, /** @type {any} */ t, /** @type {any} */ n, /** @type {number} */ a, /** @type {any} */ i) => `共 ${a} 条记录`,
            responsiveLayout: "collapse",
            responsiveLayoutCollapse: !0,
            responsiveLayoutCollapseStartOpen: false,
            responsiveLayoutCollapseFormatter: () => false,
            rowFormatter: (/** @type {any} */ row) => this.renderHistoryDetails(row),
            columnDefaults: {
                headerHozAlign: "center",
                hozAlign: "center"
            },
            selectableRowsPersistence: !1,
            index: "carNum",
            columns: [ {
                title:"", width:44, minWidth:44, cssClass:"jhs-history-choice-cell", responsive:0, headerSort:false,
                formatter: (/** @type {any} */ cell) => {
                    const button = this.document.createElement("button"); button.type="button"; button.className="jhs-btn jhs-btn--ghost jhs-details-toggle"; button.innerHTML=getIcon("chevron-down"); button.setAttribute("aria-label","展开影片资料"); button.setAttribute("aria-expanded","false");
                    button.addEventListener("click", () => { const row=cell.getRow(), details=row.getElement().querySelector(".tabulator-responsive-collapse"); if (!details) return; const open=details.style.display === "none"; details.style.display=open ? "" : "none"; button.setAttribute("aria-expanded",String(open)); row.normalizeHeight(); }); return button;
                }
            }, {
                formatter: "rowSelection",
                titleFormatter: () => { const label=this.document.createElement("label"); label.className="jhs-choice jhs-history-choice-label"; label.append(this.createHistorySelectAllCheckbox()); return label; },
                hozAlign: "center",
                headerSort: !1,
                responsive: 0,
                width: 44, minWidth:44, cssClass:"jhs-history-choice-cell",
                cellClick: (/** @type {any} */ e, /** @type {TableHandle} */ t) => {
                    t.getRow().toggleSelect();
                }
            }, {
                title: "番号",
                field: "carNum",
                minWidth:90, widthGrow:1,
                sorter: "string",
                responsive: 0,
                formatter: (/** @type {TableHandle} */ e) => buildCarNumCell(e.getData().carNum, this.document)
            }, {
                title: "演员",
                field: "names",
                minWidth: 100,
                sorter: "string",
                responsive: 5,
                headerSort: !0,
                formatter: (/** @type {TableHandle} */ e) => buildNamesCell(e.getData().names, this.document)
            }, {
                title: "个人评分", field: "personalRating", visible: this.isAvailable("library.rating.open"), width: 110, responsive: 2, sorter: "number",
                formatter: (/** @type {TableHandle} */ cell) => this.buildRatingButton(cell.getData())
            }, {
                title: "创建时间",
                field: "createDate",
                formatter: (/** @type {TableHandle} */ cell) => formatUiDateTime(cell.getValue()),
                visible: false,
                width: 170,
                sorter: "string",
                responsive: 4
            }, {
                title: "修改时间",
                field: "updateDate",
                formatter: (/** @type {TableHandle} */ cell) => formatUiDateTime(cell.getValue()),
                width: 170,
                sorter: "string",
                responsive: 4
            }, {
                title: "发行时间",
                field: "publishTime",
                visible: false,
                width: 170,
                sorter: "string",
                responsive: 4
            }, {
                title: "来源",
                field: "url",
                visible: false,
                width: 80,
                sorter: "string",
                responsive: 5,
                hozAlign: "left",
                formatter: (/** @type {TableHandle} */ e, /** @type {any} */ t, /** @type {any} */ n) => {
                    let a = e.getData().url;
                    return a ? `<span class="jhs-badge jhs-badge--neutral">${this.getSourceLabel(a)}</span>` : "";
                }
            }, {
                title: "状态",
                field: "stateFlags",
                minWidth: 100,
                sorter: !1,
                responsive: 1,
                headerSort: !1,
                formatter: (/** @type {TableHandle} */ e, /** @type {any} */ t, /** @type {any} */ n) => {
                    const flags = normalizeStateFlags(e.getData().stateFlags);
                    /** @type {Array<[boolean, string, string]>} */
                    const badgeItems = [ [ flags.blocked, "filter", u ], [ flags.favorite, "fav", b ], [ flags.downloaded, "down", y ], [ flags.watched, "watch", k ] ];
                    const badges = badgeItems.filter((item => item[0])).map((item => `<span class="jhs-badge jhs-badge--${item[1]}">${item[2]}</span>`));
                    return badges.join(" ") || '<span class="jhs-badge jhs-badge--neutral">待鉴定</span>';
                }
            }, {
                title: "备注",
                field: "remark",
                visible: false,
                width: 100,
                sorter: "string",
                responsive: 6
            }, {
                title: "操作",
                sorter: "string",
                minWidth: 116,
                cssClass: "action-cell-dropdown",
                responsive: 0,
                headerSort: !1,
                formatter: (/** @type {TableHandle} */ e, /** @type {any} */ t, /** @type {(callback: () => void) => void} */ n) => {
                    const a = e.getData(), element = buildActionButtons(a, this.document);
                    n((() => {
                        const anchor = /** @type {HTMLElement} */ (element.querySelector(".sub-btns-toggle")), menu = /** @type {HTMLElement} */ (element.querySelector(".sub-btns-menu")), popover = new OwnedPopover(anchor,menu);
                        anchor.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); popover.opened ? popover.close(true) : popover.open(); });
                        menu.querySelectorAll("button:not(.history-editBtn)").forEach(button => button.addEventListener("click", event => {
                            popover.close(true);
                            this.handleRowAction(event, a);
                        }));
                        element.querySelector(".history-editBtn")?.addEventListener("click", ((/** @type {Event} */ ev) => {
                            ev.stopPropagation(); popover.close(true); this.editRecord(a);
                        }));
                    }));
                    return element;
                }
            } ],
            initialSort: this.historySorters.map(({ field, dir }) => ({ column: field, dir }))
        });
        this.tableObj = table;
        const isCurrentTable = () => this.tableObj === table && this.isCurrentHistoryView(root, generation);
        /** @type {ResizeObserver | null} */ let pagesObserver = null;
        /** @type {HTMLElement | null} */ let observedPages = null;
        const ensureActivePageVisible = () => {
            if (!isCurrentTable()) return;
            const pages = /** @type {HTMLElement | null} */ (root[0]?.querySelector(".tabulator-pages"));
            if (pages && pages !== observedPages) {
                pagesObserver?.disconnect();
                observedPages = pages;
                pagesObserver?.observe(pages);
            }
            const active = /** @type {HTMLElement | null} */ (pages?.querySelector(".tabulator-page.active"));
            if (!pages || !active || pages.scrollWidth <= pages.clientWidth + 1) return;
            const pagesRect = pages.getBoundingClientRect();
            const activeRect = active.getBoundingClientRect();
            if (!pagesRect.width || !activeRect.width) return;
            const activeCenterDelta = (activeRect.left + activeRect.width / 2) - (pagesRect.left + pagesRect.width / 2);
            const maxScrollLeft = Math.max(0, pages.scrollWidth - pages.clientWidth);
            const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, Math.round(pages.scrollLeft + activeCenterDelta)));
            if (Math.abs(nextScrollLeft - pages.scrollLeft) > 0.5) pages.scrollLeft = nextScrollLeft;
        };
        const ResizeObserverCtor = typeof this.window.ResizeObserver === "function" ? this.window.ResizeObserver : typeof globalThis.ResizeObserver === "function" ? globalThis.ResizeObserver : null;
        if (ResizeObserverCtor) pagesObserver = new ResizeObserverCtor(() => ensureActivePageVisible());
        const onWindowResize = () => ensureActivePageVisible();
        this.window.addEventListener("resize", onWindowResize, { passive: true });
        table.on("tableDestroyed", () => {
            pagesObserver?.disconnect();
            pagesObserver = null;
            observedPages = null;
            this.window.removeEventListener("resize", onWindowResize);
        });
        table.on("dataLoadError", () => { if (isCurrentTable()) this.historyScrollRestore = null; });
        table.on("pageLoaded", () => { ensureActivePageVisible(); });
        table.on("renderComplete", () => {
            if (!isCurrentTable()) return;
            table.getRows("visible").forEach((/** @type {any} */ row) => this.renderHistoryDetails(row));
            root.find("select.tabulator-page-size").addClass("jhs-select-source"); this.domUi.enhanceSelect(root);
            ensureActivePageVisible();
            const position = this.historyScrollRestore;
            if (position?.ready && position.table === table) {
                this.historyScrollRestore = null;
                const holder = position.holder;
                holder.scrollTop = Math.max(0, Math.min(position.top, holder.scrollHeight - holder.clientHeight)), holder.scrollLeft = position.left;
            }
        });
        // 数据刷新时 Tabulator 会先取消当前页选择；该阶段不应写入“全选筛选结果”的排除集，也不应清空被动刷新前保存的普通勾选。
        table.on("dataProcessing", (() => {
            if (!isCurrentTable()) return;
            this.historySelectionSyncing = !0;
            const preservingOrdinary = this.historyPendingSelection?.table === table;
            if (!this.isHistoryAllFiltered() && !preservingOrdinary) this.historySelectionModel.clear();
        }));
        table.on("dataProcessed", (() => {
            if (!isCurrentTable()) return;
            this.historySelectionSyncing = !1;
            const preservingOrdinary = this.historyPendingSelection?.table === table;
            (this.isHistoryAllFiltered() || preservingOrdinary) ? this.syncHistoryPageSelection() : this.updateHistorySelectionUi();
        })), table.on("rowSelected", ((/** @type {TableHandle} */ row) => {
            if (!isCurrentTable()) return;
            this.updateHistoryRowSelection(row, !0);
        })), table.on("rowDeselected", ((/** @type {TableHandle} */ row) => {
            if (!isCurrentTable()) return;
            this.updateHistoryRowSelection(row, !1);
        })), table.on("rowSelectionChanged", (() => {
            if (!isCurrentTable()) return;
            this.updateHistorySelectionUi();
        })), table.on("rowDblClick", ((/** @type {any} */ e, /** @type {TableHandle} */ t) => {
            if (!isCurrentTable()) return;
            t.toggleSelect();
        }));
    }
    closeHistoryConfirmations() {
        for (const id of this.confirmations) this.dialog.close(id);
        this.confirmations.clear();
    }

    /** @param {string} message @param {() => unknown} apply @param {{confirmText: string, tone?: string}} options @param {() => boolean} [isActive] */
    confirmHistory(message, apply, options, isActive) {
        const root = this.historyRoot, generation = this.historyViewGeneration;
        const canApply = isActive ?? (() => this.isCurrentHistoryView(root, generation));
        if (!canApply()) return;
        const id = this.dialog.confirm(message, {
            title: "提示", cancelText: "取消", ...options,
            end: () => this.confirmations.delete(id),
        }, (/** @type {number} */ index) => {
            if (!this.confirmations.delete(index)) return;
            this.dialog.close(index);
            if (canApply()) void apply();
        });
        this.confirmations.add(id);
        return id;
    }

    /** @param {any} e @param {string} t */
    handleDelete(e, t) {
        const refresh = this.captureHistoryRefresh(), button = e.currentTarget;
        this.confirmHistory(`移除「${escapeHtml(t)}」的记录？`, () => this.runButtonAction(button, "记录移除失败，请重试", async () => {
            await this.historyRepository.remove(t);
            this.getListPage?.()?.showCarNumBox?.(t);
            await refresh();
        }), { confirmText: "移除", tone: "danger" });
    }
    /** @param {any} e @param {HistoryRecord} t */
    async handleClickDetail(e, t) {
        if (t.carNum.includes("FC2-")) {
            const plugin = this.fc2WorkspaceAvailable ? await this.getFc2Workspace?.() : null;
            if (!plugin) return t.url ? void this.domUi.openPage(t.url, t.carNum, !1, e) : void this.notifications.info(`${PRODUCT_NAMES.fc2} 详情功能已关闭`);
            const source = await plugin.resolveFc2Source(t), movieId = await plugin.resolveMovieIdForRecord(t.carNum, t.url);
            if (this.site === "javdb") plugin.openFc2Dialog(movieId, t.carNum, t.url, { source });
            else if (this.site === "javbus") await plugin.openFc2Page(movieId, t.carNum, t.url, { newTab: !0 }, { source });
            return;
        }
        const base = this.window.location.href;
        const url = normalizeHttpUrl(t.url, base);
        if (!url) {
            const target = new URL(this.site === "javbus" ? "/search/" + encodeURIComponent(t.carNum) : "/search", base);
            if (this.site === "javdb") target.searchParams.set("q", t.carNum);
            this.window.open(target.href, "_blank", "noopener,noreferrer");
            return;
        }
        const source = this.getSourceLabel(url);
        if ((this.site === "javdb" && source === PRODUCT_NAMES.javbus) || (this.site === "javbus" && source === PRODUCT_NAMES.javdb)) {
            this.window.open(url, "_blank", "noopener,noreferrer");
        } else this.domUi.openPage(url, t.carNum, false, e);
    }
    /** @param {HistoryRecord} e */
    async editRecord(e) {
        const carNum = e.carNum, names = e.names || "", url = e.url || "", remark = e.remark || "", flags = normalizeStateFlags(e.stateFlags);
        let editRoot = this.jquery(this.document.createDocumentFragment());
        let saving = false, closed = false;
        let initialNames = String(names).trim(), initialUrl = String(url).trim(), initialRemark = String(remark).trim(), initialDate = "";
        const initialRating = e.personalRating ?? null;
        /** @type {number | undefined} */ let blockConfirmation;
        const refresh = this.captureHistoryRefresh(), parent = this.historyRoot, view = this.historyViewGeneration;
        const active = () => !closed && !this.disposed && Boolean(editRoot[0]?.isConnected) && (!parent || this.isCurrentHistoryView(parent, view));
        const c = buildEditRecordForm(flags, this.isAvailable("library.rating.open"));
        this.dialog.open({
            type: 1,
            title: `编辑记录：${carNum}`,
            ui: { size: "sm", body: "scroll", initialFocus: ".layui-layer-btn0" },
            skin: "jhs-confirm-actions",
            content: c,
            btn: [ "取消", "保存" ],
            end: () => {
                closed = true;
                if (blockConfirmation !== undefined && this.confirmations.delete(blockConfirmation)) this.dialog.close(blockConfirmation);
                editRoot.find("textarea").off("input");
                this.domUi.disposeSelects?.(editRoot);
            },
            success: (/** @type {any} */ layerEl, /** @type {number} */ _index) => {
                editRoot = this.jquery(layerEl);
                editRoot.find("#edit-carNum").val(carNum);
                editRoot.find("#edit-names").val(names);
                editRoot.find("#edit-url").val(url);
                editRoot.find("#edit-remark").val(remark);
                editRoot.find(".layui-layer-title").attr("data-jhs-privacy-kind", "code");
                const date = editRoot.find("#edit-publishTime");
                date.val(String(e.publishTime || "").replaceAll("/", "-"));
                initialNames = String(editRoot.find("#edit-names").val() || "").trim();
                initialUrl = String(editRoot.find("#edit-url").val() || "").trim();
                initialRemark = String(editRoot.find("#edit-remark").val() || "").trim();
                initialDate = String(date.val() || "");
                editRoot.find("#edit-rating").val(e.personalRating ?? "");
                this.domUi.enhanceSelect?.(editRoot);
                const resize = (/** @type {JQueryHandle} */ el) => {
                    el.css("height", "auto"), el.css("height", el[0].scrollHeight + 15 + "px");
                }, namesField = editRoot.find("#edit-names");
                namesField.on("input", ((/** @type {any} */ event) => resize(this.jquery(event.currentTarget)))), resize(namesField);
                const remarkField = editRoot.find("#edit-remark");
                remarkField.on("input", ((/** @type {any} */ event) => resize(this.jquery(event.currentTarget)))), resize(remarkField);
            },
            btn2: async (/** @type {number} */ index) => {
                if (saving || !active()) return;
                const nextNames = String(editRoot.find("#edit-names").val() || "").trim(), nextUrl = String(editRoot.find("#edit-url").val() || "").trim(), nextRemark = String(editRoot.find("#edit-remark").val() || "").trim(), nextFlags = {
                    favorite: Boolean(editRoot.find("#edit-favorite").prop("checked")), downloaded: Boolean(editRoot.find("#edit-downloaded").prop("checked")), watched: Boolean(editRoot.find("#edit-watched").prop("checked")), blocked: Boolean(editRoot.find("#edit-blocked").prop("checked"))
                };
                const date = String(editRoot.find("#edit-publishTime").val() || "");
                const ratingField = editRoot.find("#edit-rating"), rawRating = ratingField.val();
                const rating = rawRating ? Number(rawRating) : null;
                /** @type {Partial<typeof flags>} */ const flagPatch = {};
                for (const key of /** @type {Array<keyof typeof flags>} */ (["favorite", "downloaded", "watched", "blocked"])) {
                    if (nextFlags[key] !== flags[key]) flagPatch[key] = nextFlags[key];
                }
                /** @type {HistoryRecord} */ const recordPatch = { carNum: e.carNum };
                let hasMetadataChanges = false, clearingMetadata = false;
                if (nextNames !== initialNames) { recordPatch.names = nextNames; hasMetadataChanges = true; if (nextNames === "") clearingMetadata = true; }
                if (nextUrl !== initialUrl) { recordPatch.url = nextUrl; hasMetadataChanges = true; if (nextUrl === "") clearingMetadata = true; }
                if (nextRemark !== initialRemark) { recordPatch.remark = nextRemark; hasMetadataChanges = true; if (nextRemark === "") clearingMetadata = true; }
                if (date !== initialDate) { recordPatch.publishTime = date; hasMetadataChanges = true; if (date === "") clearingMetadata = true; }
                const hasFlagChanges = Object.keys(flagPatch).length > 0;
                const hasRatingChange = Boolean(ratingField.length && rating !== initialRating);
                if (!hasMetadataChanges && !hasFlagChanges && !hasRatingChange) {
                    this.notifications?.info?.("无变更");
                    this.dialog.close(index);
                    return;
                }
                const save = async () => {
                    if (saving || !active()) return;
                    const button = editRoot.find(".layui-layer-btn1")[0];
                    const release = acquireButtonBusy(button);
                    if (button && !release) return;
                    saving = true;
                    try {
                        if (hasMetadataChanges || hasFlagChanges) {
                            /** @type {HistoryRecord} */ const patchOptions = { type: "history-edit" };
                            if (hasMetadataChanges) {
                                patchOptions.record = recordPatch;
                                if (clearingMetadata) patchOptions.replaceMetadata = true;
                            }
                            await this.historyRepository.patch(e.carNum, flagPatch, patchOptions);
                        }
                        if (hasRatingChange) await this.state.setPersonalRating(e.carNum, rating);
                    } catch (error) {
                        this.logger.error("记录保存失败", error);
                        if (active()) this.notifications.error("记录保存失败，请重试");
                        saving = false; release?.();
                        return;
                    }
                    try {
                        await refresh();
                    } catch (error) { this.logger.error("记录已保存，列表刷新失败", error); }
                    try { if (active()) this.dialog.close(index); }
                    finally { saving = false; release?.(); }
                };
                if (!flags.blocked && nextFlags.blocked) {
                    if (blockConfirmation === undefined || !this.confirmations.has(blockConfirmation)) {
                        blockConfirmation = this.confirmHistory(`屏蔽「${escapeHtml(e.carNum)}」？`, save, { confirmText: "屏蔽", tone: "danger" }, active);
                    }
                    return false;
                }
                await save();
            }
        });
    }
}
