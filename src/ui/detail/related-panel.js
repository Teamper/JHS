// @ts-check
import { JhsError } from "../../core/jhs-error.js";

import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { createLatestSettingWriter } from "../settings/setting-binding-controller.js";
import { getIcon } from "../../core/icons.js";
import { createPanelLoading, createPanelSourceStatus, formatPanelDate, isFallbackSource } from "./primitives.js";

/** @param {unknown} error */
function relatedReasonMessage(error) {
    if (!(error instanceof JhsError)) return "";
    if (error.details?.appReason) return "";
    switch (error.details?.reason) {
        case "upgrade-required": return "JavDB App 协议版本需要更新";
        case "protocol-rejected": return "JavDB App 接口拒绝当前请求";
        case "rate-limited": return "请求受限，请稍后再试";
        default: return "";
    }
}

/** @param {unknown} error */
function relatedFailure(error) {
    if (!(error instanceof JhsError)) return "获取清单失败";
    if (error.details?.appReason) return error.message || String(error.details.appReason);
    const reasonMessage = relatedReasonMessage(error);
    if (reasonMessage) return reasonMessage;
    switch (error.code) {
        case "AUTH_REQUIRED":
        case "VIP_REQUIRED":
        case "PARSE_ERROR":
        case "NOT_FOUND":
        case "INVALID_URL":
        case "UNSUPPORTED":
            return error.message;
        case "RATE_LIMITED":
            return "请求受限，请稍后再试";
        case "CIRCUIT_OPEN":
            return "请求已暂停，请稍后再试";
        case "CF_BLOCKED":
            return "触发安全验证，请稍后再试";
        case "TIMEOUT":
            return "请求超时，请重试";
        case "NETWORK_ERROR":
            return error.details?.status ? `获取清单失败（HTTP ${error.details.status}）` : "网络请求失败，请检查连接";
        case "INVALID_RESPONSE":
            return error.message || "服务返回异常";
        default:
            return "获取清单失败";
    }
}

/** @param {unknown} error */
function relatedLoadMoreFailure(error) {
    if (!(error instanceof JhsError)) return "加载失败，请重试";
    if (error.details?.appReason) return `${error.message}，重试`;
    const reasonMessage = relatedReasonMessage(error);
    if (reasonMessage) return reasonMessage === "请求受限，请稍后再试" ? reasonMessage : `${reasonMessage}，请重试`;
    if (error.code === "AUTH_REQUIRED" || error.code === "VIP_REQUIRED") return `${error.message}，重试`;
    if (error.code === "TIMEOUT") return "请求超时，请重试";
    if (error.code === "RATE_LIMITED" || error.code === "CIRCUIT_OPEN") return "请求受限，请稍后再试";
    if (error.code === "CF_BLOCKED") return "安全验证拦截，请重试";
    return "加载失败，请重试";
}

export class RelatedPanel {
    /** @param {{related: any, settings: any, scope: () => Promise<any>, jquery?: (value: any) => any, formatDate?: (value: any) => string, document?: Document, notifications?: any, diagnostics?: any, logger?: Pick<Console, "error">}} dependencies */
    constructor(dependencies) {
        this.related = dependencies.related;
        this.settings = dependencies.settings;
        this.scope = dependencies.scope;
        this.jquery = dependencies.jquery ?? /** @type {any} */ (globalThis).$;
        this.formatDate = dependencies.formatDate;
        this.document = dependencies.document ?? document;
        this.notifications = dependencies.notifications ?? null;
        this.diagnostics = dependencies.diagnostics;
        this.logger = dependencies.logger ?? console;
    }

