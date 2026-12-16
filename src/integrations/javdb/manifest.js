// @ts-check

import { defineIntegration } from "../../contracts/manifests.js";
import { CACHE, PORT, SERVICE } from "../../contracts/tokens.js";
import { normalizeMovieCarNum } from "../../core/movie-identity.js";
import { movieCodeKey } from "../../core/movie-code-evidence.js";
import { createFc2WebReader, readFc2Magnets } from "./fc2-web.js";
import { createJavDbSignature } from "./signature.js";
import { JhsError } from "../../core/jhs-error.js";
import { createJavDbWebLists } from "./web-lists.js";
import { loadMovieTab } from "./web-movie-tabs.js";
import { createJavDbWebReview } from "./web-review.js";

const API_ORIGIN = "https://jdforrepam.com";

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http @param {() => string} sign @param {Pick<import("../../platform/hosts/javdb-host-adapter.js").JavDbHostAdapter, "location" | "parseActorMoviePage" | "parseActorCollection" | "parseActorSearch"> | null} hostAdapter @param {{get:(key:string)=>Promise<string>} | null} [credential] */
export function createJavDbAdapter(http, sign = createJavDbSignature, hostAdapter = null, credential = null) {
    const web = createFc2WebReader(http, hostAdapter);
    /** @param {string} movieId @param {unknown} number @param {any} scope */
    async function fc2Page(movieId, number, scope) {
        const code = movieCodeKey(String(number || ""));
        if (!web || !code.startsWith("FC2-")) return null;
        try { return await web.page(movieId, code, scope); }
        catch (error) {
            if (error instanceof JhsError && ["PARSE_ERROR", "NETWORK_ERROR", "TIMEOUT"].includes(error.code)) return null;
            throw error;
        }
    }
    /** @param {string} baseUrl */
    const hostPolicy = (baseUrl) => {
        const origin = new URL(baseUrl).origin, hostname = new URL(baseUrl).hostname, builtin = hostname === "javdb.com" || hostname.endsWith(".javdb.com");
        return builtin ? { trustClass: "builtin-public", hosts: ["javdb.com"], expectedOrigin: origin } : { trustClass: "custom-public", expectedOrigin: origin };
    };
    /** @param {string} path @param {Record<string, unknown>} query @param {{scope?: any}} options @param {Record<string, string>} [headers] @param {string} capability */
    const request = async (path, query, options = {}, headers = {}, capability = "movie.detail") => {
        const url = new URL(path, API_ORIGIN);
        Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, String(value)));
        const token = credential ? await credential.get("jhs_appAuthorization") : "";
        const response = await http.request({
            providerId: "javdb", capability, method: "GET", url: url.href, responseType: "json",
            headers: { jdSignature: sign(), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
            varyHeaders: ["authorization"],
            cacheAccept: (/** @type {any} */ response) => {
                const payload = response.data;
                if (payload?.success === 0) return false;
                if (capability === "movie.detail") return Boolean(payload?.data?.movie?.number);
                if (capability === "movie.search") return Array.isArray(payload?.data?.movies);
                return true;
            },
            urlPolicy: { trustClass: "builtin-public", hosts: ["jdforrepam.com"] },
        }, options.scope);
        const payload = response.data;
        if (payload?.success === 0) {
            if (/登[录錄入]|log[ -]?in|sign[ -]?in/i.test(String(payload.message || ""))) {
                throw new JhsError("AUTH_REQUIRED", "请在脚本中登录 JavDB 账号后重试", { source: "javdb" });
            }
            throw new JhsError("INVALID_RESPONSE", "JavDB API 请求未成功", { source: "javdb" });
        }
        return payload;
    };
    /** @param {{actorId: string, baseUrl?: string, csrfToken: string}} actorRef @param {{scope?: any}} options @param {"collect" | "uncollect"} action */
    const changeActorCollection = async (actorRef, options, action) => {
        if (!actorRef.csrfToken) throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页");
        const baseUrl = new URL(actorRef.baseUrl || "https://javdb.com").origin;
        const url = new URL(`/actors/${encodeURIComponent(actorRef.actorId)}/${action}`, baseUrl);
        const response = await http.request({
            providerId: "javdb-host", capability: `actor.${action}`, method: "POST", url: url.href, body: "null", responseType: "text", retryCount: 0,
            headers: { "Content-Type": "application/json", "x-csrf-token": actorRef.csrfToken }, urlPolicy: hostPolicy(baseUrl),
        }, options.scope);
        if (response.finalUrl && /^\/(?:login|users\/sign_in)\/?$/u.test(new URL(response.finalUrl, url).pathname)) {
            throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页");
        }
        return Object.freeze({ success: typeof response.data === "string" && response.data.includes(action === "collect" ? "addClass" : "removeClass") });
    };
    /** @param {{actorId?: string, baseUrl?: string, pageUrl?: string, page?: number}} actorRef @param {{scope?: any, ttlMs?: number, actorId?: string, pageUrl?: string, page?: number}} [options] */
    const listActorMoviePage = async (actorRef, options = {}) => {
        const baseUrl = new URL(actorRef.baseUrl || "https://javdb.com").origin;
        const id = actorRef.actorId ?? options.actorId;
        const path = id ? `/actors/${encodeURIComponent(id)}` : null;
        const actorUrl = new URL(path ?? "/", baseUrl);
        const url = new URL(options.pageUrl ?? actorRef.pageUrl ?? actorUrl, actorUrl);
        if (url.origin !== baseUrl || url.username || url.password || !/^\/actors\/[\w-]+\/?$/u.test(url.pathname) ||
            (path && url.pathname.replace(/\/$/u, "") !== path)) throw new JhsError("INVALID_URL", "演员作品分页地址无效");
        url.hash = "";
        url.searchParams.set("t", "d");
        const page = options.page ?? actorRef.page;
        if (page && !url.searchParams.has("page") && page > 1) url.searchParams.set("page", String(page));
        const response = await http.request({
            providerId: "javdb-host", capability: "actor.movies", method: "GET", url: url.href, responseType: "text",
            refreshCache: options.ttlMs === 0, urlPolicy: hostPolicy(baseUrl),
        }, options.scope);
        const final = new URL(response.finalUrl || url.href, url);
        if (final.origin !== url.origin || final.pathname.replace(/\/$/u, "") !== url.pathname.replace(/\/$/u, "")) {
            throw new JhsError("PARSE_ERROR", "演员作品页面跳转至其他地址");
        }
        if (typeof hostAdapter?.parseActorMoviePage !== "function") throw new TypeError("JavDB HostAdapter parser is unavailable");
        return hostAdapter.parseActorMoviePage(response.data, final.href);
    };
    return Object.freeze({
        contracts: ["MovieRef", "MovieDetail", "Actor", "Magnet", "Review", "RelatedList", "AccountSession", "MovieList"],
        ...createJavDbWebLists(http),
        ...createJavDbWebReview(http),
        actorPlaceholderUrl: () => "https://c0.jdbstatic.com/images/actor_unknow.jpg",
        /** @param {{username: string, password: string}} credentials @param {{scope?: any}} [options] */
        async login(credentials, options = {}) {
            const url = new URL("/api/v1/sessions", API_ORIGIN);
            Object.entries({
                username: credentials.username, password: credentials.password,
                device_uuid: "04b9534d-5118-53de-9f87-2ddded77111e", device_name: "iPhone", device_model: "iPhone",
                platform: "ios", system_version: "17.4", app_version: "official", app_version_number: "1.9.29", app_channel: "official",
            }).forEach(([key, value]) => url.searchParams.set(key, value));
            const response = await http.request({
                providerId: "javdb", capability: "account.login", method: "POST", url: url.href, responseType: "json", circuitGroup: "account-mutation", retryCount: 0,
                headers: { "user-agent": "Dart/3.5 (dart:io)", "accept-language": "zh-TW", "content-type": "multipart/form-data; boundary=--dio-boundary-2210433284", jdsignature: sign() },
                urlPolicy: { trustClass: "builtin-public", hosts: ["jdforrepam.com"] },
            }, options.scope);
            const payload = response.data;
            if (payload?.success === 0) return Object.freeze({ success: false, token: null, message: String(payload.message || "登录失败") });
            if (payload?.success !== 1 || typeof payload?.data?.token !== "string") throw new JhsError("INVALID_RESPONSE", String(payload?.message || "JavDB 登录响应无效"), { source: "javdb" });
            return Object.freeze({ success: true, token: payload.data.token, message: String(payload.message || "") });
        },
        listActorMoviePage,
        /** @type {(...args: Parameters<typeof listActorMoviePage>) => Promise<Awaited<ReturnType<typeof listActorMoviePage>>["items"]>} */
        async listActorMovies(...args) {
            return (await listActorMoviePage(...args)).items;
        },
        /** @param {{baseUrl?: string, pageUrl?: string}} query @param {{scope?: any}} [options] */
        async listActorCollection(query, options = {}) {
            const baseUrl = new URL(query.baseUrl || "https://javdb.com").origin, url = new URL(query.pageUrl || "/users/collection_actors", baseUrl);
            const response = await http.request({
                providerId: "javdb-host", capability: "actor.collection", method: "GET", url: url.href, responseType: "text", urlPolicy: hostPolicy(baseUrl),
            }, options.scope);
            if (typeof hostAdapter?.parseActorCollection !== "function") throw new TypeError("JavDB HostAdapter collection parser is unavailable");
            return hostAdapter.parseActorCollection(response.data, response.finalUrl || url.href);
        },
        /** @param {{keyword?: string, name?: string, baseUrl?: string}} query @param {{scope?: any}} [options] */
        async searchActors(query, options = {}) {
            const keyword = String(query?.keyword ?? query?.name ?? "").trim();
            if (!keyword) return Object.freeze({ state: "valid", isEmpty: true, actors: Object.freeze([]), nextUrl: null });
            const baseUrl = new URL(query.baseUrl || "https://javdb.com").origin, url = new URL("/search", baseUrl);
            url.searchParams.set("q", keyword);
            url.searchParams.set("f", "actor");
            const response = await http.request({
                providerId: "javdb-host", capability: "actor.search", method: "GET", url: url.href, responseType: "text", urlPolicy: hostPolicy(baseUrl),
            }, options.scope);
            const finalUrl = response.finalUrl || url.href;
            if (typeof hostAdapter?.parseActorSearch === "function") return hostAdapter.parseActorSearch(response.data, finalUrl);
            if (typeof hostAdapter?.parseActorCollection === "function") return hostAdapter.parseActorCollection(response.data, finalUrl);
            throw new TypeError("JavDB HostAdapter search parser is unavailable");
        },
        collectActor: (/** @type {Parameters<typeof changeActorCollection>[0]} */ actorRef, options = {}) => changeActorCollection(actorRef, options, "collect"),
        uncollectActor: (/** @type {Parameters<typeof changeActorCollection>[0]} */ actorRef, options = {}) => changeActorCollection(actorRef, options, "uncollect"),
        /** @param {Record<string, unknown>} movieRef @param {{scope?: any}} [options] */
        async resolveMovie(movieRef, options = {}) {
            const carNum = normalizeMovieCarNum(movieRef.carNum);
            if (!carNum) return null;
            const code = movieCodeKey(carNum);
            if (web && code.startsWith("FC2-")) return web.search(code, options.scope);
            const payload = await request("/api/v2/search", { q: carNum, page: 1, type: "movie", limit: 20, movie_type: "all", from_recent: "false", movie_filter_by: "all", movie_sort_by: "relevance" }, options, { "user-agent": "Dart/3.5 (dart:io)", "accept-language": "zh-TW", host: "jdforrepam.com" }, "movie.search");
            if (!Array.isArray(payload?.data?.movies)) throw new Error(payload?.message || "JavDB search response is invalid");
            const match = payload.data.movies.find((/** @type {any} */ movie) => normalizeMovieCarNum(movie.number) === carNum);
            return match?.id ? Object.freeze({ carNum, movieId: String(match.id), providerId: "javdb" }) : null;
        },
        /** @param {Record<string, unknown>} movieRef @param {{scope?: any}} [options] */
        async getDetail(movieRef, options = {}) {
            const movieId = String(movieRef.movieId || "").trim();
            if (!movieId) throw new TypeError("JavDB movie id is required");
            const doc = await fc2Page(movieId, movieRef.carNum, options.scope);
            if (doc && web) return web.detail(doc, movieId, movieCodeKey(String(movieRef.carNum)));
            const payload = await request(`/api/v4/movies/${encodeURIComponent(movieId)}`, {}, options, {}, "movie.detail");
            const movie = payload?.data?.movie;
            if (!movie?.number) throw new Error(payload?.message || "JavDB detail response is invalid");
            const imageUrls = Array.isArray(movie.preview_images) ? movie.preview_images.map((/** @type {any} */ image) => String(image.large_url || "").replace(/https:\/\/[^/]+\/rhe951l4q/, "https://c0.jdbstatic.com")).filter(Boolean) : [];
            const coverUrl = movie.cover_url ? String(movie.cover_url).replace(/https:\/\/[^/]+\/rhe951l4q/, "https://c0.jdbstatic.com") : "";
            return Object.freeze({
                movieId: String(movie.id || movieId), carNum: normalizeMovieCarNum(movie.number),
                title: String(movie.title || movie.origin_title || ""),
                originalTitle: String(movie.origin_title || movie.title || ""),
                coverUrl: coverUrl || null,
                actors: Array.isArray(movie.actors) ? movie.actors.map((/** @type {any} */ actor) => Object.freeze({ id: String(actor.id), name: String(actor.name || ""), gender: Number(actor.gender) })) : [],
                duration: Number(movie.duration) || null, score: Number(movie.score) || 0, releaseDate: movie.release_date || null,
                watchedCount: Number(movie.watched_count) || 0, imageUrls: Object.freeze(imageUrls), providerId: "javdb",
            });
        },
        /** @param {Record<string, unknown>} movieRef @param {{scope?: any}} [options] */
        async listMagnets(movieRef, options = {}) {
            const movieId = String(movieRef.movieId || "").trim();
            if (!movieId) return [];
            const doc = await fc2Page(movieId, movieRef.carNum, options.scope);
            if (doc) return readFc2Magnets(doc);
            const payload = await request(`/api/v1/movies/${encodeURIComponent(movieId)}/magnets`, {}, options, {}, "movie.magnets");
            if (!Array.isArray(payload?.data?.magnets)) throw new Error(payload?.message || "JavDB magnet response is invalid");
            return payload.data.magnets.map((/** @type {any} */ item) => Object.freeze({
                hash: String(item.hash || ""), title: String(item.name || ""), hasHdTag: Boolean(item.hd), hasSubtitleTag: Boolean(item.cnsub),
                createdAt: item.created_at || null, seeders: Number(item.seeders) || 0, sizeMb: Number(item.size) || 0,
                fileCount: Number(item.files_count) || 0, providerId: "javdb",
            }));
        },
        /** @param {{period?: string, filter?: string, scope?: any}} [options] */
        async listRankings(options = {}) {
            const payload = await request("/api/v1/rankings/playback", { period: options.period || "daily", filter_by: options.filter || "high_score" }, options, {}, "movie.ranking");
            if (!Array.isArray(payload?.data?.movies)) throw new Error(payload?.message || "JavDB ranking response is invalid");
            return payload.data.movies.map((/** @type {any} */ movie) => Object.freeze({
                movieId: String(movie.id), carNum: normalizeMovieCarNum(movie.number), title: String(movie.origin_title || ""),
                coverUrl: String(movie.cover_url || "").replace(/https:\/\/[^/]+\/rhe951l4q/, "https://c0.jdbstatic.com"), releaseDate: movie.release_date || null,
                hasSubtitle: Boolean(movie.has_cnsub), magnetCount: Number(movie.magnets_count) || 0, newMagnets: Boolean(movie.new_magnets), providerId: "javdb",
            }));
        },
        /** @param {Record<string, unknown>} movieRef @param {{scope?: any, page?: number, limit?: number}} [options] */
        async listReviews(movieRef, options = {}) {
            const movieId = String(movieRef.movieId || "").trim();
            if (!movieId) return [];
            return loadMovieTab(http, hostAdapter?.location, movieId, options, "movie.reviews");
        },
        /** @param {Record<string, unknown>} movieRef @param {{scope?: any, page?: number, limit?: number}} [options] */
        async listRelated(movieRef, options = {}) {
            const movieId = String(movieRef.movieId || "").trim();
            if (!movieId) return [];
            return loadMovieTab(http, hostAdapter?.location, movieId, options, "movie.related");
        },
    });
}

