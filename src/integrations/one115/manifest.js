// @ts-check
import { is115VideoFileName } from "../../core/one-one-five-file-identity.js";
import { requireTorrentHash } from "../../core/info-hash.js";
import { MAX_TORRENT_FILES } from "../../core/torrent-files.js";

import { defineIntegration } from "../../contracts/manifests.js";
import { SERVICE } from "../../contracts/tokens.js";
import { post115Cleanup, list115Directory, upload115SmallFile, upload115Subtitle } from "./file-transfers.js";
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

/** @param {string} message */
export function classify115OfflineError(message) {
    const text = String(message).toLowerCase();
    if (/未登录|请登录|登录|login|sign|授权|过期|token|cookie|uid|身份|auth|expire|needlogin|need login/i.test(text)) return "AUTH_REQUIRED";
    if (/已存在|重复|exists|duplicate|already|same|conflict|exist/i.test(text)) return "TASK_EXISTS";
    return "OPERATION_FAILED";
}

/** @param {unknown} payload */
export function normalize115SearchResults(payload) {
    const value = /** @type {any} */ (payload);
    if (!value || !Array.isArray(value.data)) throw new JhsError("INVALID_RESPONSE", "115 文件搜索响应无效", { source: "one115" });
    return Object.freeze(value.data.map((/** @type {any} */ item) => {
        const name = String(item.n || item.file_name || "");
        return Object.freeze({ folderId: String(item.pid ?? item.cid ?? ""), fileId: item.fid ? String(item.fid) : null, videoId: String(item.pc || item.pick_code || ""), name, size: Number(item.s || item.size) || 0, createTime: String(item.t || item.create_time || ""), isVideo: is115VideoFileName(name) });
    }).filter((/** @type {{isVideo: boolean}} */ item) => item.isVideo));
}

