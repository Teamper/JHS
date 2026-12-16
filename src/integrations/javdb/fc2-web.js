// @ts-check
import { movieCodeKey } from "../../core/movie-code-evidence.js";
import { normalizeBtihHash } from "../../core/feature-helpers.js";
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { detectSite } from "../../core/site-context.js";

/** @param {any} http @param {any} host */
export function createFc2WebReader(http, host) {
    const location = host?.location;
    if (location?.protocol !== "https:" || !detectSite(location).isJavDB) return null;
    const origin = location.origin;
    /** Share only concurrent reads in the same lifecycle, never a signed-in HTML cache. */
    const pending = new WeakMap();
    /** @param {string} path @param {any} scope */
    async function read(path, scope) {
        throwIfAborted(scope?.signal);
        const url = new URL(path, origin);
        const result = await http.request({
            providerId: "javdb", capability: "movie.fc2-web", method: "GET", url: url.href, responseType: "text",
            transport: "native-fetch", nativeFallback: false, retryCount: 0, requestOptions: { cache: "no-store" },
            urlPolicy: { trustClass: "custom-public", expectedOrigin: origin },
        }, scope);
        throwIfAborted(scope?.signal);
        const final = new URL(result.finalUrl || url.href, origin);
        if (final.origin !== origin) throw new JhsError("INVALID_URL", "JavDB 影片页面来源不一致");
        if (/^\/login\/?$/.test(final.pathname)) throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试", { source: "javdb-web" });
        if (typeof result.data !== "string") throw new JhsError("PARSE_ERROR", "JavDB 影片响应格式无效");
        return new DOMParser().parseFromString(result.data, "text/html");
    }
    return {
        /** @param {string} carNum @param {any} scope */
        async search(carNum, scope) {
            const doc = await read("/search?q=" + encodeURIComponent(carNum) + "&f=all", scope);
            if (!doc.querySelector(".movie-list")) throw new JhsError("PARSE_ERROR", "未识别 JavDB 搜索页");
            for (const link of doc.querySelectorAll(".movie-list a[href]")) {
                const code = link.querySelector("strong")?.textContent?.trim() || "";
                if (movieCodeKey(code) !== carNum) continue;
                const target = new URL(link.getAttribute("href") || "", origin);
                const movieId = target.pathname.match(/^\/v\/([\w-]+)\/?$/)?.[1];
                if (target.origin === origin && movieId) return Object.freeze({ carNum, movieId, providerId: "javdb" });
            }
            return null;
        },
        /** @param {string} movieId @param {string} carNum @param {any} scope */
        async page(movieId, carNum, scope) {
            if (!/^[\w-]+$/.test(movieId)) throw new JhsError("INVALID_URL", "JavDB 影片 ID 无效");
            const pages = pending.get(scope) ?? new Map();
            if (scope && typeof scope === "object") pending.set(scope, pages);
            if (!pages.has(movieId)) pages.set(movieId, read("/v/" + movieId, scope).finally(() => pages.delete(movieId)));
            const doc = /** @type {Document} */ (await pages.get(movieId));
            throwIfAborted(scope?.signal);
            const code = doc.querySelector(".movie-panel-info .first-block .value, h2.title strong:first-child")?.textContent?.trim();
            if (!code) throw new JhsError("PARSE_ERROR", "未识别 JavDB 详情页");
            if (movieCodeKey(code) !== carNum) throw new JhsError("INVALID_RESPONSE", "JavDB 影片番号不一致");
            return doc;
        },
        /** @param {Document} doc @param {string} movieId @param {string} carNum */
        detail(doc, movieId, carNum) {
            const title = doc.querySelector("h2.title .current-title")?.textContent?.trim() || "";
            const fields = [...doc.querySelectorAll(".movie-panel-info .panel-block")];
            const field = (/** @type {RegExp} */ re) => fields.find(e => re.test(e.querySelector("strong")?.textContent || ""))?.querySelector(".value")?.textContent?.trim() || "";
            const image = (/** @type {string | null | undefined} */ value) => {
                if (!value || !URL.canParse(value, origin)) return null;
                const url = new URL(value, origin);
                return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
            };
            const cast = host.readMovieActors?.(doc.querySelector(".movie-panel-info") || doc, origin)?.actors || [];
            return Object.freeze({
                movieId, carNum, providerId: "javdb", title, originalTitle: doc.querySelector(".origin-title")?.textContent?.trim() || title,
                releaseDate: field(/日期|發行|发行|Released Date/i).match(/\d{4}-\d\d-\d\d/)?.[0] || null,
                duration: parseInt(field(/時長|时长|Duration/i), 10) || null, score: parseFloat(field(/評分|评分|Rating/i)) || 0,
                actors: cast.filter((/** @type {any} */ a) => a.starId).map((/** @type {any} */ a) => ({ id: a.starId, name: a.name, gender: a.role === "actress" ? 0 : 1 })),
                coverUrl: image(doc.querySelector("img.video-cover")?.getAttribute("src")),
                imageUrls: [...doc.querySelectorAll(".preview-images a.tile-item[href]")].map(a => image(a.getAttribute("href"))).filter(Boolean),
            });
        },
    };
}

/** @param {Document} doc */
export function readFc2Magnets(doc) {
    const root = doc.querySelector("#magnets-content");
    if (!root) throw new JhsError("PARSE_ERROR", "未识别 JavDB 磁力区域");
    const items = [], seen = new Set();
    const rows = root.querySelectorAll('.item[data-type="magnet"], .item:has(.magnet-name)');
    for (const row of rows) {
        const href = row.querySelector('.magnet-name a[href^="magnet:?"]')?.getAttribute("href");
        if (!href) continue;
        const hash = normalizeBtihHash(new URL(href).searchParams.get("xt")?.match(/^urn:btih:(.+)$/i)?.[1]);
        if (!hash || seen.has(hash)) continue;
        seen.add(hash);
        const tags = row.querySelector(".tags")?.textContent || "";
        items.push(Object.freeze({
            hash, title: row.querySelector(".name")?.textContent?.trim() || "", providerId: "javdb",
            hasHdTag: /高清|\bHD\b/i.test(tags), hasSubtitleTag: /字幕|中字|subtitl/i.test(tags),
            sizeMb: Number(row.getAttribute("data-size")) || 0, fileCount: Number(row.getAttribute("data-files")) || 0,
            createdAt: row.querySelector(".date .time")?.textContent?.trim() || null, seeders: 0,
        }));
    }
    if (rows.length && !items.length) throw new JhsError("PARSE_ERROR", "未识别 JavDB 磁力条目");
    return items;
}
