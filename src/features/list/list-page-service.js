// @ts-check
import { FAVORITE_ACTRESS_HIGHLIGHT_SETTING_KEYS } from "../../core/favorite-actress-highlight.js";
import { normalizeCarNum } from "../../core/constants.js";
import { PRIMARY_QUICK_FILTERS, QUICK_FILTER_LABELS, SECONDARY_QUICK_FILTERS, normalizeQuickFilterKey } from "../../core/list-filters.js";
import { requestHostPage } from "../../core/host-page-request.js";
import { readListItem } from "../../core/list-item-reader.js";

const LIST_EFFECT_KEYS = new Set(["tagPosition", "defaultQuickFilterTab", ...FAVORITE_ACTRESS_HIGHLIGHT_SETTING_KEYS]);

export class ListPageService {
    /** Exposes the List Feature's filter vocabulary to compatible UI surfaces. */
    getQuickFilterCatalog() {
        return Object.freeze({
            primary: PRIMARY_QUICK_FILTERS,
            secondary: SECONDARY_QUICK_FILTERS,
            labels: QUICK_FILTER_LABELS,
            normalize: normalizeQuickFilterKey,
        });
    }
    async initCss() {
        return `<style>.status-tag .tag{color:inherit!important}.jhs-quick-filter{display:flex;align-items:center;gap:var(--jhs-space-1);min-width:0}.jhs-quick-filter__more{position:relative}.jhs-quick-filter__menu{min-width:190px}.jhs-filter-menu__separator{height:1px;margin:var(--jhs-space-1) 0;background:var(--jhs-border)}</style>`;
    }
    /** @param {{runtimeServices?: Record<string, any>, refreshHistory?: () => Promise<unknown>, controllers?: Record<string, any>, readTranslation?: () => any}} [options] */
    constructor(options = {}) {
        this.runtimeServices = Object.freeze({ ...options.runtimeServices });
        this.logger = this.runtimeServices.logger ?? console;
        this.refreshHistory = options.refreshHistory;
        this.controllers = options.controllers ?? {};
        this.readTranslation = options.readTranslation ?? (() => null);
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
        this.activeQuickFilter = "waitCheck";
        this.listGeneration = 0;
        this.filterRevision = 0;
        this.stateRefreshReady = true;
        this.stateRefreshDisposed = false;
        /** @type {Set<string>} */ this.pendingStateCarNums = new Set();
        /** @type {string | null} */ this.pendingStateTransactionId = null;
        /** @type {Promise<boolean> | null} */ this.stateRefreshPromise = null;
        /** @type {import("./list-item-index.js").ListItemIndex | null} */ this.listItemIndex = null;
        /** @type {import("./list-batch-controller.js").ListBatchController | null} */ this.listBatchController = null;
        /** @type {import("./list-filter-context.js").ListFilterContextProvider | null} */ this.filterContextProvider = null;
        /** @type {import("./list-card-state-presenter.js").ListCardStatePresenter | null} */ this.cardStatePresenter = null;
    }
    get featureListHoverPreviewAdapter() { return this.controllers.hoverPreview; }
    get featureListTagExpansionAdapter() { return this.controllers.tagExpansion; }
    get featureListNavigationAdapter() { return this.controllers.navigation; }
    get featureCoverButtonAdapter() { return this.controllers.coverButtons; }
    getName() {
        return "ListPagePlugin";
    }
    getSelector() {
        const host = this.getRuntimeService("host");
        return host.getLiveListSelectors?.() ?? host.getListSelectors();
    }
    /** @param {string} name */
    getRuntimeService(name) {
        const service = this.runtimeServices[name];
        if (service === undefined) throw new Error(`List compatibility service is unavailable: ${name}`);
        return service;
    }
    getCoverButtonCapability() {
        return Object.freeze({
            getSelector: () => this.getRuntimeService("host").getCardEnhancementSelectors?.() ?? this.getSelector(),
            isMovieListItem: (/** @type {Element} */ element) => this.getRuntimeService("host").isMovieListItem(element),
            findCarNumAndHref: (/** @type {any} */ item) => this.findCarNumAndHref(item),
            parseActressName: (/** @type {string} */ url, /** @type {import("../../core/lifecycle-scope.js").LifecycleScope | undefined} */ scope = undefined) => this.parseActressName(url, scope),
        });
    }
    getAutoPageCapability() {
        return Object.freeze({
            getVisibilitySnapshot: () => this.controllers.items?.getVisibilitySnapshot?.() ?? null,
        });
    }
    /** Update the compatibility filter value and invalidate pending list generations. */
    /** @param {unknown} filter */
    beginQuickFilterTransition(filter) {
        this.filterRevision += 1;
        this.activeQuickFilter = normalizeQuickFilterKey(filter);
        this.recordListPhase("setQuickFilter");
    }
    /** @param {import("../../features/list/list-card-state-presenter.js").ListCardStatePresenter} presenter */
    attachCardStatePresenter(presenter) {
        this.cardStatePresenter = presenter;
        return () => { if (this.cardStatePresenter === presenter) this.cardStatePresenter = null; };
    }
    /** @param {import("../../features/list/list-filter-context.js").ListFilterContextProvider} provider */
    attachFilterContextProvider(provider) {
        this.filterContextProvider = provider;
        return () => {
            if (this.filterContextProvider !== provider) return;
            this.filterContextProvider = null;
        };
    }
    /** @param {{scope: import("../../core/lifecycle-scope.js").LifecycleScope, itemIndex?: import("./list-item-index.js").ListItemIndex, batchController?: import("./list-batch-controller.js").ListBatchController}} options */
    handle({ scope, itemIndex, batchController }) {
        this.listItemIndex = itemIndex ?? null;
        this.listBatchController = batchController ?? null;
        let lastSyncRefresh = "";
        const refreshAll = async (/** @type {any} */ payload = {}, /** @type {string} */ type = "") => {
                // 6.5 收敛：settings-changed 只对列表判定相关 key 全量刷新；主题/Preview/截图/布局
                // 等由各自 Feature 精确处理，不再触发 doFilter/applyVisibility/History setData。
                if (type === "new-video-changed" && payload?.reason === "favorite-profile-backfill") return;
                if (payload.notificationId && payload.notificationId === lastSyncRefresh) return;
                const changedNames = /** @type {string[] | undefined} */ (payload?.changedNames);
                if (changedNames && (!payload.changedDomains || payload.changedDomains.every((/** @type {string} */ key) => key === "setting")) && !changedNames.some((name) => LIST_EFFECT_KEYS.has(name))) return;
                await this.requestListRefresh({ reason: "event-refresh", full: true });
                if (payload.notificationId) lastSyncRefresh = payload.notificationId;
        };
        const events = this.getRuntimeService("events");
        [ "legacy-refresh", "blacklist-rules-changed", "filter-rules-changed", "settings-changed", "new-video-changed", "actress-changed" ].forEach((type => scope.addCleanup(events.on(type, (/** @type {any} */ payload) => refreshAll(payload, type))))),
        scope.addCleanup(events.on("car-state-changed", (async (/** @type {any} */ payload, /** @type {any} */ event) => {
            if (payload.notificationId && payload.notificationId === lastSyncRefresh) return;
            const full = Boolean(payload.scope === "all" || !Array.isArray(payload.carNums)
                || payload.changedDomains?.some((/** @type {string} */ key) => ["setting", "blacklist", "blacklist_car_list", "filter_keyword_title", "favorite_actresses"].includes(key)));
            const refreshed = full ? await this.requestListRefresh({ reason: "car-state-changed", full: true }) : await this.refreshCarNums(payload.carNums, event?.originId === events.originId ? payload.transactionId : null);
            if (!full && refreshed !== false) {
                const update = this.refreshHistory?.();
                update?.catch?.((/** @type {unknown} */ error) => this.logger.error("鉴定记录刷新失败", error));
            }
            if (payload.notificationId) lastSyncRefresh = payload.notificationId;
        })));
        scope.addCleanup(() => {
            this.stateRefreshDisposed = true;
            this.pendingStateCarNums.clear();
            this.advanceListGeneration();
            this.listItemIndex = null;
            this.listBatchController = null;
        });
    }
    /** @returns {string} */
    advanceListGeneration() {
        this.listGeneration += 1;
        return this.captureListRevision();
    }
    /** @returns {string} */
    captureListRevision() {
        return `${this.listGeneration}:${this.filterRevision}`;
    }
    /** @param {string} revision */
    isCurrentListGeneration(revision) {
        return revision === this.captureListRevision();
    }
    /** @param {string} phase @param {number | null} [itemCount] */
    recordListPhase(phase, itemCount = null) {
        this.runtimeServices.diagnostics?.recordWork?.(`list.${phase}`, itemCount ?? 0);
        const diagnostics = /** @type {any} */ (globalThis).__jhsBrowserDiagnostics;
        if (!diagnostics) return;
        const phases = diagnostics.listPhases ||= [];
        const count = itemCount ?? this.controllers.items?.getBoundItemCount?.() ?? $(this.getSelector().itemSelector).length;
        phases.push({ phase, generation: this.listGeneration, filterRevision: this.filterRevision, activeQuickFilter: this.activeQuickFilter || "waitCheck", itemCount: count });
        phases.length > 200 && phases.splice(0, phases.length - 200);
    }
    /** @param {{stateOnly?: boolean, transactionId?: string | null, carNums?: string[]}} [options] */
    invalidateListRefreshContext({ stateOnly = false, transactionId = null, carNums = [] } = {}) {
        if (stateOnly && this.filterContextProvider) {
            const state = this.getRuntimeService("state");
            const readCommitted = transactionId ? () => state.getCommittedListSnapshot?.(transactionId, carNums) : null;
            this.filterContextProvider.invalidateState(readCommitted);
        } else this.filterContextProvider?.invalidate();
    }
    /** @param {{items?: Element[] | null, reason?: string, full?: boolean, visibilityOnly?: boolean}} [options] */
    requestListRefresh(options = {}) {
        return this.controllers.refresh?.request(options) ?? Promise.resolve(false);
    }
    /** Broadcast and parent-close notices share one serial queue; only a new pass invalidates its snapshot. */
    /** @param {unknown[]} carNums @param {string | null} [transactionId] */
    refreshCarNums(carNums, transactionId = null) {
        if (this.stateRefreshDisposed) return Promise.resolve(false);
        for (const value of carNums) { const key = normalizeCarNum(value); if (key) this.pendingStateCarNums.add(key); }
        if (carNums.length) this.pendingStateTransactionId = transactionId;
        if (!this.stateRefreshReady) return Promise.resolve(false);
        if (this.stateRefreshPromise) return this.stateRefreshPromise;
        const run = async () => {
            while (this.pendingStateCarNums.size && !this.stateRefreshDisposed) {
                const keys = [...this.pendingStateCarNums], transactionId = this.pendingStateTransactionId; this.pendingStateCarNums.clear();
                this.pendingStateTransactionId = null;
                this.invalidateListRefreshContext({ stateOnly: true, transactionId, carNums: keys });
                let items = this.getIndexedItems(keys);
                if (!items.length || keys.some(key => !this.getIndexedItems([key]).length)) {
                    this.rebuildItemIndex();
                    items = this.getIndexedItems(keys);
                }
                if (items.length) await this.requestListRefresh({ items, reason: "car-state-changed", full: false });
            }
            return !this.stateRefreshDisposed;
        };
        this.stateRefreshPromise = Promise.resolve().then(run).finally(() => {
            this.stateRefreshPromise = null;
            if (this.pendingStateCarNums.size && !this.stateRefreshDisposed) void this.refreshCarNums([]).catch(error => this.logger.error("列表状态补刷失败", error));
        });
        return this.stateRefreshPromise;
    }
    rebuildItemIndex() {
        const items = $(this.getSelector().itemSelector).toArray();
        this.listItemIndex?.rebuild(items);
        this.recordListPhase("rebuildItemIndex", items.length);
    }
    /** @param {unknown[]} carNums */
    getIndexedItems(carNums) { return this.listItemIndex?.get(carNums) ?? []; }

