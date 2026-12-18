// @ts-check
import { assessVideoMatchCandidates, buildMovieNfoXml, normalizeMovieMetadata, planMovieNfoTarget } from "../core/movie-nfo-builder.js";
import { FileUploadService } from "./file-upload-service.js";

/** @typedef {{movie: {carNum: string, stateEligibility?: unknown, detailUrl?: string, url?: string, preferredSource?: string}, pageMetadata?: Record<string, any>, selectedFileId?: string, scope?: any}} PlanInput */
const PREFIX = "jhs_movie_nfo_upload_v1:";

export class MovieNfoUploadService {
    #files;

    /** @param {{providerId?: string, offline: Pick<import("./offline-service.js").OfflineService, "getAccountIdentity" | "listDirectory" | "uploadSmallFile" | "confirmFileAccount">, matching: Pick<import("./one-one-five-match-service.js").OneOneFiveMatchService, "matchMovie">, metadata: import("./movie-metadata-service.js").MovieMetadataService, storage: any, locks?: LockManager | null, logger?: unknown}} options */
    constructor({ providerId = "one115", offline, matching, metadata, storage, locks }) {
        this.providerId = providerId;
        this.offline = offline;
        this.matching = matching;
        this.metadata = metadata;
        this.#files = new FileUploadService({
            providerId, offline, storage, locks, prefix: PREFIX, requireSha1: true,
            upload: (file, options) => offline.uploadSmallFile(providerId, { ...file, purpose: "movie-nfo" }, options),
            onVerified: async () => {},
        });
    }

    /** @param {PlanInput} input */
    async preparePlan({ movie, pageMetadata, selectedFileId, scope }) {
        scope?.assertActive();
        const { carNum } = normalizeMovieMetadata(movie);
        const result = await this.matching.matchMovie(movie, { requireAccount: true, force: true, scope });
        scope?.assertActive();
        if (!result.complete) throw new TypeError("115 匹配结果不完整，请重新匹配");
        const { ambiguous, candidates, reason } = assessVideoMatchCandidates(result.matches);
        if (!candidates.length) throw new TypeError("未匹配到 115 视频文件");
        const accountId = candidates[0].accountId;
        if (!accountId || !/^\d+$/.test(accountId)) throw new TypeError("请先登录 115 账号");
        if (candidates.some(file => file.accountId !== accountId)) throw new TypeError("115 账号不一致，请重新匹配");
        const selected = selectedFileId == null ? candidates : candidates.filter(file => file.fileId === selectedFileId);
        if (!selected.length || (selectedFileId != null && selected.length !== 1)) throw new TypeError("所选视频无效，请重新匹配");
        const target = ambiguous && selectedFileId == null ? null : planMovieNfoTarget(selected[0]);
        const metadata = await this.metadata.resolveMetadata({
            carNum, pageMetadata, detailUrl: movie.detailUrl || movie.url, preferredSource: movie.preferredSource, scope,
        });
        scope?.assertActive();
        if (!target) return { status: /** @type {const} */ ("needs-selection"), accountId, candidates, metadata, reason };
        const xml = buildMovieNfoXml(metadata);
        return { status: /** @type {const} */ ("ready"), accountId, videoFile: selected[0], ...target, size: new TextEncoder().encode(xml).byteLength, metadata, xml };
    }

    /** @param {PlanInput} input */
    async uploadNfo(input) {
        const { scope } = input;
        const plan = await this.preparePlan(input);
        if (plan.status !== "ready") throw new TypeError("请先选择目标视频文件");
        const { accountId, videoFile: { fileId, name }, folderId, filename, size, metadata, xml } = plan;
        const current = await this.offline.confirmFileAccount(this.providerId, [{ fileId, name }], { scope, expectedAccountId: accountId });
        scope?.assertActive();
        if (current.accountId !== accountId) throw new TypeError("115 账号已切换，请重新匹配");
        const bytes = new TextEncoder().encode(xml).buffer;
        const record = await this.#files.submit({ accountId, folderId, filename, bytes },
            { kind: "movie-nfo", carNum: metadata.carNum, videoFileId: fileId }, { scope });
        scope?.assertActive();
        return { record, filename, folderId, accountId, size, metadata };
    }

    /** @param {{accountId?: string, carNum?: string}} [filter] */
    async listRecords({ accountId, carNum } = {}) {
        const target = carNum && normalizeMovieMetadata({ carNum }).carNum;
        const records = await this.#files.records({ accountId });
        return records.filter(record => record.kind === "movie-nfo" && (!target || record.carNum === target));
    }

    /** @param {string | {key: string}} recordKeyOrRecord @param {{scope?: any}} [options] */
    async reconcileRecord(recordKeyOrRecord, { scope } = {}) {
        const key = typeof recordKeyOrRecord === "string" ? recordKeyOrRecord : recordKeyOrRecord.key;
        const record = (await this.listRecords()).find(item => item.key === key);
        scope?.assertActive();
        if (!record) throw new TypeError("NFO 上传恢复记录无效");
        return this.#files.reconcile(record, { scope });
    }
}
