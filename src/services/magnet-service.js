// @ts-check

import { JhsError } from "../core/jhs-error.js";
import { extractInfoHash } from "./magnet-source-registry.js";
import { createCapabilityFallback } from "./capability-fallback.js";
import { assessMagnetQuality } from "../core/magnet-quality.js";

export class MagnetService {
    inspection = createCapabilityFallback();
    #inspections = new Map();

    /** @param {string} magnetUrl */
    getCachedInspection(magnetUrl) {
        const hash = /^magnet:\?/i.test(magnetUrl) && extractInfoHash(magnetUrl);
        const cached = this.#inspections.get(hash);
        if (!cached) return null;
        if (cached.until > Date.now()) return cached.value;
        this.#inspections.delete(hash);
        return null;
    }

    /** @param {string} magnet @param {{scope?: any}} [options] */
    async inspect(magnet, { scope } = {}) {
        const hash = /^magnet:\?/i.test(magnet) && extractInfoHash(magnet);
        if (!hash) throw new JhsError("INVALID_MAGNET", "磁力链接无效");
        const adapter = this.integrations?.getAdapter("whatslink");
        if (!adapter) throw new JhsError("UNSUPPORTED", "磁力信息服务不可用");
        const value = await this.inspection.execute("magnet.inspect", [{
            source: "whatslink", run: () => adapter.inspect("magnet:?xt=urn:btih:" + hash, { scope }),
        }], { signal: scope?.signal });
        this.#inspections.set(hash, { value, until: Date.now() + 86400000 });
        return value;
    }

    /** @param {import("../app/integration-registry.js").IntegrationRegistry | null} [integrations] */
    constructor(integrations = null) { this.integrations = integrations; }
    /** @param {Record<string, unknown>} movieRef @param {Record<string, any>} [context] */
    async listNative(movieRef, context = {}) {
        const providerId = typeof movieRef.providerId === "string" ? movieRef.providerId : "javdb";
        const manifest = (this.integrations?.list("movie.magnets") ?? []).find((item) => item.id === providerId);
        if (!manifest) return [];
        const adapter = this.integrations?.getAdapter(manifest.id);
        return typeof adapter?.listMagnets === "function" ? adapter.listMagnets(movieRef, context) : [];
    }
    getBuiltInSources() {
        return (this.integrations?.list("magnet.search") ?? []).flatMap((manifest) => {
            const adapter = this.integrations?.getAdapter(manifest.id);
            return typeof adapter?.getSources === "function" ? adapter.getSources() : [];
        });
    }
    /** @param {string} sourceId @param {string} keyword @param {Record<string, any>} [context] */
    async searchSource(sourceId, keyword, context = {}) {
        for (const manifest of this.integrations?.list("magnet.search") ?? []) {
            const adapter = this.integrations?.getAdapter(manifest.id);
            if (adapter?.getSources?.().some((/** @type {{id: string}} */ source) => source.id === sourceId)) return adapter.search(sourceId, keyword, context);
        }
        return [];
    }
    /** @param {string} sourceId @param {string} keyword @param {Record<string, any>} [context] */
    getSourceTargetUrl(sourceId, keyword, context = {}) {
        for (const manifest of this.integrations?.list("magnet.search") ?? []) {
            const adapter = this.integrations?.getAdapter(manifest.id);
            if (adapter?.getSources?.().some((/** @type {{id: string}} */ source) => source.id === sourceId)) return adapter.targetUrl(sourceId, keyword, context);
        }
        return null;
    }
    /** @param {Parameters<typeof assessMagnetQuality>[0]} magnet */
    assess(magnet) { return assessMagnetQuality(magnet); }
}
