// @ts-check

export const ACTRESS_TYPE = Object.freeze({ censored: "censored", uncensored: "uncensored" });

/** @typedef {{carNum: string, url?: string, providerId?: string}} MovieRef */
/** Optional fields describe only information supplied by the source.
 * @typedef {MovieRef & {
 *   title?: string, originalTitle?: string, releaseDate?: string | null, durationMinutes?: number,
 *   actors?: readonly string[], directors?: readonly string[], studio?: string, series?: string,
 *   genres?: readonly string[], tags?: readonly string[], plot?: string,
 *   coverUrl?: string | null, posterUrl?: string | null,
 *   stills?: readonly {url: string, thumbnail: string | null}[],
 *   rating?: {value: number, scale: number, source: string}
 * }} MovieDetail
 */

/** @param {MovieRef} value */
export function defineMovieRef(value) {
    if (typeof value.carNum !== "string" || !value.carNum) throw new TypeError("MovieRef.carNum is required");
    return Object.freeze({ ...value });
}

/** @param {MovieDetail} value */
export function defineMovieDetail(value) {
    if (typeof value.carNum !== "string" || !value.carNum) throw new TypeError("MovieDetail.carNum is required");
    const { releaseDate, durationMinutes, rating } = value;
    if (releaseDate != null && !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) throw new TypeError("MovieDetail.releaseDate must use YYYY-MM-DD");
    if (durationMinutes != null && !(Number.isFinite(durationMinutes) && durationMinutes > 0)) throw new TypeError("MovieDetail.durationMinutes must be positive");
    if (rating && (!Number.isFinite(rating.value) || !Number.isFinite(rating.scale) || rating.scale <= 0 || rating.value < 0 || rating.value > rating.scale || !rating.source)) {
        throw new TypeError("MovieDetail.rating requires a source and a value within its scale");
    }
    return Object.freeze({ ...value });
}