    /** @param {any} target @param {string} movieId @param {{ownedSection?: any, isActive?: () => boolean, ownCleanup?: (cleanup: () => void) => unknown, awaitInitialLoad?: boolean, listOrigin?: string}} [options] */
    async show(target, movieId, options = {}) {
        const jq = this.jquery, isActive = options.isActive ?? (() => true);
        if (!movieId) throw new TypeError("未传入movieId");
        if (!isActive() || !target?.length) return jq();
        const existing = target.children('[data-jhs-panel="related"]').filter((/** @type {number} */ _index, /** @type {Element} */ element) => jq(element).attr("data-jhs-movie-id") === String(movieId)).first();
        if (existing.length) return existing;
        const panel = jq('<section class="jhs-related-panel jhs-ui" data-jhs-panel="related"></section>').attr("data-jhs-movie-id", String(movieId));
        const header = jq('<header class="jhs-panel-header"><h3>相关清单</h3></header>');
        const toggle = jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-panel-toggle jhs-related-toggle"><span class="toggle-text"></span><span class="toggle-icon" aria-hidden="true"></span></button>');
        const parentScope = await this.scope(), panelScope = new LifecycleScope(`related:${movieId}`);
        if (!isActive() || parentScope?.disposed) return jq();
        const releaseParent = parentScope?.addCleanup?.(() => { panelScope.dispose(); panel.remove(); });
        options.ownCleanup?.(() => { panelScope.dispose(); releaseParent?.(); panel.remove(); });
        const state = { movieId, listOrigin: options.listOrigin ?? "", panel, panelScope, ids: new Set(), loaded: false, loading: false, page: 1, enabled: false, generation: 0, source: /** @type {string | undefined} */ (undefined), sourceStatus: /** @type {any} */ (null), retryAppBtn: /** @type {any} */ (null), isActive: () => !panelScope.disposed && isActive(), requestScope: /** @type {LifecycleScope | null} */ (null) };
        const sourceStatus = createPanelSourceStatus({
            jquery: jq,
            onRetryApp: () => {
                if (!state.isActive() || !state.enabled || state.loading) return;
                sourceStatus.retryButton.prop("disabled", true);
                this.related.resetAppCooldown?.("javdb.movie.related");
                state.generation++;
                state.requestScope?.dispose();
                state.requestScope = null;
                state.loading = state.loaded = false;
                state.ids.clear();
                state.page = 1;
                state.source = undefined;
                panel.find(".jhs-related-container, .jhs-related-footer").empty();
                void this.fetch(state);
            },
        });
        state.sourceStatus = sourceStatus.container;
        state.retryAppBtn = sourceStatus.retryButton;
        if (options.ownedSection) options.ownedSection.find('[data-jhs-section-actions="related"]').first().append(toggle, sourceStatus.container);
        else {
            header.append(jq('<div class="jhs-panel-header__actions"></div>').append(toggle, sourceStatus.container));
            panel.append(header);
        }
        panel.append('<div class="jhs-related-list jhs-related-container"></div>', '<div class="jhs-panel-footer jhs-related-footer"></div>');
        target.append(panel);
        const enabled = (this.settings.snapshot().enableLoadRelated ?? "no") === "yes";
        const applyExpanded = (/** @type {unknown} */ value) => {
            if (!state.isActive()) return;
            const next = value === "yes";
            if (state.enabled !== next) {
                state.enabled = next; state.generation++;
                if (!next) { state.requestScope?.dispose(); state.loading = false; panel.attr("aria-busy", "false"); }
            }
            this.updateToggle(toggle, next);
            panel.find(".jhs-related-container, .jhs-related-footer").toggle(next);
            if (!state.loading) panel.find(".jhs-related-load-more").prop("disabled", false).text("加载更多清单");
            if (next && !state.loaded && !state.loading) return this.fetch(state);
        };
        if (this.settings.addEventListener) panelScope.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
            if (event.detail?.names?.includes("enableJavDbApp")) {
                state.generation++;
                state.requestScope?.dispose();
                state.loading = state.loaded = false;
                state.ids.clear();
                state.page = 1;
                panel.find(".jhs-related-container, .jhs-related-footer").empty();
                panel.attr("aria-busy", "false");
                if (state.enabled && !event.detail.names.includes("enableLoadRelated")) void this.fetch(state);
            }
            if (event.detail?.names?.includes("enableLoadRelated")) void applyExpanded(this.settings.snapshot().enableLoadRelated ?? "no");
        });
        const writeExpanded = createLatestSettingWriter({ settings: this.settings, key: "enableLoadRelated", fallback: "no", apply: value => { void applyExpanded(value); }, onError: error => {
            this.diagnostics?.recordError?.({ source: "detail-related-panel", message: error instanceof Error ? error.message : String(error) });
            if (!this.diagnostics) this.logger.error("相关清单展开设置保存失败，已恢复", error);
            this.notifications?.error("相关清单展开设置保存失败，已恢复原设置");
        } });
        toggle.on("click", (/** @type {any} */ event) => {
            event.preventDefault(); event.stopPropagation();
            void writeExpanded(state.enabled ? "no" : "yes");
        });
        panelScope.addCleanup(() => { state.requestScope?.dispose(); panel.attr("aria-busy", "false"); toggle.off("click"); panel.find("button").off("click"); });
        const initialLoad = applyExpanded(enabled ? "yes" : "no");
        if (options.awaitInitialLoad !== false) await initialLoad;
        return panel;
    }

    /** @param {any} toggle @param {boolean} expanded */
    updateToggle(toggle, expanded) {
        toggle.attr("aria-expanded", String(expanded));
        toggle.find(".toggle-text").text(expanded ? "折叠" : "展开");
        const icon = toggle.find(".toggle-icon").empty();
        icon[0]?.insertAdjacentHTML("beforeend", getIcon(expanded ? "chevron-up" : "chevron-down"));
    }

    /** @param {any} state */
    async fetch(state) {
        if (state.loading || !state.enabled || !state.isActive()) return;
        state.loading = true; state.panel.attr("aria-busy", "true");
        const container = state.panel.find(".jhs-related-container"), footer = state.panel.find(".jhs-related-footer");
        container.empty().append(createPanelLoading(undefined, this.jquery));
        footer.empty();
        const generation = state.generation, scope = new LifecycleScope(`related:${state.movieId}:page:1`), release = state.panelScope.addCleanup(() => scope.dispose());
        state.requestScope = scope;
        try {
            const related = await this.related.list({ movieId: state.movieId }, { page: 1, limit: 20, scope });
            if (!state.isActive() || scope.signal.aborted || generation !== state.generation || !state.enabled) return;
            container.empty();
            state.source = related.source;
            const fallback = isFallbackSource(related, this.settings.snapshot());
            state.sourceStatus?.prop("hidden", !fallback);
            state.retryAppBtn?.prop("disabled", false);
            this.display(state, related, container);
            state.loaded = true;
            if (!related.length && !related.hasNext) return void container.append(this.jquery("<div></div>").addClass("jhs-panel-state").text("暂无清单"));
            if (related.hasNext ?? related.length === 20) this.bindLoadMore(state, container, footer);
            else footer.append(this.jquery("<div></div>").addClass("jhs-panel-end").text("已加载全部清单"));
        } catch (error) {
            if (generation === state.generation) state.loading = false;
            if (!state.isActive() || scope.signal.aborted || generation !== state.generation || !state.enabled) return;
            this.diagnostics?.recordError?.({ source: "detail-related-panel", message: error instanceof Error ? error.message : String(error) });
            if (!this.diagnostics) this.logger.error("获取清单失败:", error);
            state.retryAppBtn?.prop("disabled", false);
            this.renderRetry(container, () => void this.fetch(state), state, error);
        } finally { release(); if (generation === state.generation) { state.loading = false; state.panel.attr("aria-busy", "false"); } if (state.requestScope === scope) state.requestScope = null; }
    }

    /** @param {any} container @param {() => void} retry @param {any} state @param {unknown} error */
    renderRetry(container, retry, state, error) {
        const jq = this.jquery;
        const message = relatedFailure(error);
        const path = "/v/" + encodeURIComponent(state.movieId);
        const native = /** @type {HTMLAnchorElement | null} */ (this.document.querySelector('a.list-tab[data-url="' + path + '/lists/related"]'));
        const original = native
            ? jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm">查看原站</button>').on("click", () => {
                if (!state.isActive() || !state.enabled) return;
                native.click();
                this.document.getElementById("lists")?.scrollIntoView({ block: "center" });
            })
            : jq('<a class="jhs-link" target="_blank" rel="noopener noreferrer">原站详情</a>').attr("href", state.listOrigin + path);
        container.empty().append(jq('<div class="jhs-panel-state"></div>').append(this.document.createTextNode(message + " "), original, " ", jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm">重试</button>').on("click", retry)));
    }

    /** @param {any} state @param {any} container @param {any} footer */
    bindLoadMore(state, container, footer) {
        const jq = this.jquery, button = jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-related-load-more">加载更多清单</button>'), end = jq('<div class="jhs-panel-end jhs-related-end">已加载全部清单</div>').hide();
        footer.empty().append(button, end);
        button.on("click", async () => {
            if (!state.enabled || !state.isActive() || state.loading) return;
            const nextPage = state.page + 1, generation = state.generation, scope = new LifecycleScope(`related:${state.movieId}:page:${nextPage}`), release = state.panelScope.addCleanup(() => scope.dispose());
            state.loading = true; state.requestScope = scope; state.panel.attr("aria-busy", "true");
            button.text("加载中…").prop("disabled", true).attr("aria-busy", "true");
            try {
                const related = await this.related.list({ movieId: state.movieId }, { page: nextPage, limit: 20, scope, ...(state.source && { source: state.source }) });
                if (!state.isActive() || scope.signal.aborted || generation !== state.generation || !state.enabled) return;
                const previousCount = state.ids.size;
                this.display(state, related, container);
                state.page = nextPage;
                if (!(related.hasNext ?? (related.length === 20 && previousCount !== state.ids.size))) button.remove(), end.show(); else button.text("加载更多清单").prop("disabled", false);
            } catch (error) {
                if (!state.isActive() || scope.signal.aborted || generation !== state.generation || !state.enabled) return;
                this.diagnostics?.recordError?.({ source: "detail-related-panel", message: error instanceof Error ? error.message : String(error) });
                if (!this.diagnostics) this.logger.error("加载更多清单失败:", error);
                button.text(relatedLoadMoreFailure(error)).prop("disabled", false);
            } finally { release(); if (generation === state.generation) { state.loading = false; state.panel.attr("aria-busy", "false"); } button.attr("aria-busy", "false"); if (state.requestScope === scope) state.requestScope = null; }
        });
    }

    /** @param {any} state @param {any[]} related @param {any} container */
    display(state, related, container) {
        const jq = this.jquery;
        const fragment = this.document.createDocumentFragment(), ids = new Set();
        for (const item of related) {
            if (state.ids.has(item.id) || ids.has(item.id)) continue;
            ids.add(item.id);
            const title = jq("<a></a>").addClass("jhs-related-title jhs-link").attr({ href: `${state.listOrigin}/lists/${encodeURIComponent(item.id)}`, target: "_blank", rel: "noopener noreferrer" }).text(item.name || "未命名清单");
            const heading = jq('<div class="jhs-related-heading"></div>').append(jq("<span></span>").addClass("jhs-related-index").text(`#${state.ids.size + ids.size}`), title);
            const meta = jq('<div class="jhs-related-meta"></div>');
            for (const [label, count] of [["影片", item.movieCount], ["收藏", item.collectionCount], ["查看", item.viewCount]]) {
                if (Number.isFinite(count)) meta.append(jq("<span></span>").text(label + "：" + count));
            }
            const date = formatPanelDate(item.createdAt, this.formatDate);
            if (date) meta.append(jq('<time class="jhs-related-time"></time>').text("创建时间：" + date));
            const row = jq('<article class="jhs-related-item"></article>').append(heading);
            if (meta.children().length) row.append(meta);
            fragment.append(row[0]);
        }
        container.append(fragment);
        for (const id of ids) state.ids.add(id);
    }
}
