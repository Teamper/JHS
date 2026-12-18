// @ts-check

import { normalizeHttpUrl } from "../../core/feature-helpers.js";
import { PRODUCT_NAMES } from "../../core/product-names.js";

/** @param {unknown} value */
function normalizeUrl(value) {
    try {
        const url = new URL(String(value || ""));
        return ["http:", "https:"].includes(url.protocol) ? url.href : null;
    } catch { return null; }
}

import { createPanelState, createSourceFallbackBanner } from "./primitives.js";

/** @param {any} target @param {string} message @param {null|(() => void)} [retry] @param {string} [actionLabel] */
export function renderFc2State(target, message, retry = null, actionLabel = "重试") {
    const jq = /** @type {any} */ (globalThis).$, host = jq(target).empty();
    const loading = /^(正在加载|加载中)/.test(message);
    host.attr("aria-busy", String(loading));
    if (loading) message = "加载中…";
    const state = createPanelState(message, { retry, tone: retry ? "error" : "neutral", extraClass: "jhs-fc2-state" });
    if (retry) state.find("button").text(actionLabel);
    host.append(state);
}

/** Render request feedback alongside the metadata already owned by the workspace. */
/** @param {any} context @param {string} message @param {null|(() => void)} [retry] @param {string} [actionLabel] */
export function renderFc2SummaryState(context, message, retry = null, actionLabel = "重试") {
    const jq = /** @type {any} */ (globalThis).$;
    const host = context.root.find('[data-jhs-role="summary-content"]');
    let status = host.find('[data-jhs-role="detail-status"]');
    if (!status.length) status = jq('<div data-jhs-role="detail-status"></div>').appendTo(host);
    renderFc2State(status, message, retry, actionLabel);
    host.attr("aria-busy", status.attr("aria-busy"));
    return status;
}

/** @param {any} context @param {unknown[]} images @param {unknown} [coverUrl] */
export function renderFc2Gallery(context, images, coverUrl = null) {
    const jq = /** @type {any} */ (globalThis).$;
    const urls = [...new Set((images || []).map(normalizeUrl).filter(Boolean))];
    const grid = context.root.find('[data-jhs-role="gallery-grid"]').empty(), preview = context.root.find('[data-jhs-role="main-preview"]');
    context.galleryUrls = new Set(urls);
    const normalizedCover = normalizeUrl(coverUrl);
    if (normalizedCover) preview.empty().append(jq('<button type="button" class="jhs-btn jhs-fc2-cover" aria-label="查看封面大图"></button>').append(jq("<img>").attr({ src: normalizedCover, alt: `${context.carNum} 概览`, loading: "eager" })));
    if (!urls.length) return renderFc2State(grid, "暂无剧照");
    urls.forEach((url, index) => grid.append(jq('<button type="button" class="jhs-btn jhs-fc2-gallery-item"></button>').attr("aria-label", `查看剧照 ${index + 1}`).append(jq("<img>").addClass("jhs-fc2-gallery__image").attr({ src: url, alt: `剧照 ${index + 1}`, loading: "lazy" }))));
    // 去重保险：若额外长缩略图复用了 Gallery 图片，隐藏 screenshot 区域。
    const screenshot = context.root.find('[data-jhs-role="screenshot"]');
    screenshot.find("img").each((/** @type {number} */ _, /** @type {HTMLImageElement} */ img) => {
        const src = img.getAttribute("src");
        if (src && context.galleryUrls.has(src)) screenshot.empty();
    });
}

