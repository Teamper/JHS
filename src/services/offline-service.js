// @ts-check
import { OneOneFiveVerifyService } from "./one-one-five-verify-service.js";
import { createCloudFileOperations } from "./cloud-file-service.js";

export class OfflineService {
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
        this.uploadSubtitle = files.uploadSubtitle;
        this.renameFile = files.renameFile;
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
