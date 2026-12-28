// @ts-check
import { encryptPortableBackup } from "../core/credential-crypto.js";
import { getNowStr } from "../core/ui-date-time.js";
export { decryptPortableBackup as decryptBackupFile } from "../core/credential-crypto.js";
import { stableJson } from "../core/serialized-data.js";

import { inspectDataHealth, repairDataHealth } from "../core/data-health.js";
import { createImportBaseline, prepareAtomicImport, previewUndoReset } from "../core/atomic-import.js";
import { assertSupportedDataVersion, mergePortableSettings, normalizePortableData, readPortableData } from "../core/migration.js";
import { SNAPSHOTS_KEY, createPortableSnapshot, getStoredSnapshots } from "../core/portable-snapshots.js";

/** @typedef {Record<string, any>} BackupData */
/** @typedef {{signal?: AbortSignal, assertActive?: () => unknown, prepareData?: () => BackupData | Promise<BackupData>, resetActressProfileBackfill?: boolean, settingsMode?: "replace" | "cloud-overlay", snapshotSource?: string, baseline?: string, localSnapshot?: boolean}} ImportOptions */
/** @typedef {Pick<Console, "log"|"warn">} BackupLogger */

/** @param {Pick<PortableBackupService, "exportData">} backup
 * @param {{encrypted?: boolean, assertActive?: () => void, measure?: <T>(stage: string, action: () => Promise<T>) => Promise<T>}} [options] */
export async function createBackupFile(backup, { encrypted = false, assertActive, measure = (_, action) => action() } = {}) {
    const data = await measure("导出数据", () => backup.exportData());
    assertActive?.();
    const json = JSON.stringify(data);
    const content = encrypted ? await measure("加密", () => encryptPortableBackup(json)) : json;
    return { name: getNowStr("_", "_") + ".json", content };
}

/** @param {string} content @returns {BackupData} */
export function parseBackupFile(content) {
    const data = JSON.parse(content);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("文件内容不是有效的数据对象");
    return data;
}

/** @param {Pick<PortableBackupService, "exportData" | "diffData"> & Partial<Pick<PortableBackupService, "exportPortableData">>} backup @param {BackupData} incoming @param {() => boolean} active @param {Pick<ImportOptions, "settingsMode" | "localSnapshot">} [options] */
export async function previewBackupRestore(backup, incoming, active, options = {}) {
    const { data } = normalizePortableData(incoming);
    const current = await (backup.exportPortableData?.() ?? backup.exportData());
    if (!active()) return;
    // The atomic import touches only supplied domains. Omitted data is preserved, unlike an explicit [].
    const next = { ...current, ...data };
    if (Object.hasOwn(data, "setting")) next.setting = mergePortableSettings(current.setting || {}, data.setting, options.settingsMode);
    const diff = await backup.diffData(current, next);
    if (!diff || typeof diff !== "object") return diff;
    const preserved = Object.keys(current).filter(key => key !== "data_version" && !Object.hasOwn(data, key));
    const baseline = await createImportBaseline(current, data, options.settingsMode);
    if (!active()) return;
    const resetUndo = previewUndoReset(current, data, options.localSnapshot);
    return Object.assign(diff, { baseline, preserved, resetUndo });
}

/** Owns portable exports, guarded restores and local recovery snapshots. */
export class PortableBackupService {
    /** @param {{storage: import("./storage-service.js").StorageService, coordinator: Pick<import("../core/storage-mutation-coordinator.js").StorageMutationCoordinator, "runExclusive">, state?: Pick<import("../core/state-service.js").StateService, "recoverPendingTransactionWithoutLock">, sync?: import("../core/webdav-sync-store.js").WebDavSyncStore, settings?: Pick<import("./settings-service.js").SettingsService,"refresh">, logger?: BackupLogger}} dependencies */
    constructor({ storage, coordinator, state, sync, settings, logger }) {
        this.storage = storage;
        this.coordinator = coordinator;
        this.state = state;
        this.sync = sync;
        this.settings = settings;
        this.logger = logger;
    }

    /** @param {unknown} data @param {ImportOptions} [options] */
    importData(data, options) { return this.importDataWithGuard(data, options); }

