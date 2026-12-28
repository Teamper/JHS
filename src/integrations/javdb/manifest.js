// @ts-check
import { parseJavDbActorMoviePage, parseJavDbActorCollection, parseJavDbActorSearch } from "../../core/javdb-html-parser.js";

import { defineIntegration } from "../../contracts/manifests.js";
import { PORT, SERVICE } from "../../contracts/tokens.js";
import { createWebMovieReader } from "./web-movies.js";
import { assertJavDbScanAllowed } from "../../core/javdb-scan-guard.js";
import { detectSite } from "../../core/site-context.js";
import { JhsError } from "../../core/jhs-error.js";
import { createJavDbWebLists } from "./web-lists.js";
import { loadMovieTab } from "./web-movie-tabs.js";
import { createJavDbWebReview } from "./web-review.js";

/**
 * @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http
 * @param {{location?: Location | URL, parseActorMoviePage?: typeof parseJavDbActorMoviePage,
 *   parseActorCollection?: typeof parseJavDbActorCollection, parseActorSearch?: typeof parseJavDbActorSearch} | null} hostAdapter
 */
export function createJavDbAdapter(http, hostAdapter = null) {
    const movies = createWebMovieReader(http, hostAdapter);
    /** @param {string} baseUrl */
    const hostPolicy = (baseUrl) => {
        const origin = new URL(baseUrl).origin, hostname = new URL(baseUrl).hostname, builtin = hostname === "javdb.com" || hostname.endsWith(".javdb.com");
        return builtin ? { trustClass: "builtin-public", hosts: ["javdb.com"], expectedOrigin: origin } : { trustClass: "custom-public", expectedOrigin: origin };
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
        const location = hostAdapter?.location;
        const sameOrigin = location?.protocol === "https:" && location.origin === url.origin && detectSite(location).isJavDB;
        const response = await http.request({
            providerId: "javdb-host", capability: "actor.movies", retryCount: 0, method: "GET", url: url.href, responseType: "text",
            // Keep in-flight deduplication and the configured HTTP timeout, but never cache page-session HTML or replay via GM.
            ...(sameOrigin && { transport: "native-fetch", nativeFallback: false, requestOptions: { cache: "no-store" }, cacheAccept: () => false }),
            refreshCache: options.ttlMs === 0, urlPolicy: hostPolicy(baseUrl),
        }, options.scope);
        assertJavDbScanAllowed(response.data);
        const final = new URL(response.finalUrl || url.href, url);
        if (/^\/(?:login|users\/sign_in)\/?$/.test(final.pathname)) throw new JhsError("AUTH_REQUIRED", "演员页要求重新登录");
        if (final.origin !== url.origin || final.pathname.replace(/\/$/u, "") !== url.pathname.replace(/\/$/u, "")) {
            throw new JhsError("PARSE_ERROR", "演员作品页面跳转至其他地址");
        }
        if (typeof hostAdapter?.parseActorMoviePage === "function") return hostAdapter.parseActorMoviePage(response.data, final.href);
        return parseJavDbActorMoviePage(response.data, final.href);
    };
    return Object.freeze({
        contracts: ["MovieRef", "MovieDetail", "Actor", "Magnet", "Review", "RelatedList", "MovieList"],
        ...createJavDbWebLists(http),
        ...createJavDbWebReview(http),
        actorPlaceholderUrl: () => "https://c0.jdbstatic.com/images/actor_unknow.jpg",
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
            assertJavDbScanAllowed(response.data);
            if (typeof hostAdapter?.parseActorCollection === "function") return hostAdapter.parseActorCollection(response.data, response.finalUrl || url.href);
            return parseJavDbActorCollection(response.data, response.finalUrl || url.href);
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
            return parseJavDbActorSearch(response.data, finalUrl);
        },
        collectActor: (/** @type {Parameters<typeof changeActorCollection>[0]} */ actorRef, options = {}) => changeActorCollection(actorRef, options, "collect"),
        uncollectActor: (/** @type {Parameters<typeof changeActorCollection>[0]} */ actorRef, options = {}) => changeActorCollection(actorRef, options, "uncollect"),
        ...movies,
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
    id: "javdb", trustClass: "builtin-public", hosts: ["javdb.com", "c0.jdbstatic.com"],
    capabilities: ["movie.search", "movie.detail", "movie.magnets", "movie.ranking", "movie.state", "movie.reviews", "movie.related", "actor.lookup", "actor.movies", "actor.collection", "actor.search", "actor.collect", "actor.uncollect", "actor.avatar-placeholder", "account.web-review", "lists.membership"],
    requires: [SERVICE.http, PORT.javdbHost, SERVICE.javdbApp],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http], hostAdapter: dependencies[PORT.javdbHost], app: dependencies[SERVICE.javdbApp] }),
    createAdapter: (/** @type {any} */ client) => {
        const web = createJavDbAdapter(client.http, client.hostAdapter);
        return client.app ? client.app.withWeb(web) : web;
    }, createHostAdapter: null,
    cachePolicy: { "movie.search": "none", "movie.detail": "none", "movie.magnets": "none", "movie.ranking": "none", "movie.state": "none", "movie.reviews": "none", "movie.related": "none", "actor.lookup": "none", "actor.movies": "public-5m", "actor.collection": "none", "actor.search": "none", "actor.collect": "none", "actor.uncollect": "none", "actor.avatar-placeholder": "none", "account.web-review": "none", "lists.membership": "none" }, quality: "silver",
});
