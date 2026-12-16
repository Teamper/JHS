// @ts-check
import { defineIntegration } from "../../contracts/manifests.js";
import { CACHE, SERVICE } from "../../contracts/tokens.js";
import { parseFc2ContentDetail, parseFc2ContentImages } from "./parser.js";

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http */
export function createFc2ContentAdapter(http) {
    /** @param {{carNum: string}} movieRef */
    function detailUrl(movieRef) {
        const id = movieRef.carNum.match(/^(?:FC2-)?(?:PPV-)?(\d+)$/i)?.[1];
        return id ? 'https://adult.contents.fc2.com/article/' + id + "/" : null;
    }
    /** @param {string} url @param {string} capability @param {any} scope */
    const request = (url, capability, scope) => http.request({
        providerId: "fc2content", capability, method: "GET", url, responseType: "text",
        headers: { referer: url }, urlPolicy: { trustClass: "builtin-public", hosts: ["adult.contents.fc2.com"] },
    }, scope);
    return Object.freeze({
        contracts: ["Screenshot", "MovieDetail"], detailUrl,
        /** @param {{carNum: string}} movieRef @param {{scope?: any}} [options] */
        async getDetail(movieRef, options = {}) {
            const url = detailUrl(movieRef);
            if (!url) throw new TypeError("FC2 content movie identifier is invalid");
            const response = await request(url, "movie.detail", options.scope);
            return parseFc2ContentDetail(response.data, response.finalUrl || url, url.split("/").at(-2));
        },
        /** @param {{carNum: string}} movieRef @param {{scope?: any}} [options] */
        async getImages(movieRef, options = {}) {
            const url = detailUrl(movieRef);
            if (!url) return [];
            const response = await request(url, "movie.images", options.scope);
            return parseFc2ContentImages(response.data, response.finalUrl || url);
        },
    });
}

export default defineIntegration({
    id: "fc2content", trustClass: "builtin-public", hosts: ["adult.contents.fc2.com"], capabilities: ["movie.images", "movie.detail"], requires: [SERVICE.http],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http] }),
    createAdapter: (/** @type {any} */ client) => createFc2ContentAdapter(client.http), createHostAdapter: null,
    cachePolicy: { "movie.detail": CACHE.externalDetail, "movie.images": CACHE.externalDetail }, quality: "silver",
});