    /** @param {unknown} input @param {ImportOptions} [options] */
    async importDataWithGuard(input, options = {}) {
        let { data, warnings } = normalizePortableData(input);
        let committed = false, refreshSettings = false;
        try {
            await this.coordinator.runExclusive(async () => {
                await options.assertActive?.();
                const version = await this.supportedVersion();
                await this.state?.recoverPendingTransactionWithoutLock();
                if (options.prepareData) ({ data, warnings } = normalizePortableData(await options.prepareData()));
                const batch = await prepareAtomicImport(this.storage, data, warnings, version, options);
                await options.assertActive?.();
                await this.storage.commitAtomicBatch({ ...batch, signal: options.signal });
                committed = true;
                refreshSettings = version < 1 || Object.hasOwn(data, "setting");
                if (this.sync) {
                    this.sync.releaseSnapshots();
                    this.sync.hasDeferred ||= batch.domains.length > 0;
                    try { await this.sync.read(); }
                    catch (error) { warnCommitted(this.logger, "[import] synchronization refresh failed", error); }
                }
            });
        } catch (error) {
            if (!committed) throw error;
            warnCommitted(this.logger, "[import] data committed; local refresh pending", error);
        }
        // Settings refresh acquires the same write lock and runs after release.
        if (refreshSettings) try { await this.settings?.refresh(); }
        catch (error) { warnCommitted(this.logger, "[settings] import refresh failed", error); }
    }

    async supportedVersion() { return assertSupportedDataVersion(this.storage); }

    exportPortableData() {
        return this.coordinator.runExclusive(async () => {
            const version = await this.supportedVersion();
            await this.state?.recoverPendingTransactionWithoutLock();
            return readPortableData(this.storage, version);
        });
    }

    async exportData() {
        const data = await this.exportPortableData();
        if (Object.keys(data).length <= 1) throw new Error("没有可导出的数据");
        return data;
    }

    createSnapshot(name = "", source = "manual") {
        return this.coordinator.runExclusive(async () => {
            await this.supportedVersion();
            await this.state?.recoverPendingTransactionWithoutLock();
            const snapshot = await createPortableSnapshot(this.storage, name, source);
            this.logger?.log(`创建快照: ${snapshot.name} (${source})`);
            return snapshot;
        });
    }

    async getSnapshotList() {
        return (await getStoredSnapshots(this.storage)).map(({ id, name, source, time, createdAt, itemCount, kind, targetDataVersion, appVersion }) =>
            ({ id, name, source, time, createdAt, itemCount, kind: kind || "snapshot", targetDataVersion, appVersion }));
    }

    /** @param {string} id */
    async getSnapshot(id) { return (await getStoredSnapshots(this.storage)).find(item => item.id === id) ?? null; }

    /** @param {string} id */
    deleteSnapshot(id) {
        return this.coordinator.runExclusive(async () => {
            const snapshots = await getStoredSnapshots(this.storage), retained = snapshots.filter(item => item.id !== id);
            if (retained.length === snapshots.length) return void this.logger?.warn("删除快照失败, ID不存在: " + id);
            await this.storage.set(SNAPSHOTS_KEY, retained);
            this.logger?.log("删除快照: " + id);
        });
    }

    /** @param {string} id */
    async restoreSnapshot(id) {
        const snapshot = await this.getSnapshot(id);
        if (!snapshot) throw new Error("快照不存在: " + id);
        if (!snapshot.data || typeof snapshot.data !== "object") throw new Error("快照数据损坏");
        const { [SNAPSHOTS_KEY]: _snapshots, ...data } = snapshot.data;
        await this.importData(data, { snapshotSource: "auto-restore", localSnapshot: true });
        this.logger?.log("已恢复快照: " + snapshot.name);
        return snapshot;
    }

    inspectDataHealth() { return inspectDataHealth(this.storage); }

    repairDataHealth({ snapshot = false } = {}) {
        return this.coordinator.runExclusive(async () => {
            await this.supportedVersion();
            await this.state?.recoverPendingTransactionWithoutLock();
            const report = await inspectDataHealth(this.storage);
            if (!report.fixable.length) return { fixedGroups: 0, report };
            if (snapshot) await createPortableSnapshot(this.storage, "修复前自动恢复点", "auto-repair");
            return repairDataHealth(this.storage);
        });
    }

    /** @param {BackupData} current @param {BackupData} incoming */
    diffData(current, incoming) { return diffPortableData(current, incoming); }
}

/** @param {BackupLogger|undefined} logger @param {string} message @param {unknown} error */
function warnCommitted(logger, message, error) {
    try { logger?.warn(message, error); }
    catch { /* A diagnostic error cannot turn a committed restore into a retry. */ }
}

/** Most nested values are small flag objects. Fall back to canonical JSON for
 * arrays, deeper objects and any ambiguous value. @param {any} a @param {any} b */
function sameField(a, b) {
    if (a === b) return true;
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
        const keys = Object.keys(a);
        if (keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && a[key] === b[key])) return true;
    }
    return stableJson(a) === stableJson(b);
}

