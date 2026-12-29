// @ts-check

import { runSyncJob } from "./sync-computation-jobs.js";
import { ComputationBudget } from "./cooperative-work.js";
import { changedSyncKeysAsync, compareVersion, equalSyncValuesAsync, syncRecordMapAsync, needsHistoryPruneAsync } from "./webdav-sync-model.js";
import { createPortableSnapshot } from "./portable-snapshots.js";
import { assertSupportedDataVersion } from "./migration.js";
import { CURRENT_DATA_VERSION, normalizeCarNum } from "./constants.js";
import { SyncPendingLedger, SYNC_PENDING_KEY } from "./sync-pending-ledger.js";
import { WebDavSyncSnapshots, sameSidecarRevision, sameSyncRevision } from "./webdav-sync-snapshots.js";
import { SYNC_DOMAINS, SYNC_LEGACY_DEFAULTS, emptySyncModel, historyRank, maximumClockAsync, pruneSyncHistoryAsync, syncLayout, validateSyncStateAsync, versionSyncDiffAsync, visibleSyncRecordsAsync, withSyncRetentionDefaults } from "./webdav-sync-model.js";

/** @typedef {Record<string, any>} Dict */
export const SYNC_STATE_KEY = "jhs_webdav_sync_state_v1";
export const SYNC_JOURNAL_KEY = "jhs_webdav_sync_journal_v1";

/** Confirmed remote models are already durably joined into state.model. @param {Dict} state */
function compactSyncMetadata(state) {
    for (const item of Object.values(state.confirmed || {})) delete item.model;
    if (state.pending) delete state.pending.model;
    return state;
}
/** A poll receipt applies only to the sidecar revision it successfully checked.
 * @param {Dict} state @param {Dict} pending */
function applyCheckWindow(state, pending) {
    const check = pending.check;
    if (check?.baseMetadataRevision !== pending.metadataRevision) return state;
    return Object.assign(state, { retryAt: 0, failures: 0, error: "", paused: false,
        checkedRevision: check.checkedRevision, lastCheckAt: check.lastCheckAt, nextCheckAt: check.nextCheckAt });
}

