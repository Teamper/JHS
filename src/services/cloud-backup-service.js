// @ts-check
import { checkCloudPassphrase, CLOUD_BACKUP_MAX_BYTES, decryptCloudBackupEnvelope, encryptCloudBackupEnvelope } from "../core/cloud-backup-envelope.js";
import { buildCloudBackupFilename, isCloudBackupFilename, sanitizeCloudBackupExport, sanitizeCloudBackupImport } from "../core/cloud-backup-policy.js";
import { FileUploadService } from "./file-upload-service.js";

const TARGETS = "jhs_cloud_backup_targets_v1";
/** @typedef {{scope?: any, folderId?: string}} RequestOptions */
/** @typedef {{folderId: string, folderName: string, updatedAt: number}} Target */
/** @param {unknown} id */
function folder(id) {
    if (typeof id !== "string" || !/^\d+$/u.test(id)) throw new TypeError("请先选择有效的 115 备份目录");
    return id;
}

/** @param {number} size */
function checkSize(size) {
    if (size > CLOUD_BACKUP_MAX_BYTES) throw new Error("云端备份超过 10 MiB，请使用本地导出");
}

export class CloudBackupService {
    /** @param {{providerId?: string, offline: import("./offline-service.js").OfflineService, backup: Pick<import("./portable-backup-service.js").PortableBackupService,"exportData">, storage: any, locks?: LockManager|null, logger?: unknown}} options */
    constructor({ providerId = "one115", offline, backup, storage, locks }) {
        this.providerId = providerId;
        this.offline = offline;
        this.backup = backup;
        this.storage = storage;
        this.files = new FileUploadService({ providerId, offline, storage, locks, prefix: "jhs_cloud_backup_upload_v1:", requireSha1: true,
            upload: (file, options) => offline.uploadSmallFile(providerId, { ...file, purpose: "backup" }, options),
            onVerified: async () => {} });
    }

    /** @param {any} scope @param {string} [expected] */
    async account(scope, expected) {
        scope?.assertActive();
        const { accountId } = await this.files.currentAccount({ scope });
        scope?.assertActive();
        if (!/^[1-9]\d*$/u.test(accountId)) throw new Error("请先登录 115");
        if (expected && expected !== accountId) throw new Error("115 账号已切换，请重新选择目录");
        return accountId;
    }

    /** @param {string} accountId @returns {Promise<Target|null>} */
    async target(accountId) {
        return (await this.storage.getValue(TARGETS))?.[accountId] ?? null;
    }

    /** @param {RequestOptions} [options] */
    async getStatus({ scope } = {}) {
        const availabilityError = this.files.availability();
        let accountId;
        try { accountId = await this.account(scope); }
        catch {
            scope?.assertActive();
            return { authenticated: false, accountId: "", target: null, availabilityError: availabilityError || "请先登录 115 或检查网络" };
        }
        const target = await this.target(accountId);
        scope?.assertActive();
        return { authenticated: true, accountId, target, availabilityError };
    }

    /** @param {string} id @param {any} scope @param {number} [offset] @param {number} [limit] */
    async page(id, scope, offset = 0, limit = 100) {
        scope?.assertActive();
        const page = await this.offline.listDirectory(this.providerId, folder(id), { scope, offset, limit, verify: true });
        scope?.assertActive();
        if (page.directoryId && page.directoryId !== id) throw new Error("115 返回的目录不一致");
        return page;
    }

    /** @param {string} [parentFolderId] @param {RequestOptions} [options] */
    async listFolders(parentFolderId = "0", { scope } = {}) {
        const accountId = await this.account(scope);
        const page = await this.page(parentFolderId, scope);
        await this.account(scope, accountId);
        const items = page.items.filter(i => i.isFolder && i.directoryId && !i.conflictingParent)
            .map(i => ({ directoryId: i.directoryId, name: i.name, parentId: parentFolderId }));
        return { accountId, directoryId: parentFolderId, parentId: page.parentId, items, hasMore: page.hasMore };
    }

