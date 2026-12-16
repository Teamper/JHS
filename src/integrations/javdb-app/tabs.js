// @ts-check
import { JhsError } from "../../core/jhs-error.js";
import { appId, rows } from "./business-data.js";

/** @typedef {import("./business-data.js").ReadOptions} ReadOptions */

/** @param {number} [value] */
export function positive(value = 1) {
    if (!Number.isSafeInteger(value) || value < 1) throw new JhsError("INVALID_URL", "分页参数无效");
    return value;
}

/** @param {any} data @param {number} length @param {number} page @param {number} limit */
export function more(data, length, page, limit) {
    const meta = data.pagination ?? data;
    if (typeof meta.has_next === "boolean") return meta.has_next;
    if ("next_page" in meta) return Number(meta.next_page) > page;
    if (meta.total_pages != null) return page < Number(meta.total_pages);
    if (meta.total_count != null) return page * limit < Number(meta.total_count);
    return length >= limit;
}

/** @param {any} item */
export function listInfo(item) {
    const { movies_count, collections_count, views_count } = item;
    return {
        id: appId(item.id), name: String(item.name ?? ""), createdAt: item.created_at || null,
        ...(movies_count != null && { movieCount: Number(movies_count) }),
        ...(collections_count != null && { collectionCount: Number(collections_count) }),
        ...(views_count != null && { viewCount: Number(views_count) }),
    };
}

/** @param {import("./business-data.js").AppClient} client */
export function createJavDbAppTabs(client) {
    return {
        /** @param {string} movieId @param {ReadOptions} [options] */
        async listRelated(movieId, { scope, page = 1, limit = 20 } = {}) {
            const data = await client.request("/v1/lists/related", {
                movie_id: appId(movieId), page: positive(page), limit: positive(limit),
            }, { scope, allowAuthFallback: true });
            const items = rows(data, "lists").map(listInfo);
            return Object.assign(items, { hasNext: more(data, items.length, page, limit) });
        },
        /** @param {string} movieId @param {ReadOptions} [options] */
        async listReviews(movieId, { scope, page = 1, limit = 20 } = {}) {
            const data = await client.request("/v1/movies/" + appId(movieId) + "/reviews", {
                page: positive(page), limit: positive(limit),
            }, { scope, allowAuthFallback: true });
            // The API can include null slots. Count them for pagination only.
            const reviews = data?.reviews;
            const items = rows({ reviews: Array.isArray(reviews) ? reviews.filter(item => item !== null) : null }, "reviews").map(item => ({
                id: item.id == null ? "" : appId(item.id), author: String(item.username || "匿名用户"), content: String(item.content ?? ""),
                score: Number(item.score) || 0, createdAt: item.created_at || null, likes: Number(item.likes_count) || 0,
            }));
            return Object.assign(items, { hasNext: more(data, reviews.length, page, limit) });
        },
    };
}