/** Durable local sidecar. All *WithoutLock methods require the business lock. */
export class WebDavSyncStore extends EventTarget {
    /** @param {any} dependencies */
    constructor(dependencies) {
        super();
        this.deps = dependencies;
        this.storage = dependencies.storage;
        this.stateKey = dependencies.stateKey ?? SYNC_STATE_KEY;
        this.journalKey = dependencies.journalKey ?? SYNC_JOURNAL_KEY;
        /** @type {WebDavSyncStore | undefined} */ this.companion = undefined;
        this.coordinator = dependencies.coordinator;
        this.recoverBeforeMutation = async () => {
            if (this.companion?.enabled || this.companion?.notificationPending) await this.companion.recoverWithoutLock();
            let pending = /** @type {Dict | null} */ (null);
            await this.recoverWithoutLock(value => { pending = value; });
            return { owner: this, pending };
        };
        this.ledger = new SyncPendingLedger(this.storage, dependencies.clock, dependencies.pendingKey ?? SYNC_PENDING_KEY);
        this.undoEpoch = "";
        /** @type {Set<string>} */ this.baseEligible = new Set();
        this.hasDeferred = false;
        /** @type {Promise<any> | null} */ this.reconciliation = null;
        /** @type {ReturnType<typeof setTimeout> | null} */ this.reconciliationTimer = null;
        this.backgroundAbort = new AbortController();
        /** @type {WeakSet<ComputationBudget>} */ this.idleBudgets = new WeakSet();
        this.enabled = false;
        this.error = "";
        this.replicaId = "";
        /** @type {Set<string>} */ this.eligible = new Set();
        /** @type {{touched: Set<string>, pruned: Dict} | null} */ this.current = null;
        this.snapshots = new WebDavSyncSnapshots();
        this.notificationPending = false;
        this.notificationError = "";
        this.notificationRetryAt = 0;
        /** @type {Promise<void> | null} */ this.notificationDrain = null;
        /** @type {Dict | null} */ this.initializedRevision = null;
        if (!dependencies.primary) this.coordinator.afterRelease = () => {
            this.scheduleNotifications(); this.scheduleReconciliation();
            this.companion?.scheduleNotifications(); this.companion?.scheduleReconciliation();
        };
    }
    /** Public reads never seed reusable graphs outside the mutation lock.
     * @param {number} [generation] @param {boolean} [cache] @param {boolean} [ownGraph] @returns {Promise<Dict>} */
    async read(generation = this.snapshots.generation, cache = false, ownGraph = false) {
        for (;;) {
        const before = await this.ledger.read();
        const state = await this.storage.get(this.stateKey);
        const pending = await this.ledger.read();
        if (before.epoch !== pending.epoch) continue;
        return this.readStateSnapshot(state, pending, cache && generation === this.snapshots.generation, ownGraph);
        }
    }
    /** Status and scheduling use a small revision-verified projection. */
    async readMetadata() {
        const revision = await this.ledger.read();
        const value = this.snapshots.metadata(revision);
        if (!value) {
            const generation = this.snapshots.generation;
            return this.coordinator.runExclusive(async () => {
                const { model, shadow, ...value } = await this.read(generation, true);
                return value;
            });
        }
        if (Object.keys(revision.domains).length) {
            value.dirty = true;
            value.dirtySinceAt = Math.min(value.dirtySinceAt || Infinity, revision.firstPendingAt || this.deps.clock?.() || Date.now());
            value.lastLocalChangeAt = Math.max(value.lastLocalChangeAt || 0, revision.lastPendingAt || value.dirtySinceAt);
        }
        return applyCheckWindow(value, revision);
    }
    /** Internal computation snapshots share immutable records, never caller-owned writes.
     * Business domains are still freshly read for every full missed-write check.
     * @param {Dict} [lockedRevision] @param {number} [generation] @returns {Promise<Dict>} */
    async readForRound(lockedRevision, generation = this.snapshots.generation) {
        const revision = lockedRevision ?? await this.ledger.read();
        if (generation !== this.snapshots.generation) return this.read(generation);
        const cached = this.snapshots.round(revision);
        if (cached) return this.readStateSnapshot(cached, revision, false);
        // Ledger advancement precedes the sidecar write. Seed a graph under
        // the same lock as the corresponding commit.
        if (!lockedRevision) return this.coordinator.runExclusive(async () => this.readForRound(await this.ledger.read(), generation));
        const state = await this.storage.get(this.stateKey);
        return this.readStateSnapshot(state, revision, generation === this.snapshots.generation, true);
    }
    /** Interpret an epoch-verified read, or a snapshot owned by the shared lock.
     * @param {Dict | null} state @param {Dict} pending @param {boolean} [cache] @param {boolean} [ownGraph] @returns {Dict} */
    readStateSnapshot(state, pending, cache = true, ownGraph = false) {
        if (state && (state.schema !== 1 || !state.model?.records || !state.shadow || !Array.isArray(state.undoEligible))) throw new Error("同步状态损坏或版本不受支持，请保留数据并使用恢复入口");
        // A crashed reset may leave a new ledger epoch beside an old sidecar.
        // Fail closed until initialization repairs it; never spin on storage.
        if (state?.undoEpoch && state.undoEpoch !== pending.epoch) state.undoEligible = [];
        if (state) {
            this.replicaId = state.replicaId; this.installUndo(state.undoEligible, pending);
            compactSyncMetadata(state);
            if (cache && !this.backgroundAbort.signal.aborted) this.snapshots.remember(state, pending, ownGraph);
            if (Object.keys(pending.domains).length) {
                state.dirty = true;
                state.dirtySinceAt = Math.min(state.dirtySinceAt || Infinity, pending.firstPendingAt || this.deps.clock?.() || Date.now());
                state.lastLocalChangeAt = Math.max(state.lastLocalChangeAt || 0, pending.lastPendingAt || state.dirtySinceAt);
                this.hasDeferred = true;
            }
            return applyCheckWindow(state, pending);
        }
        return { schema: 1, replicaId: "", counter: 0, seq: 0, localRevision: 0, publishedRevision: 0, joined: false, binding: "", model: emptySyncModel(), shadow: {}, layout: {}, dirty: false, dirtySinceAt: 0, lastLocalChangeAt: 0, pending: null, confirmed: {}, known: {}, deleting: [], lastSuccessAt: 0, retryAt: 0, failures: 0, error: "", cleanupError: "", paused: false, undoEligible: [] };
    }
    initialize() { return this.coordinator.runExclusive(/** @param {any} recovery */ recovery => this.initializeWithoutLock(recovery)); }
    /** Caller holds the mutation lock. @param {any} [recovery] */
    async initializeWithoutLock(recovery) {
        // Recovery evidence is reusable only when supplied by the current lock invocation.
        if (recovery?.owner !== this) await this.recoverWithoutLock();
        const [pending, stored] = await Promise.all([recovery?.owner === this && recovery.pending ? recovery.pending : this.ledger.read(), this.storage.get(this.stateKey)]);
        const state = this.readStateSnapshot(stored, pending);
        const needsReplica = !state.replicaId;
        if (needsReplica) {
            state.replicaId = crypto.randomUUID();
            const activity = await this.storage.get("activity_log");
            state.undoEligible = (activity?.entries || []).filter((/** @type {any} */ entry) => entry.commitState === "committed").map((/** @type {any} */ entry) => entry.id);
        }
        // First creation, legacy adoption and interrupted resets persist ledger before sidecar.
        if (needsReplica || state.undoEpoch !== pending.epoch) await this.writeWithoutLock(state, pending);
        this.initializedRevision = { ...pending };
        return state;
    }
    /** Revalidate recovery and metadata without rereading an unchanged large sidecar. */
    async ensureInitialized() {
        const ready = await this.coordinator.runExclusive(async () => {
            await assertSupportedDataVersion(this.storage);
            const pending = await this.ledger.read();
            if (!this.initializedRevision || !sameSidecarRevision(pending, this.initializedRevision)) return false;
            this.installUndo(null, pending);
            return true;
        });
        if (!ready) await this.initialize();
    }
    /** @param {Dict} state @param {Dict | null} [pending] */
    async writeWithoutLock(state, pending = null) {
        const current = pending ?? await this.ledger.read();
        current.metadataRevision++;
        if (!Number.isSafeInteger(current.metadataRevision)) throw new Error("同步元数据版本已超出安全范围");
        current.replicaId = state.replicaId;
        state.undoEpoch = current.epoch;
        await this.ledger.write(current);
        this.deps.diagnostics?.recordWork("sync.metadataWrites");
        await this.storage.set(this.stateKey, compactSyncMetadata(state));
        this.initializedRevision = state.schema === 1 && state.model?.records && state.undoEpoch === current.epoch ? { ...current } : null;
        this.snapshots.remember(state, current);
        this.replicaId = state.replicaId; this.installUndo(state.undoEligible, current);
    }
    /** @param {(state: Dict) => void | Promise<void>} change */
    update(change) { return this.coordinator.runExclusive(async () => { const state = await this.read(); await change(state); await this.writeWithoutLock(state); return state; }); }
    /** Successful polling advances only its small receipt, not the model graph.
     * @param {string} checkedRevision @param {number} lastCheckAt @param {number} nextCheckAt @param {() => Promise<void>} assertCurrent */
    recordCheck(checkedRevision, lastCheckAt, nextCheckAt, assertCurrent) {
        return this.coordinator.runExclusive(async () => {
            await assertCurrent();
            const pending = await this.ledger.read();
            pending.check = { baseMetadataRevision: pending.metadataRevision, checkedRevision, lastCheckAt, nextCheckAt };
            await assertCurrent();
            await this.ledger.write(pending);
        });
    }
    begin() { this.companion?.begin(); this.current = this.enabled ? { touched: new Set(), pruned: {} } : null; }
    /** Prepare a receipt in the same native transaction as the business values.
     * @param {string[]} keys @param {Dict} activity @param {Dict[]} entries
     * @returns {Promise<{puts: Dict, committed: () => void} | null>} */
    async prepareCommittedMutation(keys, activity, entries) {
        if (!this.current) return null;
        const pending = structuredClone(await this.ledger.read());
        for (const key of keys.filter(key => SYNC_DOMAINS.includes(key))) {
            if (!Number.isSafeInteger(pending.generation + 1)) throw new Error("同步待处理记录版本已超出安全范围");
            pending.domains[key] = ++pending.generation;
            const floor = this.current.pruned[key];
            if (floor) pending.candidates[key] = [pending.candidates[key] || "", floor].sort().at(-1);
        }
        pending.firstPendingAt ||= this.deps.clock?.() ?? Date.now();
        pending.lastPendingAt = this.deps.clock?.() ?? Date.now();
        if (activity.originReplicaId && pending.replicaId === activity.originReplicaId) {
            const present = new Set(entries.map(entry => entry.id));
            pending.localUndoIds = [...new Set([...pending.localUndoIds, activity.id])].filter(id => present.has(id));
        }
        const other = await this.companion?.prepareCommittedMutation(keys, activity, entries);
        return { puts: { ...other?.puts, [this.ledger.key]: pending }, committed: () => {
            other?.committed();
            this.hasDeferred = true;
            this.installUndo(null, pending);
            this.current = null;
        } };
    }
    /** @param {string} key */
    async capture(key) {
        if (!SYNC_DOMAINS.includes(key) || !this.current) return;
        if (this.companion) await this.companion.capture(key);
        // Persist before every write, including the pending/committed activity pair.
        await this.ledger.capture(key, this.current.pruned[key]);
        this.current.touched.add(key); this.hasDeferred = true;
    }
    /** @param {string} domain @param {any[]} entries */
    notePruned(domain, entries) { this.companion?.notePruned(domain, entries); if (this.current && entries.length) this.current.pruned[domain] = [this.current.pruned[domain] || "", ...entries.map(historyRank)].sort().at(-1); }
    /** @param {boolean} succeeded */
    async finish(succeeded) {
        if (this.companion) await this.companion.finish(succeeded);
        const current = this.current; this.current = null;
        if (!current?.touched.size) return;
        if (Object.keys(current.pruned).length) {
            try {
                const pending = await this.ledger.read();
                for (const [domain, floor] of Object.entries(current.pruned)) pending.candidates[domain] = [pending.candidates[domain] || "", floor].sort().at(-1);
                await this.ledger.write(pending);
            } catch { this.error = "业务数据已保存，同步裁剪进度待恢复"; }
        }
        // Failed/partial writes are repaired from their recovered final data too.
        this.hasDeferred = true;
    }
    /** @param {string} id */
    canUndo(id) { return this.eligible.has(id); }
    /** Undo uses the creation versions of immutable activity IDs, not device wall clocks or
     * later edits to their undo status. Pending local commits follow the last merged round.
     * The caller holds the mutation lock. @param {Dict[]} entries */
    async orderUndoActivity(entries) {
        if (!entries.some(entry => entry.originReplicaId && entry.originReplicaId !== this.replicaId)) return entries;
        const { model } = await this.readForRound(await this.ledger.read());
        const ordered = entries.map(entry => ({
            entry, version: model.records[`activity_log/${encodeURIComponent(entry.id)}`]?.birth,
        }));
        // A single sync round can cover several local commits. Stable ties keep their commit order.
        ordered.sort((a, b) => a.version && b.version ? compareVersion(a.version, b.version) : Number(!a.version) - Number(!b.version));
        return ordered.map(item => item.entry);
    }
    /** Install only a baseline paired with its verified epoch. @param {string[] | null} freshBase @param {Dict} pending */
    installUndo(freshBase, pending) {
        if (this.undoEpoch && this.undoEpoch !== pending.epoch) this.baseEligible.clear();
        if (freshBase !== null) this.baseEligible = new Set(freshBase);
        this.undoEpoch = pending.epoch;
        this.eligible = new Set([...this.baseEligible, ...(pending.replicaId === this.replicaId ? pending.localUndoIds : [])]);
    }
    async refreshUndo() {
        for (;;) {
        const pending = await this.ledger.read();
        let base = null;
        if (this.undoEpoch && this.undoEpoch !== pending.epoch) {
            const current = await this.storage.get(this.stateKey);
            const latest = await this.ledger.read();
            if (latest.epoch !== pending.epoch) continue;
            base = current?.undoEpoch === pending.epoch ? current.undoEligible : [];
        }
        this.installUndo(base, pending);
        return;
        }
    }
    /** The activity committed marker is durable, but its business journal has not yet been removed. @param {Dict} activity @param {Dict[]} [entries] */
    async recordCommittedActivity(activity, entries) {
        if (!this.enabled || !activity.originReplicaId || activity.originReplicaId !== this.replicaId || activity.commitState !== "committed") return;
        const pending = await this.ledger.read();
        if (pending.replicaId !== this.replicaId) return;
        const present = new Set((entries || (await this.storage.get("activity_log"))?.entries || []).filter((/** @type {Dict} */ entry) => entry.commitState === "committed").map((/** @type {Dict} */ entry) => entry.id));
        pending.localUndoIds = [...new Set([...pending.localUndoIds, activity.id])].filter(id => present.has(id));
        await this.ledger.write(pending);
        await this.refreshUndo();
    }
    /** Called under the shared lock when user data is replaced. */
    async resetUndoWithoutLock() {
        const state = await this.read();
        const pending = await this.ledger.read(); pending.epoch = crypto.randomUUID(); pending.localUndoIds = [];
        await this.ledger.write(pending); this.baseEligible.clear(); await this.refreshUndo();
        if (state.replicaId) { state.undoEligible = []; await this.writeWithoutLock(state); }
    }
    // Wake transport before another tab can drain the shared intent without a local reconciliation event.
    requestReconciliation() { this.hasDeferred = true; this.dispatchEvent(new Event("changes")); this.scheduleReconciliation(); }
    scheduleReconciliation() {
        if (!this.enabled || !this.hasDeferred || !this.deps.backgroundWork || this.reconciliationTimer || this.reconciliation || this.backgroundAbort.signal.aborted) return;
        this.reconciliationTimer = setTimeout(() => {
            this.reconciliationTimer = null;
            void (async () => {
                await this.deps.backgroundWork.waitForTurn({ signal: this.backgroundAbort.signal });
                await this.flushPending({ work: new ComputationBudget({ signal: this.backgroundAbort.signal, diagnostics: this.deps.diagnostics }) });
            })().catch(error => { if (error?.name !== "AbortError") this.error = "业务数据已保存，同步进度待修复；稍后将重新核对完整数据"; });
        }, 250);
    }
    releaseSnapshots() { this.snapshots.release(); this.initializedRevision = null; }
    dispose() { this.companion?.dispose(); this.backgroundAbort.abort(); if (this.reconciliationTimer) clearTimeout(this.reconciliationTimer); this.reconciliationTimer = null; this.releaseSnapshots(); }
    /** Wait outside the lock after each time slice, so a user save in another frame/tab can finish first. @param {ComputationBudget} work */
    idleBudget(work) {
        if (this.idleBudgets.has(work)) return work;
        const budget = new ComputationBudget({ ...work, yieldTask: async () => { await work.yieldTask(); await this.coordinator.waitForIdle(); } });
        this.idleBudgets.add(budget);
        return budget;
    }
    /** @param {readonly string[]} [domains] @returns {Promise<Dict>} */
    async readData(domains = SYNC_DOMAINS) {
        const values = await Promise.all(domains.map(async key => [key, await this.storage.get(key)]));
        // Earlier restores could persist an empty activity object without the entries array.
        return Object.fromEntries(values.map(([key, value]) => [key, key === "activity_log" ? { entries: [], ...value }
            : value ?? (["setting", "new_video_decisions", "personal_ratings"].includes(key) ? {} : [])]));
    }
    /** Must run before every subsequent writer, even after a page crash. @param {(pending: Dict) => void} [onCleanLedger] @returns {Promise<{notificationId: string, carNums: string[], domains?: string[], changedNames?: string[]} | null>} */
    async recoverWithoutLock(onCleanLedger) {
        // Independent reads start under the caller's lock; intent validation still precedes every write.
        let [pending, journal] = await Promise.all([this.ledger.read(), this.storage.get(this.journalKey)]);
        if (!journal) { onCleanLedger?.(pending); return null; }
        await assertSupportedDataVersion(this.storage);
        const dataVersion = journal.dataVersion ?? 3;
        if (!Number.isInteger(dataVersion) || dataVersion < 0 || dataVersion > CURRENT_DATA_VERSION) throw new Error("同步恢复日志来自不支持的数据版本，请更新 JHS");
        const domains = dataVersion < 4 ? SYNC_DOMAINS.filter(key => key !== "personal_ratings") : SYNC_DOMAINS;
        if (journal.schema !== 1 || !journal.after || journal.afterState?.schema !== 1 || !domains.every(key => Object.hasOwn(journal.after, key))) throw new Error("同步恢复日志版本无效，已停止写入以保留本地数据");
        // Old v1 journals have no notification marker. Upgrade it before replay
        // so a crash cannot erase the outstanding refresh or change its identity.
        if (!journal.notificationId || !Array.isArray(journal.carNums)) {
            const previous = await this.storage.get("car_list") || [];
            const modeled = Object.keys(journal.afterState.model?.records || {}).filter(key => key.startsWith("car_list/")).map(key => decodeURIComponent(key.slice(9)));
            journal = { ...journal, notificationId: journal.notificationId || crypto.randomUUID(), carNums: [...new Set([...previous, ...journal.after.car_list].map((/** @type {any} */ car) => car.carNum).concat(modeled))] };
            await this.storage.set(this.journalKey, journal);
        }
        if (journal.state !== "committed") {
            // A remote write is also a local edit for the other independent replica.
            const peer = this.companion ?? this.deps.primary;
            if (peer?.enabled) for (const key of journal.domains || domains) await peer.ledger.capture(key);
            for (const key of domains) await this.storage.setRecovered(key, journal.after[key]);
            await this.writeWithoutLock(journal.afterState);
            await this.storage.set(this.journalKey, { ...journal, state: "committed" });
        }
        this.notificationPending = true;
        return { notificationId: journal.notificationId, carNums: journal.carNums, domains: journal.domains, changedNames: journal.changedNames };
    }
    /** Post-lock scheduling must not join the business caller's promise chain. */
    scheduleNotifications() {
        if (!this.notificationPending || this.notificationDrain || (this.deps.clock?.() ?? Date.now()) < this.notificationRetryAt) return;
        const drain = Promise.resolve().then(() => this.drainNotifications());
        this.notificationDrain = drain;
        const settled = () => {
            this.notificationDrain = null;
            this.scheduleNotifications();
        };
        void drain.then(settled, settled);
    }
    /** Normal sync can await refresh after releasing its business lock; settings writers must not. */
    async flushAppliedNotifications() {
        this.scheduleNotifications();
        while (this.notificationDrain) await this.notificationDrain;
    }
    async drainNotifications() {
        try {
            const notice = await this.coordinator.runExclusive(async () => {
                const recovered = await this.recoverWithoutLock();
                if (!recovered) this.notificationPending = false;
                return recovered;
            });
            if (!notice) { this.notificationError = ""; return; }
            await this.notifyApplied(notice.carNums, notice);
            await this.coordinator.runExclusive(async () => {
                const current = await this.storage.get(this.journalKey);
                if (current?.state === "committed" && current.notificationId === notice.notificationId) {
                    await this.storage.remove(this.journalKey);
                    this.notificationPending = false;
                } else this.notificationPending = !!current;
            });
            this.notificationRetryAt = 0;
            this.notificationError = "";
        } catch {
            this.notificationPending = true;
            this.notificationRetryAt = (this.deps.clock?.() ?? Date.now()) + 30000;
            this.notificationError = "业务数据已同步，界面刷新未完成，将自动重试";
        }
    }
    /** Full checks repair missed writes; successful mutations reconcile only their captured domains. @param {Dict} [pruned] @param {Set<string> | null} [touched] @param {ComputationBudget} [work] */
    async reconcileWithoutLock(pruned = {}, touched = null, work = new ComputationBudget({ diagnostics: this.deps.diagnostics })) {
        await assertSupportedDataVersion(this.storage);
        await this.deps.recoverState?.();
        const snapshot = await this.captureReconciliation(touched);
        const result = await this.computeReconciliation(snapshot.state, snapshot.data, { ...snapshot.pruned, ...pruned }, snapshot.domains, work, snapshot.pending.lastPendingAt, snapshot.pending);
        if (result.changed || snapshot.eligibilityChanged) await this.writeWithoutLock(result.state);
        await this.acknowledgeReconciliation(snapshot.pending, result.state, snapshot.domains);
        return result.state;
    }
    /** Pure computation over a detached snapshot; never holds the storage lock in the background path. */
    /** @param {Dict} state @param {Dict} data @param {Dict} pruned @param {Set<string> | null} touched @param {ComputationBudget} work @param {number} [lastPendingAt] @param {Dict} [revision] */
    async computeReconciliation(state, data, pruned, touched, work, lastPendingAt = 0, revision) {
        // Generation covers fresh business values, which are always sent. The
        // immutable model/shadow change only with sidecar metadata or epoch.
        const proofKey = revision ? JSON.stringify([revision.metadataRevision, revision.epoch, revision.replicaId]) : null;
        const payload = { state, data, pruned, touched, lastPendingAt, proofKey, now: this.deps.clock?.() ?? Date.now() };
        return this.computeJob("reconcile", payload, work);
    }

