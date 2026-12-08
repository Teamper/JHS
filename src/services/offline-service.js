// @ts-check

export class OfflineService {
    /** @param {string} integrationId @param {Record<string, any>} [context] */
    listTasks(integrationId, context = {}) { return this.integrations.getAdapter(integrationId).listTasks(context); }
    /** @param {import("../app/integration-registry.js").IntegrationRegistry} integrations */
    constructor(integrations) { this.integrations = integrations; }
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
    /** @param {string} integrationId @param {string} keyword @param {Record<string, any>} [context] */
    searchFiles(integrationId, keyword, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.searchFiles !== "function") throw new TypeError(`Integration ${integrationId} does not support file search`);
        return adapter.searchFiles(keyword, context);
    }
    /** @param {string} integrationId @param {Record<string, any>} [context] */
    getAccountIdentity(integrationId, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.getAccountIdentity !== "function") throw new TypeError(`Integration ${integrationId} does not support account identity`);
        return adapter.getAccountIdentity(context);
    }

    /** @param {string} integrationId @param {{fileId: string, name: string}[]} files @param {Record<string, any>} [context] */
    confirmFileAccount(integrationId, files, context = {}) {
        return this.integrations.getAdapter(integrationId).confirmFileAccount(files, context);
    }
    /** @param {string} integrationId @param {string} keyword @param {Record<string, any>} [context] */
    searchFilePage(integrationId, keyword, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.searchFilePage !== "function") throw new TypeError(`Integration ${integrationId} does not support paged file search`);
        return adapter.searchFilePage(keyword, context);
    }
    /** @param {string} integrationId @param {string} folderId @param {Record<string, any>} [context] */
    listDirectory(integrationId, folderId, context = {}) { return this.integrations.getAdapter(integrationId).listDirectory(folderId, context); }
    /** @param {string} integrationId @param {any} file @param {Record<string, any>} [context] */
    uploadSubtitle(integrationId, file, context = {}) { return this.integrations.getAdapter(integrationId).uploadSubtitle(file, context); }
    /** @param {string} integrationId @param {string} fileId @param {string} newName @param {Record<string, any>} [context] */
    renameFile(integrationId, fileId, newName, context = {}) {
        const adapter = this.integrations.getAdapter(integrationId);
        if (typeof adapter.renameFile !== "function") throw new TypeError(`Integration ${integrationId} does not support file rename`);
        return adapter.renameFile(fileId, newName, context);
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
