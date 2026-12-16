// @ts-check
import { defineIntegration } from "../../contracts/manifests.js";
import { JhsError } from "../../core/jhs-error.js";
import { SERVICE } from "../../contracts/tokens.js";
import { parseMagnetInspection } from "./parser.js";

/** @param {any} http */
export function createWhatsLinkAdapter(http) {
    return Object.freeze({
        contracts: ["MagnetInspection"],
        /** @param {string} magnet @param {{scope?: any}} [options] */
        async inspect(magnet, { scope } = {}) {
            if (!/^magnet:\?xt=urn:btih:[a-f0-9]{40}$/i.test(magnet)) throw new JhsError("INVALID_MAGNET", "磁力链接无效");
            const response = await http.request({
                providerId: "whatslink", capability: "magnet.inspect", method: "GET",
                url: "https://whatslink.info/api/v1/link?url=" + encodeURIComponent(magnet),
                urlPolicy: { trustClass: "builtin-public", hosts: ["whatslink.info"] },
                requestOptions: { anonymous: true }, responseType: "json", retryCount: 0, manualRedirects: true,
                cacheAccept(/** @type {any} */ response) {
                    try { parseMagnetInspection(response.data); return true; }
                    catch { return false; }
                },
            }, scope);
            return parseMagnetInspection(response.data);
        },
    });
}

export default defineIntegration({
    id: "whatslink", trustClass: "builtin-public", hosts: ["whatslink.info"], capabilities: ["magnet.inspect"], requires: [SERVICE.http],
    createClient: (/** @type {any} */ deps) => Object.freeze({ http: deps[SERVICE.http] }),
    createAdapter: (/** @type {any} */ client) => createWhatsLinkAdapter(client.http), createHostAdapter: null,
    cachePolicy: { "magnet.inspect": "public-1d" }, quality: "silver",
});