    /** @param {string} job @param {any} payload @param {ComputationBudget} work */
    computeJob(job, payload, work) {
        return this.deps.computation?.run(job, payload, { signal: work.signal, revision: payload.proofKey, work }) ?? runSyncJob(job, payload, work);
    }
    /** Caller owns the shared lock. @param {Set<string> | null} touched @param {Dict} [revision] */
    async captureReconciliation(touched, revision) {
        const pending = revision ?? await this.ledger.read();
        const domains = touched ? new Set([...touched, ...Object.keys(pending.domains), ...Object.keys(pending.candidates)]) : null;
        const [state, data] = await Promise.all([this.readForRound(pending), this.readData(domains ? [...domains] : SYNC_DOMAINS)]);
        const present = data.activity_log ? new Set(data.activity_log.entries.filter((/** @type {any} */ entry) => entry.commitState === "committed").map((/** @type {any} */ entry) => entry.id)) : null;
        const undo = [...new Set([...state.undoEligible, ...(pending.replicaId === state.replicaId ? pending.localUndoIds : [])])].filter(id => !present || present.has(id));
        const eligibilityChanged = undo.length !== state.undoEligible.length || undo.some((id, index) => id !== state.undoEligible[index]); state.undoEligible = undo;
        const pruned = /** @type {Dict} */ ({});
        // A prepared pruning intent may outlive a failed domain write. Advance
        // only when recovered durable data contains no record at/below its floor.
        for (const [domain, floor] of Object.entries(pending.candidates)) {
            const entries = domain === "activity_log" ? data[domain]?.entries : data[domain];
            if (Array.isArray(entries) && entries.every(entry => historyRank(entry) > floor)) pruned[domain] = floor;
        }
        return { pending, state, data, domains, pruned, eligibilityChanged };
    }
    /** Caller owns the shared lock. @param {Dict} covered @param {Dict} state @param {Set<string> | null} domains */
    async acknowledgeReconciliation(covered, state, domains) {
        const current = await this.ledger.read();
        for (const [domain, generation] of Object.entries(covered.domains)) {
            if ((!domains || domains.has(domain)) && current.domains[domain] === generation) { delete current.domains[domain]; delete current.candidates[domain]; }
        }
        // Retain the bounded local receipt index after draining domains: another
        // tab may still have an older in-memory copy of sidecar.undoEligible.
        if (current.epoch === covered.epoch) current.localUndoIds = current.localUndoIds.filter((/** @type {string} */ id) => state.undoEligible.includes(id) || !covered.localUndoIds.includes(id));
        this.hasDeferred = Object.keys(current.domains).length > 0;
        if (!this.hasDeferred) { current.firstPendingAt = 0; current.lastPendingAt = 0; }
        await this.ledger.write(current);
        this.error = "";
    }
    /** Caller owns the business lock. Proofs never outlive the transport round which owns them.
     * @param {Dict | undefined} round @param {Dict} state @param {Dict} local @param {Dict | null} [expected] */
    async rememberRound(round, state, local, expected = null) {
        if (!round || round.active === false || round.signal?.aborted) return;
        const pending = await this.ledger.read();
        round.proof = expected && !sameSyncRevision(pending, expected) ? null : { owner: this, binding: round.binding, pending, state, local };
    }
    /** Caller owns the lock; sidecar revision is accepted only after its successful commit/acknowledgement.
     * @param {Dict | undefined} round @param {boolean} [consume] */
    async reuseRound(round, consume = false) {
        const proof = round?.proof;
        if (!proof || proof.owner !== this || round?.active === false || round?.signal?.aborted || proof.binding !== round?.binding) return null;
        await assertSupportedDataVersion(this.storage);
        const pending = await this.ledger.read();
        if (!sameSyncRevision(pending, proof.pending) || Object.keys(pending.domains).length || this.notificationPending
            || await this.storage.get("mutation_journal") || await this.storage.get(this.journalKey)) { round.proof = null; return null; }
        if (consume) round.proof = null;
        return { pending, state: proof.state, local: proof.local, recovered: null };
    }
    /** Optimistic reconciliation: locks protect snapshot/commit, never the record traversal between them. */
    /** @param {{full?: boolean, work?: ComputationBudget, round?: Dict}} [options] */
    async flushPending({ full = false, work = new ComputationBudget({ diagnostics: this.deps.diagnostics }), round } = {}) {
        work = this.idleBudget(work);
        work.assertActive();
        if (full && round) {
            const reusable = await this.coordinator.runExclusive(() => this.reuseRound(round));
            if (reusable) return reusable.state;
        }
        if (this.reconciliation) { await this.reconciliation; work.assertActive(); if (!full) return this.read(); }
        const run = async () => {
            for (;;) {
                work.assertActive();
                const snapshot = await this.coordinator.runExclusive(async () => {
                    await assertSupportedDataVersion(this.storage);
                    await this.deps.recoverState?.();
                    const pending = await this.ledger.read();
                    if (!full && !Object.keys(pending.domains).length) { this.hasDeferred = false; return null; }
                    return this.captureReconciliation(full ? null : new Set(Object.keys(pending.domains)), pending);
                });
                if (!snapshot) return null;
                const result = await this.computeReconciliation(snapshot.state, snapshot.data, snapshot.pruned, snapshot.domains, work, snapshot.pending.lastPendingAt, snapshot.pending);
                work.assertActive();
                const committed = await this.coordinator.runExclusive(async () => {
                    const current = await this.ledger.read(), before = snapshot.pending;
                    if (!sameSyncRevision(current, before)) return false;
                    work.assertActive();
                    if (result.changed || snapshot.eligibilityChanged) await this.writeWithoutLock(result.state);
                    await this.acknowledgeReconciliation(before, result.state, snapshot.domains);
                    if (full) await this.rememberRound(round, result.state, snapshot.data);
                    return true;
                });
                if (!committed) continue;
                this.dispatchEvent(new Event("changes"));
                return result.state;
            }
        };
        const promise = run(); this.reconciliation = promise;
        try { return await promise; }
        catch (error) { if (/** @type {any} */ (error)?.name !== "AbortError") this.error = "业务数据已保存，同步进度待修复；稍后将重新核对完整数据"; throw error; }
        finally { if (this.reconciliation === promise) this.reconciliation = null; }
    }
    /** Remote application has a dedicated roll-forward journal; no full import or operation replay. @param {Dict[]} remote @param {string} binding @param {() => Promise<void>} assertCurrent @param {Dict} [confirmed] @param {any} [options] */
    async merge(remote, binding, assertCurrent, confirmed = {}, options = {}) {
        const work = this.idleBudget(new ComputationBudget({ diagnostics: this.deps.diagnostics, ...options }));
        const round = options.round;
        let changed = false;
        /** @type {string[]} */ let carNums = [];
        await this.flushPending({ full: true, work, round });
        for (;;) {
            const snapshot = await this.coordinator.runExclusive(async () => {
                const reusable = await this.reuseRound(round, true);
                if (reusable) return reusable;
                const recovered = await this.recoverWithoutLock(), pending = await this.ledger.read();
                if (Object.keys(pending.domains).length) return null;
                const [state, local] = await Promise.all([this.readForRound(pending), this.readData()]);
                return { recovered, pending, state, local };
            });
            if (!snapshot) { await this.flushPending({ full: true, work, round }); continue; }
            const { local, recovered } = snapshot, snapshotGeneration = this.snapshots.generation;
            let state = snapshot.state;
            const previousState = { ...state, confirmed: { ...state.confirmed }, model: { ...state.model, frontiers: { ...state.model.frontiers } } };
            await assertCurrent();
            const first = !state.joined || state.binding !== binding;
            const verified = this.snapshots.verified, now = this.deps.clock?.() ?? Date.now();
            // A process-local proof only: every check still repairs missed local writes.
            // Any model/data change, restart, recovery or maintenance boundary falls back.
            if (!first && !remote.length && !recovered && !this.notificationPending && !state.pending && state.retentionPolicyInitialized
                && verified?.binding === binding && now < verified.maintenanceAt) {
                const proofKey = JSON.stringify([snapshot.pending.generation, snapshot.pending.metadataRevision, snapshot.pending.epoch, snapshot.pending.replicaId, binding]);
                if (await this.computeJob("verified", { proofKey, model: state.model, data: local, eligible: state.undoEligible, verified }, work)) {
                    await this.coordinator.runExclusive(() => this.rememberRound(round, state, local, snapshot.pending));
                    return;
                }
            }
            if (first) {
                if (state.binding && state.binding !== binding) state = { ...state, replicaId: crypto.randomUUID(), seq: 0, counter: 0, pending: null, confirmed: {}, known: {}, deleting: [], model: emptySyncModel(), shadow: {}, joined: false };
            }
            let cloud = emptySyncModel();
            for (const model of remote) cloud = await this.computeJob("join", { left: cloud, right: model }, work);
            if (first) {
                const localProjection = await this.computeJob("project", { data: local, frontiers: cloud.frontiers }, work);
                const before = await visibleSyncRecordsAsync(cloud, work), combined = { ...before };
                for (const [key, fields] of Object.entries(localProjection)) {
                    if (!Object.hasOwn(cloud.records, key)) combined[key] = fields;
                    else if (before[key]) {
                        const added = Object.entries(/** @type {Dict} */ (fields)).filter(([name]) =>
                            (name.startsWith("f:") || name.startsWith("video:")) && !Object.hasOwn(cloud.records[key].fields, name));
                        if (added.length) combined[key] = { ...before[key], ...Object.fromEntries(added) };
                    }
                }
                // A snapshot with no business records still identifies an old
                // library. Missing old policy means 10/30, not this device's UI defaults.
                const existingLibrary = remote.length > 0 || Object.keys(confirmed).length > 0;
                const policy = withSyncRetentionDefaults(existingLibrary ? {} : local.setting, existingLibrary);
                for (const key of Object.keys(SYNC_LEGACY_DEFAULTS)) if (!Object.hasOwn(cloud.records, `setting/${key}`)) combined[`setting/${key}`] = { value: policy[key] };
                state.counter = Math.max(state.counter, (await maximumClockAsync(cloud, work))) + 1;
                state.model = (await versionSyncDiffAsync(cloud, before, combined, [state.counter, state.replicaId], work)).model;
                state.joined = true; state.binding = binding; state.dirty = true; state.localRevision = (state.localRevision || 0) + 1;
                state.dirtySinceAt = (this.deps.clock?.() ?? Date.now()) - 30000;
                state.lastLocalChangeAt = this.deps.clock?.() ?? Date.now();
            } else if (remote.length) state.model = await this.computeJob("join", { left: state.model, right: cloud }, work);
            else state.model = { ...state.model, frontiers: { ...state.model.frontiers, activity_log: state.model.frontiers.activity_log || "", offline_history: state.model.frontiers.offline_history || "" } };
            if (!first && !state.retentionPolicyInitialized) {
                const before = await visibleSyncRecordsAsync(state.model, work), after = { ...before };
                for (const [key, value] of Object.entries(SYNC_LEGACY_DEFAULTS)) if (!Object.hasOwn(state.model.records, `setting/${key}`)) after[`setting/${key}`] = { value };
                const clock = Math.max(state.counter, (await maximumClockAsync(state.model, work))) + 1;
                const difference = (await versionSyncDiffAsync(state.model, before, after, [clock, state.replicaId], work));
                if (difference.changed) {
                    state.model = difference.model; state.counter = clock; state.dirty = true;
                    state.localRevision = (state.localRevision || 0) + 1;
                    state.dirtySinceAt ||= (this.deps.clock?.() ?? Date.now()) - 30000;
                    state.lastLocalChangeAt = this.deps.clock?.() ?? Date.now();
                }
            }
            state.retentionPolicyInitialized = true;
            (await validateSyncStateAsync(state.model, this.deps.validateSetting, work));
            if (await needsHistoryPruneAsync(state.model, work)) state.model = (await pruneSyncHistoryAsync({ records: { ...state.model.records }, frontiers: { ...state.model.frontiers } }, local, this.deps.clock?.() ?? Date.now(), work));
            state.counter = Math.max(state.counter, (await maximumClockAsync(state.model, work)));
            Object.assign(state.confirmed, confirmed);
            if (remote.length && options.lastSuccessAt !== undefined) state.lastSuccessAt = options.lastSuccessAt;
            const undoEligible = this.deps.primary ? [...this.deps.primary.eligible] : state.undoEligible;
            const after = await this.computeJob("materialize", { model: state.model, local, undoEligible }, work);
            const beforeCars = await syncRecordMapAsync(local.car_list, "carNum", work);
            const afterCars = await syncRecordMapAsync(after.car_list, "carNum", work);
            carNums = [...new Set([...beforeCars.keys(), ...afterCars.keys()])].filter(id => beforeCars.get(id) !== afterCars.get(id));
            const ratingKeys = new Set([...Object.keys(local.personal_ratings), ...Object.keys(after.personal_ratings)]);
            const changedRatings = [];
            for (const key of ratingKeys) if (!(await equalSyncValuesAsync(local.personal_ratings[key], after.personal_ratings[key], work))) changedRatings.push(key);
            carNums = [...new Set([...carNums, ...changedRatings])];
            state.shadow = await this.computeJob("project", { data: after, frontiers: state.model.frontiers }, work);
            state.layout = syncLayout(after.setting);
            const domains = /** @type {string[]} */ ([]);
            for (const key of SYNC_DOMAINS) {
                if (!(await equalSyncValuesAsync(local[key], after[key], work))) domains.push(key);
            }
            const changedNames = await changedSyncKeysAsync(local.setting, after.setting, work);
            if (domains.includes("activity_log")) {
                const oldEntries = await syncRecordMapAsync(local.activity_log.entries || [], "id", work);
                const newEntries = await syncRecordMapAsync(after.activity_log.entries || [], "id", work);
                const changedIds = new Set([...oldEntries.keys(), ...newEntries.keys()].filter(id => oldEntries.get(id) !== newEntries.get(id)));
                const affected = [...local.activity_log.entries, ...after.activity_log.entries].filter((/** @type {any} */ entry) => changedIds.has(entry.id));
                carNums = [...new Set([...carNums, ...affected.flatMap((/** @type {any} */ entry) => (entry.changes || []).map((/** @type {any} */ change) => change.carNum).filter(Boolean))])];
            }
            changed = domains.length > 0;
            // Even an unchanged materialization may advance deletion/field versions.
            const metadataChanged = !(await equalSyncValuesAsync(previousState, state, work));
            // A fresh account probe belongs outside the business lock. Revalidate the
            // ledger after the probe, before saving a recovery point or a merge journal.
            if (changed || first) await options.beforeCommit?.();
            const committed = await this.coordinator.runExclusive(async () => {
                const current = await this.ledger.read(), before = snapshot.pending;
                if (!sameSyncRevision(current, before)) return false;
                await assertCurrent();
                if (first) await createPortableSnapshot(this.storage, "多端同步接入前", "sync-join");
                if (changed) {
                    if (!first && new Set(local.blacklist_car_list.map((/** @type {any} */ item) => normalizeCarNum(item.carNum))).size < local.blacklist_car_list.length) await createPortableSnapshot(this.storage, "同步屏蔽影片整理前", "sync-repair");
                    const pending = await this.storage.get(this.journalKey);
                    const journal = { schema: 1, dataVersion: CURRENT_DATA_VERSION, state: "prepared", after, afterState: state, binding, notificationId: crypto.randomUUID(), carNums: [...new Set([...(pending?.carNums || []), ...carNums])],
                        ...(pending && !Array.isArray(pending.domains) ? {} : { domains: [...new Set([...(pending?.domains || []), ...domains])], changedNames: [...new Set([...(pending?.changedNames || []), ...changedNames])] }) };
                    await assertCurrent();
                    await this.storage.set(this.journalKey, journal);
                    await this.recoverWithoutLock();
                } else if (metadataChanged) {
                    await assertCurrent();
                    await this.writeWithoutLock(state);
                }
                await this.rememberRound(round, state, after);
                return true;
            });
            if (!committed) { await this.flushPending({ full: true, work, round }); continue; }
            let maintenanceAt = Infinity;
            if ((after.activity_log.entries || []).length > 1000) for (const entry of after.activity_log.entries) {
                const due = Date.parse(entry.createdAt) + 30 * 86400000 + 1;
                if (due > now) maintenanceAt = Math.min(maintenanceAt, due);
            }
            if (snapshotGeneration === this.snapshots.generation) {
                this.snapshots.verified = { model: state.model, data: after, eligibility: state.undoEligible, binding, maintenanceAt };
            }
            break;
        }
        await this.flushAppliedNotifications();
    }
    /** @param {string[]} carNums @param {{notificationId?: string, domains?: string[], changedNames?: string[]}} [notice] */
    async notifyApplied(carNums, notice = {}) {
        let failed = false;
        if (!notice.domains || notice.domains.includes("setting")) try { await this.deps.settings?.refresh(); } catch { failed = true; }
        for (const type of ["car-state-changed", "personal-rating-changed", "actress-changed", "new-video-changed", "blacklist-rules-changed", "filter-rules-changed", "offline-history-changed", "activity-log-changed", "settings-changed"]) {
            const eventDomains = /** @type {Record<string, string[]>} */ ({
                "car-state-changed": ["car_list", "activity_log"], "actress-changed": ["favorite_actresses"],
                "personal-rating-changed": ["personal_ratings"],
                "new-video-changed": ["favorite_actresses", "new_video_decisions"],
                "blacklist-rules-changed": ["blacklist", "blacklist_car_list"],
                "filter-rules-changed": ["filter_keyword_title", "filter_keyword_review"],
                "offline-history-changed": ["offline_history"], "activity-log-changed": ["activity_log"], "settings-changed": ["setting"],
            });
            if (notice.domains && !eventDomains[type].some(domain => notice.domains?.includes(domain))) continue;
            try { await this.deps.events?.emit(type, { source: "remote-sync", scope: notice.domains ? "items" : "all", carNums, notificationId: notice.notificationId, changedDomains: notice.domains, changedNames: notice.changedNames }); } catch { failed = true; }
        }
        if (failed) throw new Error("同步界面刷新尚未完成");
    }
}
