// @ts-check
import { normalizeMovieMetadata } from "../core/movie-nfo-builder.js";
import { prepareMovieTarget } from "./movie-scrape-plan-service.js";
import { FileUploadService } from "./file-upload-service.js";
import { assertArtworkUrl, computePosterCropRect, inspectImageBytes, MOVIE_ARTWORK_KINDS, MOVIE_ARTWORK_MAX_BYTES, planMovieArtworkFilename } from "../core/movie-artwork.js";

/** @typedef {ReturnType<typeof inspectImageBytes>} ImageInfo */
/** @typedef {{kind: string, sourceUrl: string, cropMode?: string}} ArtworkItem */

/** @param {ArrayBuffer} bytes @param {ImageInfo} info @param {ReturnType<typeof computePosterCropRect>} rect */
async function cropPoster(bytes, info, rect) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: info.mime }));
    try {
        if (bitmap.width !== info.width || bitmap.height !== info.height) throw new TypeError("图片解码尺寸不一致");
        const { width, height } = rect;
        const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context || !("drawImage" in context)) throw new TypeError("浏览器不支持图片裁切");
        context.drawImage(bitmap, rect.x, rect.y, width, height, 0, 0, width, height);
        const blob = "convertToBlob" in canvas ? await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })
            : await /** @type {Promise<Blob>} */ (new Promise((resolve, reject) =>
                canvas.toBlob(value => value ? resolve(value) : reject(new TypeError("图片导出失败")), "image/jpeg", 0.92)));
        return blob.arrayBuffer();
    } finally {
        bitmap.close?.();
    }
}

/** @param {string} value */
function publicUrl(value) {
    try { return assertArtworkUrl(value).href; } catch { return ""; }
}

/** @typedef {import("../contracts/movie-scrape.js").PlanInput} PlanInput */
const PREFIX = "jhs_movie_artwork_upload_v1:";

export class MovieArtworkService {
    #files;

