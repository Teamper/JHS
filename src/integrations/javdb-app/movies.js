// @ts-check
import { movieCodeKey } from "../../core/movie-code-evidence.js";
import { normalizeMovieCarNum } from "../../core/movie-identity.js";
import { normalizeBtihHash } from "../../core/feature-helpers.js";
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { appId, imageUrl, movieData, rows } from "./business-data.js";

/** @param {unknown} value */
function numberOf(value) {
    const number = normalizeMovieCarNum(value);
    if (!number) return "";
    const key = movieCodeKey(number);
    return key.startsWith("FC2-") ? key : number;
}

/** @typedef {Record<string,unknown>} MovieRef */
/** @param {import("./business-data.js").AppClient} client */
export function createJavDbAppMovies(client) {
    const providerId = "javdb";

    /** @param {MovieRef} ref @param {any} scope */
    async function detail(ref, scope) {
        const movieId = appId(ref.movieId);
        const movie = await movieData(client, movieId, scope);
        const carNum = numberOf(movie.number);
        if (!carNum) throw new JhsError("PARSE_ERROR", "未识别 JavDB 影片番号");
        if (ref.carNum && movieCodeKey(carNum) !== movieCodeKey(numberOf(ref.carNum))) {
            throw new JhsError("INVALID_RESPONSE", "JavDB 影片番号不一致");
        }
        return { movieId, carNum, movie };
    }

    return {
        /** @param {MovieRef} ref @param {{scope?:any}} [options] */
        async resolveMovie(ref, { scope } = {}) {
            throwIfAborted(scope?.signal);
            const carNum = numberOf(ref.carNum);
            if (!carNum) return null;
            if (ref.movieId && ref.movieId !== "search" && (!ref.providerId || ref.providerId === providerId)) {
                return Object.freeze({ movieId: appId(ref.movieId), carNum, providerId });
            }
            const data = await client.request("/v2/search", { q: carNum, type: "movie", page: 1, limit: 20 }, { scope, auth: true });
            const matches = rows(data, "movies").filter(item => movieCodeKey(numberOf(item.number)) === movieCodeKey(carNum));
            const match = matches.find(item => numberOf(item.number) === carNum) ?? (matches.length === 1 ? matches[0] : null);
            return match ? Object.freeze({ movieId: appId(match.id), carNum, providerId }) : null;
        },
        /** @param {MovieRef} ref @param {{scope?:any}} [options] */
        async getDetail(ref, { scope } = {}) {
            const { movieId, movie, carNum } = await detail(ref, scope);
            const title = String(movie.title || "");
            const actors = movie.actors == null ? [] : rows(movie, "actors");
            const previews = movie.preview_images == null ? [] : rows(movie, "preview_images");
            return Object.freeze({
                movieId, carNum, providerId, title, originalTitle: String(movie.origin_title || movie.original_title || title),
                releaseDate: movie.release_date || null, duration: Number(movie.duration) || null, score: Number(movie.score) || 0,
                actors: actors.filter(actor => actor.id).map(actor => ({
                    id: appId(actor.id), name: String(actor.name || ""), gender: Number(actor.gender) === 1 ? 1 : 0,
                })),
                coverUrl: imageUrl(movie.cover_url),
                imageUrls: previews.map(item => imageUrl(item.large_url || item.thumb_url)).filter(url => url !== null),
            });
        },
        /** @param {MovieRef} ref @param {{scope?:any}} [options] */
        async listMagnets(ref, { scope } = {}) {
            if (!ref.movieId) return [];
            const movieId = appId(ref.movieId);
            if (ref.carNum) await detail(ref, scope);
            const data = await client.request("/v1/movies/" + movieId + "/magnets", {}, { scope, auth: true });
            const magnets = rows(data, "magnets"), seen = new Set(), items = [];
            for (const item of magnets) {
                const hash = normalizeBtihHash(item.hash);
                if (!hash || seen.has(hash)) continue;
                seen.add(hash);
                items.push(Object.freeze({
                    hash, providerId, title: String(item.name || ""), hasHdTag: !!item.hd, hasSubtitleTag: !!item.cnsub,
                    sizeMb: Number(item.size) || 0, fileCount: Number(item.files_count) || 0,
                    createdAt: item.created_at || null, seeders: Number(item.seeders) || 0,
                }));
            }
            if (magnets.length && !items.length) throw new JhsError("PARSE_ERROR", "未识别 JavDB 磁力条目");
            return items;
        },
    };
}
