// @ts-check
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { detectSite } from "../../core/site-context.js";

/** @param {string} html */
export function parseShortReviews(html) {
    if (typeof html !== "string") throw new JhsError("PARSE_ERROR", "JavDB 短评响应格式无效");
    if (/^\s*(?:window\.openAuthModal|window\.location.*\/login|need_login)/i.test(html)) {
        throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试加载评论");
    }
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (doc.querySelector('form[action="/login"], form[action="/users/sign_in"]')) {
        throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试加载评论");
    }
    const root = doc.querySelector("dl.review-items");
    if (!root && /^(?:暂无|暫無|no content)/i.test(doc.querySelector(".video-panel .message-body")?.textContent?.trim() || "")) {
        return { items: [], hasNext: false };
    }
    if (!root) throw new JhsError("PARSE_ERROR", "未识别 JavDB 短评页面");
    const items = [];
    for (const item of root.querySelectorAll(":scope > dt.review-item")) {
        const title = item.querySelector(".review-title"), body = item.querySelector(".content");
        if (!title || !body) continue;
        const score = title.querySelectorAll(".score-stars .icon-star:not(.gray)").length;
        const createdAt = title.querySelector(".time")?.textContent?.trim() || null;
        const likes = Number(title.querySelector(".likes-count, .likes button")?.textContent?.match(/\d+/)?.[0] ?? 0);
        title.querySelectorAll(".report, .likes, .score-stars, .time").forEach(node => node.remove());
        body.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
        items.push({ id: item.id, author: title.textContent?.trim() || "匿名用户", content: body.textContent?.trim() || "", score, createdAt, likes });
    }
    if (!items.length && root.childElementCount) throw new JhsError("PARSE_ERROR", "未识别 JavDB 短评条目");
    const next = doc.querySelector('.pagination a[rel="next"], .pagination a.pagination-next:not([disabled]), .pagination .next a');
    return { items, hasNext: !!next };
}

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http
 * @param {Location | URL | undefined} location @param {string} movieId
 * @param {{page?: number, scope?: any}} options */
export async function listShortReviews(http, location, movieId, options) {
    if (!/^[\w-]+$/.test(movieId)) throw new JhsError("INVALID_URL", "JavDB 影片 ID 无效");
    const sameSite = location?.protocol === "https:" && detectSite(location).isJavDB;
    const origin = sameSite ? location.origin : "https://javdb.com";
    // JavDB's latest-review tab spells its route "lastest" and serves ten rows at a time.
    const page = options.page ?? 1;
    throwIfAborted(options.scope?.signal);
    const url = new URL("/v/" + movieId + "/reviews/lastest", origin);
    url.searchParams.set("page", String(page));
    const response = await http.request({
        providerId: "javdb", capability: "movie.reviews", method: "GET", url: url.href, responseType: "text",
        ...(sameSite && { transport: "native-fetch", nativeFallback: false }),
        headers: { "X-Requested-With": "XMLHttpRequest" }, retryCount: 0,
        requestOptions: { redirect: "error", cache: "no-store" },
        urlPolicy: { trustClass: "custom-public", expectedOrigin: origin, expectedUrl: url.href },
    }, options.scope);
    throwIfAborted(options.scope?.signal);
    const { items, hasNext } = parseShortReviews(response.data);
    return Object.assign(items, { hasNext });
}
