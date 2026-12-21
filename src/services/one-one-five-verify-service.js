// @ts-check
import { JhsError, throwIfAborted } from "../core/jhs-error.js";
import { format115Size, matches115FileName } from "../core/one-one-five-file-identity.js";

const MB = 1024 * 1024;
const video = /\.(mp4|mkv|avi|mov|flv|wmv|ts|m2ts|webm|m4v|mpg|mpeg|rmvb|vob)$/i;
const junk = /\.(txt|url|html?|nfo|jpe?g|png|gif|bmp|webp|torrent|lnk|mht|apk|exe|bat|chm)$/i;

/** @param {string} status @param {string} code @param {number} [largestVideoBytes] @param {boolean} [removedTask] @param {number} [removedFileCount] */
function result(status, code, largestVideoBytes = 0, removedTask = false, removedFileCount = 0) {
    const summary = {
        DISABLED: "核验已关闭", ACCOUNT_CHANGED: "账号已切换，未做清理",
        DIRECTORY_UNVERIFIED: "目录证据不足，已保留文件", CLEANUP_UNCONFIRMED: "清理结果未确认",
        VIDEO_UNDERSIZED: "主视频未达到体积门槛，已保留文件", PENDING: "核验超时，未做清理",
        TASK_FAILED: removedTask ? "已移除失败任务" : "任务失败，已保留任务",
        VERIFIED: removedFileCount ? `已清理 ${removedFileCount} 个杂项文件` : `核验通过（主视频 ${format115Size(largestVideoBytes)}）`,
        VERIFYING: "核验中…", ABORTED: "核验已取消",
    }[code] ?? "任务信息不足，未做清理";
    return Object.freeze({ status, code, summary, largestVideoBytes, removedTask, removedFileCount });
}

/** @param {number} ms @param {AbortSignal} [signal] */
function delay(ms, signal) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new JhsError("ABORTED", "核验已取消")); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(null); }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

/** @param {Record<string, any>} settings */
function threshold(settings) {
    const size = settings.oneOneFiveVerifyMinSizeMB ?? 150;
    return Number.isInteger(size) && size >= 1 && size <= 102400 ? size * MB : Infinity;
}

/** @typedef {{taskId?: string, infoHash?: string, accountId: string, folderId?: string, carNum?: string, filesSelected?: boolean}} Submission */
/** @typedef {{scope?: any}} Options */

export class OneOneFiveVerifyService {
    #deleteTask;
    #deleteFiles;

    /** @param {{offline: import("./offline-service.js").OfflineService, settings: {snapshot: () => Record<string, any>},
     * deleteOfflineTask: (hash: string, options: Options) => Promise<boolean>,
     * deleteFiles: (ids: string[], pid: string, options: Options) => Promise<boolean>,
     * maxPolls?: number, intervalMs?: number}} options */
    constructor({ offline, settings, deleteOfflineTask, deleteFiles, maxPolls = 6, intervalMs = 10000 }) {
        this.offline = offline;
        this.settings = settings;
        this.#deleteTask = deleteOfflineTask;
        this.#deleteFiles = deleteFiles;
        this.maxPolls = Math.min(6, Math.max(1, Math.trunc(maxPolls)));
        this.intervalMs = intervalMs;
    }

    /** @param {Submission} input @param {Options} [options] */
    async afterSubmit(input, { scope } = {}) {
        if (this.settings.snapshot().enable115OfflineVerify !== true) return result("disabled", "DISABLED");
        const publish = this.offline.beginVerification(input, result("pending", "VERIFYING"));
        let outcome;
        try {
            outcome = await this.#verify(input, scope);
            return outcome;
        } finally {
            publish(outcome ?? result("cancelled", "ABORTED"));
        }
    }

