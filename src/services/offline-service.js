// @ts-check
import { normalizeCarNum } from "../core/constants.js";
import { OneOneFiveVerificationQueue } from "./one-one-five-verification-queue.js";
import { requireTorrentHash } from "../core/info-hash.js";
import { MAX_TORRENT_BYTES, parseTorrentFiles } from "../core/torrent-files.js";
import { One115LoginStatus } from "./one-one-five-login-status.js";
import { OneOneFiveVerifyService } from "./one-one-five-verify-service.js";
import { createCloudFileOperations } from "./cloud-file-service.js";

/** @typedef {Awaited<ReturnType<OneOneFiveVerifyService["afterSubmit"]>>} Verification */
/** @typedef {Verification & {updatedAt: number}} Status */

// The page owns one settings instance. Resolve the same provider queue when its sync feature starts.
export const offlineForSettings = new WeakMap();

export class OfflineService {
    login115 = new One115LoginStatus();
    accountEvents = new EventTarget();
    #account = "";
    #identityRequest = 0;
    /** @type {Map<string, Status>} */
    #verification = new Map();
    /** @type {Map<string, {count:number, status:Status}>} */
    #preparing = new Map();
    /** @type {Set<(update: Status & {infoHash?: string, taskId?: string, attemptId?: string, carNum?: string}) => void>} */
    #listeners = new Set();

    /** @param {string} [key] */
    getVerificationStatus(key) {
        if (!key) return null;
        const id = String(key).toUpperCase();
        return this.#preparing.get(id)?.status ?? this.#verification.get(id) ?? this.#verification.get(normalizeCarNum(key) || "") ?? null;
    }

