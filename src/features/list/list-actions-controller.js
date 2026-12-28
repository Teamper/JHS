// @ts-check

import { getIcon } from "../../core/icons.js";
import { OwnedPopover } from "../../core/owned-popover.js";
import { _, d, g, h, p } from "../../core/constants.js";
import { hasAnyState, normalizeStateFlags } from "../../core/state-model.js";
import { isCardVisible, isHardHidden, normalizeQuickFilterKey, QUICK_FILTER_LABELS } from "../../core/list-filters.js";
import { createChildScope } from "../../core/lifecycle-scope.js";
import { getMovieStateEligibility } from "../../core/movie-identity.js";
import { isBatchRunActive } from "./batch-coordinator.js";
import { LIST_SORT_LABELS } from "./list-sort-controller.js";

const WATERFALL_SORT_HINT = "重排已加载的影片";
const SORT_HINT = "选择列表排序方式";

/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} LifecycleScope */
/** @typedef {{ starId?: string }} BlacklistRecord */
/** @typedef {{filter: keyof typeof QUICK_FILTER_LABELS, sort: keyof typeof LIST_SORT_LABELS}} ListPreset */

/** Only the two enumerated choices are stored. Display text always comes from the local labels.
 * @param {unknown} value @returns {ListPreset[]} */
function readListPresets(value) {
    const entries = new Map();
    for (const preset of Array.isArray(value) ? value : []) {
        const { filter, sort } = preset ?? {};
        if (typeof filter !== "string" || typeof sort !== "string" || !Object.hasOwn(QUICK_FILTER_LABELS, filter) || !Object.hasOwn(LIST_SORT_LABELS, sort)) continue;
        entries.set(`${filter}:${sort}`, { filter, sort });
    }
    return [...entries.values()];
}

