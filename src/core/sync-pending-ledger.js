// @ts-check

import { SYNC_DOMAINS } from "./webdav-sync-model.js";

export const SYNC_PENDING_KEY = "jhs_webdav_sync_pending_v1";

/** Small local write-ahead intent; never included in portable data or the remote protocol. */
export class SyncPendingLedger {
    /** @param {any} storage @param {() => number} [clock] @param {string} [key] */
    constructor(storage, clock = () => Date.now(), key = SYNC_PENDING_KEY) { this.key = key; this.storage = storage; this.clock = clock; this.initialEpoch = crypto.randomUUID(); }
    async read() {
        const value = await this.storage.get(this.key);
        const check = value?.check;
        if (check != null && (typeof check !== "object" || Array.isArray(check) || typeof check.checkedRevision !== "string"
            || !Number.isSafeInteger(check.baseMetadataRevision) || check.baseMetadataRevision < 0 || check.baseMetadataRevision > value.metadataRevision
            || !Number.isFinite(check.lastCheckAt) || !Number.isFinite(check.nextCheckAt))) throw new Error("同步检查窗口损坏或来自未来版本，已停止写入以保留数据");
        if (value && (value.schema !== 1 || !Number.isSafeInteger(value.generation) || !Number.isSafeInteger(value.metadataRevision)
            || value.generation < 0 || value.metadataRevision < 0 || !value.domains || !value.candidates || !Array.isArray(value.localUndoIds)
            || !value.localUndoIds.every((/** @type {any} */ id) => typeof id === "string") || typeof value.epoch !== "string" || !value.epoch || typeof value.replicaId !== "string"
            || Object.entries(value.domains).some(([key, generation]) => !SYNC_DOMAINS.includes(key) || !Number.isSafeInteger(generation) || Number(generation) > value.generation || Number(generation) < 1)
            || Object.entries(value.candidates).some(([key, floor]) => !["activity_log", "offline_history"].includes(key) || typeof floor !== "string"))) {
            throw new Error("同步待处理记录损坏或来自未来版本，已停止写入以保留数据");
        }
        return value || { schema: 1, generation: 0, metadataRevision: 0, epoch: this.initialEpoch, replicaId: "", domains: {}, candidates: {}, localUndoIds: [] };
    }
    /** Caller owns the shared storage lock. @param {any} value */
    async write(value) { await this.storage.set(this.key, value); return value; }
    /** Write intent precedes the business write. Candidate floors are verified against recovered business data before use. */
    /** @param {string} domain @param {string | undefined} floor */
    async capture(domain, floor) {
        const value = await this.read();
        if (!Number.isSafeInteger(value.generation + 1)) throw new Error("同步待处理记录版本已超出安全范围");
        value.domains[domain] = ++value.generation;
        value.firstPendingAt ||= this.clock(); value.lastPendingAt = this.clock();
        if (floor) value.candidates[domain] = [value.candidates[domain] || "", floor].sort().at(-1);
        return this.write(value);
    }
}
