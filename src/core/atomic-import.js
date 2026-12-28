// @ts-check

import { LEGACY_DATA_ALIASES, PORTABLE_DATA_KEYS, getPortableDataKeys, hasPortableUserData, mergePortableSettings, runDataMigrations, selectPortableSettings } from "./migration.js";
import { sha256Hex, stableJson } from "./serialized-data.js";
import { ACTRESS_PROFILE_BACKFILL_KEY, createActressProfileBackfillState, hasFutureActressProfileBackfillSchema } from "./actress-profile-backfill-state.js";
import { ACTRESS_WORK_INDEX_KEY, readActressWorkIndex } from "./actress-work-index.js";
import { SNAPSHOTS_KEY, createPortableSnapshot } from "./portable-snapshots.js";
import { SyncPendingLedger, SYNC_PENDING_KEY } from "./sync-pending-ledger.js";
import { SYNC_DOMAINS } from "./webdav-sync-model.js";

const SYNC_STATE_KEY = "jhs_webdav_sync_state_v1";
const UNDO_DOMAINS = ["activity_log", "car_list", "favorite_actresses", "new_video_decisions", "personal_ratings"];
/** @param {any} value */
const clone = value => structuredClone(value);

/** Sync materializes keyed records in ID order. Neither their position nor object
 * property order changes a reversible edit. Keep activity order significant.
 * @param {string} key @param {any} value */
function comparableDomain(key, value) {
    const id = key === "car_list" ? "carNum" : key === "favorite_actresses" ? "starId" : "";
    if (!id || !Array.isArray(value)) return value;
    return [...value].sort((a, b) => String(a?.[id]).localeCompare(String(b?.[id]), "en"));
}

/** @param {string} key @param {any} before @param {any} after */
function changedDomain(key, before, after) {
    return stableJson(comparableDomain(key, before)) !== stableJson(comparableDomain(key, after));
}

/** Fingerprint only the portable values this import can overwrite. The preview
 * reads an export, while the commit uses the same snapshot as its atomic writes.
 * @param {Record<string, any>} current @param {Record<string, any>} imported */
export function createImportBaseline(current, imported, settingsMode = "replace") {
    const keys = new Set(Object.keys(imported));
    // A partial restore can also invalidate undo rights for an omitted log.
    if (UNDO_DOMAINS.some(key => keys.has(key))) keys.add("activity_log");
    const version = Number(current.data_version ?? 0);
    /** @type {Record<string, any>} */ const selected = { data_version: version };
    for (const [alias, key] of Object.entries(LEGACY_DATA_ALIASES)) {
        if (keys.has(alias)) keys.add(key);
        if (version < 1 && keys.has(key)) selected[alias] = current[alias] ?? null;
    }
    for (const key of PORTABLE_DATA_KEYS) if (keys.has(key)) selected[key] = comparableDomain(key, current[key] ?? null);
    if (keys.has("setting")) {
        const settings = selectPortableSettings(current.setting);
        selected.setting = settingsMode === "cloud-overlay"
            ? Object.fromEntries(Object.keys(selectPortableSettings(imported.setting)).map(key => [key, settings[key]]))
            : settings;
    }
    return sha256Hex(stableJson(selected, true));
}

/** Run migrations on isolated values. @param {Record<string, any>} expected */
function createDraft(expected) {
    const values = new Map(Object.entries(expected).filter(([, entry]) => entry.exists).map(([key, entry]) => [key, clone(entry.value)]));
    /** @type {Set<string>} */ const touched = new Set();
    const write = async (/** @type {string} */ key, /** @type {any} */ value) => { values.set(key, clone(value)); touched.add(key); };
    const store = {
        get: async (/** @type {string} */ key) => values.has(key) ? clone(values.get(key)) : null,
        set: write,
        remove: async (/** @type {string} */ key) => { values.delete(key); touched.add(key); },
        keys: async () => [...values.keys()],
    };
    return { store, values, touched };
}

/** External activity logs are never trusted for undo. A partial import can
 * replace business values without replacing the log that describes them.
 * @param {Record<string, any>} imported @param {string[]} changed @param {boolean} [localSnapshot] */
export function resetsLocalUndo(imported, changed, localSnapshot = false) {
    return (!localSnapshot && Object.hasOwn(imported, "activity_log")) || changed.some(key =>
        UNDO_DOMAINS.includes(key) && Object.hasOwn(imported, key));
}

