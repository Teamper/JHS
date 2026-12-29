// @ts-check
import { is115VideoFileName } from "../../core/one-one-five-file-identity.js";
import { requireTorrentHash } from "../../core/info-hash.js";
import { MAX_TORRENT_FILES } from "../../core/torrent-files.js";

import { defineIntegration } from "../../contracts/manifests.js";
import { SERVICE } from "../../contracts/tokens.js";
import { parseSyncFileName } from "../../core/webdav-sync-model.js";
import { syncDirectory, syncEntries, downloadSnapshot, post115Cleanup, list115Directory, upload115SmallFile, upload115Subtitle } from "./file-transfers.js";
import { isAbortError, JhsError, throwIfAborted } from "../../core/jhs-error.js";

/** @typedef {import("../../contracts/offline-files.js").OfflineSelection} OfflineSelection */
/** @param {string} resource @param {OfflineSelection} selection */
function selectedTask(resource, selection) {
    const hash = requireTorrentHash(resource);
    const invalid = () => new Error("115 文件选择无效，请重新选择");
    if (!selection || typeof selection.infoHash !== "string" || selection.infoHash.toUpperCase() !== hash) throw invalid();
    const { files, indices } = selection;
    if (!Array.isArray(files) || files.length > MAX_TORRENT_FILES || !Array.isArray(indices)
        || !indices.length || indices.length > files.length) throw invalid();
    for (let i = 0; i < files.length; i++) {
        if (files[i]?.index !== i) throw invalid();
    }
    const wanted = new Set();
    for (const index of indices) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= files.length || wanted.has(index)) throw invalid();
        wanted.add(index);
    }
    return { info_hash: hash, wanted: [...wanted].join(",") };
}

const HOME_URL = "https://115.com";
const URL_POLICY = Object.freeze({ trustClass: "builtin-public", hosts: ["115.com"] });

/** @param {unknown} value */
function parsePayload(value) {
    if (typeof value !== "string") return value;
    try { return JSON.parse(value); }
    catch (cause) { throw new JhsError("PARSE_ERROR", "115 返回异常响应", { source: "one115", cause }); }
}

/** @param {number} ms @param {AbortSignal} [signal] */
function waitForRenameRead(ms, signal) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new JhsError("ABORTED", "重命名核验已取消")); };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve(undefined);
        }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

/** @param {any} payload */
function fileDetails(payload) {
    if (![true, 1].includes(payload?.state)) return [];
    const data = payload.data;
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== "object") return [];
    return data.file_id != null || data.fid != null ? [data] : Object.values(data);
}

/** @param {unknown} value */
function numericId(value) {
    return (typeof value === "string" || Number.isSafeInteger(value)) && /^\d+$/.test(String(value)) ? String(value) : "";
}

const taskConflictExcluded = /不存在|未存在|没有|未找到|不重复|并非|不是|\b(?:no|not)\b|n't\b|non[- ]?existent|(?:文件夹?|目录|路径)已经?存在|\b(?:file|folder|directory|path) (?:already )?exists?\b/i;

