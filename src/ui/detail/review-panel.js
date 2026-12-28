// @ts-check
import { JhsError } from "../../core/jhs-error.js";
import { sync115FolderAction } from "../common/one115-folder-action.js";
import { parseBooleanSetting } from "../../core/feature-helpers.js";

import { escapeHtml } from "../../core/constants.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { getIcon } from "../../core/icons.js";
import { createPanelLoading, createPanelSourceStatus, formatPanelDate, isFallbackSource } from "./primitives.js";

/** @param {unknown} error */
function reviewFailure(error) {
    if (!(error instanceof JhsError)) return "加载失败";
    if (error.details?.appReason) return error.message || String(error.details.appReason);
    switch (error.details?.reason) {
        case "upgrade-required": return "JavDB App 协议版本需要更新";
        case "protocol-rejected": return "JavDB App 接口拒绝当前请求";
        case "rate-limited": return "请求受限，请稍后再试";
    }
    switch (error.code) {
        case "AUTH_REQUIRED": return error.details?.status === 403 ? "访问受限，请检查 JavDB 网页权限" : "需要先登录 JavDB 网页";
        case "VIP_REQUIRED": return error.message || "需要会员权限";
        case "RATE_LIMITED": return "请求受限，请稍后再试";
        case "CIRCUIT_OPEN": return "请求已暂停，请稍后再试";
        case "CF_BLOCKED": return "需要在 JavDB 网页完成验证";
        case "PARSE_ERROR": return "页面格式无法识别";
        case "TIMEOUT": return "请求超时";
        case "INVALID_URL": return "请求地址异常，请检查 JavDB 网页登录状态";
        case "NETWORK_ERROR": return error.details?.status ? "请求失败（HTTP " + error.details.status + "）" : "网络请求失败，请检查连接和网页登录状态";
        case "INVALID_RESPONSE": return error.message || "服务返回异常";
        default: return "加载失败";
    }
}

export class ReviewPanel {
    /** @param {{review: any, settings: any, keywordRules: Pick<import("../../services/keyword-rules-service.js").KeywordRulesService, "getReviewKeywords"|"addReviewKeyword">, scope: () => Promise<any>, jquery?: (value: any) => any, document?: Document, window?: Window, ui?: any, clipboard?: any, notifications?: any, diagnostics?: any, logger?: Pick<Console, "error">}} dependencies */
    constructor(dependencies) {
        this.review = dependencies.review;
        this.settings = dependencies.settings;
        this.keywordRules = dependencies.keywordRules;
        this.scope = dependencies.scope;
        this.jquery = dependencies.jquery ?? ((/** @type {any} */ value) => /** @type {any} */ (globalThis).$(value));
        this.document = dependencies.document ?? /** @type {any} */ (globalThis).document;
        this.window = dependencies.window ?? /** @type {any} */ (globalThis).window;
        this.ui = dependencies.ui ?? null;
        this.clipboard = dependencies.clipboard ?? null;
        this.notifications = dependencies.notifications ?? null;
        this.diagnostics = dependencies.diagnostics;
        this.logger = dependencies.logger ?? console;
    }

