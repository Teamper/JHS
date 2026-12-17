// @ts-check
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { detectSite } from "../../core/site-context.js";

import { parseShortReviews } from "./short-reviews.js";

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http
 * @param {Location | URL | undefined} location @param {string} movieId
 * @param {{page?: number, scope?: any}} options @param {"movie.related" | "movie.reviews"} capability */
export async function loadMovieTab(http, location, movieId, options, capability) {
    if (!/^[\w-]+$/.test(movieId)) throw new JhsError("INVALID_URL", "JavDB 影片 ID 无效");
    const sameSite = location?.protocol === "https:" && detectSite(location).isJavDB;
    const origin = sameSite ? location.origin : "https://javdb.com";
    // JavDB's latest-review tab spells its route "lastest" and serves ten rows at a time.
    const page = options.page ?? 1;
    throwIfAborted(options.scope?.signal);
    const path = capability === "movie.related" ? "/lists/related" : "/reviews/lastest";
    const url = new URL("/v/" + movieId + path, origin);
    if (page !== 1 || capability === "movie.reviews") url.searchParams.set("page", String(page));
    const response = await http.request({
        providerId: "javdb", capability, method: "GET", url: url.href, responseType: "text",
        ...(sameSite && { transport: "native-fetch", nativeFallback: false }),
        headers: { "X-Requested-With": "XMLHttpRequest" }, retryCount: 0,
        requestOptions: { redirect: "follow", cache: "no-store" },
        urlPolicy: { trustClass: "custom-public", expectedOrigin: origin },
    }, options.scope);
    throwIfAborted(options.scope?.signal);
    const final = new URL(response.finalUrl || url.href, origin);
    if (final.origin !== origin) throw new JhsError("INVALID_URL", "JavDB 页面来源不一致");
    if (/^\/(?:login|users\/sign_in)\/?$/.test(final.pathname)) {
        throw new JhsError("AUTH_REQUIRED", capability === "movie.related" ? "请先登录 JavDB 网页，再重试加载清单" : "请先登录 JavDB 网页，再重试加载评论");
    }
    if (/^\/plans(?:\/|$)/.test(final.pathname)) {
        throw new JhsError("VIP_REQUIRED", capability === "movie.related" ? "JavDB 要求会员权限才能查看相关清单" : "JavDB 要求会员权限才能查看短评");
    }
    const { items, hasNext } = capability === "movie.related" ? parseRelatedLists(response.data, url) : parseShortReviews(response.data);
    return Object.assign(items, { hasNext });
}

/** @param {string} html @param {URL} url */
export function parseRelatedLists(html, url) {
    if (typeof html !== "string") throw new JhsError("PARSE_ERROR", "JavDB 清单响应格式无效");
    const body = html.trim();
    if (body === "need_vip") throw new JhsError("VIP_REQUIRED", "JavDB 要求会员权限才能查看相关清单");
    const doc = new DOMParser().parseFromString(body, "text/html");
    if (/^(?:window\.(?:openAuthModal|location\.href)|need_login)/i.test(body) || doc.querySelector('form[action="/login"], form[action="/users/sign_in"]')) {
        throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试加载清单");
    }
    const seen = new Set(), items = [];
    for (const link of doc.querySelectorAll("a[href]")) {
        const href = link.getAttribute("href") || "";
        if (!URL.canParse(href, url)) continue;
        const target = new URL(href, url);
        const id = target.pathname.match(/^\/lists\/([\w-]+)\/?$/)?.[1];
        if (!id || target.origin !== url.origin || seen.has(id)) continue;
        const title = link.querySelector(".title, .name, strong") ?? link;
        const name = title.textContent?.trim() || link.getAttribute("title")?.trim();
        if (!name) continue;
        seen.add(id);
        items.push({ id, name });
    }
    if (!items.length) {
        if (/^(?:暂无|暫無|没有相关清单|沒有相關清單|no (?:related )?(?:lists|content|results))/.test(doc.body.textContent?.trim().toLowerCase() || "")) {
            return { items, hasNext: false };
        }
        throw new JhsError("PARSE_ERROR", "未识别 JavDB 清单页面");
    }
    const next = doc.querySelector('a[rel="next"], .pagination a.pagination-next:not([disabled]), .pagination .next a');
    return { items, hasNext: !!next };
}