    /** @param {{http: Pick<import("./http-service.js").HttpService, "request">, imageProcessor?: typeof cropPoster, providerId?: string, offline: Pick<import("./offline-service.js").OfflineService, "getAccountIdentity" | "listDirectory" | "uploadSmallFile" | "confirmFileAccount">, matching: Pick<import("./one-one-five-match-service.js").OneOneFiveMatchService, "matchMovie">, metadata: import("./movie-metadata-service.js").MovieMetadataService, storage: any, locks?: LockManager | null, logger?: unknown}} options */
    constructor({ http, imageProcessor = cropPoster, providerId = "one115", offline, matching, metadata, storage, locks }) {
        this.http = http;
        this.imageProcessor = imageProcessor;
        this.providerId = providerId;
        this.offline = offline;
        this.matching = matching;
        this.metadata = metadata;
        this.#files = new FileUploadService({
            providerId, offline, storage, locks, prefix: PREFIX, requireSha1: true,
            upload: (file, options) => offline.uploadSmallFile(providerId, { ...file, purpose: /-poster\.[^.]+$/.test(file.filename) ? "movie-poster" : "movie-fanart" }, options),
            onVerified: async () => {},
        });
    }

    /** @param {PlanInput} input */
    async preparePlan(input) {
        const plan = await prepareMovieTarget(this, input);
        input.scope?.assertActive();
        return this.generatePlan(plan, input.pageMetadata);
    }

    /** @param {Awaited<ReturnType<typeof prepareMovieTarget>>} plan @param {PlanInput["pageMetadata"]} pageMetadata */
    async generatePlan(plan, pageMetadata) {
        if (plan.status === "needs-selection") return { ...plan, assets: [] };
        const { accountId, candidates, metadata, videoFile } = plan;
        // NFO normalization drops query strings. Keep safe CDN transforms local to this plan.
        const poster = publicUrl(pageMetadata?.posterUrl) || publicUrl(metadata.posterUrl);
        const cover = publicUrl(pageMetadata?.coverUrl) || publicUrl(metadata.coverUrl);
        const assets = MOVIE_ARTWORK_KINDS.flatMap(kind => {
            const sourceUrl = kind === "poster" ? poster || cover : cover;
            if (!sourceUrl) return [];
            const suggestedCrop = kind === "poster" && !poster ? "right-half" : "none";
            return [{ kind, sourceUrl, suggestedCrop, filenameStem: plan.filename.slice(0, -4) + "-" + kind }];
        });
        return { status: /** @type {const} */ ("ready"), accountId, videoFile, folderId: plan.folderId, candidates, metadata, assets };
    }

    /** @param {string} url @param {{scope?: any}} [options] */
    async fetchArtworkBytes(url, { scope } = {}) {
        scope?.assertActive();
        const source = assertArtworkUrl(url);
        const response = await this.http.request({
            providerId: "artwork", capability: "artwork.fetch", method: "GET", url: source.href,
            responseType: "arraybuffer", requestOptions: { anonymous: true, fetch: true },
            manualRedirects: true, maxResponseBytes: MOVIE_ARTWORK_MAX_BYTES,
            urlPolicy: { trustClass: "custom-public", expectedOrigin: source.origin },
        }, scope);
        scope?.assertActive();
        if (assertArtworkUrl(response.finalUrl || source.href).origin !== source.origin) throw new TypeError("图片重定向地址无效");
        if (response.status != null && response.status !== 200) throw new TypeError("图片下载失败");
        const bytes = response.data;
        return { bytes, info: inspectImageBytes(bytes) };
    }

    /** @param {ArrayBuffer} bytes @param {ImageInfo} info @param {string} [cropMode] */
    async processPosterBytes(bytes, info, cropMode = "none") {
        const rect = computePosterCropRect(info.width, info.height, cropMode);
        if (rect.width === info.width) return { bytes, info };
        const output = await this.imageProcessor(bytes, info, rect);
        const result = inspectImageBytes(output);
        if (result.ext !== "jpg" || result.width !== rect.width || result.height !== rect.height) throw new TypeError("海报裁切结果无效");
        return { bytes: output, info: result };
    }

    /** @param {PlanInput & {items: ArtworkItem[]}} input */
    async uploadArtwork(input) {
        const { scope, items } = input;
        const plan = await this.preparePlan(input);
        if (plan.status !== "ready") throw new TypeError("请先选择目标视频文件");
        const { accountId, videoFile, folderId, metadata } = plan;
        const { fileId, name } = videoFile;
        const current = await this.offline.confirmFileAccount(this.providerId, [{ fileId, name }], { scope, expectedAccountId: accountId });
        scope?.assertActive();
        if (current.accountId !== accountId) throw new TypeError("115 账号已切换，请重新匹配");
        const results = [];
        for (const { kind, sourceUrl, cropMode } of items) {
            let filename = "";
            try {
                const url = assertArtworkUrl(sourceUrl).href;
                if (!plan.assets.some(asset => asset.kind === kind && asset.sourceUrl === url)) throw new TypeError("图片来源已变化，请重新确认");
                let image = await this.fetchArtworkBytes(url, { scope });
                if (kind === "poster") image = await this.processPosterBytes(image.bytes, image.info, cropMode);
                scope?.assertActive();
                filename = planMovieArtworkFilename(videoFile, kind, image.info.ext);
                const record = await this.#files.submit({ accountId, folderId, filename, bytes: image.bytes },
                    { kind, carNum: metadata.carNum, videoFileId: fileId }, { scope });
                scope?.assertActive();
                const ok = record.state === "success";
                results.push({ kind, filename, record, ok, ...(!ok && { error: record.message }) });
            } catch (error) {
                scope?.assertActive();
                results.push({ kind, filename, ok: false, error: error instanceof Error ? error.message : "图片上传失败" });
            }
        }
        return { accountId, folderId, videoFile, results };
    }

    /** @param {{accountId?: string, carNum?: string}} [filter] */
    async listRecords({ accountId, carNum } = {}) {
        const target = carNum && normalizeMovieMetadata({ carNum }).carNum;
        const records = await this.#files.records({ accountId });
        return records.filter(record => MOVIE_ARTWORK_KINDS.includes(record.kind) && (!target || record.carNum === target));
    }

    /** @param {string | {key: string}} recordKeyOrRecord @param {{scope?: any}} [options] */
    async reconcileRecord(recordKeyOrRecord, { scope } = {}) {
        const key = typeof recordKeyOrRecord === "string" ? recordKeyOrRecord : recordKeyOrRecord.key;
        const record = (await this.listRecords()).find(item => item.key === key);
        scope?.assertActive();
        if (!record) throw new TypeError("图片上传恢复记录无效");
        return this.#files.reconcile(record, { scope });
    }
}
