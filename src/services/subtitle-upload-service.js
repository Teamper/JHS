// @ts-check
import { parseSubtitleAsset, subtitleFilename } from "../core/subtitle-asset.js";
import { FileUploadService } from "./file-upload-service.js";

const PREFIX = "jhs_subtitle_upload_v1_";

export class SubtitleUploadService {
    #files;

    /** @param {{offline: Pick<import("./offline-service.js").OfflineService, "getAccountIdentity" | "listDirectory" | "uploadSubtitle">, storage: any, matching: any, events?: any, locks?: LockManager | null}} options */
    constructor(options) {
        this.options = options;
        this.#files = new FileUploadService({
            providerId: "one115", offline: options.offline, storage: options.storage, locks: options.locks, prefix: PREFIX,
            upload: (file, request) => options.offline.uploadSubtitle("one115", file, request),
            onVerified: async record => {
                options.matching.clear();
                await options.events?.emit("subtitle.uploaded", { carNum: record.carNum, folderId: record.folderId, accountId: record.accountId });
            },
        });
    }

    availability() { return this.#files.availability(); }
    /** @param {{scope?: any}} [options] */
    currentAccount(options = {}) { return this.#files.currentAccount(options); }

    /** @param {{accountId?: string, carNum?: string}} [filter] */
    async records(filter = {}) {
        const records = await this.#files.records(filter);
        return filter.carNum ? records.filter(record => record.carNum === filter.carNum) : records;
    }

    /** @param {any} record @param {{scope?: any}} [options] */
    reconcile(record, options = {}) { return this.#files.reconcile(record, options); }

    /** One durable intent per account/directory/name. A recovered ambiguous request is never replayed. @param {{carNum: string, accountId: string, folderId: string, filename: string, bytes: ArrayBuffer}} input @param {{scope?: any}} [options] */
    async submit(input, options = {}) {
        const blocked = this.availability();
        if (blocked) throw new TypeError(blocked);
        const extension = input.filename.split(".").pop() || "";
        if (subtitleFilename(input.filename, extension) !== input.filename || !/^\d+$/.test(input.accountId) || !/^\d+$/.test(input.folderId)) throw new TypeError("字幕上传目标无效");
        const asset = parseSubtitleAsset(input.bytes, { extension });
        return this.#files.submit({ ...input, bytes: asset.bytes }, { carNum: input.carNum }, options);
    }
}
