// @ts-check

/** @typedef {import("../contracts/cloud-files.js").CloudFileProvider} CloudFileProvider */
/** @typedef {import("../contracts/cloud-files.js").FileRequest} FileRequest */

/** @param {Pick<import("../app/integration-registry.js").IntegrationRegistry, "getAdapter">} integrations */
export function createCloudFileOperations(integrations) {
    /** @template {keyof CloudFileProvider} K @param {string} id @param {K} method @returns {Required<Pick<CloudFileProvider, K>>} */
    function provider(id, method) {
        const adapter = integrations.getAdapter(id);
        if (typeof adapter[method] !== "function") throw new TypeError(`Integration ${id} does not support ${method}`);
        return /** @type {Required<Pick<CloudFileProvider, K>>} */ (adapter);
    }
    return {
        /** @param {import("../contracts/cloud-files.js").SyncRequest} options */
        syncDirectory(options) { return provider("one115", "syncDirectory").syncDirectory(options); },
        /** @param {string} folder @param {import("../contracts/cloud-files.js").SyncRequest} options */
        syncEntries(folder, options) { return provider("one115", "syncEntries").syncEntries(folder, options); },
        /** @param {import("../contracts/cloud-files.js").DirectoryEntry} entry @param {import("../contracts/cloud-files.js").SyncRequest} options */
        downloadSnapshot(entry, options) { return provider("one115", "downloadSnapshot").downloadSnapshot(entry, options); },
        /** @param {import("../contracts/cloud-files.js").DirectoryEntry} entry @param {string} replica @param {import("../contracts/cloud-files.js").SyncRequest} options */
        pruneSnapshot(entry, replica, options) { return provider("one115", "pruneSnapshot").pruneSnapshot(entry, replica, options); },
        /** @param {string} id @param {string} keyword @param {FileRequest} [options] */
        searchFiles(id, keyword, options = {}) { return provider(id, "searchFiles").searchFiles(keyword, options); },
        /** @param {string} id @param {string} keyword @param {FileRequest} [options] */
        searchFilePage(id, keyword, options = {}) { return provider(id, "searchFilePage").searchFilePage(keyword, options); },
        /** @param {string} id @param {{fileId: string, name: string}[]} files @param {FileRequest & {expectedAccountId?: string}} [options] */
        confirmFileAccount(id, files, options = {}) { return provider(id, "confirmFileAccount").confirmFileAccount(files, options); },
        /** @param {string} id @param {string} folderId @param {FileRequest} [options] */
        listDirectory(id, folderId, options = {}) { return provider(id, "listDirectory").listDirectory(folderId, options); },
        /** @param {string} id @param {import("../contracts/cloud-files.js").SmallFileUpload} file @param {FileRequest & {onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void>}} [options] */
        uploadSmallFile(id, file, options = {}) { return provider(id, "uploadSmallFile").uploadSmallFile(file, options); },
        /** @param {string} id @param {import("../contracts/cloud-files.js").UploadFile} file @param {FileRequest & {onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void>}} [options] */
        uploadSubtitle(id, file, options = {}) { return provider(id, "uploadSubtitle").uploadSubtitle(file, options); },
        /** @param {string} id @param {string} fileId @param {string} name @param {FileRequest & {expectedAccountId?: string, expectedName?: string}} [options] */
        renameFile(id, fileId, name, options = {}) { return provider(id, "renameFile").renameFile(fileId, name, options); },
    };
}