/** @param {any} context @param {any} movieService */
export function createFc2SourceLinks(context, movieService) {
    const jq = /** @type {any} */ (globalThis).$;
    const links = jq('<div class="jhs-fc2-source-links" aria-label="影片来源"></div>');
    const providerLinks = movieService.sourceUrls({ carNum: context.carNum }, ["fc2ppvdb", "fc2content"]);
    // A native FC2 record can still carry a third-party source URL.
    const originalRoute = context.source === "123av" ? context.url : context.movieId && `/v/${encodeURIComponent(context.movieId)}`;
    const original = normalizeHttpUrl(originalRoute, context.root[0].ownerDocument.URL);
    const values = [["123av" === context.source ? `${PRODUCT_NAMES.av123} 原页面` : `${PRODUCT_NAMES.javdb} 原页面`, original], ...providerLinks.map((/** @type {any} */ item) => [item.providerId === "fc2ppvdb" ? "FC2CMADB" : `${PRODUCT_NAMES.fc2} 市场`, item.url])];
    values.forEach(([label, href]) => href && links.append(jq("<a></a>").addClass("jhs-btn jhs-btn--ghost jhs-btn--sm").attr({ href, target: "_blank", rel: "noopener noreferrer" }).text(label)));
    return links;
}

/** @param {any} error */
export function fc2LookupError(error) {
    if (error?.code === "NOT_FOUND" || error?.details?.status === 404) return "FC2CMADB 页面不存在或已删除";
    if (["AUTH_REQUIRED", "CF_BLOCKED"].includes(error?.code) || error?.details?.status === 403) return "FC2CMADB 限制访问，请前往原站查看";
    return error instanceof TypeError || error?.code === "INVALID_RESPONSE" ? "FC2CMADB 页面格式异常" : "FC2CMADB 加载失败";
}

/** @param {any} host @param {any[]} actors @param {(id:string,name:string,page:number)=>void} show */
export function renderFc2Credits(host, actors, show) {
    const jq = /** @type {any} */ (globalThis).$;
    host.empty().attr("aria-busy", "false");
    if (!actors.length) return renderFc2State(host, "FC2CMADB 暂无演员信息");
    for (const actor of actors) {
        const id = actor.url?.match(/^https:\/\/fc2cmadb\.com\/actresses\/([1-9]\d*)$/)?.[1];
        const row = jq('<div class="jhs-fc2-actors"></div>').appendTo(host);
        if (!id) {
            row.append(jq("<span></span>").text(actor.name + "（未关联演员 ID）"));
            continue;
        }
        row.append(jq('<a target="_blank" rel="noopener noreferrer"></a>').attr("href", actor.url).text(actor.name),
            jq('<button type="button" class="jhs-btn jhs-btn--secondary">查看作品</button>')
                .attr("aria-label", "查看 " + actor.name + " 的作品").on("click", () => show(id, actor.name, 1)));
    }
}

/** @param {any} host @param {string} name @param {number} page @param {any} result @param {(page:number)=>void} go */
export function renderFc2Works(host, name, page, result, go) {
    const jq = /** @type {any} */ (globalThis).$;
    host.empty().attr("aria-busy", "false");
    const nav = jq('<div class="jhs-fc2-actors"></div>').appendTo(host);
    nav.append(jq("<strong></strong>").text(name + " · 第 " + page + " / " + result.maxPage + " 页"));
    for (const offset of [-1, 1]) {
        const next = page + offset;
        nav.append(jq('<button type="button" class="jhs-btn jhs-btn--secondary"></button>')
            .text(offset < 0 ? "上一页" : "下一页").prop("disabled", next < 1 || next > result.maxPage).on("click", () => go(next)));
    }
    if (!result.items.length) host.append(jq("<span></span>").text("暂无作品"));
    for (const item of result.items) {
        host.append(jq('<a target="_blank" rel="noopener noreferrer"></a>').attr("href", item.url).text([item.carNum, item.title].filter(Boolean).join(" ")));
    }
}

/** @param {{ detailSource?: string, detailFallbackReason?: string } | null | undefined} movie @param {null | (() => void)} [onRetry] @returns {HTMLElement | null} */
export function createFc2SourceStatusBadge(movie, onRetry = null) {
    if (!movie?.detailSource || movie.detailSource === "javdb") return null;
    const banner = createSourceFallbackBanner({
        doc: document,
        sourceId: movie.detailSource,
        reason: movie.detailFallbackReason,
        onRetry,
    });
    banner.classList.add("jhs-fc2-source-banner");
    return banner;
}