    /** @param {unknown} filter @param {{syncUi?: boolean}} [options] */
    setQuickFilter(filter, options) { return this.controllers.items?.setQuickFilter(filter, options); }
    syncQuickFilterUi() { this.controllers.items?.view?.syncQuickFilterUi(this.activeQuickFilter); }

    /** @param {Element[]} items @param {string} [revision] */
    processAddedItems(items, revision) { return this.controllers.items?.processAddedItems(items, revision); }

    /** @param {string} [revision] */
    doFilter(revision = this.captureListRevision()) { return this.doFilterItems(null, revision); }
    /** @param {Element[] | null} [items] @param {string} [revision] */
    doFilterItems(items = null, revision = this.captureListRevision()) {
        return this.controllers.items?.filterListItems(items, revision);
    }
    getCurrentPageSummary() { return this.cardStatePresenter?.collectSummary(); }
    /** @param {ReturnType<import("./list-card-state-presenter.js").ListCardStatePresenter["collectSummary"]>} summary */
    publishListSummary(summary) {
        this.currentPageFilterCount = summary.debug.manualBlocked;
        this.currentPageFavoriteCount = summary.favorite;
        this.currentPageHasDownCount = summary.downloaded;
        this.currentPageHasWatchCount = summary.watched;
        this.currentPageKeywordFilterCount = summary.debug.keywordBlocked;
        this.currentPageActorFilterCount = summary.debug.actorBlocked + summary.debug.actressBlocked;
        this.currentPageWaitCheckCount = summary.pending;
        this.currentPageTotalCount = summary.total;
        return summary;
    }
    /** @param {any[]} items */
    translateListItems(items) { return this.readTranslation()?.translateListItems(items.map(item => item?.jquery ? item[0] : item)); }
    invalidateTranslations() { return this.readTranslation()?.invalidateListTranslations(); }
    revertTranslation() { return this.readTranslation()?.revertListTranslations(); }