/** @param {{request: (options: Record<string, any>, scope?: any) => Promise<any>}} http */
export function createOne115Adapter(http) {
    /** @param {string} url @param {Record<string, any>} options */
    const request = (url, options = {}) => http.request({
        providerId: "one115", capability: options.capability || "account.status", method: options.method || "GET", url, body: options.body, headers: options.headers,
        responseType: options.responseType || "json", urlPolicy: URL_POLICY, circuitGroup: options.circuitGroup, ...(options.method === "POST" ? { retryCount: 0 } : {}), onDispatch: options.onDispatch,
    }, options.scope);
    const loadDownloadPaths = async (/** @type {any} */ scope) => {
        const response = await request("https://webapi.115.com/offine/downpath", { scope, circuitGroup: "account-read" });
        return /** @type {any} */ (parsePayload(response.data));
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
                throw new JhsError(classify115OfflineError(message), message, { source: "one115" });
            }
            if (options.verify && payload.state !== true && payload.state !== 1 || !Array.isArray(payload.tasks)) throw new JhsError("INVALID_RESPONSE", "115 任务列表无效", { source: "one115" });
            const labels = new Map([[0, "等待"], [1, "下载中"], [2, "完成"], [-1, "失败"]]);
            return { page, total: Number(payload.total || 0),
                ...(options.verify && { hasMore: Number(payload.page_count) > page }),
                items: payload.tasks.map((/** @type {any} */ task) => ({
                id: String(task.info_hash), name: String(task.name || ""), status: labels.get(task.status) || String(task.status), progress: Number(task.percentDone || 0),
                ...(options.verify && {
                    taskId: String(task.task_id ?? ""), infoHash: String(task.info_hash ?? ""), statusCode: task.status,
                    directoryId: numericId(task.file_id), parentId: numericId(task.wp_path_id),
                }),
                ...(options.includeEvidence && typeof task.url === "string" && { resourceUrl: task.url }),
            })) };
        },
        /** @param {string} hash @param {{scope?: any}} [options] */
        async deleteOfflineTask(hash, { scope } = {}) {
            if (!/^[a-f0-9]{40}$/i.test(hash)) throw new TypeError("115 任务哈希无效");
            return post115Cleanup(http, "https://115.com/web/lixian/?ct=lixian&ac=task_del", { "hash[0]": hash }, scope);
        },
        /** @param {string[]} ids @param {string} pid @param {{scope?: any}} [options] */
        async deleteFiles(ids, pid, { scope } = {}) {
            if (!/^[1-9]\d*$/.test(pid) || !ids.length || ids.some(id => !/^[1-9]\d*$/.test(id) || id === pid)) throw new TypeError("115 文件标识无效");
            const fields = Object.fromEntries(ids.map((id, index) => ["fid[" + index + "]", id]));
            return post115Cleanup(http, "https://webapi.115.com/rb/delete", { ...fields, pid, ignore_warn: "1" }, scope);
        },
        /** @param {string} folderId @param {any} [options] */
        listDirectory(folderId, options) { return list115Directory(http, folderId, options); },
        /** @param {import("../../contracts/cloud-files.js").SmallFileUpload} file @param {import("../../contracts/cloud-files.js").FileRequest & {onMutationDispatch?: () => void}} [options] */
        uploadSmallFile(file, options) { return upload115SmallFile(http, context => this.getAccountIdentity(context), file, options); },
        /** @param {import("../../contracts/cloud-files.js").UploadFile} file @param {import("../../contracts/cloud-files.js").FileRequest & {onMutationDispatch?: () => void}} [options] */
        uploadSubtitle(file, options) { return upload115Subtitle(http, context => this.getAccountIdentity(context), file, options); },
        /** @param {{scope?: any}} [options] */
        async checkAccount(options = {}) {
            const payload = await loadDownloadPaths(options.scope);
            if ((payload?.state === true || payload?.state === 1) && Array.isArray(payload.data) && payload.data.length) {
                return Object.freeze({ authenticated: true });
            }
            if ((payload?.state === false || payload?.state === 0) &&
                classify115OfflineError(payload.error || payload.error_msg || payload.msg || "") === "AUTH_REQUIRED") {
                return Object.freeze({ authenticated: false });
            }
            throw new JhsError("INVALID_RESPONSE", "无法确认 115 登录状态", { source: "one115" });
        },
        /** @param {{scope?: any, includeDownloadFolders?: boolean}} [options] */
        async getAccountIdentity(options = {}) {
            const payload = await loadDownloadPaths(options.scope);
            if (payload?.state === false || payload?.state === 0) {
                const code = classify115OfflineError(payload.error || payload.error_msg || "");
                throw new JhsError(code, "115 账号查询失败", { source: "one115" });
            }
            const uid = Array.isArray(payload?.data) ? payload.data[0]?.user_id : null;
            const accountId = typeof uid === "string" || Number.isSafeInteger(uid) ? String(uid) : "";
            if ((payload?.state !== true && payload?.state !== 1) || !/^[1-9]\d*$/.test(accountId)) {
                throw new JhsError("INVALID_RESPONSE", "115 返回的账号信息不完整", { source: "one115" });
            }
            if (options.includeDownloadFolders) {
                const folders = new Set();
                for (const path of payload.data) {
                    if (String(path?.user_id) !== accountId) continue;
                    const folder = numericId(path.file_id);
                    if (folder) folders.add(folder);
                    if (folders.size === 3) break;
                }
                return Object.freeze({ accountId, downloadFolders: [...folders] });
            }
            return Object.freeze({ accountId });
        },
        /** @param {string} fileId @param {{scope?: any}} [options] */
        async getTaskFileParent(fileId, options = {}) {
            if (!/^[1-9]\d*$/.test(fileId)) return null;
            const response = await request(`https://webapi.115.com/files/file?file_id=${fileId}`, {
                capability: "file.list", circuitGroup: "account-read", scope: options.scope,
            });
            const payload = /** @type {any} */ (parsePayload(response.data));
            const rows = fileDetails(payload);
            const file = rows[0];
            if (rows.length !== 1 || numericId(file?.file_id ?? file?.fid) !== fileId) return null;
            return [file.parent_id, file.pid, file.category_id, file.cid].map(numericId)
                .find(parent => parent && parent !== fileId) ?? null;
        },
        /** @param {{fileId: string, name: string}[]} files @param {{scope?: any, expectedAccountId?: string}} [options] */
        async confirmFileAccount(files, options = {}) {
            const accountOptions = { scope: options.scope };
            const identity = await this.getAccountIdentity(accountOptions);
            if (options.expectedAccountId && identity.accountId !== options.expectedAccountId) {
                throw new JhsError("AUTH_REQUIRED", "115 账号已切换，请重新匹配", { source: "one115" });
            }
            if (!files.length) return identity;
            const expected = new Map(files.map(file => [file.fileId, file.name]));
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
                const names = new Map(rows.map((/** @type {any} */ item) => [numericId(item?.file_id ?? item?.fid), item?.file_name ?? item?.n]));
                if (batch.some(id => names.get(id) !== expected.get(id))) {
                    throw new JhsError("CONTENT_REJECTED", "115 文件已变化，请重新匹配", { source: "one115" });
                }
            }
            if ((await this.getAccountIdentity(accountOptions)).accountId !== identity.accountId) {
                throw new JhsError("AUTH_REQUIRED", "115 账号已切换，请重新匹配", { source: "one115" });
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
            const response = await request(url.href, { capability: "file.search", scope: options.scope });
            const payload = /** @type {any} */ (parsePayload(response.data));
            if (payload?.state === false || payload?.state === 0) throw new JhsError(classify115OfflineError(payload.error || payload.error_msg || ""), "115 文件查询失败", { source: "one115" });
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
        /** @param {string} resource @param {{scope?: any, folderId?: string, selection?: OfflineSelection, expectedAccountId?: string, onMutationDispatch?: () => void}} [options] */
        async submit(resource, options = {}) {
            if (!/^magnet:/i.test(resource) && !/^ed2k:/i.test(resource)) throw new JhsError("UNSUPPORTED", "Unsupported offline URL", { source: "one115" });
            const task = options.selection === undefined ? null : selectedTask(resource, options.selection);
            const infoResponse = await request(`https://115.com/?ct=offline&ac=space&_=${Date.now()}`, { capability: "offline.submit", scope: options.scope });
            const info = /** @type {any} */ (infoResponse.data);
            if (!info?.sign) throw new JhsError("AUTH_REQUIRED", "115 未登录或离线空间信息获取失败", { source: "one115" });
            const { accountId } = await this.getAccountIdentity({ scope: options.scope });
            const signedAccountId = String(info.uid ?? "");
            if ((options.expectedAccountId && options.expectedAccountId !== accountId) || (signedAccountId && signedAccountId !== accountId)) {
                throw Object.assign(new Error("115 账号已切换，请重新核对任务"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
            }
            const body = new URLSearchParams({ ...(task ?? { url: resource }), wp_path_id: options.folderId || "", uid: accountId, sign: info.sign, time: String(info.time || "") }).toString();
            const endpoint = task ? "https://115.com/web/lixian/?ct=lixian&ac=add_task_bt" : "https://115.com/web/lixian/?ct=lixian&ac=add_task_url";
            const response = await request(endpoint, { capability: "offline.submit", scope: options.scope, method: "POST", body, responseType: "text", headers: { "Content-Type": "application/x-www-form-urlencoded" }, onDispatch: options.onMutationDispatch });
            const payload = /** @type {any} */ (parsePayload(response.data));
            if (!payload || payload.state === false || payload.state === 0) {
                const message = String(payload?.error_msg || payload?.error || payload?.msg || "115 离线任务创建失败"), code = classify115OfflineError(message);
                throw new JhsError(code, message, { source: "one115", details: { state: payload?.state ?? null, ...(payload && { submissionOutcome: "rejected" }) } });
            }
            if (payload.state !== true && payload.state !== 1) throw new JhsError("INVALID_RESPONSE", "115 未返回明确的离线任务创建成功状态", { source: "one115" });
            return Object.freeze({ success: true, accountId, taskId: String(payload.task_id || payload.info_hash || "") });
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
                        identity = await this.getAccountIdentity({ scope: options.scope });
                    } catch (error) {
                        options.scope?.assertActive();
                        const code = /** @type {any} */ (error)?.code;
                        if (isAbortError(error) || ["AUTH_REQUIRED", "LOGIN_REQUIRED"].includes(code)) throw error;
                        continue;
                    }
                    options.scope?.assertActive();
                    if (identity.accountId !== accountId) throw new JhsError("AUTH_REQUIRED", "115 账号已切换，请重新匹配", { source: "one115" });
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
    id: "one115", trustClass: "builtin-public", hosts: ["115.com", "aliyuncs.com"],
    capabilities: ["account.status", "file.search", "file.rename", "file.list", "file.upload", "offline.submit", "offline.list", "offline.cleanup"], requires: [SERVICE.http],
    createClient: (/** @type {any} */ dependencies) => Object.freeze({ http: dependencies[SERVICE.http] }),
    createAdapter: (/** @type {any} */ client) => createOne115Adapter(client.http), createHostAdapter: null,
    cachePolicy: { "account.status": "none", "file.search": "none", "file.rename": "none", "file.list": "none", "file.upload": "none", "offline.submit": "none", "offline.list": "none", "offline.cleanup": "none" }, quality: "silver",
});
