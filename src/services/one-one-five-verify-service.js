// @ts-check
import { record115Verification } from "../core/one115-verification-diagnostic.js";
import { JhsError, throwIfAborted } from "../core/jhs-error.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";
import { findSubmitted115Task } from "./one-one-five-task-lookup.js";
import { format115Size } from "../core/one-one-five-file-identity.js";
import { One115EvidenceReader } from "./one-one-five-evidence-reader.js";
import { decide115Verification, shouldSearch115File } from "./one-one-five-verification-policy.js";

// Query immediately, then favour quick completions without shortening the 50 s wait budget.
const pollDelays = [0, 1000, 2000, 3000, 5000, 8000, 10000, 10000, 11000];
const downloadDelays = [1000, 2000, 3000, 5000, 8000, 12000, 15000];
const MB = 1024 * 1024;

/** @param {string} status @param {string} code @param {number} [largestVideoBytes] @param {boolean} [removedTask] @param {number} [removedFileCount] */
function result(status, code, largestVideoBytes = 0, removedTask = false, removedFileCount = 0) {
    const summary = {
        ACCOUNT_UNVERIFIED: "无法确认提交账号", TASK_UNVERIFIED: "无法确认对应任务", TASK_NOT_FOUND: "未在最近任务中找到本次提交",
        DISABLED: "核验已关闭", ACCOUNT_CHANGED: "账号已切换，未做清理",
        TASK_SUBFOLDER: "任务对应文件夹，无法唯一确定其中的视频",
        TASK_SCAN_INCOMPLETE: "115 任务列表暂不完整，可在「离线任务」中重新核验，无需重复提交",
        MULTIPLE_TASKS: "同一资源对应多个任务", TASK_FOLDER_CONFLICT: "任务目录与提交目录不一致",
        FILE_ID_MISSING: "任务未返回有效文件 ID", PARENT_MISSING: "文件详情未返回可用目录，账号也没有候选目录",
        PARENT_LOOKUP_FAILED: "查询单文件目录失败", PARENT_SELF: "未能从文件详情或目录确认单文件",
        SCAN_LIMIT: "候选目录读取已达上限", LIST_FAILED: "读取 115 文件列表失败", PAGE_INVALID: "目录分页或路径不一致",
        SEARCH_EMPTY: "按番号补查后仍未搜到视频", SEARCH_ID_MISS: "搜索结果中没有本次任务的文件 ID",
        SEARCH_DIRECTORY_MISS: "搜索已定位文件，但所在目录尚未列出该文件",
        FILE_NOT_FOUND: "目录中尚未找到任务文件", FILE_CONFLICT: "文件 ID 或所属目录不一致",
        SIZE_CONFLICT: "云盘文件大小与 ED2K 不符", VIDEO_UNKNOWN: "任务文件未识别为视频",
        MOVIE_CODE_MISSING: "缺少详情页番号，已保留文件",
        VIDEO_AMBIGUOUS: "任务目录中无法确定唯一主视频或完整分卷，已保留文件",
        VIDEO_IDENTITY_MISMATCH: "目录中有视频，但文件名与目标番号不匹配或含多个番号，已保留文件",
        DIRECTORY_UNVERIFIED: "目录证据不足，已保留文件", CLEANUP_UNCONFIRMED: "清理结果未确认",
        VIDEO_UNDERSIZED: "主视频未达到体积门槛，已保留文件", PENDING: "核验超时，未做清理",
        TASK_FAILED: removedTask ? "已移除失败任务" : "任务失败，已保留任务",
        VERIFIED: removedFileCount ? `已清理 ${removedFileCount} 个杂项文件` : `核验通过（主视频 ${format115Size(largestVideoBytes)}）`,
        INDEX_PENDING: "任务目录尚未就绪",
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

/** @typedef {{attemptId?: string, resource?:string, existingTask?:boolean, readOnly?:boolean, taskIdIsHash?:boolean, phase?:string, indexRetries?:number, taskScan?:import("./one-one-five-task-lookup.js").TaskScan, scanRetries?:number, taskId?: string, infoHash?: string, ed2kSize?: number, ed2kName?: string, accountId: string, folderId?: string, carNum?: string, title?: string, actors?: string, filesSelected?: boolean}} Submission */
/** @typedef {{scope?: any, maxWaitMs?:number, allowSlowDownloadPoll?:boolean, singleStep?:boolean, markDownloaded?: () => Promise<boolean>}} Options */
/** @typedef {{scope?:any, expectedAccountId:string, canCleanup:()=>boolean}} CleanupOptions */

export class OneOneFiveVerifyService {
    #deleteTask;
    #deleteFiles;

    /** @param {{offline: import("./offline-service.js").OfflineService, settings: {snapshot: () => Record<string, any>} & Partial<EventTarget>,
     * match?: import("./one-one-five-match-service.js").OneOneFiveMatchService,
     * deleteOfflineTask: (hash: string, options: CleanupOptions) => Promise<boolean>,
     * deleteFiles: (ids: string[], pid: string, options: CleanupOptions) => Promise<boolean>,
     * state?:any, maxWaitMs?:number, allowSlowDownloadPoll?:boolean, maxPolls?: number, intervalMs?: number}} options */
    constructor({ offline, settings, match, state, maxWaitMs, allowSlowDownloadPoll, deleteOfflineTask, deleteFiles, maxPolls = pollDelays.length, intervalMs }) {
        this.state = state;
        this.maxWaitMs = maxWaitMs ?? (allowSlowDownloadPoll ? 1800000 : 0);
        this.offline = offline;
        this.settings = settings;
        this.match = match;
        this.#deleteTask = deleteOfflineTask;
        this.#deleteFiles = deleteFiles;
        this.maxPolls = Math.min(pollDelays.length, Math.max(1, Math.trunc(maxPolls)));
        this.intervalMs = intervalMs;
    }

    /** Cancel queued cleanups even if the user turns the setting back on before dispatch.
     * @param {CleanupOptions} options @param {(guard:CleanupOptions)=>Promise<boolean>} run */
    async #cleanup(options, run) {
        const { scope, canCleanup } = options;
        throwIfAborted(scope?.signal);
        if (!this.settings.addEventListener) return run(options);
        const request = new LifecycleScope("115-cleanup");
        try {
            if (scope?.signal) request.listen(scope.signal, "abort", () => request.dispose());
            request.listen(/** @type {EventTarget} */ (this.settings), "settings.changed", () => {
                if (!canCleanup()) request.dispose();
            });
            return await run({ ...options, scope: request });
        } catch (error) {
            throwIfAborted(scope?.signal);
            if (request.disposed) return false;
            throw error;
        } finally { request.dispose(); }
    }

    /** @param {Submission} input @param {Options} [options] */
    async afterSubmit(input, options = {}) {
        const { scope, markDownloaded } = options;
        if (this.settings.snapshot().enable115OfflineVerify !== true) return result("disabled", "DISABLED");
        const start = Date.now();
        const publish = options.singleStep ? () => {} : this.offline.beginVerification(input, result("pending", "VERIFYING"));
        let lastSearch = "", waiting = false;
        /** @param {string} code @param {string} [waitReason] @param {number} [indexRetry] @param {number} [delayMs] */
        const report = (code, waitReason, indexRetry, delayMs) => {
            if (waitReason?.startsWith("SEARCH_")) lastSearch = waitReason;
            if (code === "WAIT_TASK") lastSearch = "";
            record115Verification(code, input.ed2kSize !== undefined, Date.now() - start,
                { waitReason, indexRetry, delayMs, lastSearch });
            if (code === "WAIT_INDEX" && waitReason && delayMs !== undefined) {
                waiting = true;
                const reason = result("pending", waitReason).summary;
                const summary = `${reason}，${Math.ceil(delayMs / 1000)} 秒后自动复查（第 ${indexRetry} 次）`;
                publish({ ...result("pending", code), summary }, true);
            } else if (code === "WAIT_TASK" && delayMs) {
                publish({ ...result("pending", code), summary: "云端离线下载中，后台自动跟进…" }, true);
            } else if (waiting && code === "READ_TASK") {
                waiting = false;
                publish(result("pending", "VERIFYING"), true);
            }
        };
        let outcome;
        try {
            outcome = await this.#verify(input, scope, report, options);
            if (outcome.status === "verified") this.match?.invalidate?.(input.carNum) ?? this.match?.clear?.();
            if (outcome.status === "verified" && markDownloaded && !input.readOnly) {
                try {
                    const current = await this.offline.getAccountIdentity("one115", { scope, force: true });
                    if (current.accountId !== input.accountId) outcome = result("unverified", "ACCOUNT_CHANGED");
                } catch {
                    throwIfAborted(scope?.signal);
                    outcome = result("unverified", "ACCOUNT_UNVERIFIED");
                }
                if (outcome.status !== "verified") return outcome;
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
            if (outcome && !options.singleStep && !input.readOnly) {
                try {
                    await this.state?.updateOfflineVerification?.({ attemptId: input.attemptId, resource: input.resource,
                        carNum: input.carNum, verification: outcome });
                } catch { /* Do not turn a completed cloud operation into a retry. */ }
            }
        }
    }

    /** @param {Submission} input @param {any} scope @param {(code:string, reason?:string, retry?:number, delay?:number) => void} report
     * @param {Options} options */
    async #verify(input, scope, report, options) {
        const wait = options.maxWaitMs ?? (options.allowSlowDownloadPoll ? 1800000 : this.maxWaitMs);
        const slow = wait > 0 || options.singleStep;
        const deadline = Date.now() + wait;
        const enabled = () => {
            const live = this.settings.snapshot();
            return live.enable115OfflineVerify === true && live.enable115Offline !== false;
        };
        if (!enabled()) return result("disabled", "DISABLED");
        const initial = this.settings.snapshot();
        const hash = String(input.infoHash || input.taskId || "").toUpperCase();
        if (!input.accountId) return result("unverified", "ACCOUNT_UNVERIFIED");
        const { ed2kSize } = input;
        const ed2k = ed2kSize !== undefined;
        const requireUniqueFailedHash = !input.readOnly && !ed2k && initial.enable115CleanupFailedTasks === true;
        if (!ed2k && /^ed2k:/i.test(input.resource ?? "")) return result("unverified", "TASK_UNVERIFIED");
        if (!ed2k && !input.carNum?.trim()) return result("unverified", "MOVIE_CODE_MISSING");
        const validHash = ed2k ? /^[A-F0-9]{32}$/.test(hash) : /^[A-F0-9]{40}$/.test(hash);
        if (!validHash || ed2k && (!Number.isSafeInteger(ed2kSize) || ed2kSize <= 0)) {
            return result("unverified", "TASK_UNVERIFIED");
        }
        /** @type {string[]} */
        let downloadFolders = [];
        const sameAccount = async (force = false) => {
            const current = await this.offline.getAccountIdentity("one115", { scope, ...(force && { force }), ...(ed2k && { includeDownloadFolders: true }) });
            downloadFolders = current.downloadFolders ?? [];
            throwIfAborted(scope?.signal);
            return current.accountId === input.accountId;
        };
        let failure = "TASK_UNVERIFIED";
        let indexRetries = input.indexRetries ?? 0, seenTask = false, waitReason = "";
        const reader = new One115EvidenceReader(this.offline);
        try {
            let downloads = Number(input.phase?.split(":")[1]) || 0;
            for (let poll = 0; slow || poll < this.maxPolls; poll++) {
                if (poll) {
                    const next = downloadDelays[downloads] ?? (downloads % 2 ? 30000 : 45000);
                    const delayMs = this.intervalMs ?? (slow && !indexRetries ? next : pollDelays[indexRetries || poll]);
                    if (indexRetries) report("WAIT_INDEX", waitReason, indexRetries, delayMs);
                    else report("WAIT_TASK", undefined, undefined, slow ? next : undefined);
                    if (options.singleStep) {
                        const summary = indexRetries ? result("pending", waitReason).summary + "，后台自动复查…"
                            : "云端离线下载中，后台自动跟进…";
                        return { ...result("pending", indexRetries ? "WAIT_INDEX" : "WAIT_TASK"), summary,
                            phase: indexRetries ? "index" : "download:" + (downloads + 1), indexRetries, nextPollAt: Date.now() + delayMs };
                    }
                    if (!indexRetries) downloads++;
                    const remaining = deadline - Date.now();
                    await delay(slow && !indexRetries ? Math.min(delayMs, remaining) : delayMs, scope?.signal);
                    if (slow && !indexRetries && Date.now() >= deadline) break;
                }
                throwIfAborted(scope?.signal);
                if (!enabled()) return result("disabled", "DISABLED");
                failure = "TASK_UNVERIFIED";
                report("READ_TASK");
                const found = await findSubmitted115Task(this.offline, input, hash, scope, {
                    singleStep: options.singleStep, scan: options.singleStep ? input.taskScan : undefined, enabled, requireUniqueFailedHash,
                });
                throwIfAborted(scope?.signal);
                if (!enabled() || found === "DISABLED") return result("disabled", "DISABLED");
                if (found === "WAIT_TASK") { seenTask = true; indexRetries = 0; continue; }
                if (found && typeof found === "object" && "scan" in found) {
                    const { page, pages } = found.scan;
                    return { ...result("pending", "WAIT_SCAN"), taskScan: found.scan, taskPage: page, taskPages: pages,
                        summary: `正在核对 115 任务（${page}/${pages} 页）`, nextPollAt: Date.now() + 1000 };
                }
                if (found === "TASK_SCAN_INCOMPLETE" && options.singleStep && (input.scanRetries ?? 0) < 2) {
                    const scanRetries = (input.scanRetries ?? 0) + 1;
                    return { ...result("pending", "WAIT_SCAN"), scanRetries, summary: "115 任务列表有变化，后台自动复查…",
                        nextPollAt: Date.now() + (scanRetries === 1 ? 2000 : 8000) };
                }
                if (typeof found === "string") return result("unverified", found);
                if (!found && !input.existingTask) { indexRetries = 0; continue; }
                const task = found ?? { statusCode: 2, directoryId: "", parentId: "", infoHash: hash };
                seenTask = true;
                const selfParent = ed2k && task.parentId === task.directoryId;
                if (!selfParent && task.parentId && input.folderId && task.parentId !== input.folderId) {
                    return result("unverified", "TASK_FOLDER_CONFLICT");
                }
                if ([-1, "-1"].includes(task.statusCode)) {
                    failure = "ACCOUNT_UNVERIFIED";
                    if (!await sameAccount(true)) return result("unverified", "ACCOUNT_CHANGED");
                    if (!enabled()) return result("disabled", "DISABLED");
                    let removed = false;
                    const canCleanup = () => enabled() && this.settings.snapshot().enable115CleanupFailedTasks === true;
                    if (requireUniqueFailedHash && canCleanup()) {
                        failure = "CLEANUP_UNCONFIRMED";
                        removed = await this.#cleanup({ scope, expectedAccountId: input.accountId, canCleanup },
                            guard => this.#deleteTask(task.infoHash, guard));
                    }
                    throwIfAborted(scope?.signal);
                    if (!enabled()) return result("disabled", "DISABLED");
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
                const evidence = !found ? await reader.readExisting(input, scope)
                    : await reader.read(task, input, scope, downloadFolders,
                        shouldSearch115File(indexRetries, slow ? indexRetries + 1 === pollDelays.length : poll + 1 === this.maxPolls), threshold(this.settings.snapshot()));
                throwIfAborted(scope?.signal);
                if (!enabled()) return result("disabled", "DISABLED");
                const minimum = threshold(this.settings.snapshot());
                let decision = decide115Verification(evidence, input, minimum);
                if (decision.status !== "verified") {
                    if (indexRetries < decision.retries && (slow ? indexRetries + 1 < pollDelays.length : poll + 1 < this.maxPolls)) {
                        waitReason = evidence.kind === "unavailable" ? evidence.code : decision.code;
                        indexRetries++;
                        continue;
                    }
                    return result(decision.status, decision.code, decision.largest);
                }
                failure = "ACCOUNT_UNVERIFIED";
                if (!await sameAccount(true)) return result("unverified", "ACCOUNT_CHANGED");
                if (!enabled()) return result("disabled", "DISABLED");
                // A changed threshold can admit a second candidate, invalidating the whole plan.
                const liveMinimum = threshold(this.settings.snapshot());
                if (liveMinimum !== minimum) {
                    decision = decide115Verification(evidence, input, liveMinimum);
                    if (decision.status !== "verified") return result(decision.status, decision.code, decision.largest);
                }
                failure = "DIRECTORY_UNVERIFIED";
                return await this.#apply(decision, input, scope, initial, enabled, report);
            }
            return result("pending", seenTask ? "PENDING" : "TASK_NOT_FOUND");
        } catch (error) {
            if (scope?.signal?.aborted) throw new JhsError("ABORTED", "核验已取消", { cause: error });
            if (error instanceof JhsError && error.code === "ABORTED") throw error;
            if (error instanceof JhsError && error.details?.cleanupAccountChanged) return result("unverified", "ACCOUNT_CHANGED");
            if (!enabled()) return result("disabled", "DISABLED");
            if (options.singleStep && error instanceof JhsError && failure !== "CLEANUP_UNCONFIRMED" &&
                ["RATE_LIMITED", "NETWORK_ERROR", "TIMEOUT", "UNAVAILABLE", "AUTH_REQUIRED", "CIRCUIT_OPEN"].includes(error.code)) {
                return { ...result("pending", "WAIT_TASK"), summary: "115 暂时不可用，后台自动复查…",
                    ...(failure === "TASK_UNVERIFIED" && input.taskScan && { taskScan: input.taskScan }),
                    indexRetries, nextPollAt: Date.now() + 30000 };
            }
            return result("unverified", failure);
        }
    }

    /** Only a verified plan reaches this boundary. Mutations are never inside a retry path.
     * @param {Extract<import("./one-one-five-verification-policy.js").Decision,{status:"verified"}>} decision
     * @param {Submission} input @param {any} scope @param {Record<string,any>} initial
     * @param {()=>boolean} enabled @param {(code:string)=>void} report */
    async #apply(decision, input, scope, initial, enabled, report) {
        const { largest, cleanup } = decision;
        if (input.readOnly) return Object.freeze({ ...result("verified", "VERIFIED", largest),
            basis: decision.basis, marked: false, readOnly: true, summary: "当前账号只读核验通过，未修改云盘或下载状态" });
        let removed = 0, cleanupWarning = false;
        if (cleanup) {
            const minimum = threshold(this.settings.snapshot());
            const canCleanup = () => {
                const current = this.settings.snapshot();
                return enabled() && current.enable115CleanupJunkFiles === true && threshold(current) === minimum;
            };
            if (canCleanup() && largest >= minimum) {
                report("CLEANUP");
                try {
                    const confirmed = await this.#cleanup({ scope, expectedAccountId: input.accountId, canCleanup },
                        guard => this.#deleteFiles(cleanup.ids, cleanup.folder, guard));
                    if (confirmed) removed = cleanup.ids.length;
                    else cleanupWarning = true;
                } catch (error) {
                    throwIfAborted(scope?.signal);
                    if (error instanceof JhsError && (error.code === "ABORTED" || error.details?.cleanupAccountChanged)) throw error;
                    cleanupWarning = true;
                }
            }
        }
        throwIfAborted(scope?.signal);
        if (!enabled()) return result("disabled", "DISABLED");
        const base = Object.freeze({ ...result("verified", "VERIFIED", largest, false, removed), basis: decision.basis });
        const verified = cleanupWarning ? { ...base, cleanupWarning, summary: base.summary + "，杂项清理未确认" } : base;
        if (initial.enable115Offline !== true || !this.match || !scope || !input.carNum) return verified;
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
            videos: decision.videos, names: decision.names, namesComplete: decision.namesComplete,
            carNum: input.carNum, accountId: input.accountId, template, title: input.title, actors: input.actors,
        }, scope, active);
        throwIfAborted(scope.signal);
        if (rename.renameCode === "ACCOUNT_CHANGED") return result("unverified", "ACCOUNT_CHANGED");
        return Object.freeze({ ...verified, ...rename, summary: verified.summary + "，" + rename.renameSummary });
    }
}
