// @ts-check
import { assessVideoMatchCandidates, normalizeMovieMetadata, planMovieNfoTarget } from "../core/movie-nfo-builder.js";

/** @typedef {import("../contracts/movie-scrape.js").PlanInput} PlanInput */
/** @typedef {{matching: Pick<import("./one-one-five-match-service.js").OneOneFiveMatchService, "matchMovie">, metadata: import("./movie-metadata-service.js").MovieMetadataService}} Sources */

/** @param {Sources} sources @param {PlanInput} input
 * @returns {Promise<import("../contracts/movie-scrape.js").Ready | import("../contracts/movie-scrape.js").Selection>} */
export async function prepareMovieTarget({ matching, metadata: metadataService }, { movie, pageMetadata, selectedFileId, scope, expectedTarget }) {
    scope?.assertActive();
    const { carNum } = normalizeMovieMetadata(movie);
    const result = await matching.matchMovie(movie, { requireAccount: true, force: true, scope });
    scope?.assertActive();
    if (!result.complete) throw new TypeError("115 匹配结果不完整，请重新匹配");
    const { ambiguous, candidates: videos, reason } = assessVideoMatchCandidates(result.matches);
    const candidates = Object.freeze(videos.map(video => Object.freeze({ ...video })));
    if (!candidates.length) throw new TypeError("未匹配到 115 视频文件");
    const accountId = candidates[0].accountId;
    if (!accountId || !/^\d+$/.test(accountId)) throw new TypeError("请先登录 115 账号");
    if (candidates.some(file => file.accountId !== accountId)) throw new TypeError("115 账号不一致，请重新匹配");
    const selected = selectedFileId == null ? candidates : candidates.filter(file => file.fileId === selectedFileId);
    if (!selected.length || (selectedFileId != null && selected.length !== 1)) throw new TypeError("所选视频无效，请重新匹配");
    if (ambiguous && selectedFileId == null) return Object.freeze({ status: "needs-selection", accountId, candidates, reason });
    const videoFile = selected[0];
    const { folderId, filename } = planMovieNfoTarget(videoFile);
    if (expectedTarget !== undefined && (expectedTarget?.accountId !== accountId || expectedTarget.fileId !== videoFile.fileId
        || expectedTarget.name !== videoFile.name || expectedTarget.folderId !== folderId)) throw new TypeError("115 视频目标已变化，请重新预览");
    const metadata = await metadataService.resolveMetadata({
        carNum, pageMetadata, detailUrl: movie.detailUrl || movie.url, preferredSource: movie.preferredSource, scope,
    });
    scope?.assertActive();
    return Object.freeze({ status: "ready", accountId, candidates, videoFile, folderId, filename, metadata });
}

/** Revalidate the exact video before each sidecar, even after a slow image download or directory scan.
 * @param {{providerId: string, offline: Pick<import("./offline-service.js").OfflineService, "confirmFileAccount">}} services
 * @param {Pick<import("../contracts/movie-scrape.js").Ready, "accountId" | "videoFile" | "folderId">} plan @param {PlanInput["scope"]} [scope] */
export function movieTargetGuard({ offline, providerId }, { accountId, videoFile, folderId }, scope) {
    const files = [{ fileId: videoFile.fileId, name: videoFile.name, expectedParentId: folderId }];
    return async () => {
        scope?.assertActive();
        const current = await offline.confirmFileAccount(providerId, files, { scope, expectedAccountId: accountId });
        scope?.assertActive();
        if (current.accountId !== accountId) throw new TypeError("115 账号已切换，请重新匹配");
    };
}

export class MovieScrapePlanService {
    /** @param {Sources & {nfo: import("./movie-nfo-upload-service.js").MovieNfoUploadService, artwork: import("./movie-artwork-service.js").MovieArtworkService}} services */
    constructor(services) { this.services = services; }

    /** @param {PlanInput} input */
    async preparePreview(input) {
        let plan;
        try {
            plan = await prepareMovieTarget(this.services, input);
        } catch (error) {
            input.scope?.assertActive();
            return { nfoPlan: null, artworkPlan: null, nfoError: error, artworkError: error };
        }
        input.scope?.assertActive();
        const [nfo, artwork] = await Promise.allSettled([
            this.services.nfo.generatePlan(plan),
            this.services.artwork.generatePlan(plan, input.pageMetadata),
        ]);
        input.scope?.assertActive();
        return {
            nfoPlan: nfo.status === "fulfilled" ? nfo.value : null,
            artworkPlan: artwork.status === "fulfilled" ? artwork.value : null,
            nfoError: nfo.status === "rejected" ? nfo.reason : null,
            artworkError: artwork.status === "rejected" ? artwork.reason : null,
        };
    }
}