export default defineIntegration({
    id: "javdb", trustClass: "builtin-public", hosts: ["javdb.com", "jdforrepam.com", "c0.jdbstatic.com"],
    capabilities: ["movie.search", "movie.detail", "movie.magnets", "movie.ranking", "movie.state", "movie.reviews", "movie.related", "movie.fc2-web", "actor.lookup", "actor.movies", "actor.collection", "actor.search", "actor.collect", "actor.uncollect", "actor.avatar-placeholder", "account.login", "account.want-read", "account.want-write", "account.web-review", "lists.membership"],
    requires: [SERVICE.http, PORT.javdbHost, SERVICE.credential],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http], hostAdapter: dependencies[PORT.javdbHost], credential: dependencies[SERVICE.credential] }),
    createAdapter: (/** @type {any} */ client) => createJavDbAdapter(client.http, createJavDbSignature, client.hostAdapter, client.credential), createHostAdapter: null,
    cachePolicy: { "movie.search": "public-7d", "movie.detail": CACHE.externalDetail, "movie.magnets": "public-1d", "movie.ranking": "public-1d", "movie.state": "none", "movie.reviews": "none", "movie.related": "none", "movie.fc2-web": "none", "actor.lookup": "none", "actor.movies": "public-5m", "actor.collection": "none", "actor.search": "none", "actor.collect": "none", "actor.uncollect": "none", "actor.avatar-placeholder": "none", "account.login": "none", "account.want-read": "none", "account.want-write": "none", "account.web-review": "none", "lists.membership": "none" }, quality: "silver",
});