/** @param {string} message */
export function classify115OfflineError(message) {
    const text = String(message);
    if (/\b429\b|RATE_LIMITED|too many requests|频繁|频率过高|限流/i.test(text)) return "RATE_LIMITED";
    if (/未登[录陆]|请(?:先|重新)?登[录陆]|登[录陆](?:状态|信息|凭证)?(?:已)?(?:失效|过期|超时)|need[ _-]?login|login[ _-]?(?:required|expired)|not logged in|please (?:log in|login|sign in)|unauthorized/i.test(text)) return "AUTH_REQUIRED";
    if (/签名|\bsign(?:ature)?(?:\b|_)/i.test(text)) return "OFFLINE_SIGN_FAILED";
    if (/验证码|安全验证|手[工动]验证|验证账号|需要验证|请(?:先)?验证|captcha|verification required/i.test(text)) return "CF_BLOCKED";
    if (/(?:空间|容量|配额)(?:已)?(?:不足|满|用完|超限)|quota exceeded|(?:insufficient|not enough|no) (?:disk |storage )?space|disk full/i.test(text)) return "QUOTA_EXCEEDED";
    if (/(?:目录|文件夹|路径)(?:已)?(?:不存在|失效|无效|删除|被删除)|(?:folder|directory|path) (?:does not exist|doesn't exist|not found|is invalid)|invalid (?:folder|directory|path)/i.test(text)) return "NOT_FOUND";
    if (taskConflictExcluded.test(text)) return "OPERATION_FAILED";
    if (/任务(?:已经?存在|重复)|重复(?:的)?(?:离线|下载)?任务|(?:已存在|已有)(?:相同|重复)(?:的)?(?:离线|下载)?任务|\btask (?:already )?exists\b|\bduplicate (?:offline |download )?task\b/i.test(text)) return "TASK_EXISTS";
    return "OPERATION_FAILED";
}

/** Duplicate-task evidence only applies to the task creation response. @param {any} payload @param {boolean} [creating] */
function classify115Failure(payload, creating = false) {
    const codes = [payload?.errcode, payload?.errno, payload?.code].map(value => String(value ?? "").toUpperCase());
    for (const code of codes) {
        if (["990001", "401", "AUTH_REQUIRED"].includes(code)) return "AUTH_REQUIRED";
        if (["911", "CAPTCHA_REQUIRED", "VERIFICATION_REQUIRED"].includes(code)) return "CF_BLOCKED";
        if (["429", "RATE_LIMITED"].includes(code)) return "RATE_LIMITED";
        if (["QUOTA_EXCEEDED", "NO_SPACE", "INSUFFICIENT_SPACE"].includes(code)) return "QUOTA_EXCEEDED";
        if (["FOLDER_NOT_FOUND", "DIRECTORY_NOT_FOUND", "INVALID_FOLDER", "INVALID_PATH"].includes(code)) return "NOT_FOUND";
        if (["FILE_EXISTS", "FOLDER_EXISTS", "TASK_NOT_FOUND"].includes(code)) return "OPERATION_FAILED";
        if (["NETWORK_ERROR", "TIMEOUT", "UNAVAILABLE"].includes(code) || /^5\d\d$/.test(code)) return "UNAVAILABLE";
    }
    const message = payload?.error_msg || payload?.error || payload?.msg || payload?.message || "";
    const fallback = classify115OfflineError(message);
    if (creating && fallback === "OPERATION_FAILED" && !taskConflictExcluded.test(message)
        && codes.some(code => ["10008", "TASK_EXISTS", "DUPLICATE_TASK"].includes(code))) return "TASK_EXISTS";
    return !creating && fallback === "TASK_EXISTS" ? "OPERATION_FAILED" : fallback;
}

/** @param {unknown} payload */
export function normalize115SearchResults(payload) {
    const value = /** @type {any} */ (payload);
    if (!value || !Array.isArray(value.data)) throw new JhsError("INVALID_RESPONSE", "115 文件搜索响应无效", { source: "one115" });
    return Object.freeze(value.data.map((/** @type {any} */ item) => {
        const name = String(item.n || item.file_name || "");
        const id = item.fid ?? item.file_id;
        return Object.freeze({
            folderId: String(item.pid ?? item.parent_id ?? item.cid ?? item.category_id ?? ""),
            fileId: typeof id === "string" ? id || null : numericId(id) || null,
            videoId: String(item.pc || item.pick_code || ""), name, size: Number(item.s ?? item.size ?? item.file_size) || 0,
            createTime: String(item.t || item.create_time || ""), isVideo: is115VideoFileName(name),
        });
    }).filter((/** @type {{isVideo: boolean}} */ item) => item.isVideo));
}

/** @typedef {{scope?:any, expectedAccountId?:string, canCleanup?:()=>boolean}} CleanupGuard */
/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} transport */
export function createOne115Adapter(transport) {
    let generation = 0, expires = 0;
    /** @type {Promise<{accountId:string, downloadFolders:string[]}> | undefined} */
    let identity;
    const invalidate = () => { generation++; identity = undefined; expires = 0; };
    const changedAccount = () => {
        invalidate();
        return new JhsError("AUTH_REQUIRED", "115 账号已切换，请重新匹配", { source: "one115" });
    };
    const active = [0, 0];
    /** @type {Array<Set<()=>void>>} */
    const queues = [new Set(), new Set()];
    const drain = () => {
        for (const lane of [0, 1]) {
            if (lane && active[0]) return;
            for (const run of queues[lane]) {
                if (active[lane] >= (lane ? 2 : 4)) break;
                queues[lane].delete(run);
                active[lane]++;
                run();
            }
        }
    };
    /** @param {Record<string,any>} options @param {any} [scope] @param {boolean} [force] */
    const scheduled = async (options, scope, force = false) => {
        const lane = options.capability === "file.search" && !force ? 1 : 0;
        const signal = scope?.signal;
        throwIfAborted(signal);
        await new Promise((resolve, reject) => {
            const run = () => { signal?.removeEventListener("abort", abort); resolve(null); };
            const abort = () => { queues[lane].delete(run); reject(signal.reason); };
            signal?.addEventListener("abort", abort, { once: true });
            queues[lane].add(run);
            drain();
        });
        try {
            throwIfAborted(signal);
            if (options.capability === "offline.cleanup") {
                const { cleanupGuard } = options;
                delete options.cleanupGuard;
                const assertActive = () => {
                    throwIfAborted(signal);
                    if (!cleanupGuard?.expectedAccountId || !cleanupGuard.canCleanup?.()) {
                        throw new JhsError("CONTENT_REJECTED", "清理条件已变化，已停止清理");
                    }
                };
                assertActive();
                // Reuse this slot so simultaneous cleanups never wait for each other's slots.
                const account = cleanupGuard.verifySync
                    ? await cleanupGuard.verifySync()
                    : parseIdentity(await loadDownloadPaths(scope, true, send));
                assertActive();
                if (account.accountId !== cleanupGuard.expectedAccountId) {
                    invalidate();
                    throw new JhsError("CONTENT_REJECTED", "115 账号已切换，已停止清理", { details: { cleanupAccountChanged: true } });
                }
                options.onDispatch = assertActive;
            }
            return await send(options, scope);
        } finally {
            active[lane]--;
            drain();
        }
    };
    /** @param {Record<string,any>} options @param {any} [scope] */
    async function send(options, scope) {
        try {
            const trusted = /(^|\.)115\.com$/.test(new URL(options.url).hostname);
            if (trusted) options.headers = { Referer: HOME_URL + "/", ...options.headers };
            const response = await transport.request(options, scope);
            if (trusted && options.responseType !== "arraybuffer") {
                if (response.status === 429 || response.status === 408 || response.status >= 500) {
                    throw new JhsError("UNAVAILABLE", "115 暂时不可用", { details: { status: response.status } });
                }
                const data = parsePayload(response.data);
                if (data?.state === false || data?.state === 0) {
                    const code = classify115Failure(data);
                    if (code === "AUTH_REQUIRED") invalidate();
                    if (code === "RATE_LIMITED" || code === "UNAVAILABLE") {
                        throw new JhsError(code, code === "RATE_LIMITED" ? "115 请求过于频繁" : "115 暂时不可用",
                            { source: "one115", retryable: true, details: { submissionOutcome: "rejected" } });
                    }
                }
            }
            return response;
        } catch (cause) {
            const error = /** @type {any} */ (cause);
            const status = error?.details?.status ?? error?.status;
            if (status === 429 || status >= 500 || status === 408) {
                throw new JhsError(status === 429 ? "RATE_LIMITED" : status === 408 ? "TIMEOUT" : "UNAVAILABLE",
                    "115 暂时不可用", { source: "one115", cause, retryable: true, details: { status, ...(status === 429 && { submissionOutcome: "rejected" }) } });
            }
            if (error?.code === "AUTH_REQUIRED") invalidate();
            throw cause;
        }
    }
    const http = { request: scheduled };
    const syncHttp = {
        /** @param {any} options @param {any} scope */
        async request(options, scope) {
            return syncRequest(options, scope);
        },
    };
    /** @param {any} options @param {any} scope */
    async function syncRequest(options, scope, dispatch = scheduled) {
        const url = new URL(options.url);
        const allowed = ["webapi.115.com", "uplb.115.com"].includes(url.hostname)
            || options.requestOptions?.anonymous && (/\.115(?:cdn)?\.com$/.test(url.hostname) || /\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname));
        if (!allowed || url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("115 同步请求地址无效");
        const response = await dispatch({ ...options, retryCount: 0, maxResponseBytes: options.maxResponseBytes ?? 3 * 1024 * 1024,
            requestOptions: { ...options.requestOptions, redirect: "error" },
            urlPolicy: { trustClass: "builtin-public", hosts: [url.hostname], expectedOrigin: url.origin, expectedUrl: url.href },
        }, scope);
        if (response.status !== 200 || response.finalUrl && new URL(response.finalUrl).href !== url.href)
            throw new Error("115 同步响应来源或状态异常");
        if (options.responseType === "json") {
            const body = parsePayload(response.data);
            if (body?.state === false || body?.state === 0 || Number(body?.errno) > 0 || Number(body?.errcode) > 0) {
                throw new JhsError(classify115Failure(body), "115 未确认同步请求", { source: "one115" });
            }
        }
        return response;
    }
    /** @param {string} url @param {Record<string, any>} options */
    const request = (url, options = {}, dispatch = scheduled) => dispatch({
        providerId: "one115", capability: options.capability || "account.status", method: options.method || "GET", url, body: options.body, headers: options.headers,
        responseType: options.responseType || "json", urlPolicy: URL_POLICY, circuitGroup: options.circuitGroup, ...(options.method === "POST" || options.probe ? { retryCount: 0 } : {}), onDispatch: options.onDispatch,
    }, options.scope, options.force).catch(error => {
        if (error?.code === "AUTH_REQUIRED" && error.details?.status === 403) {
            throw new JhsError("CONTENT_REJECTED", "115 拒绝访问", { source: "one115", cause: error, details: { ...error.details, submissionOutcome: "rejected" } });
        }
        if (options.capability === "offline.submit" && ["AUTH_REQUIRED", "RATE_LIMITED", "CF_BLOCKED"].includes(error?.code)) {
            throw new JhsError(error.code, error.message, { source: "one115", cause: error, retryable: error.retryable,
                details: { ...error.details, submissionOutcome: "rejected" } });
        }
        throw error;
    });
    const loadDownloadPaths = async (/** @type {any} */ scope, probe = false, dispatch = scheduled) => {
        const response = await request("https://webapi.115.com/offine/downpath", {
            scope, circuitGroup: "account-read", probe,
            ...(probe && { headers: { "Cache-Control": "no-cache" } }),
        }, dispatch);
        return /** @type {any} */ (parsePayload(response.data));
    };
    /** @param {any} payload */
    const parseIdentity = payload => {
        if (payload?.state === false || payload?.state === 0) {
            const code = classify115Failure(payload);
            throw new JhsError(code, "115 账号查询失败", { source: "one115" });
        }
        const uid = Array.isArray(payload?.data) ? payload.data[0]?.user_id : null;
        const accountId = typeof uid === "string" || Number.isSafeInteger(uid) ? String(uid) : "";
        if ((payload?.state !== true && payload?.state !== 1) || !/^[1-9]\d*$/.test(accountId)) {
            throw new JhsError("INVALID_RESPONSE", "115 返回的账号信息不完整", { source: "one115" });
        }
        const folders = new Set();
        for (const path of payload.data) {
            if (String(path?.user_id) !== accountId) continue;
            const folder = numericId(path.file_id);
            if (folder) folders.add(folder);
            if (folders.size === 3) break;
        }
        return { accountId, downloadFolders: [...folders] };
    };
    /** @typedef {import("../../contracts/cloud-files.js").SyncRequest} SyncRequest */
    /** @param {SyncRequest} options */
    const verifySync = async (options, dispatch = scheduled) => {
        await options.assertCurrent();
        const paths = await loadDownloadPaths(options.scope, true, (request, scope) => syncRequest(request, scope, dispatch));
        const account = parseIdentity(paths);
        if (paths.data.some((/** @type {any} */ row) => String(row.user_id) !== account.accountId)) throw changedAccount();
        if (account.accountId !== options.accountId) throw changedAccount();
        await options.assertCurrent();
        return account;
    };
    /** @satisfies {import("../../contracts/cloud-files.js").CloudFileProvider} */
    const adapter = Object.freeze({
        contracts: ["AccountStatus", "CloudFile", "OfflineSubmission"],
        homeUrl: HOME_URL,
        /** @param {{page?: number, scope?: any, includeEvidence?: boolean, verify?: boolean}} [options] */
        async listTasks(options = {}) {
            const page = options.page ?? 1;
            const response = await request(`https://lixian.115.com/lixian/?ct=lixian&ac=task_lists&page=${page}`, { method: "POST", capability: "offline.list", scope: options.scope });
            const payload = /** @type {any} */ (parsePayload(response.data));
            if (!payload?.state) {
                const message = String(payload?.error_msg || payload?.error || payload?.msg || "115 任务列表查询失败");
                throw new JhsError(classify115Failure(payload), message, { source: "one115" });
            }
            if (options.verify && payload.state !== true && payload.state !== 1 || !Array.isArray(payload.tasks)) throw new JhsError("INVALID_RESPONSE", "115 任务列表无效", { source: "one115" });
            const labels = new Map([[0, "等待"], [1, "下载中"], [2, "完成"], [-1, "失败"]]);
            return { page, total: Number(payload.total || 0),
                ...(options.verify && { hasMore: Number(payload.page_count) > page,
                    ...(payload.page_count != null && { pageCount: Number(payload.page_count) }),
                    ...(payload.page != null && { reportedPage: Number(payload.page) }) }),
                items: payload.tasks.map((/** @type {any} */ task) => ({
                id: String(task.info_hash), name: String(task.name || ""), status: labels.get(task.status) || String(task.status), progress: Number(task.percentDone || 0),
                ...(options.verify && {
                    taskId: String(task.task_id ?? ""), infoHash: String(task.info_hash ?? ""), statusCode: task.status,
                    directoryId: numericId(task.file_id), parentId: numericId(task.wp_path_id),
                }),
                ...(options.includeEvidence && typeof task.url === "string" && { resourceUrl: task.url }),
            })) };
        },
        /** @param {string} hash @param {CleanupGuard} [options] */
        async deleteOfflineTask(hash, options = {}) {
            if (!/^[a-f0-9]{40}$/i.test(hash)) throw new TypeError("115 任务哈希无效");
            return post115Cleanup(http, "https://115.com/web/lixian/?ct=lixian&ac=task_del", { "hash[0]": hash }, options);
        },
        /** @param {string[]} ids @param {string} pid @param {CleanupGuard} [options] */
        async deleteFiles(ids, pid, options = {}) {
            if (!/^[1-9]\d*$/.test(pid) || !ids.length || ids.some(id => !/^[1-9]\d*$/.test(id) || id === pid)) throw new TypeError("115 文件标识无效");
            const fields = Object.fromEntries(ids.map((id, index) => ["fid[" + index + "]", id]));
            return post115Cleanup(http, "https://webapi.115.com/rb/delete", { ...fields, pid, ignore_warn: "1" }, options);
        },
        /** @param {SyncRequest} options */
        syncDirectory(options) { return syncDirectory(syncHttp, options, async () => { await verifySync(options); }); },
        /** @param {string} folder @param {SyncRequest} options */
        syncEntries(folder, options) { return syncEntries(syncHttp, folder, options); },
        /** @param {import("../../contracts/cloud-files.js").DirectoryEntry} entry @param {SyncRequest} options */
        downloadSnapshot(entry, options) { return downloadSnapshot(syncHttp, entry, options); },
        /** @param {import("../../contracts/cloud-files.js").DirectoryEntry} entry @param {string} replica @param {SyncRequest} options */
        async pruneSnapshot(entry, replica, options) {
            const file = parseSyncFileName(entry.name);
            if (file?.schema !== 1 || file.replicaId !== replica || entry.isFolder || !/^[1-9]\d*$/.test(entry.folderId)) throw new Error("115 清理目标不属于当前副本");
            const rows = await syncEntries(syncHttp, entry.folderId, options);
            const latest = rows.find(item => item.name === entry.name);
            if (!latest || latest.fileId !== entry.fileId || latest.sha1 !== entry.sha1 || latest.size !== entry.size ||
                rows.filter(row => { const newer = parseSyncFileName(row.name); return newer?.replicaId === replica && newer.seq > file.seq; }).length < 3)
                throw new Error("115 清理目标已变化");
            await post115Cleanup(syncHttp, "https://webapi.115.com/rb/delete",
                { "fid[0]": entry.fileId, pid: entry.folderId, ignore_warn: "1" },
                { scope: options.scope, expectedAccountId: options.accountId, verifySync: () => verifySync(options, send), canCleanup: () => !options.scope?.disposed });
        },
        /** @param {string} folderId @param {any} [options] */
        listDirectory(folderId, options) { return list115Directory(http, folderId, options); },
        /** @param {import("../../contracts/cloud-files.js").SmallFileUpload} file @param {import("../../contracts/cloud-files.js").FileRequest & {onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void>}} [options] */
        uploadSmallFile(file, options) { return upload115SmallFile(file.purpose === "sync" ? syncHttp : http, context => this.getAccountIdentity({ ...context, force: true, sync: file.purpose === "sync" }), file, options); },
        /** @param {import("../../contracts/cloud-files.js").UploadFile} file @param {import("../../contracts/cloud-files.js").FileRequest & {onMutationDispatch?: () => void}} [options] */
        uploadSubtitle(file, options) { return upload115Subtitle(http, context => this.getAccountIdentity({ ...context, force: true }), file, options); },
        /** @param {{scope?: any}} [options] */
        async checkAccount(options = {}) {
            invalidate();
            const version = generation;
            const payload = await loadDownloadPaths(options.scope, true);
            if ((payload?.state === true || payload?.state === 1) && Array.isArray(payload.data) && payload.data.length) {
                if (version === generation && /^[1-9]\d*$/.test(numericId(payload.data[0]?.user_id))) {
                    identity = Promise.resolve(parseIdentity(payload));
                    expires = Date.now() + 15000;
                }
                return Object.freeze({ authenticated: true });
            }
            if ((payload?.state === false || payload?.state === 0) &&
                classify115Failure(payload) === "AUTH_REQUIRED") {
                invalidate();
                return Object.freeze({ authenticated: false });
            }
            throw new JhsError("INVALID_RESPONSE", "无法确认 115 登录状态", { source: "one115" });
        },
        /** @param {{scope?: any, includeDownloadFolders?: boolean, force?: boolean, sync?: boolean}} [options] */
        async getAccountIdentity(options = {}) {
            throwIfAborted(options.scope?.signal);
            if (options.sync) {
                const data = await loadDownloadPaths(options.scope, true, syncHttp.request);
                const result = parseIdentity(data);
                if (data.data.some((/** @type {any} */ row) => String(row.user_id) !== result.accountId)) throw changedAccount();
                return result;
            }
            if (options.force || identity && Date.now() >= expires) invalidate();
            if (!identity) {
                const version = generation;
                expires = Infinity;
                identity = loadDownloadPaths(options.scope, options.force).then(parseIdentity).then(value => {
                    if (version === generation) expires = Date.now() + 15000;
                    return value;
                }).catch(error => {
                    if (version === generation) invalidate();
                    throw error;
                });
            }
            const value = await identity;
            throwIfAborted(options.scope?.signal);
            return Object.freeze({ accountId: value.accountId,
                ...(options.includeDownloadFolders && { downloadFolders: [...value.downloadFolders] }) });
        },
        /** @param {string} fileId @param {{scope?: any}} [options] */
        async getTaskFileParent(fileId, options = {}) {
            return (await this.getTaskFileDetails(fileId, options))?.parentId ?? null;
        },
        /** @param {string} fileId @param {{scope?: any}} [options] */
        async getTaskFileDetails(fileId, options = {}) {
            if (!/^[1-9]\d*$/.test(fileId)) return null;
            const response = await request(`https://webapi.115.com/files/file?file_id=${fileId}`, {
                capability: "file.list", circuitGroup: "account-read", scope: options.scope,
            });
            const payload = /** @type {any} */ (parsePayload(response.data));
            const rows = fileDetails(payload);
            const file = rows[0];
            if (rows.length !== 1 || numericId(file?.file_id ?? file?.fid) !== fileId) return null;
            if (file.fid != null && numericId(file.fid) !== fileId) return null;
            const parentId = [file.parent_id, file.pid, file.category_id, file.cid].map(numericId)
                .find(parent => parent && parent !== fileId) ?? null;
            const name = file.file_name ?? file.n;
            const size = Number(numericId(file.file_size ?? file.s ?? file.size));
            const folder = [file.is_dir, file.is_folder].some(flag => flag != null && ![false, 0, "0"].includes(flag))
                || [0, "0"].includes(file.file_category);
            const video = !folder && typeof name === "string" && Number.isSafeInteger(size) && size > 0
                ? { fileId, name, size } : null;
            return { parentId, video, accountId: file.user_id == null ? null : numericId(file.user_id) };
        },
        /** @param {{fileId: string, name: string, expectedParentId?: string}[]} files @param {{scope?: any, expectedAccountId?: string}} [options] */
        async confirmFileAccount(files, options = {}) {
            const accountOptions = { scope: options.scope };
            const identity = await this.getAccountIdentity({ ...accountOptions, force: !files.length && !!options.expectedAccountId });
            if (options.expectedAccountId && identity.accountId !== options.expectedAccountId) {
                throw changedAccount();
            }
            if (!files.length) return identity;
            const expected = new Map(files.map(file => [file.fileId, file]));
            const ids = [...expected.keys()];
            if (ids.some(id => !/^[1-9]\d*$/.test(id))) throw new JhsError("INVALID_RESPONSE", "115 文件 ID 无效", { source: "one115" });
            for (let offset = 0; offset < ids.length; offset += 50) {
                const batch = ids.slice(offset, offset + 50);
                const url = new URL("https://webapi.115.com/files/file");
                url.searchParams.set("file_id", batch.join(","));
                const response = await request(url.href, { capability: "file.list", circuitGroup: "account-read", scope: options.scope });
                const payload = /** @type {any} */ (parsePayload(response.data));
                const rows = fileDetails(payload);
                if (rows.length !== batch.length) {
                    throw new JhsError("INVALID_RESPONSE", "115 文件信息读取失败", { source: "one115" });
                }
                const details = new Map(rows.map((/** @type {any} */ item) => [numericId(item?.file_id ?? item?.fid), item]));
                for (const id of batch) {
                    const file = expected.get(id), row = details.get(id);
                    if (!file || !row || (row.file_name ?? row.n) !== file.name) {
                        throw new JhsError("CONTENT_REJECTED", "115 文件已变化，请重新匹配", { source: "one115" });
                    }
                    if (file.expectedParentId !== undefined) {
                        const parent = numericId(row.parent_id ?? row.pid);
                        if (!parent || parent === id || parent !== file.expectedParentId
                            || row.pid != null && numericId(row.pid) !== parent
                            || row.user_id != null && numericId(row.user_id) !== identity.accountId) {
                            throw new JhsError("CONTENT_REJECTED", "115 视频目录已变化或无法确认，请重新预览", { source: "one115" });
                        }
                    }
                }
            }
            if ((await this.getAccountIdentity({ ...accountOptions, force: true })).accountId !== identity.accountId) {
                throw changedAccount();
            }
            return identity;
        },
        /** @param {string} keyword @param {{scope?: any, offset?: number, limit?: number, ttlMs?: number, force?: boolean}} [options] */
        async searchFilePage(keyword, options = {}) {
            const offset = Math.max(0, Math.trunc(Number(options.offset) || 0));
            const limit = Math.max(1, Math.min(100, Math.trunc(Number(options.limit) || 50)));
            const url = new URL("https://webapi.115.com/files/search");
            url.searchParams.set("search_value", keyword);
            url.searchParams.set("offset", String(offset));
            url.searchParams.set("limit", String(limit));
            url.searchParams.set("type", "4");
            const response = await request(url.href, { capability: "file.search", force: options.force, scope: options.scope });
            const payload = /** @type {any} */ (parsePayload(response.data));
            if (payload?.state === false || payload?.state === 0) throw new JhsError(classify115Failure(payload), "115 文件查询失败", { source: "one115" });
            const items = normalize115SearchResults(payload);
            if (payload.data.length > limit) throw new JhsError("INVALID_RESPONSE", "115 返回条目超过请求分页上限", { source: "one115" });
            const count = payload.count == null ? null : Number(payload.count);
            const total = count !== null && Number.isSafeInteger(count) && count >= 0 ? count : null;
            const nextOffset = offset + payload.data.length;
            const hasMore = payload.data.length > 0 && (total === null ? payload.data.length === limit : nextOffset < total);
            return Object.freeze({ items, total, nextOffset, hasMore, scanned: payload.data.length });
        },
        /** @param {string} keyword @param {{scope?: any, offset?: number, limit?: number, ttlMs?: number, force?: boolean}} [options] */
        async searchFiles(keyword, options = {}) { return (await this.searchFilePage(keyword, options)).items; },
        /** @param {string} resource @param {{scope?: any, folderId?: string, selection?: OfflineSelection, expectedAccountId?: string, onMutationDispatch?: (accountId:string) => void}} [options] */
        async submit(resource, options = {}) {
            if (!/^magnet:/i.test(resource) && !/^ed2k:/i.test(resource)) throw new JhsError("UNSUPPORTED", "Unsupported offline URL", { source: "one115" });
            const task = options.selection === undefined ? null : selectedTask(resource, options.selection);
            const readSign = async () => {
                throwIfAborted(options.scope?.signal);
                const { data } = await request(`https://115.com/?ct=offline&ac=space&_=${Date.now()}`, { capability: "offline.submit", scope: options.scope });
                const info = /** @type {any} */ (parsePayload(data));
                const code = classify115Failure(info);
                if (code === "AUTH_REQUIRED" || info?.state === false || info?.state === 0 || Number(info?.errcode) > 0 || Number(info?.errno) > 0) {
                    throw new JhsError(code, "115 离线空间查询失败", { source: "one115", details: { submissionOutcome: "rejected" } });
                }
                return typeof info?.sign === "string" && info.sign.trim() ? info : null;
            };
            const info = await readSign() ?? await readSign();
            const { accountId } = await this.getAccountIdentity({ scope: options.scope, force: Boolean(options.folderId && options.expectedAccountId) });
            if (!info) throw new JhsError("OFFLINE_SIGN_FAILED", "115 未返回离线签名", { source: "one115" });
            const signedAccountId = String(info.uid ?? "");
            if ((options.expectedAccountId && options.expectedAccountId !== accountId) || (signedAccountId && signedAccountId !== accountId)) {
                invalidate();
                throw Object.assign(new Error("115 账号已切换，请重新核对任务"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
            }
            const body = new URLSearchParams({ ...(task ?? { url: resource }), wp_path_id: options.folderId || "", uid: accountId, sign: info.sign, time: String(info.time || "") }).toString();
            const endpoint = task ? "https://115.com/web/lixian/?ct=lixian&ac=add_task_bt" : "https://115.com/web/lixian/?ct=lixian&ac=add_task_url";
            const response = await request(endpoint, { capability: "offline.submit", scope: options.scope, method: "POST", body, responseType: "text", headers: { "Content-Type": "application/x-www-form-urlencoded" }, onDispatch: () => options.onMutationDispatch?.(accountId) });
            const payload = /** @type {any} */ (parsePayload(response.data));
            const explicitError = [payload?.errcode, payload?.errno].some(value => Number(value) > 0)
                || (payload?.state == null && payload?.code != null && classify115Failure(payload, true) !== "OPERATION_FAILED");
            if (payload?.state === false || payload?.state === 0 || payload?.state === "0" || explicitError) {
                const message = String(payload.error_msg || payload.error || payload.msg || payload.message || "115 离线任务创建失败");
                const code = classify115Failure(payload, true);
                throw new JhsError(code, message, { source: "one115", details: { state: payload.state, ...(code !== "TASK_EXISTS" && { submissionOutcome: "rejected" }) } });
            }
            if (payload?.state !== true && payload?.state !== 1) throw new JhsError("INVALID_RESPONSE", "115 未返回明确的离线任务创建成功状态", { source: "one115" });
            return Object.freeze({ success: true, accountId, taskId: String(payload.task_id || payload.info_hash || ""),
                ...(!payload.task_id && payload.info_hash && { taskIdIsHash: true }) });
        },
        /** @param {string} fileId @param {string} newName @param {{scope?: any, expectedAccountId?: string, expectedName?: string, canRename?: () => boolean, verifyAfterRename?: boolean, delay?: (ms: number) => Promise<void>}} [options] */
        async renameFile(fileId, newName, options = {}) {
            if (!options.expectedAccountId && !options.expectedName) {
                throw new JhsError("CONTENT_REJECTED", "请重新匹配以确认 115 文件", { source: "one115" });
            }
            const files = options.expectedName ? [{ fileId, name: options.expectedName }] : [];
            const { accountId } = await this.confirmFileAccount(files, options);
            if (options.canRename && !options.canRename()) throw new JhsError("ABORTED", "自动重命名已关闭");
            const body = new URLSearchParams({ fid: fileId, file_name: newName }).toString();
            const response = await request("https://webapi.115.com/files/edit", { capability: "file.rename", scope: options.scope, method: "POST", body, responseType: "json", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
            const payload = /** @type {any} */ (response.data);
            if (!payload || payload.state === false || payload.state === 0) throw new JhsError("OPERATION_FAILED", String(payload?.error || payload?.error_msg || "115 重命名失败"), { source: "one115" });
            if (payload.state !== true && payload.state !== 1) throw new JhsError("INVALID_RESPONSE", "115 重命名结果待确认，请刷新匹配", { source: "one115" });
            if (options.canRename || options.verifyAfterRename) {
                const delay = options.delay ?? (ms => waitForRenameRead(ms, options.scope?.signal));
                for (const ms of [0, 300, 800, 1600]) {
                    options.scope?.assertActive();
                    if (ms) await delay(ms);
                    options.scope?.assertActive();
                    let file, identity;
                    try {
                        const lookup = await request(`https://webapi.115.com/files/file?file_id=${fileId}`, {
                            capability: "file.list", circuitGroup: "account-read", scope: options.scope,
                        });
                        options.scope?.assertActive();
                        const rows = fileDetails(parsePayload(lookup.data));
                        file = rows[0];
                        if (rows.length > 1 || rows.length && numericId(file?.file_id ?? file?.fid) !== fileId) {
                            break;
                        }
                        identity = await this.getAccountIdentity({ scope: options.scope, force: ms === 0 });
                    } catch (error) {
                        options.scope?.assertActive();
                        const code = /** @type {any} */ (error)?.code;
                        if (isAbortError(error) || ["AUTH_REQUIRED", "LOGIN_REQUIRED"].includes(code)) throw error;
                        continue;
                    }
                    options.scope?.assertActive();
                    if (identity.accountId !== accountId) throw changedAccount();
                    if (file && (file.file_name ?? file.n) === newName) return Object.freeze({ success: true, accountId });
                }
                throw new JhsError("INVALID_RESPONSE", "115 尚未回读到目标文件名", { source: "one115" });
            }
            return Object.freeze({ success: true, accountId });
        },
        /** @param {Record<string, any>} match */
        getPlayUrl(match) { return match?.videoId ? `https://115.com/?ct=play&pickcode=${encodeURIComponent(match.videoId)}` : null; },
    });
    return adapter;
}

export default defineIntegration({
    id: "one115", trustClass: "builtin-public", hosts: ["115.com", "115cdn.com", "aliyuncs.com"],
    capabilities: ["account.status", "file.search", "file.rename", "file.list", "file.upload", "offline.submit", "offline.list", "offline.cleanup"], requires: [SERVICE.http],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http] }),
    createAdapter: (/** @type {any} */ client) => createOne115Adapter(client.http), createHostAdapter: null,
    cachePolicy: { "account.status": "none", "file.search": "none", "file.rename": "none", "file.list": "none", "file.upload": "none", "offline.submit": "none", "offline.list": "none", "offline.cleanup": "none" }, quality: "silver",
});
