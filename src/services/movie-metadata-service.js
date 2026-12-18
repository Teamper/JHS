// @ts-check
import { normalizeMovieMetadata } from "../core/movie-nfo-builder.js";
import { extractJavDbMovieId } from "../core/movie-identity.js";
import { movieCodeKey } from "../core/movie-code-evidence.js";
import { detectSite } from "../core/site-context.js";

/** @param {import("../core/movie-nfo-builder.js").MovieMetadata} data */
function missing(data) {
    return Object.freeze((/** @type {const} */ (["title", "releaseDate", "actors", "studio"])).filter(key => !data[key].length));
}

/** @param {unknown} value */
function present(value) { return Array.isArray(value) ? value.length > 0 : value != null && value !== ""; }

export class MovieMetadataService {
    /** @param {{movie: Pick<import("./movie-identity-service.js").MovieIdentityService, "detail">}} options */
    constructor({ movie }) { this.movie = movie; }

    /** @param {{carNum: string, pageMetadata?: Record<string, any>, detailUrl?: string, preferredSource?: string, scope?: any}} input */
    async resolveMetadata({ carNum, pageMetadata = {}, detailUrl, preferredSource, scope }) {
        scope?.assertActive();
        const target = normalizeMovieMetadata({ carNum }).carNum;
        /** @param {Record<string, any>} raw */
        function checked(raw) {
            const data = normalizeMovieMetadata(raw);
            if (movieCodeKey(data.carNum) !== movieCodeKey(target)) throw new TypeError("影片番号不一致，无法补全元数据");
            return data;
        }
        const page = checked({ carNum: target, ...pageMetadata });
        const sources = new Set([pageMetadata.providerId || pageMetadata.sourceId]);
        let data = page;
        if (missing(page).length) {
            const movieId = detailUrl && (!preferredSource || preferredSource === "javdb") && URL.canParse(detailUrl) && detectSite(detailUrl).isJavDB
                ? extractJavDbMovieId(detailUrl) : null;
            const detail = await this.movie.detail({
                carNum: target, ...(preferredSource && { providerId: preferredSource }), ...(movieId && { movieId, providerId: "javdb" }),
            }, { scope });
            scope?.assertActive();
            if (detail) {
                const extra = checked(detail);
                sources.add(detail.providerId || detail.sourceId || preferredSource);
                const primary = Object.fromEntries(Object.entries(page).filter(([, value]) => present(value)));
                data = normalizeMovieMetadata({ ...extra, ...primary, carNum: target });
            }
        }
        const sourceIds = Object.freeze([...sources].filter(id => typeof id === "string" && /^[\w-]+$/.test(id)));
        return Object.freeze({ ...data, carNum: target, sourceIds, missingFields: missing(data) });
    }
}
