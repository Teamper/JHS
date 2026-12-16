// @ts-check
import { defineIntegration } from "../../contracts/manifests.js";
import { CACHE, SERVICE } from "../../contracts/tokens.js";
import { parseActressCatalog, validId, parseFc2PpvDbDetail, parseFc2PpvDbPeople } from "./parser.js";

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http */
export function createFc2PpvDbAdapter(http) {
    /** @param {{carNum: string, url?: string}} movieRef */
    const resolveUrl = (movieRef) => {
        const id = String(movieRef.carNum || "").match(/^(?:FC2-)?(?:PPV-)?(\d+)$/i)?.[1];
        if (!id) throw new TypeError("FC2PPVDB movie identifier is invalid");
        return new URL(`https://fc2cmadb.com/articles/${id}`);
    };
    /** @param {URL} url @param {any} scope @param {string} capability */
    const request = (url, scope, capability = "movie.detail") => http.request({
        capability, providerId: "fc2ppvdb", method: "GET", url: url.href, responseType: "text",
        urlPolicy: { trustClass: "builtin-public", hosts: ["fc2cmadb.com"] },
    }, scope);
    return Object.freeze({
        contracts: ["MovieRef", "MovieDetail", "MovieCredits", "MovieCatalog"],
        /** @param {{actressId?:string,page?:number}} query @param {{scope?:any}} [options] */
        async listCatalog({ actressId, page = 1 }, options = {}) {
            if (!validId(actressId) || !Number.isSafeInteger(page) || page < 1) throw new TypeError("Invalid actress identifier or page");
            const url = new URL("https://fc2cmadb.com/actresses/" + actressId + "?page=" + page);
            const response = await request(url, options.scope, "movie.catalog");
            return parseActressCatalog(response.data, response.finalUrl || url.href, String(actressId), page);
        },
        /** @param {{carNum: string, url?: string}} movieRef */
        detailUrl(movieRef) { return resolveUrl(movieRef).href; },
        /** @param {{carNum: string, url?: string}} movieRef @param {{scope?: any}} [options] */
        async getDetail(movieRef, options = {}) {
            const url = resolveUrl(movieRef), response = await request(url, options.scope, "movie.detail");
            return parseFc2PpvDbDetail(response.data, response.finalUrl || url.href, url.pathname.split("/").pop());
        },
        /** @param {{carNum: string, url?: string}} movieRef @param {{scope?: any}} [options] */
        async getPeople(movieRef, options = {}) {
            const url = resolveUrl(movieRef), response = await request(url, options.scope, "movie.credits");
            return parseFc2PpvDbPeople(response.data, response.finalUrl || url.href, url.pathname.split("/").pop());
        },
    });
}

export default defineIntegration({
    id: "fc2ppvdb", trustClass: "builtin-public", hosts: ["fc2cmadb.com"], capabilities: ["movie.detail", "movie.credits", "movie.catalog"], requires: [SERVICE.http],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http] }),
    createAdapter: (/** @type {any} */ client) => createFc2PpvDbAdapter(client.http), createHostAdapter: null,
    cachePolicy: { "movie.detail": CACHE.externalDetail, "movie.credits": CACHE.externalDetail, "movie.catalog": CACHE.externalDetail }, quality: "silver",
});
