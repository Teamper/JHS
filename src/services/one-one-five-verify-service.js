// @ts-check
import { record115Verification } from "../core/one115-verification-diagnostic.js";
import { JhsError, throwIfAborted } from "../core/jhs-error.js";
import { findSubmitted115Task } from "./one-one-five-task-lookup.js";
import { format115Size, matches115FileName, is115VideoFileName } from "../core/one-one-five-file-identity.js";

// Query immediately, then favour quick completions without shortening the 50 s wait budget.
const pollDelays = [0, 1000, 2000, 3000, 5000, 8000, 10000, 10000, 11000];
const MB = 1024 * 1024;
const junk = /\.(txt|url|html?|nfo|jpe?g|png|gif|bmp|webp|torrent|lnk|mht|apk|exe|bat|chm)$/i;

/** @param {string} status @param {string} code @param {number} [largestVideoBytes] @param {boolean} [removedTask] @param {number} [removedFileCount] */
function result(status, code, largestVideoBytes = 0, removedTask = false, removedFileCount = 0) {
    const summary = {
        ACCOUNT_UNVERIFIED: "无法确认提交账号", TASK_UNVERIFIED: "无法确认对应任务", TASK_NOT_FOUND: "未在最近任务中找到本次提交",
        DISABLED: "核验已关闭", ACCOUNT_CHANGED: "账号已切换，未做清理",
        TASK_SUBFOLDER: "任务对应文件夹，无法唯一确定其中的视频",
        MULTIPLE_TASKS: "同一资源对应多个任务", TASK_FOLDER_CONFLICT: "任务目录与提交目录不一致",
        FILE_ID_MISSING: "任务未返回有效文件 ID", PARENT_MISSING: "文件详情未返回可用目录，账号也没有候选目录",
        PARENT_LOOKUP_FAILED: "查询单文件目录失败", PARENT_SELF: "任务目录与文件 ID 相同，未找到独立父目录",
        SCAN_LIMIT: "候选目录读取已达上限", LIST_FAILED: "读取 115 文件列表失败", PAGE_INVALID: "目录分页或路径不一致",
        FILE_NOT_FOUND: "目录中尚未找到任务文件", FILE_CONFLICT: "文件 ID 或所属目录不一致",
        SIZE_CONFLICT: "云盘文件大小与 ED2K 不符", VIDEO_UNKNOWN: "任务文件未识别为视频",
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

/** @typedef {{attemptId?: string, taskId?: string, infoHash?: string, ed2kSize?: number, accountId: string, folderId?: string, carNum?: string, title?: string, actors?: string, filesSelected?: boolean}} Submission */
/** @typedef {{scope?: any, markDownloaded?: () => Promise<boolean>}} Options */

export class OneOneFiveVerifyService {
    #deleteTask;
    #deleteFiles;

    /** @param {{offline: import("./offline-service.js").OfflineService, settings: {snapshot: () => Record<string, any>},
     * match?: import("./one-one-five-match-service.js").OneOneFiveMatchService,
     * deleteOfflineTask: (hash: string, options: Options) => Promise<boolean>,
     * deleteFiles: (ids: string[], pid: string, options: Options) => Promise<boolean>,
     * maxPolls?: number, intervalMs?: number}} options */
    constructor({ offline, settings, match, deleteOfflineTask, deleteFiles, maxPolls = pollDelays.length, intervalMs }) {
        this.offline = offline;
        this.settings = settings;
        this.match = match;
        this.#deleteTask = deleteOfflineTask;
        this.#deleteFiles = deleteFiles;
        this.maxPolls = Math.min(pollDelays.length, Math.max(1, Math.trunc(maxPolls)));
        this.intervalMs = intervalMs;
    }

    /** @param {Submission} input @param {Options} [options] */
    async afterSubmit(input, { scope, markDownloaded } = {}) {
        if (this.settings.snapshot().enable115OfflineVerify !== true) return result("disabled", "DISABLED");
        const start = Date.now();
        /** @param {string} code */
        const report = code => record115Verification(code, input.ed2kSize !== undefined, Date.now() - start);
        const publish = this.offline.beginVerification(input, result("pending", "VERIFYING"));
        let outcome;
        try {
            outcome = await this.#verify(input, scope, report);
            if (outcome.status === "verified") this.match?.invalidate?.(input.carNum) ?? this.match?.clear?.();
            if (outcome.status === "verified" && markDownloaded) {
                throwIfAborted(scope?.signal);
                const live = this.settings.snapshot();
                if (live.enable115Offline !== true || live.enable115OfflineVerify !== true) {
                    outcome = result("disabled", "DISABLED");
                    return outcome;
                }
                report("MARKING");
                const marked = await markDownloaded();
                throwIfAborted(scope?.signal);
                outcome = Object.freeze({ ...outcome, marked, summary: outcome.summary + (marked ? "，已标记下载" : "，未标记下载") });
            }
            return outcome;
        } catch (error) {
            outcome = undefined;
            throw error;
        } finally {
            record115Verification(outcome?.code ?? "ABORTED", input.ed2kSize !== undefined, Date.now() - start, outcome);
            publish(outcome ?? result("cancelled", "ABORTED"));
        }
    }

    /** @param {Submission} input @param {any} scope @param {(code:string) => void} report */
    async #verify(input, scope, report) {
        const enabled = () => {
            const live = this.settings.snapshot();
            return live.enable115OfflineVerify === true && live.enable115Offline !== false;
        };
        if (!enabled()) return result("disabled", "DISABLED");
        const initial = this.settings.snapshot();
        const autoRename = initial.enable115Offline === true && !!input.carNum;
        const hash = String(input.infoHash || input.taskId || "").toUpperCase();
        if (!input.accountId) return result("unverified", "ACCOUNT_UNVERIFIED");
        const { ed2kSize } = input;
        const ed2k = ed2kSize !== undefined;
        const validHash = ed2k ? /^[A-F0-9]{32}$/.test(hash) : /^[A-F0-9]{40}$/.test(hash);
        if (!validHash || ed2k && (!Number.isSafeInteger(ed2kSize) || ed2kSize <= 0)) {
            return result("unverified", "TASK_UNVERIFIED");
        }
        /** @type {string[]} */
        let downloadFolders = [];
        const sameAccount = async () => {
            const current = await this.offline.getAccountIdentity("one115", { scope, ...(ed2k && { includeDownloadFolders: true }) });
            downloadFolders = current.downloadFolders ?? [];
            throwIfAborted(scope?.signal);
            return current.accountId === input.accountId;
        };
        let failure = "TASK_UNVERIFIED";
        let indexRetries = 0, seenTask = false;
        // Bound the total cost of checking multiple candidate folders across all retries.
        const scan = { remaining: 30 };
        try {
            for (let poll = 0; poll < this.maxPolls; poll++) {
                if (poll) {
                    report(indexRetries ? "WAIT_INDEX" : "WAIT_TASK");
                    await delay(this.intervalMs ?? pollDelays[indexRetries || poll], scope?.signal);
                }
                throwIfAborted(scope?.signal);
                if (!enabled()) return result("disabled", "DISABLED");
                failure = "TASK_UNVERIFIED";
                report("READ_TASK");
                const task = await findSubmitted115Task(this.offline, input, hash, scope);
                if (typeof task === "string") return result("unverified", task);
                if (!task) { indexRetries = 0; continue; }
                seenTask = true;
                if (task.parentId && input.folderId && task.parentId !== input.folderId) {
                    return result("unverified", "TASK_FOLDER_CONFLICT");
                }
                if ([-1, "-1"].includes(task.statusCode)) {
                    let removed = false;
                    if (!ed2k && this.settings.snapshot().enable115CleanupFailedTasks === true) {
                        if (!await sameAccount()) return result("unverified", "ACCOUNT_CHANGED");
                        const live = this.settings.snapshot();
                        if (enabled() && live.enable115CleanupFailedTasks === true) {
                            failure = "CLEANUP_UNCONFIRMED";
                            removed = await this.#deleteTask(task.infoHash, { scope });
                        }
                    }
                    throwIfAborted(scope?.signal);
                    return result("failed", "TASK_FAILED", 0, removed);
                }
                if ([0, 1, "0", "1"].includes(task.statusCode)) { indexRetries = 0; continue; }
                if (![2, "2"].includes(task.statusCode)) return result("unverified", "TASK_UNVERIFIED");
                report("READ_DIRECTORY");
                failure = "DIRECTORY_UNVERIFIED";
                if (ed2k) {
                    failure = "ACCOUNT_UNVERIFIED";
                    if (!await sameAccount()) return result("unverified", "ACCOUNT_CHANGED");
                    failure = "PARENT_LOOKUP_FAILED";
                }
                const files = !task.directoryId || task.directoryId === "0" ? "FILE_ID_MISSING" : ed2k
                    ? await this.#resolveSingleFile(task, input, scope, downloadFolders, scan)
                    : await this.#readMagnet(task, input, scope, autoRename, scan);
                if (typeof files === "string") {
                    const waitingForParent = ["PARENT_MISSING", "PARENT_SELF"].includes(files) && indexRetries < 2;
                    if ((waitingForParent || ["FILE_ID_MISSING", "FILE_NOT_FOUND"].includes(files)) && poll + 1 < this.maxPolls) {
                        indexRetries++;
                        continue;
                    }
                    return result("unverified", files);
                }
                if (!files) {
                    // A completed task can precede the directory index. Retry a bounded number of times.
                    if (files === undefined && indexRetries < 5 && poll + 1 < this.maxPolls) {
                        indexRetries++;
                        continue;
                    }
                    return result("unverified", failure);
                }
                const { largest, ids } = files;
                const settings = this.settings.snapshot();
                if (largest < threshold(settings)) return result("undersized", "VIDEO_UNDERSIZED", largest);
                if (!ed2k || !files.namesComplete) {
                    failure = "ACCOUNT_UNVERIFIED";
                    if (!await sameAccount()) return result("unverified", "ACCOUNT_CHANGED");
                }
                let removed = 0, cleanupWarning = false;
                // Explicit selections can include small files that automatic cleanup would remove.
                if (!ed2k && !input.filesSelected && ids.length && settings.enable115CleanupJunkFiles === true) {
                    const live = this.settings.snapshot();
                    if (enabled() && live.enable115CleanupJunkFiles === true && largest >= threshold(live)) {
                        report("CLEANUP");
                        failure = "CLEANUP_UNCONFIRMED";
                        try {
                            if (await this.#deleteFiles(ids, task.directoryId, { scope })) removed = ids.length;
                            else cleanupWarning = true;
                        } catch (error) {
                            throwIfAborted(scope?.signal);
                            if (error instanceof JhsError && error.code === "ABORTED") throw error;
                            cleanupWarning = true;
                        }
                    }
                }
                throwIfAborted(scope?.signal);
                if (!enabled()) return result("disabled", "DISABLED");
                const base = result("verified", "VERIFIED", largest, false, removed);
                const verified = cleanupWarning ? { ...base, cleanupWarning, summary: base.summary + "，杂项清理未确认" } : base;
                if (!autoRename || !this.match || !scope || !input.carNum) return verified;
                const template = initial.oneOneFiveRenameTemplate ?? "";
                const active = () => {
                    const live = this.settings.snapshot();
                    return !scope.disposed && live.enable115Offline === true && live.enable115OfflineVerify === true
                        && (live.oneOneFiveRenameTemplate ?? "") === template
                        && threshold(live) === threshold(initial);
                };
                if (!active()) return verified;
                report("RENAMING");
                const rename = await this.match.renameVerifiedVideos({
                    videos: files.videos.filter(file => file.size >= threshold(initial)), names: files.names, namesComplete: files.namesComplete,
                    carNum: input.carNum, accountId: input.accountId, template, title: input.title, actors: input.actors,
                }, scope, active);
                throwIfAborted(scope.signal);
                if (rename.renameCode === "ACCOUNT_CHANGED") return result("unverified", "ACCOUNT_CHANGED");
                return Object.freeze({ ...verified, ...rename, summary: verified.summary + "，" + rename.renameSummary });
            }
            return result("pending", seenTask ? "PENDING" : "TASK_NOT_FOUND");
        } catch (error) {
            if (scope?.signal?.aborted) throw new JhsError("ABORTED", "核验已取消", { cause: error });
            if (error instanceof JhsError && error.code === "ABORTED") throw error;
            return result("unverified", failure);
        }
    }

    /** @param {{directoryId:string, parentId:string, resourceUrl?:string}} task @param {Submission} input
     * @param {any} scope @param {string[]} downloadFolders @param {{remaining:number}} scan */
    async #resolveSingleFile(task, input, scope, downloadFolders, scan) {
        const id = task.directoryId;
        if (!/^[1-9]\d*$/.test(id)) return "FILE_ID_MISSING";
        const folder = input.folderId || task.parentId;
        if (folder && folder !== id && /^\d+$/.test(folder) && (folder !== "0" || input.folderId)) {
            return this.#readSingleFile(task, input, scope, scan);
        }
        if (input.folderId) return "PARENT_SELF";
        const parent = await this.offline.get115TaskFileParent(id, { scope });
        throwIfAborted(scope?.signal);
        // Download paths are search hints only. Require the original task ID and matching parent.
        const candidates = parent ? [parent] : [...new Set([...downloadFolders, folder])];
        let reason = folder === id ? "PARENT_SELF" : "PARENT_MISSING";
        for (const candidate of candidates) {
            if (!candidate || candidate === id || !/^\d+$/.test(candidate)) continue;
            const files = await this.#readSingleFile({ ...task, parentId: candidate }, input, scope, scan);
            if (files !== "FILE_NOT_FOUND") return files;
            reason = files;
        }
        return reason;
    }

    /** A shared ED2K destination is not a task-owned torrent directory. Only the exact
     * task file supplies video evidence. Other entries supply names for collision checks.
     * @param {{directoryId:string, parentId:string, resourceUrl?:string}} task @param {Submission} input @param {any} scope
     * @param {{remaining:number}} scan @param {boolean} [inside]
     * @returns {Promise<string | {largest:number, ids:string[], videos:{fileId:string,name:string,size:number}[], names:Set<string>, namesComplete:boolean}>} */
    async #readSingleFile(task, input, scope, scan, inside = false) {
        const id = task.directoryId;
        const folder = inside ? id : task.parentId || input.folderId;
        if (!folder) return "PARENT_MISSING";
        let sourceName = "";
        if (inside) {
            try { sourceName = decodeURIComponent(task.resourceUrl?.split("|")[2] ?? ""); }
            catch { return "TASK_SUBFOLDER"; }
            if (!sourceName) return "TASK_SUBFOLDER";
        }
        let foundFolder = false;
        const names = new Set();
        let offset = 0, total = null, file;
        for (let page = 0; page < 10; page++) {
            if (scan.remaining-- <= 0) return "SCAN_LIMIT";
            let data;
            try {
                data = await this.offline.listDirectory("one115", folder, { scope, offset, limit: 100, verify: true, order: inside ? undefined : "newest", verifyFileId: inside ? undefined : id });
            } catch (error) {
                throwIfAborted(scope?.signal);
                if (error instanceof JhsError && error.code === "ABORTED") throw error;
                return "LIST_FAILED";
            }
            throwIfAborted(scope?.signal);
            if (inside && data.parentId && data.parentId !== (task.parentId || input.folderId)) return "FILE_CONFLICT";
            if (data.directoryId != null && data.directoryId !== folder || data.total == null || !Number.isSafeInteger(data.total)
                || total !== null && total !== data.total || data.nextOffset !== offset + data.items.length
                || data.nextOffset > data.total || data.hasMore !== (data.nextOffset < data.total)
                || data.hasMore && !data.items.length) return "PAGE_INVALID";
            total = data.total;
            for (const item of data.items) {
                if (!item.name) return "PAGE_INVALID";
                names.add(item.name.normalize("NFKC").toLowerCase());
                if (item.isFolder) {
                    if (!inside && item.directoryId === id && item.folderId === folder && !item.conflictingParent) foundFolder = true;
                    continue;
                }
                if (inside ? item.name !== sourceName : item.fileId !== id) continue;
                if (file || !/^[1-9]\d*$/.test(item.fileId) || item.fileId === folder
                    || item.folderId !== folder || item.conflictingParent) return "FILE_CONFLICT";
                if (input.ed2kSize !== undefined) {
                    if (item.size !== input.ed2kSize) return "SIZE_CONFLICT";
                } else if (!input.carNum || !matches115FileName(item.name, input.carNum)
                    || !Number.isSafeInteger(item.size) || item.size <= 0) return "FILE_CONFLICT";
                if (!is115VideoFileName(item.name)) return "VIDEO_UNKNOWN";
                file = item;
            }
            if (foundFolder && file) return "FILE_CONFLICT";
            if (!inside && file && data.total - data.nextOffset > 100 * Math.min(9 - page, scan.remaining)) {
                return { largest: file.size, ids: [], videos: [file], names, namesComplete: false };
            }
            if (!data.hasMore) {
                if (foundFolder) return this.#readSingleFile({ ...task, parentId: folder }, input, scope, scan, true);
                if (!file) return inside ? "TASK_SUBFOLDER" : "FILE_NOT_FOUND";
                return { largest: file.size, ids: [], videos: [file], names, namesComplete: true };
            }
            offset = data.nextOffset;
        }
        return "SCAN_LIMIT";
    }

    /** @param {{directoryId:string, parentId:string}} task @param {Submission} input @param {any} scope
     * @param {boolean} collectNames @param {{remaining:number}} scan */
    async #readMagnet(task, input, scope, collectNames, scan) {
        // A torrent can resolve to a file. Never treat its shared parent as a cleanup target.
        try {
            const directory = await this.#readDirectory(task, input, scope, collectNames);
            if (directory !== undefined) return directory;
        } catch (error) {
            throwIfAborted(scope?.signal);
            if (error instanceof JhsError && error.code === "ABORTED") throw error;
            if (!(error instanceof TypeError)) throw error;
        }
        const parent = await this.offline.get115TaskFileParent(task.directoryId, { scope });
        throwIfAborted(scope?.signal);
        if (!parent) return undefined;
        if (task.parentId && task.parentId !== parent || input.folderId && input.folderId !== parent) return "TASK_FOLDER_CONFLICT";
        return this.#readSingleFile({ ...task, parentId: parent }, input, scope, scan);
    }

    /** @param {{directoryId: string, parentId: string}} task @param {Submission} input @param {any} scope @param {boolean} collectNames */
    async #readDirectory(task, input, scope, collectNames) {
        /** @type {{fileId: string, name: string, size: number}[]} */
        const videos = [];
        const names = new Set();
        const folder = task.directoryId;
        if (!/^[1-9]\d*$/.test(folder) || folder === input.folderId) return null;
        const seen = new Set(), ids = [];
        let offset = 0, total = null, largest = 0, expectedParent = input.folderId || task.parentId;
        for (let page = 0; page < 10; page++) {
            const data = await this.offline.listDirectory("one115", folder, { scope, offset, limit: 100, verify: true });
            throwIfAborted(scope?.signal);
            if (page === 0 && data.total === 0 && !data.items.length && !data.hasMore) return undefined;
            const parent = data.parentId || task.parentId;
            if (!/^\d+$/.test(parent) || parent === folder || expectedParent && parent !== expectedParent
                || task.parentId && task.parentId !== parent || data.directoryId != null && data.directoryId !== folder
                || data.total == null || !Number.isSafeInteger(data.total) || total !== null && data.total !== total
                || !data.items.length || data.nextOffset !== offset + data.items.length || data.nextOffset > data.total
                || data.hasMore !== (data.nextOffset < data.total)) return null;
            expectedParent = parent;
            total = data.total;
            for (const item of data.items) {
                if (collectNames) names.add(item.name.normalize("NFKC").toLowerCase());
                if (item.isFolder) continue;
                if (item.folderId !== folder || item.conflictingParent || !/^[1-9]\d*$/.test(item.fileId)
                    || item.fileId === folder || seen.has(item.fileId) || !Number.isSafeInteger(item.size) || item.size < 0) return null;
                seen.add(item.fileId);
                if (is115VideoFileName(item.name)) {
                    if (!input.carNum || matches115FileName(item.name, input.carNum)) {
                        largest = Math.max(largest, item.size);
                        if (collectNames) videos.push(item);
                    }
                } else if (!item.isVideo && item.size <= MB && junk.test(item.name)) ids.push(item.fileId);
            }
            if (!data.hasMore) {
                return largest ? { largest, ids, videos, names, namesComplete: true } : null;
            }
            offset = data.nextOffset;
        }
        return null;
    }
}
