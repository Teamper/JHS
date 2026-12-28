// @ts-check
import { normalizeCarNum } from "../core/constants.js";
import { extractInfoHash, parseEd2kFile } from "../core/info-hash.js";
import { throwIfAborted } from "../core/jhs-error.js";
import { sha256Hex } from "../core/serialized-data.js";

/** @typedef {Record<string, any>} Row */
/** @param {string} accountId */
export function bind115Account(accountId) { return sha256Hex("115:" + accountId); }

/** The local digest identifies the account and the exact configured directory together.
 * @param {string} accountId @param {string} folderId */
export function bind115OfflineFolder(accountId, folderId) {
    return sha256Hex(JSON.stringify(["115-offline-folder", accountId, folderId]));
}

/** Installation-local evidence survives queue completion and newer receipts for the same resource.
 * Never accept account bindings or task IDs from imported history. */
export class One115VerificationHistory {
    /** @param {Row} options */
    constructor({ storage, localStorage, window: win = globalThis.window, origin }) {
        this.origin = origin || win?.location?.origin || "local";
        this.key = "jhs_115_attempts_v1:" + this.origin;
        this.storage = storage?.getValue && storage?.setValue ? storage : null;
        this.local = localStorage;
        this.win = win;
    }

    /** @returns {Row[]} */
    #read() {
        const rows = this.storage ? this.storage.getValue(this.key, [])
            : JSON.parse((this.local ?? this.win?.localStorage)?.getItem(this.key) || "[]");
        return Array.isArray(rows) ? rows : [];
    }

    /** @param {Row} input */
    async remember(input) {
        const { attemptId, accountId, taskId, taskIdIsHash, folderId, filesSelected, infoHash, ed2kSize, carNum } = input;
        if (!attemptId || !infoHash || !accountId || input.readOnly) return;
        const accountBinding = await bind115Account(accountId);
        const save = () => {
            const rows = this.#read();
            if (rows.some(item => item?.attemptId === attemptId)) return;
            // Mirror the offline history's 1,000-item bound without retaining URLs, filenames or raw user IDs.
            const next = [...rows.slice(-999), { attemptId, accountBinding, taskId, taskIdIsHash,
                folderId, filesSelected, infoHash: infoHash.toUpperCase(), ed2kSize, carNum: normalizeCarNum(carNum) }];
            if (this.storage) return this.storage.setValue(this.key, next);
            (this.local ?? this.win?.localStorage)?.setItem(this.key, JSON.stringify(next));
        };
        const locks = this.win?.navigator?.locks;
        if (locks?.request) await locks.request(this.key, {}, save);
        else await save();
    }

    /** @param {Row} record @param {Row} offline @param {any} scope @param {string} fallbackFolder @param {string} [folderBinding] */
    async prepare(record, offline, scope, fallbackFolder, folderBinding) {
        const { id: attemptId, resource, carNum } = record;
        const file = parseEd2kFile(resource);
        const infoHash = file?.hash || extractInfoHash(resource);
        if (!infoHash) throw new TypeError("无法识别离线资源");
        const { accountId } = await offline.getAccountIdentity("one115", { scope, force: true });
        throwIfAborted(scope?.signal);
        let saved;
        try { saved = this.#read().find(item => item?.attemptId === attemptId); }
        catch { /* Missing installation evidence only permits a read-only check. */ }
        const current = saved?.accountBinding && accountId && await bind115Account(accountId);
        throwIfAborted(scope?.signal);
        if (saved?.accountBinding && saved.accountBinding !== current) {
            return { blocked: { status: "unverified", code: "ACCOUNT_CHANGED", summary: "当前 115 账号与提交账号不同，已停止核验" } };
        }
        const bound = Boolean(attemptId && saved?.accountBinding && saved.infoHash === infoHash
            && saved.ed2kSize === file?.size && saved.carNum === normalizeCarNum(carNum));
        if (!bound && fallbackFolder && folderBinding && (!accountId || folderBinding !== await bind115OfflineFolder(accountId, fallbackFolder))) {
            fallbackFolder = "";
        }
        throwIfAborted(scope?.signal);
        const filesSelected = record.filesSelected === true || saved?.filesSelected === true
            ? true : record.filesSelected === false ? false : undefined;
        return { payload: {
            attemptId, resource, carNum, infoHash, accountId, existingTask: true,
            ...(file && { ed2kSize: file.size, ed2kName: resource.split("|")[2] }),
            taskId: bound ? saved?.taskId || "" : "", taskIdIsHash: bound && saved?.taskIdIsHash,
            folderId: bound ? saved?.folderId ?? "" : fallbackFolder,
            filesSelected, readOnly: !bound || filesSelected !== false || saved?.filesSelected !== false,
        } };
    }
}

/** Stores offline submission receipts separately from IndexedDB history; pending receipts require cloud verification. */
export class OfflineSubmissionReceiptService {
    /** @param {Pick<Storage, "getItem"|"setItem"|"removeItem"|"key"|"length">} storage */
    constructor(storage) { this.storage = storage; }

    /** @param {string} key */
    getRaw(key) { return this.storage.getItem(key); }

    /** @param {string} key @param {number} maxAgeMs */
    read(key, maxAgeMs) {
        const raw = this.getRaw(key);
        if (!raw) return null;
        try {
            const receipt = JSON.parse(raw);
            if (["submitted", "pending"].includes(receipt?.state) && Number.isFinite(receipt.at) && (receipt.state === "pending" || Date.now() - receipt.at < maxAgeMs)) return receipt;
        } catch { /* Invalid receipts are replaced by the next submission. */ }
        return null;
    }

    /** Find the latest local attempt without loading history on every list page. */
    recentPending115() {
        let latest;
        const now = Date.now();
        for (let index = this.storage.length - 1; index >= 0; index--) {
            const key = this.storage.key(index);
            if (!key?.startsWith("jhs_offline_receipt_v1:")) continue;
            const item = this.read(key, 0);
            if (item?.state === "pending" && item.providerId === "115" && item.attemptId
                && now - item.at >= 30000 && now - item.at < 86400000 && (!latest || item.at > latest.at)) latest = item;
        }
        return latest && this.storage.getItem("jhs_offline_last_probe_v1") !== latest.attemptId ? latest : null;
    }

    /** @param {string} attemptId */
    claimPending115(attemptId) {
        if (this.recentPending115()?.attemptId !== attemptId) return false;
        this.storage.setItem("jhs_offline_last_probe_v1", attemptId);
        return true;
    }

    /** @param {number} maxAgeMs */
    prune(maxAgeMs) {
        for (let index = this.storage.length - 1; index >= 0; index--) {
            const key = this.storage.key(index);
            if (key?.startsWith("jhs_offline_receipt_v1:") && !this.read(key, maxAgeMs)) this.storage.removeItem(key);
        }
    }

    /** @param {string} key @param {"pending"|"submitted"} state @param {{attemptId?: string, providerId?: string, accountBinding?: string, resource?: string, carNum?: string, resolutionId?: string}} [attempt] @param {string|null} [expectedRaw] */
    write(key, state, attempt = {}, expectedRaw) {
        if (expectedRaw !== undefined && this.getRaw(key) !== expectedRaw) throw Object.assign(new Error("其他页面已更新提交状态，请重新核实"), { code: "SUBMISSION_CHANGED" });
        this.storage.setItem(key, JSON.stringify({ ...attempt, state, at: Date.now() }));
    }

    /** @param {string} key @param {string|null} previous */
    restore(key, previous) {
        if (previous === null) this.storage.removeItem(key);
        else this.storage.setItem(key, previous);
    }
}
