// @ts-check

import { CACHE_TTL, ProviderError } from "../../core/cache-policy.js";
import { LifecycleScope, createChildScope } from "../../core/lifecycle-scope.js";
import { mountMovieVersions, VERSION_STYLES } from "../../ui/detail/movie-versions.js";
import { MagnetResultsView } from "../../ui/detail/magnet-results.js";
import { MAGNET_INSPECTION_STYLES, openMagnetInspectionDialog } from "../../ui/detail/magnet-inspection-dialog.js";
import { mapLimit } from "../../core/feature-helpers.js";
import { calcMagnetScore } from "../../core/magnet-quality.js";
import { createMovieContext } from "../../core/movie-context.js";
import { BUILT_IN_NATIVE_MAGNET_SOURCES } from "../../services/resource-settings-service.js";
import { MagnetSourceRegistry, applyMagnetRules, deduplicateMagnetResults, parseCustomMagnetResponse, parseNativeMagnets } from "../../services/magnet-source-registry.js";

/** @typedef {any} JQueryHandle */
/** @typedef {{ id: string, name: string, enabled?: boolean, applicable?: boolean, priority?: number, baseUrl?: string, search: (keyword: string, root?: JQueryHandle | Document, scope?: LifecycleScope, refreshCache?: boolean) => Promise<MagnetResult[]>, targetUrl: (keyword: string) => string, targetPage?: string, parseHtml?: Function, parseJson?: Function, url?: string }} MagnetSource */
/** @typedef {{ title: string, magnet: string, size?: string | number, date?: string, seeders?: number, tags?: string[], customTagWeight?: number, filterPenalty?: number, hidden?: boolean, _score?: any, [key: string]: any }} MagnetResult */
/** @typedef {{ id: string, name: string, enabled?: boolean, searchUrlTemplate: string, targetUrlTemplate: string, parserType?: string, [key: string]: any }} CustomSource */
/** @typedef {{ root?: JQueryHandle | Element, method?: string, body?: unknown, headers?: Record<string, string>, responseType?: string, ttlMs?: number, custom?: boolean, hosts?: string[], scope?: LifecycleScope, refreshCache?: boolean }} MagnetRequestOptions */
/** @typedef {{ movieContext?: import("../../core/movie-context.js").MovieContext, keyword?: string, root?: JQueryHandle | Element, initialEngineId?: string, requireExternal?: boolean, isActive?: () => boolean, scope?: LifecycleScope }} MagnetHubOptions */
/** @typedef {{ source: MagnetSource, status: "success" | "empty" | "error", results: MagnetResult[] }} MagnetSourceOutcome */
const allSources = { id: "all", name: "全部", targetPage: "#", targetUrl: () => "#" };
/** @typedef {MagnetSource | typeof allSources} MagnetEngine */
/** @typedef {{ generation: number, engines: MagnetEngine[], outcomes: MagnetSourceOutcome[], engineId: string, pending: boolean, isActive: () => boolean, ownerScope?: LifecycleScope, queryScope?: LifecycleScope, showHidden?: boolean, releaseQuery?: () => void, versions?: ReturnType<typeof mountMovieVersions> }} MagnetPanelState */