    /**
     * Batch-mark every item matching the current quick filter across all pages.
     * 语义：全部 = 包含 hard-hidden 的真全集；其他筛选 = 全部分页中符合该筛选的项。
     * @param {{ kind?: "actor" | "search", displayName?: string, recordName?: string }} scope
     * @param {string} flag @param {{ filter?: unknown, confirm?: boolean, root?: any }} [options]
     */
    async batchSaveAllVideos(scope, flag, options = {}) {
        if (!this.listBatchController) throw new Error("List Feature 批处理控制器尚未就绪");
        return this.listBatchController.run(scope, flag, options);
    }
    bindClick() { this.controllers.contextMenu?.start(); }

    /** @param {any} item @param {{event?: MouseEvent | null, autoplay?: boolean, newTab?: boolean, step?: object}} [options] */
    openMovieDetail(item, options) { return this.controllers.navigation?.openMovieDetail(item, options) ?? false; }
    /** @param {any} item */
    findCarNumAndHref(item) {
        try { return readListItem(item); }
        catch (error) { this.runtimeServices.notifications?.error("提取番号信息失败"); throw error; }
    }

    /** @param {string} url @param {import("../../core/lifecycle-scope.js").LifecycleScope} [scope] */
    async parseActressName(url, scope) {
        const { enableSaveActressCarInfo } = await this.getRuntimeService("settings").readStoredSnapshot();
        if (enableSaveActressCarInfo !== "yes") return null;
        scope ??= await this.getRuntimeService("scope")();
        scope?.assertActive();
        const html = await requestHostPage(this.getRuntimeService("http"), url, scope);
        const host = this.getRuntimeService("host");
        return host.readMovieActressNames(new DOMParser().parseFromString(html, "text/html"), new URL(url, host.location.href).href);
    }

    /** @param {string} carNum */
    showCarNumBox(carNum) {
        const item = this.getRuntimeService("host").locateListItems().find((/** @type {Element} */ node) => $(node).find(".video-title strong").text() === carNum);
        if (item && item.getAttribute("data-hide") === "yes") $(item).show().removeAttr("data-hide");
    }
}