/** @param {BackupData} first @param {BackupData} second */
function diffFields(first, second) {
    return Object.fromEntries([...new Set([...Object.keys(first), ...Object.keys(second)])]
        .filter(key => !sameField(first[key], second[key]))
        .map(key => [key, [first[key], second[key]]]));
}

/** @param {any[]} first @param {any[]} second @param {string} domain */
function diffArrays(first, second, domain) {
    const id = ["car_list", "blacklist_car_list"].includes(domain) ? "carNum" : ["blacklist", "favorite_actresses"].includes(domain) ? "starId" : domain === "activity_log" ? "id" : null;
    if (!id) {
        const before = first.map(item => stableJson(item)), after = second.map(item => stableJson(item));
        // Match stableJson's array encoding, including empty slots and undefined.
        if (before.join(",") === after.join(",")) return { status: /** @type {const} */ ("unchanged"), added: [], removed: [], modified: [] };
        const previous = new Set(before), current = new Set(after);
        return { status: /** @type {const} */ ("modified"), added: second.filter((_, i) => !previous.has(after[i])), removed: first.filter((_, i) => !current.has(before[i])), modified: [] };
    }
    const previous = new Map(), current = new Map();
    for (const item of first) previous.set(item[id], item);
    for (const item of second) current.set(item[id], item);
    const added = [], removed = [], modified = [];
    for (const [key, item] of current) {
        if (!previous.has(key)) added.push(item);
        else {
            const changes = diffFields(previous.get(key), item);
            if (Object.keys(changes).length) modified.push({ key, changes });
        }
    }
    for (const [key, item] of previous) if (!current.has(key)) removed.push(item);
    return { status: added.length + removed.length + modified.length ? /** @type {const} */ ("modified") : /** @type {const} */ ("unchanged"), added, removed, modified };
}

/** @param {BackupData | undefined} first @param {BackupData | undefined} second */
function diffActivity(first, second) {
    const { entries: before, ...oldMetadata } = first ?? {};
    const { entries: after, ...newMetadata } = second ?? {};
    const previous = Array.isArray(before) ? before : [], current = Array.isArray(after) ? after : [];
    const metadataChanged = !sameField(oldMetadata, newMetadata);
    // Pre-ID backups must not collapse all entries under a single undefined key.
    const keyed = [previous, current].every(rows => rows.every(row => row?.id) && new Set(rows.map(row => row.id)).size === rows.length);
    const changes = diffArrays(previous, current, keyed ? "activity_log" : "");
    const status = !first ? "added" : !second ? "removed" : metadataChanged ? "modified" : changes.status;
    return { ...changes, status, oldCount: previous.length, newCount: current.length, metadataChanged };
}

/** @param {BackupData} current @param {BackupData} incoming */
export function diffPortableData(current, incoming) {
    const summary = { added: 0, removed: 0, modified: 0, unchanged: 0 };
    /** @type {BackupData} */ const stores = Object.create(null);
    for (const key of new Set([...Object.keys(current), ...Object.keys(incoming)])) {
        const first = current[key], second = incoming[key];
        if (first === undefined && second === undefined) continue;
        if (key === "activity_log") {
            stores[key] = diffActivity(first, second);
        } else if (first === undefined || second === undefined) {
            const status = first === undefined ? "added" : "removed";
            stores[key] = { status, oldCount: first === undefined ? 0 : Array.isArray(first) ? first.length : 1, newCount: second === undefined ? 0 : Array.isArray(second) ? second.length : 1, added: Array.isArray(second) ? second : [], removed: Array.isArray(first) ? first : [], modified: [] };
        } else if (Array.isArray(first) && Array.isArray(second)) {
            stores[key] = { oldCount: first.length, newCount: second.length, ...diffArrays(first, second, key) };
        } else if (first && second && typeof first === "object" && typeof second === "object" && !Array.isArray(first) && !Array.isArray(second)) {
            const changes = diffFields(first, second);
            stores[key] = { status: Object.keys(changes).length ? "modified" : "unchanged", oldCount: Object.keys(first).length, newCount: Object.keys(second).length, added: [], removed: [], modified: changes };
        } else {
            stores[key] = { status: first === second ? "unchanged" : "modified", oldCount: 1, newCount: 1, added: [], removed: [], modified: first === second ? [] : [{ key, changes: { _value: [first, second] } }] };
        }
        summary[/** @type {keyof typeof summary} */ (stores[key].status)]++;
    }
    return { summary, stores };
}
