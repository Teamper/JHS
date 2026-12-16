// @ts-check
import { ProviderError } from "../../core/cache-policy.js";

/** @param {any} http @param {string} carNum @param {any} scope */
export async function searchDmmGraphql(http, carNum, scope) {
    const match = /^([a-z0-9]{2,10})-(\d{1,6})$/i.exec(carNum);
    if (!match) return [];
    const prefix = match[1].toLowerCase(), keyword = prefix + match[2].padStart(5, "0");
    const forms = [keyword, prefix + match[2]];
    for (const word of [keyword, keyword + "#"]) {
        const query = `{ legacySearchPPV(limit: 10, offset: 0, sort: SALES_RANK_SCORE, floor: AV, queryWord: ${JSON.stringify(word)}) { result { contents { contentId serviceCode floorCode } } } }`;
        const { data } = await http.request({
            providerId: "dmm", capability: "movie.preview", method: "POST", url: "https://api.video.dmm.co.jp/graphql",
            body: JSON.stringify({ query }), responseType: "json", timeout: 12000, retryCount: 0,
            headers: { "Fanza-Device": "BROWSER", Referer: "https://video.dmm.co.jp/", Accept: "application/json", "Content-Type": "application/json" },
            urlPolicy: { trustClass: "builtin-public", hosts: ["api.video.dmm.co.jp"] },
        }, scope);
        const items = data?.data?.legacySearchPPV?.result?.contents;
        if (!Array.isArray(items) || data.errors && (!Array.isArray(data.errors) || data.errors.length)) {
            throw new ProviderError("dmm", "PARSE_ERROR", "DMM GraphQL 查询失败");
        }
        const candidates = new Map();
        for (const item of items) {
            const id = item?.contentId;
            if (typeof id !== "string" || !/^[a-z0-9_-]+$/i.test(id)) continue;
            const compact = id.toLowerCase().replace(/[_-]/g, "");
            if (!forms.some(form => new RegExp(form + "(?![0-9])").test(compact))) continue;
            candidates.set(id.toLowerCase(), {
                contentId: id, serviceCode: item.serviceCode || "digital", floorCode: item.floorCode || "AV",
                pageUrl: `https://video.dmm.co.jp/av/content/?id=${encodeURIComponent(id)}`,
            });
            if (candidates.size === 2) break;
        }
        if (candidates.size) return [...candidates.values()];
    }
    return [];
}
