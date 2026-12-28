// @ts-check
import { mediaNameCodeCandidates, movieCodeKey } from "../../core/movie-code-evidence.js";
import { normalizeCarNum } from "../../core/movie-identity.js";
import { normalizeStateFlags } from "../../core/state-model.js";

/** Imported records can contain arbitrary URLs. Accept only a known host's detail path.
 * @param {unknown} value @param {string} code @param {string} origin @param {string} site */
function detailLink(value, code, origin, site) {
    if (typeof value !== "string" || !value) return null;
    try {
        const url = new URL(value, origin);
        if (url.protocol !== "https:" || url.username || url.password) return null;
        const own = url.origin === origin;
        const db = own ? site === "javdb" : ["https://javdb.com", "https://www.javdb.com"].includes(url.origin);
        const bus = own ? site === "javbus" : ["https://www.javbus.com", "https://javbus.com"].includes(url.origin);
        if (db && /^\/v\/[\w-]+\/?$/.test(url.pathname)
            || bus && movieCodeKey(url.pathname.slice(1)) === movieCodeKey(code)) return url.origin + url.pathname;
    } catch { /* Invalid imports can still be found by code. */ }
    return null;
}

/** @param {string} query
 * @param {{site: string, origin: string, state: any, open: (url: string) => unknown, history?: (query: string) => unknown, active: () => boolean}} options */
export function movieCommands(query, { site, origin, state, open, history, active }) {
    if (query.length > 1024 || /(?:https?|magnet|ed2k):/i.test(query)) return null;
    const candidates = mediaNameCodeCandidates(query);
    if (!candidates.length) return null;
    if (new Set(candidates.map(movieCodeKey)).size > 1) return "识别到多个番号，请只保留一个";
    const exact = normalizeCarNum(candidates[0]);
    if (!exact) return null;
    return async () => {
        if (!active()) return [];
        const [local, ratings] = await Promise.all([state.getState(exact), state.getPersonalRatings()]);
        if (!active()) return [];
        let code = exact, record = local;
        // FC2 aliases can have independent ratings and history. Never mix two keys.
        const fc2 = exact.match(/^FC2-?(PPV-?)?(\d+)$/);
        if (fc2 && !record && !ratings?.[exact]) {
            const short = "FC2-" + fc2[2], long = "FC2-PPV-" + fc2[2];
            for (const alias of fc2[1] ? [long, short] : [short, long]) {
                if (alias === exact) continue;
                const match = await state.getState(alias);
                if (!active()) return [];
                if (match || ratings?.[alias]) { code = alias; record = match; break; }
            }
        }
        const flags = normalizeStateFlags(record?.stateFlags), rating = ratings?.[code]?.rating;
        const labels = [flags.favorite && "已收藏", flags.watched && "已看", flags.downloaded && "已下载", flags.blocked && "已屏蔽",
            rating && `个人 ${rating} 星`].filter(Boolean);
        const group = `${code} · ${labels.join(" · ") || (record ? "有记录" : "暂无本地记录")}`;
        const detail = detailLink(record?.url, code, origin, site);
        const search = (site === "javbus" ? "/search/" : "/search?q=") + encodeURIComponent(code);
        const items = [];
        if (history) items.push({ id: "movie.history", label: "查看鉴定记录", group, run: () => active() && history(code) });
        if (detail) items.push({ id: "movie.detail", label: "打开作品详情", group, run: () => active() && open(detail) });
        items.push({ id: "movie.search", label: `在 ${site === "javbus" ? "JavBus" : "JavDB"} 搜索 ${code}`, group,
            hint: "新标签页", run: () => active() && open(search) });
        return items;
    };
}