    /** @param {string} accountId @param {Target|null} target @param {any} scope */
    async updateTarget(accountId, target, scope) {
        const write = async () => {
            const targets = { ...await this.storage.getValue(TARGETS) };
            if (target) targets[accountId] = target;
            else delete targets[accountId];
            await this.account(scope, accountId);
            await this.storage.setValue(TARGETS, targets);
            scope?.assertActive();
        };
        return this.files.locks?.request ? this.files.locks.request(TARGETS, write) : write();
    }

    /** @param {{folderId:string, folderName:string}} input @param {RequestOptions} [options] */
    async saveTargetFolder({ folderId, folderName }, { scope } = {}) {
        const accountId = await this.account(scope);
        await this.page(folderId, scope, 0, 1);
        const target = { folderId, folderName, updatedAt: Date.now() };
        await this.updateTarget(accountId, target, scope);
        return target;
    }

    /** @param {RequestOptions} [options] */
    async clearTargetFolder({ scope } = {}) {
        await this.updateTarget(await this.account(scope), null, scope);
    }

    /** @param {RequestOptions & {passphrase?:string}} [options] */
    async createBackup({ passphrase = "", folderId, scope } = {}) {
        checkCloudPassphrase(passphrase);
        const error = this.files.availability();
        if (error) throw new Error(error);
        const accountId = await this.account(scope);
        const target = await this.target(accountId);
        const id = folder(folderId ?? target?.folderId);
        const { data } = sanitizeCloudBackupExport(await this.backup.exportData());
        scope?.assertActive();
        const envelope = await encryptCloudBackupEnvelope(data, passphrase);
        const bytes = new TextEncoder().encode(JSON.stringify(envelope)).buffer;
        checkSize(bytes.byteLength);
        await this.account(scope, accountId);
        const filename = buildCloudBackupFilename();
        const folderName = target?.folderId === id ? target.folderName : "";
        const record = await this.files.submit({ accountId, folderId: id, filename, bytes }, { kind: "cloud-backup", folderName }, { scope });
        scope?.assertActive();
        return { record, filename, size: bytes.byteLength, folderId: id, accountId };
    }

    /** @param {RequestOptions} [options] */
    async listHistory({ folderId, scope } = {}) {
        const accountId = await this.account(scope);
        const target = await this.target(accountId);
        const id = folderId ?? target?.folderId;
        const remoteFiles = [];
        if (id !== undefined) {
            let offset = 0;
            for (;;) {
                const page = await this.page(id, scope, offset);
                for (const item of page.items) {
                    if (item.isFolder || item.conflictingParent || !isCloudBackupFilename(item.name)) continue;
                    const { fileId, name, size, sha1 } = item;
                    remoteFiles.push({ fileId, name, size, sha1, folderId: id });
                }
                if (!page.hasMore) break;
                if (!page.items.length || page.nextOffset !== offset + page.items.length || page.nextOffset >= 5000)
                    throw new Error("115 目录结果未完整，请检查目录分页或缩小目录");
                offset = page.nextOffset;
            }
        }
        remoteFiles.sort((a, b) => b.name.localeCompare(a.name));
        const uploadRecords = await this.files.records({ accountId });
        await this.account(scope, accountId);
        return { accountId, target, remoteFiles, uploadRecords };
    }

    /** @param {string|{key:string}} input @param {RequestOptions} [options] */
    async reconcileRecord(input, { scope } = {}) {
        const key = typeof input === "string" ? input : input.key;
        const accountId = await this.account(scope);
        const record = (await this.files.records({ accountId })).find(item => item.key === key);
        if (!record) throw new Error("当前 115 账号没有该上传记录，账号可能已切换");
        scope?.assertActive();
        return this.files.reconcile(record, { scope });
    }

    /** @param {string} rawText @param {string} passphrase */
    async prepareRestoreFromText(rawText, passphrase) {
        checkSize(new TextEncoder().encode(rawText).length);
        let envelope;
        try { envelope = JSON.parse(rawText); }
        catch { throw new Error("云端备份文件格式无效"); }
        return sanitizeCloudBackupImport(await decryptCloudBackupEnvelope(envelope, passphrase));
    }
}