/** @param {Record<string, any>} current @param {Record<string, any>} imported @param {boolean} [localSnapshot] */
export function previewUndoReset(current, imported, localSnapshot = false) {
    if (!current.activity_log?.entries?.length) return false;
    if (!localSnapshot && Object.hasOwn(imported, "activity_log")) return true;
    const changed = UNDO_DOMAINS.filter(key => Object.hasOwn(imported, key) && changedDomain(key, current[key], imported[key]));
    return resetsLocalUndo(imported, changed, localSnapshot);
}

/** Prepare every business and synchronization write before opening the commit transaction. @param {import("../services/storage-service.js").StorageService} storage @param {any} imported @param {any[]} warnings @param {number} version @param {{resetActressProfileBackfill?: boolean, snapshotSource?: string, settingsMode?: string, baseline?: string, localSnapshot?: boolean}} options */
export async function prepareAtomicImport(storage, imported, warnings, version, options) {
    const { resetActressProfileBackfill = true, snapshotSource = "auto-import", settingsMode = "replace", baseline, localSnapshot } = options;
    const keys = [...PORTABLE_DATA_KEYS, ...getPortableDataKeys(0), "data_version", "data_health_warnings", SNAPSHOTS_KEY, SYNC_PENDING_KEY, SYNC_STATE_KEY];
    if (resetActressProfileBackfill) keys.push(ACTRESS_PROFILE_BACKFILL_KEY);
    if (Object.hasOwn(imported, "favorite_actresses")) keys.push(ACTRESS_WORK_INDEX_KEY);
    // V3 removes the old HTTP cache namespace as part of the same batch.
    if (version < 3) keys.push(...(await storage.keys()).filter((/** @type {string} */ key) => key.startsWith("jhs_http_public_cache:v1:")));
    const expected = await storage.readAtomicSnapshot([...new Set(keys)]);
    const current = Object.fromEntries(Object.entries(expected).filter(([, entry]) => entry.exists).map(([key, entry]) => [key, entry.value]));
    if (baseline !== undefined) {
        if (await createImportBaseline(current, imported, settingsMode) !== baseline) {
            throw Object.assign(new Error("预览后本地数据已变化，请重新生成差异预览后再导入"), { code: "ATOMIC_IMPORT_CONFLICT" });
        }
    }
    const { store, values, touched } = createDraft(expected);
    if (await hasPortableUserData(store)) await createPortableSnapshot(store, snapshotSource === "auto-restore" ? "恢复前自动备份" : "导入前自动备份", snapshotSource);
    await runDataMigrations(store);
    if (Object.hasOwn(imported, "setting")) imported.setting = mergePortableSettings(await store.get("setting") || {}, imported.setting, settingsMode);
    for (const [key, value] of Object.entries(imported)) await store.set(key, value);
    const workIndex = expected[ACTRESS_WORK_INDEX_KEY]?.value;
    if (workIndex?.schema === 1) {
        const index = readActressWorkIndex(workIndex);
        const ids = new Set(imported.favorite_actresses.map((/** @type {{starId: string}} */ actor) => actor.starId));
        const removed = Object.keys(index.actors).filter(id => !ids.has(id));
        for (const id of removed) delete index.actors[id];
        if (removed.length) await store.set(ACTRESS_WORK_INDEX_KEY, index);
    }
    if (resetActressProfileBackfill && !hasFutureActressProfileBackfillSchema(expected[ACTRESS_PROFILE_BACKFILL_KEY]?.value)) {
        await store.set(ACTRESS_PROFILE_BACKFILL_KEY, createActressProfileBackfillState(crypto.randomUUID()));
    }
    if (warnings.length) await store.set("data_health_warnings", [...(await store.get("data_health_warnings") || []), ...warnings]);
    const domains = [...touched].filter(key => SYNC_DOMAINS.includes(key) &&
        (!expected[key]?.exists || !values.has(key) || changedDomain(key, current[key], values.get(key))));
    const resetUndo = resetsLocalUndo(imported, domains, localSnapshot);
    if (domains.length || resetUndo) {
        const ledger = new SyncPendingLedger(store);
        for (const key of domains) await ledger.capture(key, undefined);
        if (resetUndo) {
            const pending = await ledger.read();
            pending.epoch = crypto.randomUUID(); pending.localUndoIds = [];
            const state = await store.get(SYNC_STATE_KEY);
            if (state) {
                state.undoEligible = []; state.undoEpoch = pending.epoch;
                if (!Number.isSafeInteger(++pending.metadataRevision)) throw new Error("同步元数据版本已超出安全范围");
                await store.set(SYNC_STATE_KEY, state);
            }
            await ledger.write(pending);
        }
    }
    /** @type {Record<string, any>} */ const puts = {};
    const deletes = [];
    for (const key of touched) { if (values.has(key)) puts[key] = values.get(key); else deletes.push(key); }
    return { expected, puts, deletes, domains };
}