export const MAGNET_HUB_STYLES = `
    .jhs-magnet-dialog { padding:var(--jhs-space-4); }
    .magnet-query-status,.magnet-tags { margin-block:var(--jhs-space-1); font-size:var(--jhs-font-size-sm); }
    .magnet-container { width:100%; margin:var(--jhs-space-3) auto; color:var(--jhs-text); }
    .magnet-tabs { display:flex; align-items:center; justify-content:space-between; gap:var(--jhs-space-3); margin-bottom:var(--jhs-space-3); }
    .magnet-results { min-height:200px; overflow:hidden; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); }
    .magnet-result { min-height:68px; padding:var(--jhs-space-3) var(--jhs-space-4); border-bottom:1px solid var(--jhs-border); }
    .magnet-result:last-child { border-bottom:0; }
    .magnet-result:hover { background:var(--jhs-surface-hover); }
    .magnet-title { margin-bottom:var(--jhs-space-1); font-weight:var(--jhs-font-weight-semibold); }
    .magnet-title a { display:inline-block; max-width:100%; overflow:hidden; text-overflow:ellipsis; vertical-align:bottom; white-space:nowrap; }
    .magnet-score { margin-right:var(--jhs-space-1); cursor:help; }
    .magnet-info { display:flex; flex-wrap:wrap; gap:var(--jhs-space-1) var(--jhs-space-4); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); }
    .magnet-info,.magnet-tags { overflow-wrap:anywhere; }
    .magnet-copy { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); margin-top:var(--jhs-space-2); }
    .magnet-copy .magnet-hub-btn { min-height:var(--jhs-control-height-sm); padding-inline:var(--jhs-space-2); font-size:var(--jhs-font-size-control, var(--jhs-font-size-xs)); white-space:nowrap; }
    .magnet-copy .magnet-hub-btn.copied { border-color:transparent; background:var(--jhs-success-tint); color:var(--jhs-success-text); }
    .jhs-magnet-controls { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-3); padding:var(--jhs-space-2); }
    .jhs-magnet-controls [role="group"] { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); }
    .jhs-magnet-controls label { display:flex; align-items:center; gap:var(--jhs-space-1); min-height:var(--jhs-touch-target); cursor:pointer; }
    @media (max-width:767px) {
        .magnet-tabs { align-items:stretch; flex-direction:column; }
        .magnet-tabs__options { min-width:0; max-width:100%; overflow-x:auto; }
        .magnet-tab { flex:0 0 auto; min-height:var(--jhs-touch-target); }
        .magnet-copy .magnet-hub-btn { min-height:var(--jhs-touch-target); }
    }
    ${VERSION_STYLES}
    ${MAGNET_INSPECTION_STYLES}
`;