    /** @param {string} movieId @param {any} target @param {{ownedSection?: any, isActive?: () => boolean, ownCleanup?: (cleanup: () => void) => unknown, awaitInitialLoad?: boolean}} [options] */
    async show(movieId, target, options = {}) {
        const jq = this.jquery, isActive = options.isActive ?? (() => true);
        if (!isActive() || !target?.length) return jq([]);
        const existing = target.children('[data-jhs-panel="reviews"]').filter((/** @type {number} */ _index, /** @type {Element} */ element) => jq(element).attr("data-jhs-movie-id") === String(movieId)).first();
        if (existing.length) return existing;
        const panel = jq('<section class="jhs-review-panel jhs-ui" data-jhs-panel="reviews"></section>').attr("data-jhs-movie-id", String(movieId));
        const header = jq('<header class="jhs-panel-header"><h3>评论</h3></header>');
        const toggle = jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-panel-toggle jhs-review-toggle"><span class="toggle-text"></span><span class="toggle-icon" aria-hidden="true"></span></button>');
        const parentScope = await this.scope(), panelScope = new LifecycleScope(`reviews:${movieId}`);
        if (!isActive() || parentScope?.disposed) return jq([]);
        const releaseParent = parentScope?.addCleanup?.(() => panelScope.dispose());
        options.ownCleanup?.(() => { panelScope.dispose(); releaseParent?.(); });
        const state = { movieId, panel, panelScope, floorIndex: 1, seenIds: new Set(), nextPage: 1, showFiltered: false, keywords: /** @type {string[]} */ ([]), enabled: false, source: /** @type {string | undefined} */ (undefined), sourceStatus: /** @type {any} */ (null), retryAppBtn: /** @type {any} */ (null), isActive: () => !panelScope.disposed && isActive(), requestScope: /** @type {LifecycleScope | null} */ (null) };
        panelScope.addCleanup(() => panel.remove());
        const sourceStatus = createPanelSourceStatus({
            jquery: jq,
            onRetryApp: () => {
                if (!state.isActive() || !state.enabled || state.requestScope) return;
                sourceStatus.retryButton.prop("disabled", true);
                this.review.resetAppCooldown?.("javdb.movie.reviews");
                state.seenIds.clear();
                state.floorIndex = state.nextPage = 1;
                state.source = undefined;
                panel.find(".jhs-review-container, .jhs-review-footer").empty();
                void this.fetch(state);
            },
        });
        state.sourceStatus = sourceStatus.container;
        state.retryAppBtn = sourceStatus.retryButton;
        if (options.ownedSection) options.ownedSection.find('[data-jhs-section-actions="reviews"]').first().append(toggle, sourceStatus.container);
        else {
            header.append(jq('<div class="jhs-panel-header__actions"></div>').append(toggle, sourceStatus.container));
            panel.append(header);
        }
        panel.append('<div class="jhs-review-list jhs-review-container"></div>', '<div class="jhs-panel-footer jhs-review-footer"></div>');
        const filters = jq('<div class="jhs-toolbar jhs-review-filters"></div>');
        const reveal = jq('<button type="button" class="jhs-btn jhs-btn--ghost" aria-pressed="false"></button>').hide();
        const block = jq('<button type="button" class="jhs-btn jhs-btn--ghost">屏蔽所选词</button>');
        filters.append(reveal, block);
        panel.prepend(filters);
        reveal.on("click", () => { state.showFiltered = !state.showFiltered; this.filterReviews(state); reveal.trigger("focus"); });
        block.on("mousedown", (/** @type {any} */ event) => event.preventDefault());
        block.on("click", (/** @type {any} */ event) => void this.filterSelection(event, state));
        target.append(panel); this.bindFilter(panel, state);
        const enabled = (this.settings.snapshot().enableLoadReview ?? "yes") === "yes";
        const applyExpanded = (/** @type {unknown} */ value) => {
            if (!state.isActive()) return;
            const next = value === "yes";
            state.enabled = next;
            if (!next && state.requestScope) {
                state.requestScope.dispose();
                state.requestScope = null;
                panel.attr("aria-busy", "false");
                if (state.nextPage > 1) this.showMore(state);
            }
            this.updateToggle(toggle, next);
            panel.find(".jhs-review-container, .jhs-review-footer, .jhs-review-filters").toggle(next);
            if (next && state.nextPage === 1) return this.fetch(state);
        };
        if (this.settings.addEventListener) panelScope.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
            if (!state.isActive()) return;
            const names = event.detail?.names;
            if (names?.includes("enableJavDbApp")) {
                state.requestScope?.dispose();
                state.requestScope = null;
                state.seenIds.clear();
                state.floorIndex = state.nextPage = 1;
                panel.find(".jhs-review-container, .jhs-review-footer").empty();
                panel.attr("aria-busy", "false");
                if (state.enabled && !names.includes("enableLoadReview")) void this.fetch(state);
            }
            if (names?.includes("enableLoadReview")) void applyExpanded(this.settings.snapshot().enableLoadReview ?? "yes");
            if (names?.includes("enable123Offline") || names?.includes("enable115Offline")) {
                const settings = this.settings.snapshot();
                const has123 = parseBooleanSetting(settings.enable123Offline, true);
                const has115 = parseBooleanSetting(settings.enable115Offline, false);
                panel.find(".jhs-review-link-actions").each((/** @type {number} */ _, /** @type {HTMLElement} */ node) => {
                    const isEd2k = node.getAttribute("data-resource-type") === "ed2k";
                    node.hidden = isEd2k ? !has115 : !has123 && !has115;
                    sync115FolderAction(node.querySelector(".jhs-offline-btn"), has115);
                });
            }
        });
        toggle.on("click", (/** @type {any} */ event) => {
            event.preventDefault(); event.stopPropagation();
            const expanded = toggle.find(".toggle-text").text() === "展开";
            const desired = expanded ? "yes" : "no";
            void applyExpanded(desired);
        });
        panelScope.addCleanup(() => { state.requestScope?.dispose(); panel.attr("aria-busy", "false"); toggle.off("click"); panel.off("contextmenu.jhsReviewFilter"); });
        const initialLoad = applyExpanded(enabled ? "yes" : "no");
        if (options.awaitInitialLoad !== false) await initialLoad;
        return panel;
    }

    /** @param {any} toggle @param {boolean} expanded */
    updateToggle(toggle, expanded) {
        toggle.attr("aria-expanded", String(expanded)); toggle.find(".toggle-text").text(expanded ? "折叠" : "展开");
        const icon = toggle.find(".toggle-icon").empty();
        icon[0]?.insertAdjacentHTML("beforeend", getIcon(expanded ? "chevron-up" : "chevron-down"));
    }

    /** @param {any} state */
    showMore(state) {
        const button = this.jquery('<button type="button" class="jhs-btn jhs-btn--secondary jhs-review-load-more">加载更多评论</button>');
        state.panel.find(".jhs-review-footer").empty().append(button.on("click", () => void this.fetch(state)));
    }

    /** @param {any} state @param {boolean} [retry] */
    async fetch(state, retry = false) {
        if (state.requestScope || !state.enabled || !state.isActive()) return;
        const jq = this.jquery, container = state.panel.find(".jhs-review-container"), footer = state.panel.find(".jhs-review-footer");
        const scope = new LifecycleScope(`reviews:${state.movieId}:${state.nextPage}`);
        const current = () => state.isActive() && state.enabled && !scope.signal.aborted && state.requestScope === scope;
        state.requestScope = scope;
        state.panel.attr("aria-busy", "true");
        footer.empty();
        const count = Number(this.settings.snapshot().reviewCount) || 20;
        const pages = retry ? 1 : Math.max(1, Math.min(5, Math.ceil(count / 10)));
        try {
            // Empty or duplicate-only App pages do not consume the requested review count.
            // Keep a manual continuation if a provider repeatedly promises more data.
            let skipped = 0;
            for (let i = 0; i < pages && skipped < 3;) {
                const first = state.nextPage === 1;
                (first ? container : footer).empty().append(createPanelLoading(undefined, jq, { compact: !first }));
                const reviews = await this.review.list({ movieId: state.movieId }, { page: state.nextPage, limit: count, scope, ...(first || !state.source ? {} : { source: state.source }) });
                if (!current()) return;
                if (first) {
                    state.source = reviews.source;
                    const fallback = isFallbackSource(reviews, this.settings.snapshot());
                    state.sourceStatus?.prop("hidden", !fallback);
                    state.retryAppBtn?.prop("disabled", false);
                    const keywords = await this.getKeywords();
                    if (!current()) return;
                    state.keywords = keywords;
                    container.empty();
                }
                footer.empty();
                const before = state.floorIndex;
                this.display(state, reviews, container);
                state.nextPage++;
                const added = state.floorIndex > before;
                if (!(reviews.hasNext ?? (added && reviews.length === count))) {
                    if (state.floorIndex === 1) container.append(jq('<div class="jhs-panel-state"></div>').text("暂无评论"));
                    else footer.append(jq('<div class="jhs-panel-end jhs-review-end"></div>').text("已加载全部评论"));
                    return;
                }
                if (reviews.hasNext === undefined) break;
                if (added) i++;
                else skipped++;
            }
            this.showMore(state);
        } catch (error) {
            if (!current()) return;
            state.retryAppBtn?.prop("disabled", false);
            const message = `第 ${state.nextPage} 页评论${reviewFailure(error)}`;
            this.reportError(message, error);
            const target = state.nextPage === 1 ? container : footer;
            const button = jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm">重试</button>');
            target.empty().append(jq('<div class="jhs-panel-state" role="status"></div>').append(
                this.document.createTextNode(message + " "), button.on("click", () => void this.fetch(state, true))));
        } finally {
            if (state.requestScope === scope) {
                state.requestScope = null;
                state.panel.attr("aria-busy", "false");
            }
            scope.dispose();
        }
    }

    async getKeywords() { return this.keywordRules.getReviewKeywords(); }
    /** @param {string} text */
    async saveKeyword(text) { await this.keywordRules.addReviewKeyword(text); }

    /** @param {any} state @param {any[]} reviews @param {any} container */
    display(state, reviews, container) {
        const jq = this.jquery;
        const fragment = this.document.createDocumentFragment(), ids = new Set();
        let floor = state.floorIndex;
        for (const review of reviews) {
            if (review.id && (state.seenIds.has(review.id) || ids.has(review.id))) continue;
            if (review.id) ids.add(review.id);
            const content = String(review.content || "");
            const item = jq('<article class="jhs-review-item"></article>'), meta = jq('<div class="jhs-review-meta"></div>'), body = jq('<div class="review-content jhs-review-content"></div>');
            meta.append(jq("<span></span>").addClass("jhs-review-author").text(review.author || "匿名用户"));
            const stars = jq('<span class="score-stars" aria-label="评分"></span>'), score = Math.max(0, Math.min(5, Number(review.score) || 0));
            for (let index = 0; index < score; index++) stars.append(getIcon("star"));
            const formatted = formatPanelDate(review.createdAt, this.ui?.formatDate);
            meta.append(stars);
            if (formatted) meta.append(jq("<time></time>").text(formatted));
            meta.append(jq("<span></span>").text(`点赞：${Number(review.likes) || 0}`), jq("<span></span>").addClass("jhs-review-floor").text(`#${floor++}楼`));
            this.appendContent(body, content);
            item.data("jhsReviewContent", content).append(meta, body);
            fragment.append(item[0]);
        }
        const rows = jq(Array.from(fragment.children));
        container.append(fragment);
        try { this.filterReviews(state); }
        catch (error) { rows.remove(); throw error; }
        for (const id of ids) state.seenIds.add(id);
        state.floorIndex = floor;
    }

    /** @param {any} state */
    filterReviews(state) {
        const pattern = state.keywords.map((/** @type {string} */ value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
        const filter = pattern ? new RegExp(pattern, "i") : null;
        let hidden = 0;
        state.panel.find(".jhs-review-item").each((/** @type {number} */ _, /** @type {HTMLElement} */ node) => {
            const matches = Boolean(filter?.test(this.jquery(node).data("jhsReviewContent")));
            if (matches) hidden++;
            node.hidden = matches && !state.showFiltered;
        });
        const reveal = state.panel.find(".jhs-review-filters [aria-pressed]");
        reveal.toggle(hidden > 0).attr("aria-pressed", String(state.showFiltered))
            .text(state.showFiltered ? "重新隐藏 " + hidden + " 条匹配评论" : "已隐藏 " + hidden + " 条匹配评论 · 展开");
    }

    /** @param {any} container @param {string} content */
    appendContent(container, content) {
        const pattern = /ed2k:\/\/\|file\|[^|]+\|\d+\|[a-fA-F0-9]{32}\|\/|magnet:\?[^\s"'<>`,;\u4e00-\u9fa5，。？！（）【】]+|https?:\/\/[^\s"'<>`,;\u4e00-\u9fa5，。？！（）【】]+/g;
        let cursor = 0, match;
        while ((match = pattern.exec(content))) { if (match.index > cursor) container.append(this.document.createTextNode(content.slice(cursor, match.index))); this.appendLink(container, match[0]); cursor = match.index + match[0].length; }
        if (cursor < content.length) container.append(this.document.createTextNode(content.slice(cursor)));
    }

    /** @param {any} container @param {string} value */
    appendLink(container, value) {
        const jq = this.jquery, isEd2k = value.startsWith("ed2k://"), isMagnet = value.startsWith("magnet:"), label = isEd2k ? "ED2K 链接" : isMagnet ? "Magnet 链接" : "打开链接", isResource = isEd2k || isMagnet;
        const wrapper = jq(isResource ? '<span class="jhs-review-link-wrap"></span>' : '<span class="jhs-review-inline-controls"></span>'), main = jq('<span class="jhs-review-link-main"></span>');
        const copyResource = () => this.clipboard.copyText(label, value);
        const open = isEd2k ? jq('<button type="button" class="jhs-btn jhs-review-link"></button>').text(label).on("click", copyResource) : jq("<a></a>").addClass("jhs-review-link jhs-link").attr({ href: value, target: "_blank", rel: "noopener noreferrer" }).text(label);
        const copy = jq('<button type="button" class="jhs-btn jhs-review-link jhs-review-link-copy">复制</button>').on("click", copyResource);
        main.append(open, copy); wrapper.append(main);
        const settings = this.settings.snapshot();
        if (isResource) {
            const has123 = parseBooleanSetting(settings.enable123Offline, true);
            const has115 = parseBooleanSetting(settings.enable115Offline, false);
            const resourceType = isEd2k ? "ed2k" : "magnet";
            const actions = jq('<span class="jhs-review-link-actions"></span>')
                .attr("data-resource-type", resourceType)
                .prop("hidden", isEd2k ? !has115 : !has123 && !has115);
            wrapper.append(actions.append(jq('<button type="button" class="jhs-btn jhs-review-link jhs-review-offline-btn jhs-offline-btn">离线</button>').attr("data-resource", value)));
            sync115FolderAction(actions.find(".jhs-offline-btn")[0], has115);
        }
        container.append(wrapper);
    }

    /** @param {any} panel @param {any} state */
    bindFilter(panel, state) {
        panel.on("contextmenu.jhsReviewFilter", ".review-content", (/** @type {any} */ event) => void this.filterSelection(event, state));
    }

    /** @param {any} event @param {any} state */
    async filterSelection(event, state) {
        if ((this.settings.snapshot().enableTitleSelectFilter ?? "yes") !== "yes") return;
        const selection = this.window.getSelection();
        const text = String(selection?.toString() || "").trim();
        if (!text || !state.panel[0].contains(selection?.anchorNode)) return;
        event.preventDefault();
        this.ui.confirm(event, `屏蔽评论关键词「${escapeHtml(text)}」？`, async () => {
            try {
                await this.saveKeyword(text);
                if (!state.isActive()) return;
                state.keywords = await this.getKeywords();
                if (!state.isActive()) return;
                state.showFiltered = false;
                this.filterReviews(state);
                this.notify("ok", "已屏蔽关键词");
            } catch (error) {
                this.reportError("保存评论屏蔽关键词失败", error);
                if (state.isActive()) this.notify("error", "保存关键词失败，请重试");
            }
        }, { confirmText: "屏蔽", tone: "danger" });
    }

    /** @param {"error" | "ok"} kind @param {string} message */
    notify(kind, message) {
        this.notifications?.[kind](message);
    }

    /** @param {string} message @param {unknown} error */
    reportError(message, error) {
        this.diagnostics?.recordError?.({ source: "detail-review-panel", message, ...(error instanceof JhsError && { code: error.code, details: error.details }) });
        if (!this.diagnostics) this.logger.error(message, error);
    }
}
