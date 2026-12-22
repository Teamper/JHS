// @ts-check
import { buildMovieNfoXml, normalizeMovieMetadata } from "../core/movie-nfo-builder.js";
import { prepareMovieTarget } from "./movie-scrape-plan-service.js";
import { FileUploadService } from "./file-upload-service.js";

/** @typedef {import("../contracts/movie-scrape.js").PlanInput} PlanInput */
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
    async preparePlan(input) {
        const plan = await prepareMovieTarget(this, input);
        input.scope?.assertActive();
        return this.generatePlan(plan);
    }

    /** @param {Awaited<ReturnType<typeof prepareMovieTarget>>} plan */
    async generatePlan(plan) {
        if (plan.status === "needs-selection") return plan;
        const xml = buildMovieNfoXml(plan.metadata);
        return { ...plan, size: new TextEncoder().encode(xml).byteLength, xml };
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
