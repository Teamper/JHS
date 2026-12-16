// @ts-check
import { movieCodeKey } from "../../core/movie-code-evidence.js";
import { normalizeBtihHash } from "../../core/feature-helpers.js";
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { detectSite } from "../../core/site-context.js";
import { normalizeMovieCarNum } from "../../core/movie-identity.js";

/** @param {unknown} value */
function numberOf(value) {
    const normalized = normalizeMovieCarNum(value);
    if (!normalized) return "";
    const key = movieCodeKey(normalized);
    return key.startsWith("FC2-") ? key : normalized;
}

/** @param {any} http @param {any} host */
export function createWebMovieReader(http, host) {
    const location = host?.location;
    const native = location?.protocol === "https:" && detectSite(location).isJavDB;
    const origin = native ? location.origin : "https://javdb.com";
    /** @type {WeakMap<object, Map<string, Promise<Document>>>} */
    const pending = new WeakMap();
    const unscoped = {};
    /** @param {string} path @param {string} capability @param {any} scope */
    async function read(path, capability, scope) {
        const url = new URL(path, origin);
        const response = await http.request({
            providerId: "javdb", capability, method: "GET", url: url.href, responseType: "text",
            ...(native && { transport: "native-fetch", nativeFallback: false }),
            retryCount: 0, requestOptions: { cache: "no-store" },
            urlPolicy: { trustClass: "custom-public", expectedOrigin: origin },
        }, scope);
        throwIfAborted(scope?.signal);
        const final = new URL(response.finalUrl || url.href, origin);
        if (final.origin !== origin) throw new JhsError("INVALID_URL", "JavDB 页面来源不一致");
        if (typeof response.data !== "string") throw new JhsError("PARSE_ERROR", "JavDB 网页响应格式无效");
        const doc = new DOMParser().parseFromString(response.data, "text/html");
        if (/^\/(?:login|users\/sign_in)\/?$/.test(final.pathname) || (!doc.querySelector(".movie-list, .movie-panel-info") && doc.querySelector('form[action="/login"], form[action="/users/sign_in"]'))) {
            throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试", { source: "javdb-web" });
        }
        if (/^\/plans(?:\/|$)/.test(final.pathname) || (url.pathname.startsWith("/v/") && !doc.querySelector(".movie-panel-info") &&
            (doc.querySelector(".need_vip, #need_vip, [data-need-vip]") || /\bneed_vip\b/.test(doc.body.textContent || "") ||
                [...doc.querySelectorAll('main a[href="/plans"], .message a[href="/plans"], .notification a[href="/plans"]')]
                    .some(link => /升级会员|升級會員|升[级級].*VIP/i.test(link.textContent || ""))))) {
            throw new JhsError("VIP_REQUIRED", "JavDB 要求会员权限才能查看此影片", { source: "javdb-web" });
        }
        if (url.pathname.startsWith("/v/") && final.pathname.replace(/\/$/, "") !== url.pathname) throw new JhsError("INVALID_RESPONSE", "JavDB 影片地址不一致");
        return doc;
    }

    /** Only share in-flight reads within one lifecycle. Never store account HTML in public cache.
     * @param {string} path @param {string} capability @param {any} scope @returns {Promise<Document>} */
    async function page(path, capability, scope) {
        throwIfAborted(scope?.signal);
        const owner = scope?.signal ?? scope ?? unscoped;
        const pages = pending.get(owner) ?? new Map();
        pending.set(owner, pages);
        if (!pages.has(path)) pages.set(path, read(path, capability, scope).finally(() => pages.delete(path)));
        const doc = await pages.get(path);
        throwIfAborted(scope?.signal);
        return doc;
    }

    /** @param {Document} doc */
    function cards(doc) {
        const root = doc.querySelector(".movie-list");
        if (!root) {
            if (doc.querySelector(".empty-message, .no-results") || /(?:暫無結果|暂无结果|沒有結果|没有结果|No results found)/i.test(doc.body.textContent || "")) return [];
            throw new JhsError("PARSE_ERROR", "未识别 JavDB 影片列表");
        }
        const results = [];
        for (const link of root.querySelectorAll("a[href]")) {
            const href = link.getAttribute("href") || "";
            if (!URL.canParse(href, origin)) continue;
            const target = new URL(href, origin);
            const movieId = target.pathname.match(/^\/v\/([\w-]+)\/?$/)?.[1];
            const raw = link.querySelector(".video-title strong, .video-number, strong")?.textContent?.trim();
            const carNum = numberOf(raw);
            if (target.origin === origin && movieId && carNum) results.push({ link, movieId, carNum });
        }
        if (!results.length && root.querySelector(".item")) throw new JhsError("PARSE_ERROR", "未识别 JavDB 影片卡片");
        return results;
    }

    /** @param {Record<string, unknown>} ref @param {any} scope @param {string} capability */
    async function moviePage(ref, scope, capability) {
        const movieId = String(ref.movieId || "").trim();
        if (!/^[\w-]+$/.test(movieId)) throw new JhsError("INVALID_URL", "JavDB 影片 ID 无效");
        const doc = await page("/v/" + movieId, capability, scope);
        const carNum = numberOf((doc.querySelector(".movie-panel-info .first-block .value") ?? doc.querySelector("h2.title strong:first-child:not(.current-title)"))?.textContent?.trim());
        if (!carNum) throw new JhsError("PARSE_ERROR", "未识别 JavDB 详情页");
        if (ref.carNum && movieCodeKey(carNum) !== movieCodeKey(numberOf(ref.carNum))) throw new JhsError("INVALID_RESPONSE", "JavDB 影片番号不一致");
        return { doc, movieId, carNum };
    }

    /** @param {string | null | undefined} value */
    function image(value) {
        if (!value || !URL.canParse(value, origin)) return null;
        const url = new URL(value, origin);
        return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    }

    return {
        /** @param {Record<string, unknown>} ref @param {{scope?: any}} [options] */
        async resolveMovie(ref, options = {}) {
            throwIfAborted(options.scope?.signal);
            const carNum = numberOf(ref.carNum);
            if (!carNum) return null;
            if (ref.movieId && ref.movieId !== "search" && /^[\w-]+$/.test(String(ref.movieId)) && (!ref.providerId || ref.providerId === "javdb")) {
                return Object.freeze({ carNum, movieId: String(ref.movieId), providerId: "javdb" });
            }
            const doc = await page("/search?q=" + encodeURIComponent(carNum) + "&f=all", "movie.search", options.scope);
            const matches = cards(doc).filter(item => movieCodeKey(item.carNum) === movieCodeKey(carNum));
            const match = matches.find(item => item.carNum === carNum) ?? (matches.length === 1 ? matches[0] : null);
            return match ? Object.freeze({ carNum, movieId: match.movieId, providerId: "javdb" }) : null;
        },
        /** @param {Record<string, unknown>} ref @param {{scope?: any}} [options] */
        async getDetail(ref, options = {}) {
            const { doc, movieId, carNum } = await moviePage(ref, options.scope, "movie.detail");
            const title = doc.querySelector(".video-detail .current-title, h2.title .current-title, .column-video-info h1")?.textContent?.trim() || "";
            const fields = [...doc.querySelectorAll(".movie-panel-info .panel-block")];
            const field = (/** @type {RegExp} */ re) => fields.find(e => re.test(e.querySelector("strong")?.textContent || ""))?.querySelector(".value")?.textContent?.trim() || "";
            const cast = host?.readMovieActors?.(doc.querySelector(".movie-panel-info") || doc, origin)?.actors || [];
            return Object.freeze({
                movieId, carNum, providerId: "javdb", title, originalTitle: doc.querySelector(".origin-title")?.textContent?.trim() || title,
                releaseDate: field(/日期|發行|发行|Released Date/i).match(/\d{4}-\d\d-\d\d/)?.[0] || null,
                duration: parseInt(field(/時長|时长|Duration/i), 10) || null, score: parseFloat(field(/評分|评分|Rating/i)) || 0,
                actors: cast.filter((/** @type {any} */ a) => a.starId).map((/** @type {any} */ a) => ({ id: a.starId, name: a.name, gender: a.role === "actress" ? 0 : 1 })),
                coverUrl: image(doc.querySelector("img.video-cover")?.getAttribute("src")),
                imageUrls: [...doc.querySelectorAll(".preview-images a.tile-item[href]")].map(a => image(a.getAttribute("href"))).filter(Boolean),
            });
        },
        /** @param {Record<string, unknown>} ref @param {{scope?: any}} [options] */
        async listMagnets(ref, options = {}) {
            if (!ref.movieId) return [];
            const { doc } = await moviePage(ref, options.scope, "movie.magnets");
            return readMagnets(doc);
        },
        /** @param {{period?: string, filter?: string, scope?: any}} [options] */
        async listRankings(options = {}) {
            const params = new URLSearchParams({ p: options.period || "daily", t: options.filter || "high_score" });
            const doc = await page("/rankings/playback?" + params, "movie.ranking", options.scope);
            return cards(doc).map(({ link, movieId, carNum }) => {
                const label = /** @type {Element | undefined} */ (link.querySelector(".video-title")?.cloneNode(true));
                label?.querySelector("strong")?.remove();
                const tags = link.closest(".item")?.querySelector(".tags")?.textContent || "";
                return Object.freeze({ movieId, carNum, providerId: "javdb", title: label?.textContent?.trim() || link.getAttribute("title") || "",
                    coverUrl: image(link.querySelector(".cover img")?.getAttribute("src")) || "",
                    releaseDate: link.querySelector(".meta")?.textContent?.match(/\d{4}-\d{2}-\d{2}/)?.[0] || null,
                    hasSubtitle: !!link.querySelector(".cnsub") || /字幕|中字|subtitl/i.test(tags),
                    magnetCount: Number(link.getAttribute("data-magnets-count")) || 0, newMagnets: /新磁|new magnet/i.test(tags) });
            });
        },
    };
}

/** @param {Document} doc */
function readMagnets(doc) {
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
