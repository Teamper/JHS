// @ts-check
import { requireTorrentHash } from "../core/info-hash.js";
import { MAX_TORRENT_BYTES, parseTorrentFiles } from "../core/torrent-files.js";
import { OneOneFiveVerifyService } from "./one-one-five-verify-service.js";
import { createCloudFileOperations } from "./cloud-file-service.js";

/** @typedef {Awaited<ReturnType<OneOneFiveVerifyService["afterSubmit"]>>} Verification */
/** @typedef {Verification & {updatedAt: number}} Status */

export class OfflineService {
    /** @type {Map<string, Status>} */
    #verification = new Map();
    /** @type {Set<(update: Status & {infoHash?: string, taskId?: string}) => void>} */
    #listeners = new Set();

    /** @param {string} [key] */
    getVerificationStatus(key) { return key ? this.#verification.get(String(key).toUpperCase()) ?? null : null; }

    /** @param {(update: Status & {infoHash?: string, taskId?: string}) => void} listener */
    onVerificationUpdate(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    /** @param {{infoHash?: string, taskId?: string}} input @param {Verification} pending */
    beginVerification({ infoHash, taskId }, pending) {
        const keys = [infoHash, taskId].flatMap(key => key ? [key.toUpperCase()] : []);
        const publish = (/** @type {Verification} */ result) => {
            const status = Object.freeze({ ...result, updatedAt: Date.now() });
            for (const key of keys) this.#verification.set(key, status);
            for (const listener of this.#listeners) listener({ infoHash, taskId, ...status });
            return status;
        };
        const current = publish(pending);
        return (/** @type {Verification} */ result) => {
            if (this.#verification.get(keys[0]) === current) publish(result);
        };
    }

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
    /** @param {{snapshot: () => Record<string, any>}} settings */
    createVerifier(settings) {
        return new OneOneFiveVerifyService({
            offline: this, settings,
            deleteOfflineTask: (hash, options) => this.integrations.getAdapter("one115").deleteOfflineTask(hash, options),
            deleteFiles: (ids, pid, options) => this.integrations.getAdapter("one115").deleteFiles(ids, pid, options),
        });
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
        return adapter.getAccountIdentity(context);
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