/** List-page actions with explicit Feature capabilities and a legacy mobile-bar facade. */
export class ListActionsController {
    /** @param {{hostAdapter: any, list: any, batchController?: any, settings: any, storage: any, ui: any, notifications: any, scope: LifecycleScope, sortController: any, blacklist?: any, openNewVideo?: () => unknown, diagnostics?: any, document?: Document, window?: Window & typeof globalThis}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.list = options.list;
        this.batchController = options.batchController ?? null;
        this.settings = options.settings;
        this.storage = options.storage;
        this.ui = options.ui;
        this.notifications = options.notifications;
        this.scope = options.scope;
        this.sortController = options.sortController ?? null;
        this.blacklist = options.blacklist ?? null;
        this.openNewVideo = options.openNewVideo ?? null;
        this.diagnostics = options.diagnostics ?? null;
        this.document = options.document ?? globalThis.document;
        this.window = options.window ?? globalThis.window;
        this.$ = this.ui.jquery;
        this.started = false;
        this.disposed = false;
        this.managedByFeature = true;
        this.compatibilityRelease = null;
        this.sortSelectionRevision = 0;
        this.pendingSorts = 0;
        /** @type {LifecycleScope | null} */ this.reviewScope = null;
        /** @type {Set<any>} */
        this.activeLoadings = new Set();
    }

    async start() {
        if (this.started || this.hostAdapter.detectRoute?.() !== "list") return false;
        this.scope.assertActive();
        this.started = true;
        await this.createMenuBtn(this.scope);
        this.scope.assertActive();
        this.bindEvent();
        const onSettingsChanged = (/** @type {any} */ event) => {
            if (!event.detail?.names?.includes("autoPage")) return;
            void this.syncSortUi().catch((error) => this.recordError("排序状态同步失败", error));
        };
        this.scope.listen(this.settings, "settings.changed", onSettingsChanged);
        this.scope.addCleanup(() => this.dispose());
        await this.syncSortUi();
        return true;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.reviewScope?.dispose();
        const $ = this.$;
        $(".jhs-list-presets").remove();
        $("#waitCheckBtn, #newVideoBtn, #blacklistBtn, #addBlacklistBtn, #filterAllVideo, #favoriteAllVideo, #hasDownAllVideo, #hasWatchAllVideo").off(".jhsListActions").remove();
        $(".jhs-sort-control").off(".jhsListActions").remove();
        const rows = $(".jhs-list-btn-row");
        rows.find("*").addBack().off(".jhsListActions");
        rows.each((/** @type {number} */ _index, /** @type {Element} */ element) => {
            if (!element.querySelector("#top-right-box") && !element.children.length) element.remove();
        });
        for (const handle of [...this.activeLoadings]) this.closeLoading(handle);
        this.compatibilityRelease?.();
        this.compatibilityRelease = null;
        this.sortController = null;
        this.started = false;
        if (!this.scope.disposed) this.scope.dispose();
    }

    /** @param {string} message @param {unknown} error */
    recordError(message, error) {
        this.diagnostics?.recordError?.({
            source: "list-actions", featureId: "list", contributionId: "list.actions",
            message: `${message}: ${error instanceof Error ? error.message : String(error)}`,
        });
    }

    /** @param {() => void} release */
    setCompatibilityRelease(release) { this.compatibilityRelease = release; }

    beginLoading() {
        const handle = this.ui.loading();
        this.activeLoadings.add(handle);
        return handle;
    }

    /** @param {any} handle */
    closeLoading(handle) {
        if (!this.activeLoadings.delete(handle)) return;
        handle?.close?.();
    }

    /** Sync the sort menu with the current setting and live-sort capability. @param {boolean} [sort] */
    async syncSortUi(sort = true) {
        const $ = this.$;
        const toggle = $("#sort-toggle-btn");
        if (!toggle.length) return;
        const menu = $(".jhs-sort-menu");
        if (sort) await this.sortController?.sortItems?.(this.sortController?.sortsLoadedOnly?.() ? "default" : undefined);
        const requestedMethod = this.activeSortMethod();
        const labels = LIST_SORT_LABELS;
        const method = Object.prototype.hasOwnProperty.call(labels, requestedMethod) ? requestedMethod : "default";
        const current = /** @type {Record<string, string>} */ (labels)[method];
        const hint = this.sortHint();
        toggle.attr({ title: hint, "data-tip": hint });
        menu.attr("aria-label", hint);
        $("#jhs-sort-current").text(current);
        menu.find(".jhs-sort-option").attr("aria-checked", "false");
        menu.find(`[data-sort-method="${method}"]`).attr("aria-checked", "true");
    }

    /** @param {LifecycleScope} scope @param {any} [target] */
    async createMenuBtn(scope, target = null) {
        const $ = this.$, pageUrl = new URL(this.hostAdapter.location.href), isJavDb = this.hostAdapter.site === "javdb";
        const isActorPage = this.hostAdapter.isActorPage();
        const isTagPage = this.hostAdapter.isTagPage();
        const hasNewVideo = Boolean(this.openNewVideo), hasBlacklist = Boolean(this.blacklist), hasList = Boolean(this.list);
        const actorInfo = () => this.blacklist?.getActressPageInfo?.() ?? this.list?.getActressPageInfo?.() ?? {};
        let blacklistLabel = "加入黑名单", blacklistClass = "jhs-btn--filter", blacklistTip = "屏蔽此演员及其后续影片";
        if (isActorPage && hasBlacklist) {
            const info = await actorInfo();
            if (await this.isBlacklisted(info.starId)) {
                blacklistLabel = "已加入黑名单";
                blacklistTip = "从当前页开始补齐历史作品";
                blacklistClass = "jhs-btn--muted";
            }
            scope.assertActive();
        }

        if (isJavDb) {
            let mount = $(".main-tabs, .tabs").first();
            if (isActorPage) mount = $(".toolbar, .section-addition").filter(":last");
            if (pageUrl.pathname.includes("advanced_search")) mount = target?.length ? target : $("h2.section-title");
            const initialSort = this.activeSortMethod();
            const sortTitle = `当前排序方式: ${LIST_SORT_LABELS[/** @type {keyof typeof LIST_SORT_LABELS} */ (initialSort)] ?? "默认"}`;
            const suppressSort = this.sortController?.isRestrictedContext?.() ?? (pageUrl.href.includes("/search?q") || pageUrl.pathname.includes("/search/") || pageUrl.pathname.includes("/users/"));
            const actorActions = isActorPage && hasBlacklist
                ? `<button type="button" id="addBlacklistBtn" class="jhs-btn ${blacklistClass}" data-tip="${blacklistTip}"><span>${blacklistLabel}</span></button><button type="button" id="filterAllVideo" class="jhs-btn jhs-btn--filter" data-tip="屏蔽当前分类的影片"><span>批量屏蔽</span></button>`
                : "";
            const batchActions = hasList
                ? `<button type="button" id="favoriteAllVideo" class="jhs-btn jhs-btn--fav" data-tip="${this.getBatchActionTip("favorite")}"><span>批量收藏</span></button><button type="button" id="hasDownAllVideo" class="jhs-btn jhs-btn--down" data-tip="${this.getBatchActionTip("download")}"><span>批量标记已下载</span></button><button type="button" id="hasWatchAllVideo" class="jhs-btn jhs-btn--watch">批量标记已观看</button>`
                : "";
            const tagAction = isTagPage && hasBlacklist ? '<button type="button" id="addBlacklistBtn" class="jhs-btn jhs-btn--filter"><span>加入黑名单</span></button>' : "";
            const newVideoAction = hasNewVideo ? '<button type="button" id="newVideoBtn" class="jhs-btn jhs-btn--secondary"><span>新作品检测 (<span id="newVideoCount">0</span>)</span></button>' : "";
            const blacklistAction = hasBlacklist ? '<button type="button" id="blacklistBtn" class="jhs-btn jhs-btn--secondary"><span>演员黑名单</span></button>' : "";
            const sortAction = suppressSort || !this.supportsSorting() ? "" : this.sortMenuHtml(initialSort, sortTitle);
            mount.append(`<div class="jhs-list-btn-row"><button type="button" id="waitCheckBtn" class="jhs-btn jhs-btn--secondary"><span>打开待鉴定</span></button>${actorActions}${batchActions}${tagAction}</div><div class="jhs-list-btn-row">${newVideoAction}${blacklistAction}${sortAction}</div>`);
            if (isTagPage && hasBlacklist) this.bindTagBlacklistState(scope);
        } else {
            const initialSort = this.activeSortMethod();
            const actorActions = isActorPage && hasBlacklist
                ? `<button type="button" id="addBlacklistBtn" class="jhs-btn ${blacklistClass}" data-tip="${blacklistTip}"><span>${blacklistLabel}</span></button><button type="button" id="filterAllVideo" class="jhs-btn jhs-btn--filter" data-tip="屏蔽当前分类的影片"><span>批量屏蔽</span></button>`
                : "";
            const batchActions = hasList
                ? `<button type="button" id="favoriteAllVideo" class="jhs-btn jhs-btn--fav" data-tip="${this.getBatchActionTip("favorite")}"><span>批量收藏</span></button><button type="button" id="hasDownAllVideo" class="jhs-btn jhs-btn--down" data-tip="${this.getBatchActionTip("download")}"><span>批量标记已下载</span></button><button type="button" id="hasWatchAllVideo" class="jhs-btn jhs-btn--watch">批量标记已观看</button>`
                : "";
            const blacklistAction = hasBlacklist ? '<button type="button" id="blacklistBtn" class="jhs-btn jhs-btn--secondary"><span>演员黑名单</span></button>' : "";
            const sortAction = this.supportsSorting() && !this.sortController?.isRestrictedContext?.() ? this.sortMenuHtml(initialSort) : "";
            $(".masonry").parent().prepend(`<div class="jhs-list-btn-row"><button type="button" id="waitCheckBtn" class="jhs-btn jhs-btn--secondary"><span>打开待鉴定</span></button>${actorActions}${batchActions}${blacklistAction}${sortAction}</div>`);
        }

        $("#waitCheckBtn > span").text("开始鉴定");
        const newVideoCount = $("#newVideoCount").detach(), newVideoLabel = $("#newVideoBtn > span");
        if (newVideoLabel.length) newVideoLabel.empty().append(this.document.createTextNode("新作品 ("), newVideoCount, this.document.createTextNode(")"));
    }

    async readBlacklist() {
        const value = await this.storage.get("blacklist");
        return Array.isArray(value) ? value : [];
    }

    /** @param {unknown} starId */
    async isBlacklisted(starId) {
        return (await this.readBlacklist()).some((/** @type {BlacklistRecord} */ item) => item.starId === starId);
    }

    /** @param {LifecycleScope} scope */
    bindTagBlacklistState(scope) {
        const tagEl = this.document.querySelector("#jhs-check-tag"), MutationObserverType = this.window.MutationObserver;
        if (!this.document.body || !tagEl || !MutationObserverType) return;
        const update = async () => {
            const button = this.$("#addBlacklistBtn"), tag = this.$("#jhs-check-tag").text().trim();
            if (!tag || scope.disposed) return false;
            button.attr("data-tip", "屏蔽此分类及其后续影片");
            const blacklisted = await this.isBlacklisted(`no-${tag}`);
            if (scope.disposed || this.$("#jhs-check-tag").text().trim() !== tag) return false;
            if (blacklisted) button.attr("data-tip", "从当前页开始补齐历史作品").addClass("jhs-btn--muted").removeClass("jhs-btn--filter").find("span").text("已加入黑名单");
            return true;
        };
        const observer = new MutationObserverType(() => {
            void update().then((ready) => ready && scope.releaseObserver(observer)).catch((error) => this.recordError("分类黑名单状态读取失败", error));
        });
        observer.observe(tagEl, { childList: true, characterData: true, subtree: true });
        scope.ownObserver(observer);
        void update().then((ready) => ready && scope.releaseObserver(observer)).catch((error) => this.recordError("分类黑名单状态读取失败", error));
    }

    /** @param {unknown} method @param {string} [title] */
    sortMenuHtml(method, title = SORT_HINT) {
        const labels = this.hostAdapter.site === "javbus" ? { default: "默认", date: "时间" } : LIST_SORT_LABELS;
        const key = typeof method === "string" && method in labels ? /** @type {keyof typeof labels} */ (method) : "default";
        const current = labels[key];
        return `<div class="jhs-sort-control"><button type="button" id="sort-toggle-btn" class="jhs-btn jhs-btn--secondary" aria-haspopup="menu" aria-expanded="false" title="${title}"><span id="jhs-sort-current">${current}</span>${getIcon("chevron-down")}</button><div class="jhs-popover jhs-sort-menu" role="menu" aria-label="排序方式">${Object.entries(labels).map(([value, label]) => `<button type="button" class="jhs-btn jhs-btn--ghost jhs-sort-option" role="menuitemradio" aria-checked="${value === method}" data-sort-method="${value}" tabindex="-1">${label}</button>`).join("")}</div></div>`;
    }

    bindEvent() {
        const $ = this.$;
        $("#waitCheckBtn").on("click.jhsListActions", () => {
            void this.openWaitCheck().catch((error) => this.recordError("待鉴定列表打开失败", error));
        });
        $("#newVideoBtn").on("click.jhsListActions", () => {
            const opening = this.openNewVideo?.();
            void Promise.resolve(opening).catch((error) => this.recordError("新作品工作区打开失败", error));
        });
        $("#blacklistBtn").on("click.jhsListActions", () => this.blacklist?.openBlacklistDialog?.());
        this.bindSortMenu();
        $("#addBlacklistBtn").on("click.jhsListActions", (/** @type {any} */ event) => {
            void this.executePageAction("blacklist-add", event).catch((error) => this.recordError("加入黑名单失败", error));
        });
        for (const [selector, action] of [["#filterAllVideo", "batch-block"], ["#favoriteAllVideo", "batch-favorite"], ["#hasDownAllVideo", "batch-downloaded"], ["#hasWatchAllVideo", "batch-watched"]]) {
            $(selector).on("click.jhsListActions", () => { void this.executePageAction(action).catch(error => this.recordError("批量操作失败", error)); });
        }
    }

    /** The Feature owns availability; every surface executes these same actions. */
    async getPageActions() {
        if (this.disposed || this.scope.disposed) return [];
        const actor = this.hostAdapter.isActorPage();
        const tag = this.hostAdapter.isTagPage();
        const busy = isBatchRunActive();
        const actions = [];
        if (this.list) actions.push(
            { id: "batch-favorite", label: "批量收藏", group: "batch", enabled: !busy },
            { id: "batch-downloaded", label: "批量标记已下载", group: "batch", enabled: !busy },
            { id: "batch-watched", label: "批量标记已观看", group: "batch", enabled: !busy },
        );
        if (actor && this.blacklist) actions.push({ id: "batch-block", label: "批量屏蔽", group: "batch", enabled: !busy });
        if ((actor || tag) && this.blacklist) {
            const info = await this.blacklist.getActressPageInfo?.() ?? {};
            const added = await this.isBlacklisted(info.starId);
            actions.push({ id: "blacklist-add", label: added ? "补齐历史屏蔽" : "加入黑名单", group: "context", enabled: !busy });
        }
        return this.disposed || this.scope.disposed ? [] : actions.map(action => ({ ...action, enabled: !isBatchRunActive() }));
    }

    /** @param {string} action @param {any} [event] */
    async executePageAction(action, event = null) {
        const available = (await this.getPageActions()).find(item => item.id === action);
        if (!available?.enabled || this.disposed || this.scope.disposed || isBatchRunActive()) return;
        if (action === "blacklist-add") return this.blacklist?.addBlacklist?.(event);
        if (action === "batch-block") {
            const name = this.getActorName();
            if (!name) return this.notifications.error("获取演员名称失败");
            return this.runBatch(d, "批量屏蔽失败", { kind: "actor", displayName: name, recordName: name });
        }
        const batchScope = this.buildBatchScope();
        if (batchScope.kind === "actor") {
            const info = await this.blacklist?.getActressPageInfo?.() ?? this.list?.getActressPageInfo?.() ?? {};
            batchScope.displayName = batchScope.recordName = info.name || this.getActorName();
            if (this.disposed || this.scope.disposed) return;
        }
        return this.runBatch(action === "batch-favorite" ? h : action === "batch-watched" ? p : g, "批量列表操作失败", batchScope);
    }

    /** @param {string} flag @param {string} [errorMessage] @param {{kind?: "actor" | "search", displayName?: string, recordName?: string}} [batchScope] */
    async runBatch(flag, errorMessage = "批量列表操作失败", batchScope = /** @type {{kind?: "actor" | "search", displayName?: string, recordName?: string}} */ (this.buildBatchScope())) {
        try {
            if (this.batchController) await this.batchController.run(batchScope, flag);
            else await this.list?.batchSaveAllVideos?.(batchScope, flag);
        }
        catch (error) { this.recordError(errorMessage, error); }
    }

    /** Shared by the desktop popover and the FAB submenu. @param {any} menu @param {() => void} close */
    renderFilterPresets(menu, close) {
        menu.find(".jhs-list-presets").remove();
        if (this.disposed || !this.list || !this.settings.update) return;
        const presets = readListPresets(this.settings.snapshot().listFilterPresets);
        const canSort = !this.sortUnavailableReason();
        /** @type {ListPreset} */
        const current = { filter: normalizeQuickFilterKey(this.list.activeQuickFilter), sort: canSort ? this.activeSortMethod() : "default" };
        const group = this.$('<div class="jhs-list-presets" role="group" aria-label="常用筛选"></div>');
        const label = (/** @type {ListPreset} */ preset) => `${QUICK_FILTER_LABELS[preset.filter]} · ${LIST_SORT_LABELS[preset.sort]}`;
        const same = (/** @type {ListPreset} */ a, /** @type {ListPreset} */ b) => a.filter === b.filter && a.sort === b.sort;
        const button = (/** @type {string} */ title, /** @type {() => Promise<void>} */ run) => this.$('<button type="button" class="jhs-btn jhs-btn--ghost" role="menuitem" tabindex="-1"></button>')
            .text(title).on("click", async (/** @type {MouseEvent} */ event) => {
                event.stopPropagation();
                if (this.disposed || this.scope.disposed) return;
                close();
                try { await run(); }
                catch (error) {
                    if (this.scope.disposed) return;
                    this.recordError("常用筛选操作失败", error);
                    this.notifications.error("常用筛选操作失败，请重试");
                }
            });
        const save = async (/** @type {ListPreset} */ preset, remove = false) => {
            await this.settings.update((/** @type {Record<string, unknown>} */ draft) => {
                const items = readListPresets(draft.listFilterPresets).filter(item => !same(item, preset));
                if (!remove) items.unshift(preset);
                draft.listFilterPresets = items;
            });
            if (!this.scope.disposed) this.notifications.info(`${remove ? "已移除" : "已保存"}常用筛选「${label(preset)}」`);
        };
        if (!presets.some(item => same(item, current))) {
            group.append(button("保存当前筛选与排序", () => save(current)).attr({ "data-jhs-preset": "save", title: label(current) }));
        }
        for (const preset of presets) {
            if (preset.sort !== "default" && (!canSort || this.sortController?.supportsMethod?.(preset.sort) === false)) continue;
            const apply = button(label(preset), async () => {
                const revision = ++this.sortSelectionRevision, filterRevision = this.list.filterRevision;
                // An earlier write can still change the current method. Queue the reset behind it.
                if (canSort && (this.pendingSorts || preset.sort !== this.activeSortMethod() || preset.sort !== "default")) await this.selectSortMethod(preset.sort);
                if (this.scope.disposed || revision !== this.sortSelectionRevision) return;
                await this.syncSortUi(false);
                if (!this.scope.disposed && revision === this.sortSelectionRevision && filterRevision === this.list.filterRevision) await this.list.setQuickFilter(preset.filter);
            }).attr("data-jhs-preset", "apply");
            const remove = button("移除", () => save(preset, true)).attr({ "data-jhs-preset": "remove", "aria-label": `移除常用筛选 ${label(preset)}` });
            group.append(this.$('<div class="jhs-list-preset"></div>').append(apply, remove));
        }
        menu.find(".jhs-filter-menu__separator").first().after(group.append('<div class="jhs-filter-menu__separator" role="separator"></div>'));
    }

    /** Bind the sort popover's pointer and keyboard controls. */
    bindSortMenu() {
        const $ = this.$, control = $(".jhs-sort-control");
        if (!control.length) return;
        const toggle = control.find("#sort-toggle-btn"), menu = control.find(".jhs-sort-menu");
        const popover = new OwnedPopover(toggle[0], menu[0]);
        this.scope.addCleanup(() => popover.close());
        const close = (focus = false) => popover.close(focus);
        toggle.on("click.jhsListActions", (/** @type {any} */ event) => {
            event.preventDefault();
            event.stopPropagation();
            if (popover.opened) close();
            else popover.open(menu.find('[aria-checked="true"]')[0]);
        });
        menu.on("click.jhsListActions", ".jhs-sort-option", async (/** @type {any} */ event) => {
            const item = $(event.currentTarget), method = item.data("sort-method");
            const revision = ++this.sortSelectionRevision;
            menu.find(".jhs-sort-option").attr("aria-checked", "false");
            item.attr("aria-checked", "true");
            $("#jhs-sort-current").text(item.text());
            close(true);
            try {
                await this.selectSortMethod(method);
                if (!this.disposed && revision === this.sortSelectionRevision) await this.syncSortUi(false);
            }
            catch (error) {
                if (this.disposed || revision !== this.sortSelectionRevision) return;
                await this.syncSortUi(false);
                this.recordError("排序设置保存失败，已恢复", error);
                this.notifications.error("排序设置保存失败，已恢复原设置");
            }
        }).on("keydown.jhsListActions", ".jhs-sort-option", (/** @type {any} */ event) => {
            const items = menu.find(".jhs-sort-option"), index = items.index(event.currentTarget);
            if (event.key === "Escape") { event.preventDefault(); close(true); return; }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
            items.eq(next).trigger("focus");
        });

    }

    /** @param {string} [methodOverride] @param {{force?: boolean}} [options] */
    sortItems(methodOverride, options) { return this.sortController?.sortItems?.(methodOverride, options); }
    isHitShowPage() { return this.hostAdapter.getPageContext?.()?.kind === "playback-ranking"; }
    isOwnedRankingPage() { return this.sortController?.isOwnedRankingPage?.() ?? false; }
    isExternalFc2CatalogPage() { return this.sortController?.isExternalFc2CatalogPage?.() ?? false; }

    /** @param {"favorite" | "download"} action */
    getBatchActionTip(action) {
        const page = this.isOwnedRankingPage() ? "当前榜单页面" : this.isExternalFc2CatalogPage() ? "当前片库页面" : "当前搜索全部分页";
        return action === "favorite" ? `收藏${page}中符合当前筛选的影片` : `标记${page}中符合当前筛选的影片为已下载`;
    }

    activeSortMethod() { return this.sortController?.activeSortMethod?.() ?? "default"; }
    /** @param {string} method */
    async selectSortMethod(method) {
        this.pendingSorts++;
        try { return await this.sortController?.selectSortMethod?.(method); }
        finally { this.pendingSorts--; }
    }
    isFc2ListPage() { return this.sortController?.isFc2ListPage?.() ?? false; }
    supportsSorting() { return this.sortController?.supportsSorting?.() ?? true; }
    sortUnavailableReason() {
        if (!this.supportsSorting() || this.sortController?.isRestrictedContext?.()) return "当前列表不支持排序";
        return "";
    }
    sortHint() { return this.sortController?.sortsLoadedOnly?.() ? WATERFALL_SORT_HINT : SORT_HINT; }
    supportsLiveSorting() { return this.sortController?.supportsLiveSorting?.() ?? false; }

    getActorName() { return this.hostAdapter.readActorProfile()?.name ?? ""; }

    /** @returns {{kind: "actor" | "search", displayName: string, recordName: string}} */
    buildBatchScope() {
        if (!this.hostAdapter.isActorPage()) {
            const displayName = this.isOwnedRankingPage() ? "当前榜单页面" : this.isExternalFc2CatalogPage() ? "当前片库页面" : "当前搜索条件";
            return { kind: "search", displayName, recordName: "" };
        }
        const info = this.blacklist?.getActressPageInfo?.() ?? this.list?.getActressPageInfo?.() ?? {};
        return { kind: "actor", displayName: info.name || "", recordName: info.name || "" };
    }

    /** @param {any} item @param {boolean} [visited] @returns {string | null} */
    reviewIdentity(item, visited = false) {
        if (!item[0].isConnected || (!visited && !isCardVisible(item[0]))) return null;
        try {
            const flags = normalizeStateFlags(JSON.parse(item.attr("data-jhs-flags") || "{}"));
            if ((!visited && hasAnyState(flags)) || isHardHidden(flags, JSON.parse(item.attr("data-jhs-visibility") || "{}"))) return null;
            const identity = this.list.findCarNumAndHref(item);
            if (!identity?.aHref || !getMovieStateEligibility(identity).eligible || identity.carNum.includes("FC2-")) return null;
            const origin = this.hostAdapter.location.origin;
            const destination = new URL(identity.aHref, origin);
            if (destination.origin !== origin || !/^https?:$/.test(destination.protocol)) return null;
            return identity.carNum;
        } catch (error) {
            this.recordError("跳过无效的待鉴定项", error);
            return null;
        }
    }

    async openWaitCheck() {
        if (this.disposed || this.scope.disposed || this.reviewScope) return;
        const selectors = (this.hostAdapter.getLiveListSelectors?.() ?? this.hostAdapter.getListSelectors?.()) ?? this.list?.getSelector?.();
        if (!this.list || !selectors?.itemSelector) return this.notifications.info("列表功能已禁用");
        const requested = Number(this.settings.snapshot().waitCheckCount);
        let limit = Number.isInteger(requested) && requested > 0 ? Math.min(20, requested) : 5;
        const cards = this.$(selectors.itemSelector).toArray().values(), seen = new Set();
        /** @type {Array<{item: any, key: string, visited: boolean}>} */
        const queue = [];
        const refill = () => {
            while (queue.length < limit) {
                const next = cards.next();
                if (next.done) break;
                const item = this.$(next.value), key = this.reviewIdentity(item);
                if (!key || seen.has(key)) continue;
                seen.add(key);
                queue.push({ item, key, visited: false });
            }
        };
        refill();
        const scope = this.reviewScope = createChildScope(this.scope, "list:review");
        const caller = this.document.activeElement;
        scope.addCleanup(() => {
            this.reviewScope = null;
            const trigger = caller?.isConnected && caller !== this.document.body ? caller : this.document.getElementById("waitCheckBtn");
            if (trigger && "focus" in trigger && typeof trigger.focus === "function") trigger.focus({ preventScroll: true });
        });
        let index = 0, opened = false;
        /** @param {"previous" | "next" | "skip" | "finish" | "start"} action */
        const move = async action => {
            if (scope.disposed) return;
            if (action === "finish") return scope.dispose();
            if (action === "skip") { queue.splice(index, 1); limit--; }
            else if (action === "previous") index--;
            else if (action === "next") index++;
            while (!scope.disposed && queue[index]) {
                const entry = queue[index];
                if (entry.key === this.reviewIdentity(entry.item, entry.visited)) {
                    const step = { position: index + 1, total: queue.length, signal: scope.signal, onEnd: move };
                    try {
                        const result = await this.list.openMovieDetail(entry.item, { autoplay: true, newTab: false, step });
                        if (result !== false) { entry.visited = opened = true; return; }
                    } catch (error) { this.recordError("打开待鉴定详情失败", error); }
                }
                queue.splice(index, 1);
                refill();
                if (action === "previous" && index > 0) index--;
            }
            if (!scope.disposed && !opened) this.notifications.info("暂无待鉴定影片");
            scope.dispose();
        };
        await move("start");
    }
}
