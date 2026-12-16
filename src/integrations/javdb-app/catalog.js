// @ts-check
import { JhsError } from "../../core/jhs-error.js";
import { appId, imageUrl, rows } from "./business-data.js";

/** @typedef {import("./business-data.js").ReadOptions} ReadOptions */
/** @typedef {{kind:string,id?:string,keyword?:string,period?:string,page?:number,year?:number|string}} Query */

const entities = new Map([["actor", "a"], ["maker", "m"], ["series", "s"], ["list", "l"]]);

/** @param {number} [value] */
function positive(value = 1) {
    if (!Number.isSafeInteger(value) || value < 1) throw new JhsError("INVALID_URL", "分页参数无效");
    return value;
}

/** @param {any} data @param {number} length @param {number} page @param {number} limit */
function more(data, length, page, limit) {
    const meta = data.pagination ?? data;
    if (typeof meta.has_next === "boolean") return meta.has_next;
    if ("next_page" in meta) return Number(meta.next_page) > page;
    if (meta.total_pages != null) return page < Number(meta.total_pages);
    if (meta.total_count != null) return page * limit < Number(meta.total_count);
    return length >= limit;
}

/** @param {any} item */
function listInfo(item) {
    const { movies_count, collections_count, views_count } = item;
    return {
        id: appId(item.id), name: String(item.name ?? ""), createdAt: item.created_at || null,
        ...(movies_count != null && { movieCount: Number(movies_count) }),
        ...(collections_count != null && { collectionCount: Number(collections_count) }),
        ...(views_count != null && { viewCount: Number(views_count) }),
    };
}

/** @param {import("./business-data.js").AppClient} client */
export function createJavDbAppCatalog(client) {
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
        /** @param {Query} query @param {ReadOptions} [options] */
        async browse(query, { scope } = {}) {
            const { kind, period = "daily", year } = query;
            const page = positive(query.page), limit = 20;
            if (year && !/^\d{4}$/.test(String(year))) throw new JhsError("INVALID_URL", "年份无效");
            const paging = { page, limit };
            const auth = !entities.has(kind);
            /** @param {string} title @param {string} path @param {Record<string,any>} params
             * @param {"movie"|"actor"|"list"} [type] @param {boolean} [paged] @param {string} [description] */
            async function read(title, path, params, type = "movie", paged = true, description = "") {
                const data = await client.request(path, params, { scope, auth });
                const items = rows(data, type + "s").map(item => ({
                    id: appId(item.id), kind: type, name: String(item.name || item.name_zht || item.title || item.number || ""),
                    ...(item.number && { number: String(item.number) }),
                    ...(item.release_date && { subtitle: String(item.release_date) }),
                    ...(type === "list" && listInfo(item)),
                    cover: imageUrl(item.thumb_url || item.cover_url || item.avatar_url) ?? undefined,
                }));
                return { title, description, items, hasNext: paged && more(data, items.length, page, limit) };
            }
            if (kind === "tags" && !query.id) {
                const data = await client.request("/v2/tags", { type: "0" }, { scope, auth: true });
                const items = rows(data, "tags").flatMap(group => rows(group, "tags").map(tag => ({
                    id: appId(tag.id), kind: "tags", name: String(tag.name || tag.id), subtitle: String(group.category || ""),
                })));
                return { title: "标签分类", items, hasNext: false };
            }
            const letter = entities.get(kind);
            if (letter || kind === "tags") {
                const id = appId(query.id);
                let title = "标签影片", description = "";
                if (letter) {
                    const path = kind === "series" ? "series" : kind + "s";
                    const data = await client.request("/v1/" + path + "/" + id, {}, { scope });
                    const entity = data?.[kind] ?? data;
                    if (!entity || (entity.id != null && appId(entity.id) !== id)) throw new JhsError("INVALID_RESPONSE", "JavDB 实体信息不一致");
                    title = String(entity.name || entity.name_zht || id);
                    description = String(entity.description || "");
                }
                return read(title, "/v1/movies/tags", {
                    ...paging, sort_by: "release", order_by: "desc",
                    filter_by: letter ? "0:" + letter + ":" + id : "0:t::" + id + ":" + (year ?? "") + "::",
                    ...(letter && { filter_by_tags: "" }),
                }, "movie", true, description);
            }
            switch (kind) {
                case "search":
                case "actorSearch":
                case "listSearch": {
                    const type = kind === "search" ? "movie" : kind === "actorSearch" ? "actor" : "list";
                    const q = query.keyword?.trim();
                    if (!q) throw new JhsError("INVALID_URL", "请输入搜索关键词");
                    return read(q, "/v2/search", { ...paging, q, type }, type);
                }
                case "top250":
                    return read("TOP 250", "/v1/movies/top", { ...paging, type: year ? "year" : "all",
                        type_value: year ? String(year) : "all", start_rank: 1, ignore_watched: "false" });
                case "moviesRanking":
                case "actorsRanking":
                case "playback":
                    if (!["daily", "weekly", "monthly"].includes(period)) throw new JhsError("INVALID_URL", "榜单周期无效");
                    if (kind === "actorsRanking") return read("演员排行", "/v1/rankings/actors", { type: period }, "actor", false);
                    if (kind === "playback") return read("播放排行", "/v1/rankings/playback", { period, filter_by: "0" }, "movie", false);
                    return read("影片排行", "/v1/rankings", { period, type: "0" }, "movie", false);
                case "myLists": return read("我的清单", "/v1/lists", { ...paging, sort_by: "created" }, "list");
                case "collectedActors": return read("收藏的演员", "/v1/users/collected_actors", { page }, "actor");
                case "recent": return read("最近浏览", "/v1/users/recent_viewed", {}, "movie", false);
                case "want":
                case "watched":
                    return read(kind === "want" ? "想看" : "看过", "/v2/users/review_movies", { page, status: kind === "want" ? "want_watch" : "watched" });
                default: throw new JhsError("UNSUPPORTED", "不支持的 JavDB 目录");
            }
        },
    };
}
