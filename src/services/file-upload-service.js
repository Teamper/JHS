// @ts-check
import { isAbortError, JhsError } from "../core/jhs-error.js";
/** @param {ArrayBuffer} bytes */
async function digest(bytes) { return [...new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join(""); }

export class FileUploadService {
    /** @param {{providerId: string, offline: Pick<import("./offline-service.js").OfflineService, "getAccountIdentity" | "listDirectory">, storage: any, locks?: LockManager | null, prefix: string, extendedScan?: boolean, requireSha1?: boolean, upload: (file: import("../contracts/cloud-files.js").UploadFile, options: {scope?: unknown, onMutationDispatch: () => void, beforeDispatch?: () => Promise<void>}) => Promise<{fileId?: string}>, onVerified: (record: any) => Promise<void>}} options */
    constructor(options) { this.options = options; this.locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks; }

    availability() { return this.locks?.request ? null : "当前浏览器缺少跨标签互斥能力，暂不能安全上传"; }
    /** @param {{scope?: any}} [options] */
    currentAccount(options = {}) { return this.options.offline.getAccountIdentity(this.options.providerId, { ...options, force: true }); }

    /** @param {{accountId?: string}} [filter] */
    async records(filter = {}) {
        const keys = await this.options.storage.listValues();
        const results = [];
        for (const key of keys) {
            if (!String(key).startsWith(this.options.prefix)) continue;
            const record = await this.options.storage.getValue(key);
            if (record?.version !== 1 || record?.key !== key || !/^\d+$/.test(record.accountId) || !/^\d+$/.test(record.folderId)) continue;
            if (filter.accountId && record.accountId !== filter.accountId) continue;
            results.push(record);
        }
        return results.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /** @param {any} record @param {string} state @param {string} message */
    async save(record, state, message) {
        const next = { ...record, state, message, updatedAt: Date.now() };
        await this.options.storage.setValue(record.key, next);
        return next;
    }

    /** @param {any} record @param {{scope?: any}} options @param {"before" | "after" | "recover"} phase @param {boolean} [extended] */
    async inspect(record, options, phase, extended = false) {
        if (phase !== "after") {
            const account = await this.currentAccount(options);
            if (account.accountId !== record.accountId) throw new TypeError("115 账号已切换，原上传记录已暂停");
        }
        const verified = async (/** @type {any} */ evidence) => {
            options.scope?.assertActive();
            const current = await this.currentAccount(options);
            options.scope?.assertActive();
            if (current.accountId !== record.accountId) throw new TypeError("115 账号已切换，原上传记录已暂停");
            return evidence;
        };
        // A retry starts at zero: files may have moved between attempts.
        const maxPages = extended || phase === "recover" ? 50 : 20;
        let offset = 0, total, sameName = false;
        const visited = new Set();
        for (let page = 0; page < maxPages; page++) {
            options.scope?.assertActive();
            const result = await this.options.offline.listDirectory(this.options.providerId, record.folderId, { scope: options.scope, offset, limit: 100, verify: true });
            if (page && result.total !== total) throw new TypeError("115 目录数量变化，结果未完整");
            total = result.total;
            for (const item of result.items) {
                const id = item.isFolder ? "dir:" + (item.directoryId || item.name) : item.fileId;
                if (visited.has(id)) throw new TypeError("115 目录分页重复，结果未完整");
                visited.add(id);
                if (item.isFolder || item.name !== record.filename) continue;
                sameName = true;
                if (item.conflictingParent || item.size !== record.size) continue;
                const remoteSha1 = item.sha1?.toLowerCase();
                if (remoteSha1 ? remoteSha1 === record.sha1 : !this.options.requireSha1 && record.fileId && item.fileId === record.fileId) {
                    return verified({ identical: item, sameName, complete: true });
                }
            }
            if (sameName && phase === "before") return verified({ identical: null, sameName, complete: true });
            if (!result.hasMore) {
                const evidence = { identical: null, sameName, complete: true };
                // On a complete miss the provider checks the account before init and again before OSS.
                return phase === "before" ? evidence : verified(evidence);
            }
            if (!result.items.length || result.nextOffset !== offset + result.items.length) throw new TypeError("115 目录分页未推进，结果未完整");
            offset = result.nextOffset;
        }
        return verified({ identical: null, sameName: false, complete: false });
    }

    /** Only positive remote evidence settles an uncertain dispatch. @param {any} record @param {{scope?: any}} [options] */
    async reconcile(record, options = {}) {
        const blocked = this.availability();
        if (blocked) throw new TypeError(blocked);
        return /** @type {LockManager} */ (this.locks).request(record.key, async () => {
            const current = await this.options.storage.getValue(record.key);
            if (!current || current.version !== 1 || ["key", "accountId", "folderId", "filename", "sha1"].some(field => current[field] !== record[field])) {
                throw new TypeError("上传恢复记录无效");
            }
            if (!["dispatching", "pending"].includes(current.state)) return current;
            const evidence = await this.inspect(current, options, "recover");
            if (evidence.identical) return this.finish(current, evidence.identical.fileId);
            return this.save(current, "pending", evidence.complete ? "远端证据不足，请保留记录并核对目录" : "目录结果未完整，上传结果待确认");
        });
    }

    /** @param {any} record @param {string} fileId */
    async finish(record, fileId) {
        const next = await this.save({ ...record, fileId }, "success", "已核实上传完成");
        try { await this.options.onVerified(next); }
        catch { /* The verified remote result is already durable. */ }
        return next;
    }

    /** One durable intent per account/directory/name. A recovered ambiguous request is never replayed. @param {import("../contracts/cloud-files.js").UploadFile} input @param {Record<string, string>} metadata @param {{scope?: any}} [options] @param {() => Promise<void>} [beforeDispatch] */
    async submit(input, metadata, options = {}, beforeDispatch) {
        const blocked = this.availability();
        if (blocked) throw new TypeError(blocked);
        const sha1 = await digest(input.bytes);
        const key = this.options.prefix + await digest(new TextEncoder().encode(JSON.stringify([input.accountId, input.folderId, input.filename])).buffer);
        return /** @type {LockManager} */ (this.locks).request(key, async () => {
            options.scope?.assertActive();
            let record = await this.options.storage.getValue(key);
            if (record && (record.version !== 1 || record.key !== key || record.accountId !== input.accountId || record.folderId !== input.folderId || record.filename !== input.filename)) throw new TypeError("上传记录版本或目标无效");
            const previous = record?.state;
            const uncertain = ["dispatching", "pending"].includes(previous);
            if (uncertain && record.sha1 !== sha1) throw new TypeError("请先核验该文件名的原上传记录");
            const reuse = previous === "success" && record.sha1 === sha1;
            const prepare = () => this.save({ ...metadata, version: 1, key, accountId: input.accountId, folderId: input.folderId,
                filename: input.filename, size: input.bytes.byteLength, sha1, createdAt: Date.now() }, "prepared", "已保存上传意图");
            if (!uncertain && !reuse) record = await prepare();
            const extended = this.options.extendedScan || previous === "failed";
            const before = await this.inspect(record, options, uncertain ? "recover" : "before", extended);
            if (before.identical) return this.finish(record, before.identical.fileId);
            if (uncertain) return this.save(record, "pending", "原请求结果尚未核实，未重复上传");
            if (before.sameName) return this.save(record, "skipped", "目录已有同名文件，已跳过");
            if (!before.complete) return this.save(record, "failed", extended
                ? "目录结果未完整，已达核验上限，请选择更小的目录"
                : "目录结果未完整，未提交上传。重试可扩大核验范围至 50 页");
            if (reuse) record = await prepare();
            options.scope?.assertActive();
            if (beforeDispatch) await beforeDispatch();
            record = await this.save(record, "dispatching", "正在上传，意外中断后需核对远端");
            let dispatched = false;
            let acknowledged = false;
            try {
                const response = await this.options.upload(input, { ...options, beforeDispatch, onMutationDispatch: () => { dispatched = true; } });
                acknowledged = true;
                record = await this.save({ ...record, fileId: response.fileId || "" }, "pending", "上传请求已完成，正在核对目录");
                const after = await this.inspect(record, options, "after", extended);
                if (after.identical) return this.finish(record, after.identical.fileId);
                return this.save(record, "pending", "上传响应已返回，远端文件尚待核实");
            } catch (error) {
                if (acknowledged) return this.save(record, "pending", "上传已响应，但目录核验失败，请重新核验");
                if (!dispatched && (options.scope?.disposed || isAbortError(error))) {
                    await this.save(record, "prepared", "上传已取消，未提交");
                    throw error;
                }
                if (!dispatched) return this.save(record, "failed", error instanceof Error ? error.message : "上传未提交");
                if (error instanceof JhsError) {
                    const status = error.details?.status;
                    if ([400, 401, 403, 413].includes(Number(status))) {
                        const reason = /^HTTP \d{3} · [A-Za-z0-9 -]{1,64}$/.test(error.message) ? error.message : `HTTP ${Number(status)}`;
                        if (status === 403 && reason.endsWith(" 0003-00000205")) {
                            return this.save(record, "failed", `115 存储策略拒绝上传（${reason}），请稍后再试`);
                        }
                        return this.save(record, "failed", `115 存储端拒绝上传（${reason}），请重新发起上传`);
                    }
                    if (error.code === "TIMEOUT") return this.save(record, "pending", "上传超时，请先重新核验，避免重复上传");
                    if (error.code === "NETWORK_ERROR") return this.save(record, "pending", "上传时网络异常，请先重新核验，避免重复上传");
                }
                return this.save(record, "pending", "上传结果不明，请核对远端后继续");
            }
        });
    }
}
