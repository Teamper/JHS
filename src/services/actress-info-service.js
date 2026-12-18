// @ts-check

import { collectActressLookupNames, normalizeActressLookupName } from "../core/actress-measurements.js";
import { CACHE_TTL } from "../core/cache-policy.js";
import { JhsError, isAbortError, isNotFoundError, isTransientBlockError } from "../core/jhs-error.js";

export class ActressInfoService {
    /** @param {import("../app/integration-registry.js").IntegrationRegistry} integrations @param {import("./cache-service.js").CacheService} cache */
    constructor(integrations, cache) { this.integrations = integrations; this.cache = cache; }

    /** @param {string} name */
    profileUrl(name) {
        for (const manifest of this.integrations.list("person.actress-info")) {
            const adapter = this.integrations.getAdapter(manifest.id);
            if (typeof adapter.profileUrl === "function") return adapter.profileUrl(name);
        }
        return "";
    }

    /** @param {string} name @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope, refresh?: boolean}} [options] */
    async lookup(name, options = {}) {
        const normalized = normalizeActressLookupName(name);
        if (!normalized) return null;
        const key = `actress-info:v4:${normalized}`;
        if (!options.refresh) {
            const cached = await this.cache.get("actress-info", key, { scope: "public" });
            if (cached.hit) return cached.value;
        }
        const generation = this.cache.generation("actress-info");
        for (const manifest of this.integrations.list("person.actress-info")) {
            const adapter = this.integrations.getAdapter(manifest.id);
            if (typeof adapter.lookup !== "function") continue;
            try {
                const result = await adapter.lookup(normalized, options);
                await this.cache.set("actress-info", key, result ?? null, {
                    scope: "public",
                    ttlMs: result ? CACHE_TTL.actressInfo : CACHE_TTL.actressInfoNegative,
                    negative: !result,
                    generation,
                });
                return result ?? null;
            } catch (error) {
                if (isAbortError(error)) throw error;
                if (isNotFoundError(error)) {
                    await this.cache.set("actress-info", key, null, {
                        scope: "public",
                        ttlMs: CACHE_TTL.actressInfoNegative,
                        negative: true,
                        generation,
                    });
                    return null;
                }
                throw error;
            }
        }
        return null;
    }

    /** @param {string | string[]} names @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope, refresh?: boolean}} [options] */
    async lookupAny(names, options = {}) {
        /** @type {string[]} */
        const candidates = [];
        const seen = new Set();
        for (const raw of collectActressLookupNames(names)) {
            const candidate = normalizeActressLookupName(raw);
            if (!candidate || seen.has(candidate)) continue;
            seen.add(candidate);
            candidates.push(candidate);
        }
        for (const candidate of candidates) {
            if (options.scope?.signal?.aborted) {
                throw new JhsError("ABORTED", "请求已取消", { source: "actress-info", cause: options.scope.signal.reason });
            }
            try {
                const info = await this.lookup(candidate, options);
                if (info) return { info, matchedName: candidate };
            } catch (error) {
                if (isAbortError(error) || isTransientBlockError(error)) throw error;
                if (isNotFoundError(error)) continue;
                throw error;
            }
        }
        return null;
    }
    /** @param {string} providerId @param {Record<string, any>} actorRef @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope, ttlMs?: number}} [options] */
    async movies(providerId, actorRef, options = {}) {
        const manifest = this.integrations.list("actor.movies").find((item) => item.id === providerId);
        const adapter = manifest && this.integrations.getAdapter(manifest.id);
        if (typeof adapter?.listActorMovies !== "function") {
            throw new JhsError("UNAVAILABLE", `演员作品来源不可用: ${providerId}`, { source: providerId });
        }
        return adapter.listActorMovies(actorRef, options);
    }
    /** @param {string} providerId @param {Record<string, any>} actorRef @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope, ttlMs?: number, actorId?: string, pageUrl?: string, page?: number}} [options] */
    async moviePage(providerId, actorRef, options = {}) {
        const manifest = this.integrations.list("actor.movies").find(item => item.id === providerId);
        const adapter = manifest && this.integrations.getAdapter(manifest.id);
        if (typeof adapter?.listActorMoviePage !== "function") {
            throw new JhsError("UNAVAILABLE", `演员作品来源不可用: ${providerId}`, { source: providerId });
        }
        return adapter.listActorMoviePage(actorRef, options);
    }
    /** @param {string} providerId @param {Record<string, any>} query @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} [options] */
    async collection(providerId, query, options = {}) {
        const manifest = this.integrations.list("actor.collection").find((item) => item.id === providerId);
        if (!manifest) throw new TypeError(`Actor collection provider is unavailable: ${providerId}`);
        const adapter = this.integrations.getAdapter(manifest.id);
        if (typeof adapter?.listActorCollection !== "function") throw new TypeError(`Actor collection is unavailable: ${providerId}`);
        return adapter.listActorCollection(query, options);
    }
    /** @param {string} providerId @param {Record<string, any>} query @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} [options] */
    async searchActors(providerId, query, options = {}) {
        const manifest = this.integrations.list("actor.search").find((item) => item.id === providerId);
        if (!manifest) throw new TypeError(`Actor search provider is unavailable: ${providerId}`);
        const adapter = this.integrations.getAdapter(manifest.id);
        if (typeof adapter?.searchActors !== "function") throw new TypeError(`Actor search is unavailable: ${providerId}`);
        return adapter.searchActors(query, options);
    }
    /** @param {string} providerId @param {Record<string, any>} actorRef @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} [options] */
    async uncollect(providerId, actorRef, options = {}) {
        return this.changeCollection("uncollect", providerId, actorRef, options);
    }
    /** @param {string} providerId @param {Record<string, any>} actorRef @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} [options] */
    async collect(providerId, actorRef, options = {}) {
        return this.changeCollection("collect", providerId, actorRef, options);
    }
    /** @param {"collect" | "uncollect"} action @param {string} providerId @param {Record<string, any>} actorRef @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} options */
    async changeCollection(action, providerId, actorRef, options) {
        const manifest = this.integrations.list(`actor.${action}`).find(item => item.id === providerId);
        if (!manifest) throw new TypeError(`Actor provider is unavailable: ${providerId}`);
        const adapter = this.integrations.getAdapter(manifest.id), method = `${action}Actor`;
        if (typeof adapter?.[method] !== "function") throw new TypeError(`Actor ${action} is unavailable: ${providerId}`);
        return adapter[method](actorRef, options);
    }
    getAvatarSources() {
        return Object.freeze(this.integrations.list("person.avatar-search").flatMap((manifest) => {
            const adapter = this.integrations.getAdapter(manifest.id);
            return typeof adapter?.getSources === "function" ? adapter.getSources() : [];
        }));
    }
    /** @param {string[]} names @param {string} sourceId @param {{scope?: import("../core/lifecycle-scope.js").LifecycleScope}} [options] */
    async searchAvatars(names, sourceId, options = {}) {
        for (const manifest of this.integrations.list("person.avatar-search")) {
            const adapter = this.integrations.getAdapter(manifest.id);
            if (adapter?.getSources?.().some((/** @type {{id: string}} */ source) => source.id === sourceId)) return adapter.searchAvatars(names, { ...options, sourceId });
        }
        return [];
    }
    /** @param {string} providerId */
    placeholderUrl(providerId) {
        const adapter = this.integrations.getAdapter(providerId);
        return typeof adapter?.actorPlaceholderUrl === "function" ? adapter.actorPlaceholderUrl() : "";
    }
}