    /** @param {Submission} input @param {any} scope */
    async #verify(input, scope) {
        const enabled = () => this.settings.snapshot().enable115OfflineVerify === true;
        if (!enabled()) return result("disabled", "DISABLED");
        const hash = String(input.infoHash || input.taskId || "").toUpperCase();
        if (!input.accountId || !/^[A-F0-9]{40}$/.test(hash)) return result("unverified", "TASK_UNVERIFIED");
        const sameAccount = async () => {
            const current = await this.offline.getAccountIdentity("one115", { scope });
            throwIfAborted(scope?.signal);
            return current.accountId === input.accountId;
        };
        let failure = "TASK_UNVERIFIED";
        try {
            for (let poll = 0; poll < this.maxPolls; poll++) {
                if (poll) await delay(this.intervalMs, scope?.signal);
                throwIfAborted(scope?.signal);
                if (!enabled()) return result("disabled", "DISABLED");
                const page = await this.offline.listTasks("one115", { scope, verify: true });
                throwIfAborted(scope?.signal);
                const matches = page.items.filter((/** @type {any} */ item) => item.infoHash?.toUpperCase() === hash);
                if (!matches.length) continue;
                const [task] = matches;
                if (matches.length !== 1 || task.parentId && input.folderId && task.parentId !== input.folderId) {
                    return result("unverified", "DIRECTORY_UNVERIFIED");
                }
                if (input.taskId && input.taskId.toUpperCase() !== hash && input.taskId !== task.taskId) {
                    return result("unverified", "TASK_UNVERIFIED");
                }
                if ([-1, "-1"].includes(task.statusCode)) {
                    let removed = false;
                    if (this.settings.snapshot().enable115CleanupFailedTasks === true) {
                        if (!await sameAccount()) return result("unverified", "ACCOUNT_CHANGED");
                        const live = this.settings.snapshot();
                        if (live.enable115OfflineVerify === true && live.enable115CleanupFailedTasks === true) {
                            failure = "CLEANUP_UNCONFIRMED";
                            removed = await this.#deleteTask(task.infoHash, { scope });
                        }
                    }
                    throwIfAborted(scope?.signal);
                    return result("failed", "TASK_FAILED", 0, removed);
                }
                if ([0, 1, "0", "1"].includes(task.statusCode)) continue;
                if (![2, "2"].includes(task.statusCode)) return result("unverified", "TASK_UNVERIFIED");
                failure = "DIRECTORY_UNVERIFIED";
                const files = await this.#readDirectory(task, input, scope);
                if (!files) return result("unverified", failure);
                const { largest, ids } = files;
                const settings = this.settings.snapshot();
                if (largest < threshold(settings)) return result("undersized", "VIDEO_UNDERSIZED", largest);
                let removed = 0;
                // Explicit selections can include small files that automatic cleanup would remove.
                if (!input.filesSelected && ids.length && settings.enable115CleanupJunkFiles === true) {
                    if (!await sameAccount()) return result("unverified", "ACCOUNT_CHANGED");
                    const live = this.settings.snapshot();
                    if (live.enable115OfflineVerify === true && live.enable115CleanupJunkFiles === true && largest >= threshold(live)) {
                        failure = "CLEANUP_UNCONFIRMED";
                        if (await this.#deleteFiles(ids, task.directoryId, { scope })) removed = ids.length;
                    }
                }
                throwIfAborted(scope?.signal);
                return result("verified", "VERIFIED", largest, false, removed);
            }
            return result("pending", "PENDING");
        } catch (error) {
            if (scope?.signal?.aborted) throw new JhsError("ABORTED", "核验已取消", { cause: error });
            if (error instanceof JhsError && error.code === "ABORTED") throw error;
            return result("unverified", failure);
        }
    }

    /** @param {{directoryId: string, parentId: string}} task @param {Submission} input @param {any} scope */
    async #readDirectory(task, input, scope) {
        const folder = task.directoryId;
        if (!/^[1-9]\d*$/.test(folder) || folder === input.folderId) return null;
        const seen = new Set(), ids = [];
        let offset = 0, total = null, largest = 0, expectedParent = input.folderId || task.parentId;
        for (let page = 0; page < 10; page++) {
            const data = await this.offline.listDirectory("one115", folder, { scope, offset, limit: 100, verify: true });
            throwIfAborted(scope?.signal);
            const parent = data.parentId || task.parentId;
            if (!/^\d+$/.test(parent) || parent === folder || expectedParent && parent !== expectedParent
                || task.parentId && task.parentId !== parent || data.directoryId != null && data.directoryId !== folder
                || data.total == null || !Number.isSafeInteger(data.total) || total !== null && data.total !== total
                || !data.items.length || data.nextOffset !== offset + data.items.length || data.nextOffset > data.total
                || data.hasMore !== (data.nextOffset < data.total)) return null;
            expectedParent = parent;
            total = data.total;
            for (const item of data.items) {
                if (item.isFolder) continue;
                if (item.folderId !== folder || item.conflictingParent || !/^[1-9]\d*$/.test(item.fileId)
                    || item.fileId === folder || seen.has(item.fileId) || !Number.isSafeInteger(item.size) || item.size < 0) return null;
                seen.add(item.fileId);
                if (video.test(item.name)) {
                    if (!input.carNum || matches115FileName(item.name, input.carNum)) largest = Math.max(largest, item.size);
                } else if (!item.isVideo && item.size <= MB && junk.test(item.name)) ids.push(item.fileId);
            }
            if (!data.hasMore) return largest ? { largest, ids } : null;
            offset = data.nextOffset;
        }
        return null;
    }
}
