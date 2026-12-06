// @ts-check
import { normalizeCarNum, getMovieStateEligibility } from "./movie-identity.js";

export const ACTRESS_WORK_INDEX_KEY = "jhs_actress_work_index_v1";
/** @typedef {{works: string[], backfilled: boolean, nextUrl: string | null, nextPage: number, updatedAt: number}} ActressWorks */
/** @typedef {{schema: 1, actors: Record<string, ActressWorks>}} ActressWorkIndex */
/** @typedef {Pick<ActressWorks, "backfilled" | "nextUrl" | "nextPage"> & {signal?: AbortSignal}} WorkIndexPage */

/** @param {any} value */
export const hasFutureWorkIndexSchema = value => value?.schema > 1;

/** @param {unknown[]} works */
export function normalizeActressWorks(works) {
    return [...new Set(works.map(normalizeCarNum).filter(code => code !== null).filter(code => getMovieStateEligibility(code).eligible))];
}

/** @param {any} value @returns {ActressWorkIndex} */
export function readActressWorkIndex(value) {
    if (hasFutureWorkIndexSchema(value)) throw new Error("演员作品索引来自更新版本");
    /** @type {ActressWorkIndex} */
    const index = { schema: 1, actors: Object.create(null) };
    if (value?.schema !== 1 || !value.actors || typeof value.actors !== "object" || Array.isArray(value.actors)) return index;
    for (const [id, entry] of Object.entries(/** @type {Record<string, any>} */ (value.actors))) {
        if (!id || !Array.isArray(entry?.works)) continue;
        const backfilled = entry.backfilled === true;
        index.actors[id] = {
            works: normalizeActressWorks(entry.works), backfilled,
            nextUrl: !backfilled && typeof entry.nextUrl === "string" && entry.nextUrl ? entry.nextUrl : null,
            nextPage: Number.isSafeInteger(entry.nextPage) && entry.nextPage > 0 ? entry.nextPage : 1,
            updatedAt: Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0 ? entry.updatedAt : 0,
        };
    }
    return index;
}

/** @param {ActressWorkIndex} index @param {string} id @param {unknown[]} works @param {WorkIndexPage} [page] */
export function mergeActressWorks(index, id, works, page) {
    const previous = index.actors[id];
    const { backfilled = false, nextUrl = null, nextPage = 1 } = page ?? previous ?? {};
    const known = new Set(previous?.works);
    for (const code of normalizeActressWorks(works)) known.add(code);
    if (!page && known.size === (previous?.works.length ?? 0)) return false;
    index.actors[id] = { works: [...known], backfilled, nextUrl, nextPage, updatedAt: Date.now() };
    return true;
}