    /** Protect an attempt from history cleanup while its local evidence and account load.
     * beginVerification takes over on enqueue. A denied or cancelled check restores the old status.
     * @param {string} attemptId */
    reserveVerification(attemptId) {
        if (!attemptId) return;
        const id = attemptId.toUpperCase();
        const entry = this.#preparing.get(id) ?? { count: 0, status: Object.freeze({
            attemptId, status: "pending", code: "VERIFYING", summary: "正在核对提交账号…",
            largestVideoBytes: 0, removedTask: false, removedFileCount: 0, updatedAt: Date.now(),
        }) };
        this.#preparing.set(id, entry);
        entry.count++;
        return () => {
            if (--entry.count === 0 && this.#preparing.get(id) === entry) this.#preparing.delete(id);
        };
    }

    /** @param {(update: Status & {infoHash?: string, taskId?: string, attemptId?: string, carNum?: string}) => void} listener */
    onVerificationUpdate(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    /** @param {{infoHash?: string, taskId?: string, attemptId?: string, carNum?: string}} input @param {Verification} pending */
    beginVerification({ infoHash, taskId, attemptId, carNum }, pending) {
        if (attemptId) this.#preparing.delete(attemptId.toUpperCase());
        const keys = [attemptId, infoHash, taskId, normalizeCarNum(carNum)].flatMap(key => key ? [key.toUpperCase()] : []);
        const publish = (/** @type {Verification} */ result, /** @type {Status | undefined} */ previous = undefined) => {
            const status = Object.freeze({ ...result, ...(attemptId && { attemptId }), updatedAt: Date.now() });
            for (const key of keys) if (!previous || this.#verification.get(key) === previous) this.#verification.set(key, status);
            for (const listener of this.#listeners) {
                try { listener({ infoHash, taskId, ...(carNum && { carNum }), ...status }); }
                catch { /* A subscriber cannot cancel verification. */ }
            }
            return status;
        };
        let current = publish(pending);
        let finished = false;
        return (/** @type {Verification} */ result, progress = false) => {
            if (finished || this.#verification.get(keys[0]) !== current) return;
            finished = !progress;
            current = publish(result, current);
        };
    }

    /** @param {Record<string,any>} options */
    createVerificationQueue(options) { return new OneOneFiveVerificationQueue({ ...options, offline: this }); }

    /** @param {string} integrationId @param {Record<string, any>} [context] */
    listTasks(integrationId, context = {}) { return this.integrations.getAdapter(integrationId).listTasks(context); }
    /** @param {import("../app/integration-registry.js").IntegrationRegistry} integrations */
    constructor(integrations) {
        this.integrations = integrations;
        // Keep existing callers on the same provider entry point.
        const files = createCloudFileOperations(integrations);
        this.searchFiles = files.searchFiles;
        this.searchFilePage = files.searchFilePage;
        this.confirmFileAccount = files.confirmFileAccount;
        this.listDirectory = files.listDirectory;
        this.syncDirectory = files.syncDirectory;
        this.syncEntries = files.syncEntries;
        this.downloadSnapshot = files.downloadSnapshot;
        this.pruneSnapshot = files.pruneSnapshot;
        this.uploadSmallFile = files.uploadSmallFile;
        this.uploadSubtitle = files.uploadSubtitle;
        this.renameFile = files.renameFile;
    }
    /** @param {string} resource @param {{scope?: {disposed?: boolean, signal?: AbortSignal}, file?: File}} [options]
     * @returns {Promise<readonly import("../contracts/offline-files.js").OfflineFile[]>} */
    async load115OfflineFiles(resource, { scope, file } = {}) {
        const checkActive = () => {
            if (scope?.disposed || scope?.signal?.aborted) throw new DOMException("已取消", "AbortError");
        };
        checkActive();
        const hash = requireTorrentHash(resource);
        if (file && file.size > MAX_TORRENT_BYTES) throw new Error("种子文件超过大小限制");
        const buffer = file ? await file.arrayBuffer()
            : await this.integrations.getAdapter("torrent-sources").loadTorrent(hash, { scope });
        checkActive();
        const files = await parseTorrentFiles(buffer, hash);
        checkActive();
        return files;
    }
    /** @param {{snapshot: () => Record<string, any>}} settings @param {import("./one-one-five-match-service.js").OneOneFiveMatchService} [match] @param {any} [state] */
    createVerifier(settings, match, state) {
        offlineForSettings.set(settings, this);
        return new OneOneFiveVerifyService({
            offline: this, settings, match, state,
            deleteOfflineTask: (hash, options) => this.integrations.getAdapter("one115").deleteOfflineTask(hash, options),
            deleteFiles: (ids, pid, options) => this.integrations.getAdapter("one115").deleteFiles(ids, pid, options),
        });
    }
    /** @param {string} fileId @param {{scope?: any}} options */
    get115TaskFileDetails(fileId, options) {
        return this.integrations.getAdapter("one115").getTaskFileDetails(fileId, options);
    }
    /** @param {string} fileId @param {{scope?: any}} options */
    get115TaskFileParent(fileId, options) {
        return this.integrations.getAdapter("one115").getTaskFileParent(fileId, options);
    }

    /** @param {string} integrationId @param {string} resource @param {Record<string, any>} [context] */
    resolveWithIntegration(integrationId, resource, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.resolve !== "function") throw new TypeError(`Integration ${integrationId} does not support offline resolution`);
        return adapter.resolve(resource, context);
    }
    /** @param {string} integrationId @param {unknown} resource @param {Record<string, any>} [context] */
    submitWithIntegration(integrationId, resource, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.submit !== "function") throw new TypeError(`Integration ${integrationId} does not support offline submission`);
        return adapter.submit(resource, context);
    }
    /** @param {string} integrationId @param {Record<string, any>} [context] */
    checkAccount(integrationId, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.checkAccount !== "function") throw new TypeError(`Integration ${integrationId} does not support account checks`);
        return adapter.checkAccount(context);
    }
    /** @param {string} integrationId @param {Record<string, any>} [context] */
    getAccountIdentity(integrationId, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.getAccountIdentity !== "function") throw new TypeError(`Integration ${integrationId} does not support account identity`);
        const identity = adapter.getAccountIdentity(context);
        if (integrationId !== "one115") return identity;
        const request = ++this.#identityRequest;
        return Promise.resolve(identity).then(result => {
            if (!context.scope?.disposed && request === this.#identityRequest && result.accountId) {
                const previous = this.#account;
                this.#account = result.accountId;
                if (previous && previous !== result.accountId) this.accountEvents.dispatchEvent(new Event("changed"));
            }
            if (!context.scope?.disposed) this.login115.record?.("ready");
            return result;
        }, error => {
            if (!context.scope?.disposed && request === this.#identityRequest && error?.code === "AUTH_REQUIRED") {
                this.#account = "";
                this.accountEvents.dispatchEvent(new Event("changed"));
                this.login115.record?.("signedOut");
            }
            throw error;
        });
    }

    /** @param {string} integrationId @param {Record<string, any>} match */
    getPlayUrl(integrationId, match) {
        const adapter = this.integrations.getAdapter(integrationId);
        return typeof adapter.getPlayUrl === "function" ? adapter.getPlayUrl(match) : null;
    }
    /** @param {string} integrationId */
    getIntegrationHomeUrl(integrationId) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.homeUrl !== "string") throw new TypeError(`Integration ${integrationId} does not declare a home URL`);
        return adapter.homeUrl;
    }
}