export class MagnetHubController {
    /** @param {{storage: any, http: any, magnet: any, resourceSettings: any, settings?: EventTarget, versionSources?: import("../../ui/detail/movie-versions.js").VersionSources, scope: LifecycleScope, site: string, jquery: (value: any) => JQueryHandle, clipboard: any, dialog?: any, ui?: any, notifications?: any, diagnostics?: any, document?: Document, window?: Window}} options */
    constructor(options) {
        this.storage = options.storage;
        this.http = options.http;
        this.magnet = options.magnet;
        this.scope = options.scope;
        this.site = options.site;
        this.jquery = options.jquery;
        this.clipboard = options.clipboard;
        this.dialog = options.dialog ?? null;
        this.ui = options.ui ?? null;
        this.notifications = options.notifications ?? null;
        this.diagnostics = options.diagnostics;
        this.document = options.document ?? globalThis.document;
        this.window = options.window ?? globalThis.window;
        this.resourceSettings = options.resourceSettings;
        this.settings = options.settings;
        this.versionSources = options.versionSources;
        /** @type {LifecycleScope | null} */ this.activeInspectionScope = null;
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
        /** @type {MagnetSourceRegistry} */ this.sourceRegistry = new MagnetSourceRegistry();
        /** @type {MagnetEngine[]} */ this.searchEngines = [];
    }
    async initializeSources() {
        const settings = this.resourceSettings, magnet = this.magnet, overrides = await settings.getBuiltInSources();
        const custom = /** @type {CustomSource[]} */ (/** @type {unknown} */ (await settings.getMagnetSources()));
        const integrationSources = magnet.getBuiltInSources(), catalog = [...BUILT_IN_NATIVE_MAGNET_SOURCES, ...integrationSources];
        const configured = (/** @type {string} */ id) => ({ ...(catalog.find((/** @type {MagnetSource} */ source) => source.id === id) || {}), ...(overrides.find((/** @type {MagnetSource} */ source) => source.id === id) || {}) });
        const externalSources = integrationSources.map(((/** @type {MagnetSource} */ source) => {
            const config = configured(source.id), baseUrl = String(config.baseUrl || source.baseUrl).replace(/\/$/, "");
            return {
                ...source, ...config,
                search: async (/** @type {string} */ keyword, /** @type {any} */ root, /** @type {LifecycleScope | undefined} */ scope, /** @type {boolean} */ refreshCache) => magnet.searchSource(source.id, keyword, { baseUrl, scope: scope ?? this.scope, refreshCache }),
                targetUrl: (/** @type {string} */ keyword) => magnet.getSourceTargetUrl(source.id, keyword, { baseUrl }),
            };
        }));
        this.sourceRegistry = new MagnetSourceRegistry([{
            name: "JavDB 本站", id: "native-javdb", applicable: this.site === "javdb", enabled: this.site === "javdb", priority: 1, search: async (/** @type {string} */ keyword, root = this.document) => parseNativeMagnets((/** @type {any} */ (root))?.jquery ? (/** @type {any} */ (root))[0] : root, "javdb"), targetUrl: () => this.window.location.href
        }, { name: "JavBus 本站", id: "native-javbus", applicable: this.site === "javbus", enabled: this.site === "javbus", priority: 2, search: async (/** @type {string} */ keyword, root = this.document) => parseNativeMagnets((/** @type {any} */ (root))?.jquery ? (/** @type {any} */ (root))[0] : root, "javbus"), targetUrl: () => this.window.location.href
        }, ...externalSources
        ].map((source => { const config = configured(source.id), applicable = source.applicable ?? true; return { ...source, ...config, enabled: applicable && (config.enabled ?? source.enabled ?? true), search: source.search, targetUrl: source.targetUrl }; })));
        custom.filter((/** @type {CustomSource} */ source) => source.enabled).forEach((/** @type {CustomSource} */ config) => this.sourceRegistry.register({ ...config, id: `custom:${config.id}`, search: (/** @type {string} */ keyword, root, scope, refreshCache) => this.searchCustomSource(config, keyword, scope, refreshCache), targetUrl: (/** @type {string} */ keyword) => config.targetUrlTemplate.replaceAll("{keyword}", encodeURIComponent(keyword)) }));
        const enabled = this.sourceRegistry.getEnabledSources().map((source => ({ ...source, targetPage: source.targetUrl("{keyword}").replace("%7Bkeyword%7D", "{keyword}") })));
        this.searchEngines = enabled.length ? [allSources, ...enabled] : [];
    }
    getName() {
        return "MagnetHubPlugin";
    }
    async initCss() {
        return MAGNET_HUB_STYLES;
    }
    /** Create a magnet surface carrying the owning movie context to offline actions. */
    /** @param {string | MagnetHubOptions} movie @param {MagnetHubOptions} [options] */
    async createMagnetHub(movie, options = {}) {
        await this.initializeSources();
        const input = typeof movie === "string" ? null : movie;
        const movieContext = typeof movie === "string" ? createMovieContext({ carNum: movie }) : input?.movieContext;
        if (!movieContext?.carNum) {
            const empty = this.jquery('<div class="magnet-container jhs-ui"></div>');
            return empty.append(this.jquery('<div class="magnet-error"></div>').text("无法确定影片身份，未加载磁力"));
        }
        const keyword = input?.keyword ?? movieContext.carNum.replace("FC2-", "");
        const root = (options.root ?? input?.root) ? this.jquery(options.root ?? input?.root) : this.jquery(this.document), engines = this.searchEngines.filter(engine => movieContext.surface !== "list-item" || !engine.id.startsWith("native-"));
        const storage = this.storage, t = this.jquery('<div class="magnet-container jhs-ui"></div>'), n = this.jquery('<div class="magnet-tabs"></div>'), a = "jhs_magnetHub_selectedEngine", i = storage.getLocal(a);
        t.data("jhsMovieContext", movieContext);
        const o = this.jquery('<div class="jhs-segmented magnet-tabs__options" role="tablist" aria-label="磁力来源"></div>');
        if (movieContext.surface === "list-item" && !engines.some(engine => engine.id !== "all")) {
            return t.append(this.jquery('<div class="magnet-error" role="status"></div>').text("尚未启用第三方资源来源，本站资源请进入详情查看"));
        }
        const initialEngine = engines.find((engine => engine.id === (options.initialEngineId ?? input?.initialEngineId ?? i))) || engines[0];
        if (!initialEngine) return t.append(this.jquery('<div class="magnet-error"></div>').text("暂无可用磁力来源，请前往设置启用来源"));
        /** @type {MagnetEngine} */
        let currentEngine = initialEngine;
        engines.forEach((engine => o.append(this.jquery('<button type="button" class="jhs-segmented__item magnet-tab" role="tab" aria-selected="false" tabindex="-1"></button>').attr("data-engine", engine.id).text(engine.name).toggleClass("active", engine.id === currentEngine.id))));
        const target = this.jquery('<a class="jhs-btn jhs-btn--ghost" data-jhs-role="magnet-target" target="_blank" rel="noopener noreferrer">原网页</a>').attr("href", (currentEngine.targetPage || "#").replace("{keyword}", encodeURIComponent(keyword))).toggle("all" !== currentEngine.id);
        const controls = this.jquery('<div class="jhs-toolbar"></div>');
        const refresh = this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary">刷新</button>').attr("title", "跳过缓存重新查询");
        const reveal = this.jquery('<button type="button" class="jhs-btn jhs-btn--ghost" aria-pressed="false">显示被过滤项</button>');
        controls.append(target, refresh, reveal);
        n.append(o), n.append(controls),
        o.find(".magnet-tab.active").attr({ "aria-selected": "true", tabindex: "0" }),
        t.append(n);
        const r = this.jquery('<div class="magnet-results" aria-live="polite"></div>');
        const parent = options.scope ?? input?.scope;
        if (parent?.disposed || this.scope?.disposed) return t;
        const owner = parent ? createChildScope(parent, "magnet-panel") : undefined;
        if (owner && this.scope) owner.addCleanup(this.scope.addCleanup(() => owner.dispose()));
        /** @type {MagnetPanelState} */
        const state = { generation: 0, engines, outcomes: [], engineId: "", pending: false, ownerScope: owner, isActive: options.isActive ?? input?.isActive ?? (() => root[0]?.isConnected !== false) };
        r.data("jhsMagnetPanel", state);
        if (!state.isActive()) { owner?.dispose(); return t; }
        owner?.addCleanup(() => { state.generation++; state.queryScope?.dispose(); state.releaseQuery?.(); });
        if (owner && this.versionSources) {
            state.versions = mountMovieVersions(t[0], movieContext, this.versionSources, owner, {
                onChange: compare => {
                    r.data("compareVersion", compare);
                    r.data("jhsMagnetView")?.updateVersionNotes(compare);
                },
            });
        }
        if (owner && this.settings && !owner.disposed && !this.scope.disposed) {
            owner.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
                const names = event.detail?.names;
                if (!state.isActive() || !(names?.includes("enable123Offline") || names?.includes("enable115Offline"))) return;
                r.data("jhsMagnetView")?.setOfflineEnabled(...this.offlineAvailability());
            });
        }
        refresh.on("click", () => void this.searchEngine(r, currentEngine, keyword, root, { refreshCache: true }));
        reveal.on("click", () => {
            state.showHidden = !state.showHidden;
            reveal.attr("aria-pressed", String(state.showHidden)).text(state.showHidden ? "恢复过滤" : "显示被过滤项");
            void this.searchEngine(r, currentEngine, keyword, root, { reuse: state.outcomes.length > 0 && !state.pending });
        });
        /** @param {string} id @param {boolean} [remember] @param {boolean} [requireExternal] */
        const selectEngine = (id, remember = false, requireExternal = false) => {
            const engine = engines.find((candidate => candidate.id === id));
            if (!engine || !state.isActive() || this.scope?.disposed) return;
            currentEngine = engine;
            t.find('[data-jhs-role="magnet-target"]').attr("href", engine.targetUrl(keyword)).toggle("all" !== id);
            if (remember) storage.setLocal(a, id);
            o.find(".magnet-tab").removeClass("active").attr({ "aria-selected": "false", tabindex: "-1" });
            o.find(".magnet-tab").filter((/** @type {number} */ _, /** @type {HTMLElement} */ tab) => tab.dataset.engine === id).addClass("active").attr({ "aria-selected": "true", tabindex: "0" });
            const hasExternal = engines.some((source => source.id !== "all" && !source.id.startsWith("native-")));
            if (state.engineId === id && !remember && (!requireExternal || hasExternal)) return;
            void this.searchEngine(r, engine, keyword, root, { requireExternal });
        };
        t.data("jhsOpenExternalMagnets", () => selectEngine("all", false, true));
        t.append(r);
        t.on("click", ".magnet-tab", ((/** @type {MouseEvent} */ event) => selectEngine(this.jquery(event.currentTarget).data("engine"), true)));
        r.on("click", '[data-jhs-action="retry-magnets"]', () => void this.searchEngine(r, currentEngine, keyword, root, { retryFailed: true }));
        this.bindResultActions(r);
        t.on("keydown", ".magnet-tab", ((/** @type {KeyboardEvent} */ e) => {
            if (![ "ArrowLeft", "ArrowRight", "Home", "End" ].includes(e.key)) return;
            e.preventDefault();
            const n = t.find(".magnet-tab"), a = n.index(e.currentTarget);
            let i = "Home" === e.key ? 0 : "End" === e.key ? n.length - 1 : "ArrowRight" === e.key ? (a + 1) % n.length : (a - 1 + n.length) % n.length;
            n.eq(i).trigger("click").trigger("focus");
        }));
        selectEngine(initialEngine.id, false, options.requireExternal ?? input?.requireExternal ?? false);
        return t;
    }
    /** Query one panel without allowing old responses to replace a newer selection. */
    /** @param {JQueryHandle} panel @param {MagnetEngine} engine @param {string} keyword @param {JQueryHandle | Document} [root] @param {{retryFailed?: boolean, requireExternal?: boolean, refreshCache?: boolean, reuse?: boolean}} [options] */
    async searchEngine(panel, engine, keyword, root = this.jquery(this.document), options = {}) {
        /** @type {MagnetPanelState} */
        const state = panel.data("jhsMagnetPanel") || { generation: 0, engines: this.searchEngines, outcomes: [], engineId: "", pending: false, isActive: () => true };
        panel.data("jhsMagnetPanel", state);
        if (!state.isActive() || this.scope?.disposed || (options.retryFailed && state.pending)) return;
        const previous = state.engineId === engine.id ? state.outcomes : [];
        const sources = engine.id === "all"
            ? state.engines.filter(/** @returns {source is MagnetSource} */ source => source.id !== "all" && "search" in source)
            : "search" in engine ? [engine] : [];
        state.releaseQuery?.();
        state.queryScope?.dispose();
        const queryScope = state.queryScope = new LifecycleScope("magnet-query");
        state.releaseQuery = this.scope?.addCleanup?.(() => queryScope.dispose());
        const generation = ++state.generation;
        state.engineId = engine.id;
        const canCommit = () => generation === state.generation && !queryScope.disposed && state.isActive() && !this.scope?.disposed;
        if (options.requireExternal && !sources.some((source => !source.id.startsWith("native-")))) {
            state.pending = false;
            state.outcomes = [];
            queryScope.dispose();
            state.releaseQuery?.();
            state.releaseQuery = undefined;
            panel.empty().append(this.jquery('<div class="magnet-query-status" role="status"></div>').text("第三方磁力来源未启用，请前往资源来源设置"));
            return;
        }
        const retrySources = previous.filter((outcome => outcome.status === "error")).map((outcome => outcome.source));
        const selected = options.reuse ? [] : options.retryFailed && retrySources.length ? retrySources : sources;
        state.pending = true;
        panel.find('[data-jhs-action="retry-magnets"]').prop("disabled", true);
        if (!options.retryFailed) { panel.children().remove(); state.versions?.update([]); }
        panel.find(".magnet-loading").remove();
        panel.prepend(this.jquery('<div class="magnet-loading" role="status"></div>').text(`正在从 ${engine.name} 搜索「${keyword}」…`));
        panel.find(".magnet-source-status").remove();
        const sourceStatus = this.jquery('<div class="magnet-source-status" role="status"></div>').prependTo(panel);
        const updateSourceStatus = (/** @type {Map<string, MagnetSourceOutcome>} */ outcomes) => {
            sourceStatus.text(sources.map(source => {
                const outcome = outcomes.get(source.id);
                const label = outcome ? { success: "成功", empty: "无结果", error: "失败" }[outcome.status] : "查询中";
                return `${source.name} ${label}`;
            }).join(" · "));
        };
        try {
            const completed = new Map(previous.map(outcome => [outcome.source.id, outcome]));
            for (const source of selected) completed.delete(source.id);
            updateSourceStatus(completed);
            let rendering = Promise.resolve();
            /** @type {unknown} */ let renderError;
            const publish = (/** @type {MagnetSourceOutcome} */ outcome) => {
                if (!canCommit()) return;
                completed.set(outcome.source.id, outcome);
                const snapshot = sources.flatMap(source => { const item = completed.get(source.id); return item ? [item] : []; });
                rendering = rendering.then(async () => {
                    if (!canCommit()) return;
                    const results = await this.applyRuntimeRules(/** @type {MagnetResult[]} */ (deduplicateMagnetResults(snapshot.flatMap(item => item.results))), state.showHidden);
                    if (!canCommit()) return;
                    if (results.length) await this.displayResults(panel, results, engine.name);
                    updateSourceStatus(new Map(snapshot.map(item => [item.source.id, item])));
                    panel.find(".magnet-loading").text(`已完成 ${snapshot.length}/${sources.length} 个来源`);
                }).catch(error => { renderError = error; });
            };
            const queried = await this.querySources(selected, keyword, root, publish, queryScope, options.refreshCache || options.retryFailed);
            await rendering;
            if (renderError) throw renderError;
            if (!canCommit()) return;
            const outcomes = options.reuse ? previous : options.retryFailed && retrySources.length
                ? previous.map((outcome => queried.find((item => item.source.id === outcome.source.id)) || outcome)) : queried;
            const raw = /** @type {MagnetResult[]} */ (deduplicateMagnetResults(outcomes.flatMap((outcome => outcome.results))));
            const results = await this.applyRuntimeRules(raw, state.showHidden);
            if (!canCommit()) return;
            state.outcomes = outcomes;
            if (!results.length) state.versions?.update([]);
            state.pending = false;
            panel.find(".magnet-loading,.magnet-error").remove();
            const failures = outcomes.filter((outcome => outcome.status === "error"));
            const allFailed = outcomes.length > 0 && failures.length === outcomes.length;
            if (results.length) await this.displayResults(panel, results, engine.name);
            else {
                panel.find(".jhs-magnet-view,.magnet-query-status").remove();
                panel.append(this.jquery('<div class="magnet-query-status" role="status"></div>').text(
                allFailed ? "磁力查询失败" : raw.length ? "相关资源已被当前过滤规则隐藏" : failures.length ? "已完成查询的来源未找到资源，部分来源查询失败" : "未找到相关资源"
            ));
            }
            if (!canCommit()) return;
            if (failures.length) {
                const warning = this.jquery('<div class="magnet-error" role="status"></div>').text(`查询失败：${failures.map((outcome => outcome.source.name)).join("、")} `);
                warning.append(this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm" data-jhs-action="retry-magnets"></button>').text(engine.id === "all" ? "重试失败来源" : "重试"));
                panel.prepend(warning);
            }
        } catch (error) {
            if (!canCommit()) return;
            state.pending = false;
            this.diagnostics?.recordError?.({ source: "magnet-hub", message: "磁力查询结果处理失败", error });
            panel.empty().append(this.jquery('<div class="magnet-error" role="status"></div>').text("磁力查询结果处理失败，请检查资源规则后重试 ").append(this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm" data-jhs-action="retry-magnets">重试</button>')));
        } finally {
            queryScope.dispose();
            if (state.queryScope === queryScope) {
                state.releaseQuery?.();
                state.releaseQuery = undefined;
            }
        }
    }
    /** Keep source failures separate from successful empty searches. */
    /** @param {MagnetSource[]} sources @param {string} keyword @param {JQueryHandle | Document} root @param {(outcome: MagnetSourceOutcome) => void} [onOutcome] @param {LifecycleScope} [scope] @param {boolean} [refreshCache] @returns {Promise<MagnetSourceOutcome[]>} */
    async querySources(sources, keyword, root, onOutcome, scope, refreshCache = false) {
        return mapLimit(sources, 3, async source => {
            scope?.assertActive();
            /** @type {MagnetSourceOutcome} */ let outcome;
            try {
                const results = await source.search(keyword, root, scope, refreshCache);
                outcome = { source, status: results.length ? "success" : "empty", results };
            } catch (error) {
                scope?.assertActive();
                this.diagnostics?.recordError?.({ source: "magnet-hub", message: `磁力源 ${source.name} 请求失败`, error });
                outcome = { source, status: "error", results: [] };
            }
            onOutcome?.(outcome);
            return outcome;
        });
    }
    /** Bind delegated copy and inspect actions once for this result panel. @param {JQueryHandle} panel */
    bindResultActions(panel) {
        if (panel.data("jhsMagnetCopyBound")) return;
        panel.data("jhsMagnetCopyBound", true).on("click", ".copy-btn", async (/** @type {MouseEvent} */ event) => {
            const button = this.jquery(event.currentTarget), label = button.data("jhsCopyLabel") ?? button.text();
            button.data("jhsCopyLabel", label);
            try {
                if (!await this.clipboard.copyText("磁力链接", button.data("magnet"))) return;
            } catch (error) {
                this.diagnostics?.recordError?.({ source: "magnet-hub", message: "复制磁力链接失败", error });
                return;
            }
            if (this.scope?.disposed || !button[0]?.isConnected) return;
            button.data("jhsCopyTimer")?.();
            button.addClass("copied").text("已复制");
            const release = this.scope.ownTimeout(setTimeout(() => {
                release();
                button.removeData("jhsCopyTimer").removeClass("copied").text(label);
            }, 2000));
            button.data("jhsCopyTimer", release);
        }).on("click", "[data-jhs-magnet-inspect]", (/** @type {MouseEvent} */ event) => {
            event.preventDefault();
            event.stopPropagation();
            const button = this.jquery(event.currentTarget);
            const magnet = String(button.data("magnet") || button.attr("data-magnet") || "");
            const title = button.closest(".magnet-result").find(".magnet-title a").text() || "";
            this.inspectMagnet(panel, magnet, title);
        });
    }
    /** Open an isolated inspection dialog whose lifecycle is bound to the hub and controller. @param {JQueryHandle} panel @param {string} magnet @param {string} [title] */
    inspectMagnet(panel, magnet, title = "") {
        const state = /** @type {MagnetPanelState | undefined} */ (panel.data("jhsMagnetPanel"));
        if (this.scope?.disposed || state?.ownerScope?.disposed || (state?.isActive && !state.isActive())) return;
        if (!this.dialog || !this.ui || typeof this.magnet?.inspect !== "function") {
            this.notifications?.error?.("当前暂不支持磁力验车");
            return;
        }
        this.activeInspectionScope?.dispose();
        const inspectionScope = new LifecycleScope("magnet-inspection");
        this.activeInspectionScope = inspectionScope;
        const releaseController = this.scope?.addCleanup?.(() => inspectionScope.dispose());
        const releaseOwner = state?.ownerScope?.addCleanup?.(() => inspectionScope.dispose());
        const initiallyConnected = Boolean(panel[0]?.isConnected);
        if (initiallyConnected && panel[0]?.ownerDocument?.body && typeof globalThis.MutationObserver === "function") {
            inspectionScope.observe(panel[0].ownerDocument.body, () => {
                if (!panel[0]?.isConnected || (state?.isActive && !state.isActive())) inspectionScope.dispose();
            }, { childList: true, subtree: true });
        }
        inspectionScope.addCleanup(() => {
            releaseOwner?.();
            releaseController?.();
            if (this.activeInspectionScope === inspectionScope) this.activeInspectionScope = null;
        });
        openMagnetInspectionDialog({
            document: this.document,
            dialog: this.dialog,
            ui: this.ui,
            scope: inspectionScope,
            magnet,
            title,
            inspect: async (value, options) => {
                const result = await this.magnet.inspect(value, options);
                panel.data("jhsMagnetView")?.updateInspection?.(magnet, result);
                return result;
            },
            onError: (error) => this.diagnostics?.recordError?.({ source: "magnet-hub", message: "磁力验车失败", error }),
        });
    }
    /** @param {CustomSource} config @param {string} keyword @param {LifecycleScope} [scope] @param {boolean} [refreshCache] */
    async searchCustomSource(config, keyword, scope, refreshCache) {
        const url = config.searchUrlTemplate.replaceAll("{keyword}", encodeURIComponent(keyword));
        const payload = await this.requestSource(config.id, url, { scope, refreshCache, ttlMs: CACHE_TTL.magnet, custom: true, responseType: config.parserType === "json" ? "json" : "text" });
        return parseCustomMagnetResponse(config, "json" === config.parserType && "string" === typeof payload ? JSON.parse(payload) : payload, config.id);
    }
    /** 通过统一 HTTP/URL Policy 边界请求磁力来源。 */
    /** @param {string} sourceId @param {string} url @param {MagnetRequestOptions} [options] */
    async requestSource(sourceId, url, options = {}) {
        const response = await this.http.request({
            providerId: `magnet:${sourceId}`, method: options.method || "GET", url, body: options.body,
            headers: options.headers, responseType: options.responseType || "text",
            refreshCache: options.refreshCache,
            cacheScope: options.method && options.method !== "GET" ? "none" : "public", ttlMs: options.ttlMs ?? CACHE_TTL.magnet,
            urlPolicy: options.custom ? { trustClass: "custom-public" } : { trustClass: "builtin-public", hosts: options.hosts || [new URL(url).hostname] },
        }, options.scope ?? this.scope);
        return response.data;
    }
    /** @param {MagnetResult[]} results */
    async applyRuntimeRules(results, showHidden = false) {
        const service = this.resourceSettings, [tags, filters] = await Promise.all([service.getMagnetTagRules(), service.getMagnetFilterRules()]);
        return /** @type {MagnetResult[]} */ (/** @type {unknown} */ (results.map((result => applyMagnetRules(result, tags, filters.filter((/** @type {any} */ rule) => (rule.target || "title") === "title"), filters.filter((/** @type {any} */ rule) => rule.target === "file")))).filter(result => showHidden || !result.hidden)));
    }
    /** @param {JQueryHandle} panel @param {MagnetResult[]} results @param {string} sourceName */
    async displayResults(panel, results, sourceName) {
        this.bindResultActions(panel);
        let view = panel.data("jhsMagnetView");
        if (!view || view.root[0].parentNode !== panel[0]) {
            view = new MagnetResultsView(panel, this.jquery, view?.preferences(), {
                getCachedInspection: (url) => this.magnet?.getCachedInspection?.(url) ?? null,
            });
            panel.data("jhsMagnetView", view);
        }
        panel.data("jhsMagnetPanel")?.versions?.update(results);
        view.update(results, ...this.offlineAvailability());
    }

    /** @returns {[boolean, boolean]} */
    offlineAvailability() {
        const cloud = this.resourceSettings.getCloudSettings?.();
        return [!cloud || cloud.enable123Offline || cloud.enable115Offline, cloud?.enable115Offline === true];
    }
    /** @param {MagnetResult} e */
    calcMagnetScore(e) {
        return calcMagnetScore(e);
    }
}
