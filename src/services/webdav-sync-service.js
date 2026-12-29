// @ts-check

import { offlineForSettings } from "./offline-service.js";
import { One115SyncService } from "./one115-sync-service.js";
import { ComputationBudget } from "../core/cooperative-work.js";
import { previewUndoReset } from "../core/atomic-import.js";
import { stringifySyncDataAsync } from "../core/webdav-sync-model.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";
import { CURRENT_DATA_VERSION } from "../core/constants.js";
import { encryptPortableBackup, decryptPortableBackup } from "../core/credential-crypto.js";
import { SYNC_FOLDER, parseSyncFileName, retainedSyncFiles, syncFileName, syncHash, syncJson, validateSyncEnvelopeAsync, materializeSyncData, syncLayout, syncRetention, withSyncRetentionDefaults } from "../core/webdav-sync-model.js";
import { nextSyncDelay, syncPublishDueAt } from "./webdav-sync-scheduling.js";

const RETRIES = [1, 2, 4, 8, 16, 30];
const RECOVERY_PREVIEW_TTL_MS = 10 * 60 * 1000;
/** @param {any} error */
const requiresPause = error => [401, 403].includes(Number(error?.details?.status)) || ["SYNC_FUTURE_VERSION", "SYNC_PROFILE_CONFLICT"].includes(error?.code);
/** @param {any} error */
const isCancelled = error => error?.name === "AbortError" || error?.code === "ABORTED";
export const SYNC_NETWORK_LOCK = "jhs_webdav_sync_network_v1";
/** @typedef {import("../contracts/webdav-sync.js").WebDavSync} WebDavSync */
/** Page-owned transport. Immutable replica snapshots require no cross-device lock or CAS.
 * @implements {WebDavSync}
 */
class SnapshotSyncService extends EventTarget {
    /** @param {any} profile */
    configured(profile) { return this.deps.transport ? !!profile.binding : !!(profile.url && profile.username && profile.password); }

    /** @param {any} dependencies */
    constructor(dependencies) {
        super(); this.deps = dependencies; this.window = dependencies.window ?? globalThis.window; this.clock = dependencies.clock ?? (() => Date.now());
        this.locks = dependencies.locks === undefined ? globalThis.navigator?.locks : dependencies.locks;
        this.running = false; this.suspended = false; this.rerun = false; this.timer = 0; this.message = ""; this.nextDueAt = 0; this.scheduleGeneration = 0;
        this.needsReconcile = true; this.waitingForBackground = false; this.manualRequested = false;
        this.storePreparedAtStartup = false;
        /** @type {LifecycleScope | null} */ this.operation = null;
        /** @type {LifecycleScope | null} */ this.owner = null;
        /** @type {(EventTarget & {hidden: boolean}) | null} */ this.document = null;
        /** @type {Map<string, {id: string, name: string, layout: boolean, selection: {data: boolean, preferences: boolean}, preview: {envelope: any, revision: string, local: any}, expiresAt: number}>} */
        this.recoveryPreviews = new Map();
    }
    async initializeStoreWithoutLock() {
        await this.deps.store.initializeWithoutLock();
        this.storePreparedAtStartup = true;
    }
    async initialize() {
        await this.deps.preferences?.migrate();
        if (this.storePreparedAtStartup) this.storePreparedAtStartup = false;
        else await this.deps.store.initialize();
    }
    /** @param {LifecycleScope} scope @param {EventTarget & {hidden: boolean}} document @param {() => boolean} [canRun] */
    start(scope, document, canRun) {
        this.owner = scope; this.document = document; this.deps.store.enabled = true;
        this.canRun = canRun;
        this.deps.shared.watch(scope);
        scope.listen(this.deps.shared, "changed", () => { this.cancel(); this.rerun = true; this.schedule(0); });
        scope.listen(this.deps.store, "changes", () => { void this.reschedule(); });
        scope.listen(this.window, "pagehide", () => { this.suspended = true; this.cancel(); });
        scope.listen(this.window, "pageshow", () => { this.suspended = false; this.schedule(0, true); });
        scope.listen(this.window, "online", () => this.schedule(0, true));
        scope.listen(document, "visibilitychange", () => { if (!document.hidden) this.schedule(0, true); });
        scope.addCleanup(() => { this.suspended = true; this.cancel(); this.recoveryPreviews.clear(); this.deps.store.enabled = false; });
        this.schedule(1000);
    }
    notify() { this.dispatchEvent(new Event("status")); }
    cancel() {
        this.scheduleGeneration++; this.window?.clearTimeout(this.timer); this.timer = 0; this.nextDueAt = 0;
        this.operation?.dispose();
        if (!this.deps.transport) this.deps.computation?.cancel?.();
        this.deps.store.releaseSnapshots?.();
    }
    /** @param {number} delay @param {boolean} [force] @param {boolean} [manual] */
    schedule(delay, force = false, manual = false) {
        if (this.suspended || this.owner?.disposed || this.canRun?.() === false) return;
        this.scheduleGeneration++;
        this.window?.clearTimeout(this.timer); this.nextDueAt = this.clock() + delay;
        this.timer = this.window?.setTimeout(() => { this.timer = 0; void (manual ? this.check() : this.check(force ? { scheduled: true, force: true } : { scheduled: true })); }, delay) ?? 0;
    }
    /** Re-read shared deadlines without holding the business lock while waiting for network. @param {boolean} [lockMiss] */
    async reschedule(lockMiss = false) {
        const generation = ++this.scheduleGeneration;
        let delay = this.document?.hidden ? 120000 : 30000;
        try {
            const state = await (this.deps.store.readMetadata?.() ?? this.deps.store.read()), snapshot = await this.deps.shared.snapshot();
            const locallyPaused = await this.deps.shared.paused();
            if (generation !== this.scheduleGeneration || this.suspended || this.owner?.disposed) return;
            const profile = snapshot.profile;
            const next = locallyPaused ? null : this.configured(profile) && this.locks?.request
                ? nextSyncDelay(state, this.clock(), !!this.document?.hidden, snapshot.revision, lockMiss) : delay;
            if (next == null) { this.window?.clearTimeout(this.timer); this.timer = 0; this.nextDueAt = 0; return; }
            delay = next;
        } catch { /* Local storage/profile errors retain a bounded retry without network. */ }
        if (generation === this.scheduleGeneration) this.schedule(delay);
    }
    async getStatus() {
        const state = await (this.deps.store.readMetadata?.() ?? this.deps.store.read());
        let configured = false, profileMessage = "", profileConflict = false;
        try { const { profile } = await this.deps.shared.snapshot(); configured = this.configured(profile); } catch (error) { profileMessage = /** @type {Error} */ (error).message; profileConflict = /** @type {any} */ (error).code === "SYNC_PROFILE_CONFLICT"; }
        const locallyPaused = await this.deps.shared.paused();
        const settings = this.deps.settings.snapshot();
        const existingLibrary = state.joined || Object.keys(state.confirmed || {}).length > 0;
        const retention = syncRetention(withSyncRetentionDefaults(settings, existingLibrary));
        const legacyRetention = existingLibrary && ["webDavSyncKeepCount", "webDavSyncHistoryDays"].some(key => !Object.hasOwn(settings, key));
        return { configured, profileConflict, retention, legacyRetention, busy: this.running, enabled: configured && !locallyPaused, paused: locallyPaused || state.paused, lastSuccessAt: state.lastSuccessAt, retryAt: state.retryAt, cleanupError: state.cleanupError, nextDueAt: this.nextDueAt, pendingChanges: Math.max(state.dirty || state.pending ? 1 : 0, (state.localRevision || 0) - (state.publishedRevision || 0)), message: profileMessage || this.deps.store.error || this.deps.store.notificationError || this.message || state.error || (!configured ? "保存有效 WebDAV 连接后将自动接入同步" : ""), replicas: Object.keys(state.confirmed || {}).length };
    }
    /** Explicit retry is not an opt-in upload or a second backup engine. */
    async enable() { return this.retry(); }
    async retry() { await this.deps.store.update((/** @type {any} */ state) => { state.paused = false; state.retryAt = 0; state.cleanupRetryAt = 0; state.error = ""; }); await this.check(); }
    /** @param {boolean} paused */
    async pause(paused) { await this.deps.shared.setPaused(paused); if (!paused) await this.retry(); }
    /** @param {any} scope @param {string} revision */
    async assertConnectionCurrent(scope, revision) {
        scope.assertActive();
        if ((await this.deps.shared.snapshot()).revision !== revision) throw new DOMException("同步连接已变更", "AbortError");
        scope.assertActive();
    }
    /** Automatic work also respects pause; explicit recovery keeps its own lifecycle. @param {any} scope @param {string} revision */
    async assertCurrent(scope, revision) {
        await this.assertConnectionCurrent(scope, revision);
        if (await this.deps.shared.paused()) throw new DOMException("自动同步已暂停", "AbortError");
        scope.assertActive();
    }
    /** @param {import("../contracts/webdav-sync.js").SyncCheckOptions} [options] */
    async check(options = {}) {
        if (this.suspended || this.owner?.disposed || this.canRun?.() === false) return;
        if (this.running) {
            if (!options.scheduled) {
                this.manualRequested = true;
                if (this.waitingForBackground && this.operation) this.deps.backgroundWork?.expedite(this.operation.signal);
            }
            this.rerun = true; return;
        }
        this.running = true; this.rerun = false; this.message = ""; this.manualRequested = !options.scheduled;
        const scope = new LifecycleScope("webdav-sync"); this.operation = scope;
        /** @type {any} */ const round = { active: true, signal: scope.signal, binding: "", proof: null };
        let revision = "", lockMiss = false;
        this.notify();
        try {
            if (options.scheduled && !this.manualRequested && this.deps.backgroundWork) {
                this.waitingForBackground = true;
                try { await this.deps.backgroundWork.waitForTurn({ signal: scope.signal, allowHidden: true }); }
                finally { this.waitingForBackground = false; }
            }
            scope.assertActive();
            await (this.deps.store.ensureInitialized?.() ?? this.deps.store.initialize());
            await this.deps.shared.migrate();
            const snapshot = await this.deps.shared.snapshot(), profile = snapshot.profile; revision = snapshot.revision;
            if (!this.configured(profile) || await this.deps.shared.paused()) return;
            if (!this.locks?.request) { this.message = "当前浏览器不支持可靠的同源互斥，自动同步已暂停"; return; }
            const current = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
            if (current.paused && current.errorRevision === revision || current.retryAt > this.clock() && current.errorRevision === revision) return;
            await this.locks.request(SYNC_NETWORK_LOCK, { ifAvailable: true }, async (/** @type {any} */ lock) => {
                if (!lock) { lockMiss = true; return; }
                await this.assertCurrent(scope, revision);
                const binding = this.deps.transport ? profile.binding : await syncHash(JSON.stringify([profile.url, profile.username]));
                round.binding = binding;
                // The same origin shares one poll window even when tabs wake at
                // different times. Local edits and explicit checks can run sooner.
                let latest = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
                if (this.deps.transport && latest.binding && latest.binding !== binding && latest.pending) {
                    throw Object.assign(new Error("原 115 账号还有待上传快照，请切回原账号"), { code: "AUTH_REQUIRED" });
                }
                const now = this.clock();
                if (latest.errorRevision === revision && (latest.paused || latest.retryAt > now)) return;
                // A reopened page repairs the previous page's metadata crash gap
                // before deciding whether another tab already polled recently.
                if (this.needsReconcile || this.deps.store.error) {
                    latest = await this.deps.store.flushPending({ full: true, work: new ComputationBudget({ signal: scope.signal, diagnostics: this.deps.diagnostics }), round });
                    this.needsReconcile = false;
                }
                if (options.scheduled && !this.manualRequested && !options.force && (nextSyncDelay(latest, now, !!this.document?.hidden, revision) ?? Infinity) > 0) return;
                if (!this.deps.transport) this.deps.urlPolicy?.authorizeLocalOrigin(new URL(profile.url).origin);
                /** @type {import("../contracts/snapshot-transport.js").SnapshotTransport} */
                const client = this.deps.transport
                    ? this.deps.transport(profile, scope, () => this.assertCurrent(scope, revision))
                    : this.deps.webdav.createClient(profile, { scope });
                await client.ensureFolder(SYNC_FOLDER);
                const files = await client.listSyncFiles();
                const remote = await this.pull(client, files, scope, revision, binding);
                await client.verifyAccount?.();
                await this.deps.store.merge(remote.models, binding, () => this.assertCurrent(scope, revision), remote.confirmed, {
                    signal: scope.signal, round, lastSuccessAt: remote.models.length ? this.clock() : undefined,
                    ...(client.verifyAccount && { beforeCommit: () => client.verifyAccount?.() }),
                });
                let state = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
                let published = false;
                if ((state.dirty || state.pending) && (!options.scheduled || this.manualRequested || options.force || syncPublishDueAt(state, this.clock()) <= this.clock())) {
                    if (!state.pending) await this.preparePending(scope, revision, round);
                    await this.publish(client, scope, revision);
                    published = true;
                    state = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
                }
                if ((published || state.cleanupError || state.deleting?.length) && !(state.cleanupRetryAt > this.clock())) await this.attemptCleanup(client, scope, revision);
                await this.assertCurrent(scope, revision);
                if (this.deps.store.recordCheck) {
                    const checkedAt = this.clock();
                    await this.deps.store.recordCheck(revision, checkedAt, checkedAt + (this.document?.hidden ? 120000 : 30000), () => this.assertCurrent(scope, revision));
                } else await this.deps.store.update(async (/** @type {any} */ value) => {
                    await this.assertCurrent(scope, revision);
                    value.retryAt = 0; value.failures = 0; value.error = ""; value.paused = false;
                    value.checkedRevision = revision; value.lastCheckAt = this.clock(); value.nextCheckAt = value.lastCheckAt + (this.document?.hidden ? 120000 : 30000);
                });
            });
        } catch (error) {
            const failure = /** @type {any} */ (error);
            if (!scope.disposed && !isCancelled(failure)) {
                if (this.deps.onAccountChanged && (failure.code === "AUTH_REQUIRED" || failure.details?.cleanupAccountChanged)) {
                    await this.deps.onAccountChanged();
                    return;
                }
                const paused = requiresPause(failure);
                this.message = paused ? `同步已暂停：${failure.message || "请检查连接与权限"}` : `同步未完成，将自动重试：${failure.message || "请检查网络"}`;
                try { await this.deps.store.update(async (/** @type {any} */ state) => { scope.assertActive(); if (revision) await this.assertConnectionCurrent(scope, revision); state.failures++; state.error = this.message; state.errorRevision = revision; state.paused = paused; state.retryAt = this.clock() + RETRIES[Math.min(state.failures - 1, RETRIES.length - 1)] * 60000; }); }
                catch { this.message = this.deps.store.error || "同步状态无法持久化，已保留业务数据并暂停本轮同步"; }
            }
        } finally {
            round.active = false; round.proof = null;
            scope.dispose(); if (this.operation === scope) this.operation = null; this.running = false;
            this.notify();
            if (this.rerun) this.schedule(0, false, this.manualRequested);
            else await this.reschedule(lockMiss);
        }
    }
    /** @param {any} client @param {any[]} files @param {any} scope @param {string} revision @param {string} binding */
    async pull(client, files, scope, revision, binding) {
        const state = await (this.deps.store.readForRound?.() ?? this.deps.store.read()), confirmed = state.binding === binding ? state.confirmed : {};
        /** @type {Map<string, any>} */ const newest = new Map();
        for (const file of files) {
            if (file.schema !== 1) throw Object.assign(new Error("同步目录含更新协议，请更新 JHS"), { code: "SYNC_FUTURE_VERSION" });
            const old = newest.get(file.replicaId);
            if (old?.seq === file.seq && old.name !== file.name) throw new Error("同一副本序号存在不同快照，已保留文件等待处理");
            if (!old || file.seq > old.seq) newest.set(file.replicaId, file);
        }
        /** @type {any[]} */ const models = [];
        /** @type {Record<string, any>} */ const updates = {};
        for (const id of new Set([...Object.keys(confirmed), ...newest.keys()])) {
            const cached = confirmed[id], file = newest.get(id);
            if (cached && (!file || file.seq < cached.seq || file.seq === cached.seq && file.name !== cached.name)) throw new Error("同步目录暂未列出已确认版本，保留当前数据并稍后重试");
            if (cached && file.seq === cached.seq) continue;
            const envelope = await this.readEnvelope(client, file, scope);
            await this.assertCurrent(scope, revision);
            models.push(envelope.state); updates[id] = { seq: file.seq, name: file.name };
        }
        return { models, confirmed: { ...confirmed, ...updates } };
    }
    /** @param {string} content @param {ComputationBudget} work */
    async parseEnvelopeContent(content, work) {
        const text = await decryptPortableBackup(content, work);
        return this.deps.computation?.run("parse", text, { signal: work.signal, work }) ?? JSON.parse(text);
    }
    /** @param {any} client @param {any} file @param {any} [scope] */
    async readEnvelope(client, file, scope = this.operation) {
        if (file.schema !== 1) throw Object.assign(new Error("同步数据来自不支持的协议，请更新 JHS"), { code: "SYNC_FUTURE_VERSION" });
        const content = await client.readSyncFile(file.name);
        if (await syncHash(content) !== file.hash) throw new Error("同步快照哈希不一致，未应用或清理任何数据");
        const work = new ComputationBudget({ signal: scope?.signal, diagnostics: this.deps.diagnostics });
        const envelope = await validateSyncEnvelopeAsync(await this.parseEnvelopeContent(content, work), this.deps.validateSetting, work);
        if (envelope.replicaId !== file.replicaId || envelope.seq !== file.seq || envelope.createdAt !== file.createdAt) throw new Error("同步文件名与内容不一致");
        return envelope;
    }
    /** @param {any} scope @param {string} revision @param {any} [round] */
    async preparePending(scope, revision, round) {
        const state = await this.deps.store.flushPending({ full: true, work: new ComputationBudget({ signal: scope.signal, diagnostics: this.deps.diagnostics }), round });
        await this.assertCurrent(scope, revision);
        const seq = state.seq + 1, createdAt = new Date(this.clock()).toISOString();
        const envelope = { schema: 1, dataVersion: CURRENT_DATA_VERSION, replicaId: state.replicaId, seq, createdAt, state: state.model, recovery: { layout: state.layout } };
        const work = new ComputationBudget({ signal: scope.signal, diagnostics: this.deps.diagnostics });
        const content = await encryptPortableBackup(await (this.deps.computation?.run("stringify", envelope, { signal: scope.signal, work }) ?? stringifySyncDataAsync(envelope, work)), work), hash = await syncHash(content);
        if (this.deps.maxSnapshotBytes && content.length > this.deps.maxSnapshotBytes) throw new Error("115 同步快照超过 10 MiB");
        const pending = { name: syncFileName(state.replicaId, seq, createdAt, hash), content, hash, seq, coveredRevision: state.localRevision || 0, createdAt };
        await this.assertCurrent(scope, revision);
        await this.deps.store.update(async (/** @type {any} */ value) => {
            await this.assertCurrent(scope, revision); if (value.pending || value.replicaId !== state.replicaId || value.binding !== state.binding) throw new DOMException("同步快照已失效", "AbortError");
            value.seq = seq; value.pending = pending;
        });
    }
    /** @param {any} client @param {any} scope @param {string} revision */
    async publish(client, scope, revision) {
        const state = await (this.deps.store.readForRound?.() ?? this.deps.store.read()), pending = state.pending;
        await this.assertCurrent(scope, revision);
        if (this.deps.transport) {
            const file = parseSyncFileName(pending.name);
            if (file?.schema !== 1 || file.replicaId !== state.replicaId || file.seq !== pending.seq ||
                file.hash !== pending.hash || await syncHash(pending.content) !== pending.hash) throw new Error("115 待上传快照校验失败");
        }
        const existing = await client.readSyncFile(pending.name, true);
        if (existing == null) await client.writeSyncFile(pending.name, pending.content);
        else if (await syncHash(existing) !== pending.hash) throw new Error("不可变同步文件发生冲突，拒绝覆盖");
        await this.assertCurrent(scope, revision);
        await this.readEnvelope(client, parseSyncFileName(pending.name), scope);
        await client.verifyAccount?.();
        const listed = await client.listSyncFiles();
        if (!listed.some((/** @type {any} */ file) => file.name === pending.name)) throw new Error("快照已上传，等待目录列出确认");
        await this.assertCurrent(scope, revision);
        await this.deps.store.update(async (/** @type {any} */ value) => {
            await this.assertCurrent(scope, revision); if (value.pending?.name !== pending.name) throw new DOMException("上传确认已失效", "AbortError");
            value.publishedRevision = Math.max(value.publishedRevision || 0, pending.coveredRevision);
            value.dirty = (value.localRevision || 0) > value.publishedRevision;
            value.known[pending.name] = pending.hash;
            value.confirmed[value.replicaId] = { seq: pending.seq, name: pending.name };
            value.lastSuccessAt = this.clock();
            value.pending = null;
            if (!value.dirty) { value.dirtySinceAt = 0; value.lastLocalChangeAt = 0; }
        });
    }
    /** Ordinary cleanup retries are independent of publishing; fatal errors use the common pause path. @param {any} client @param {any} scope @param {string} revision */
    async attemptCleanup(client, scope, revision) {
        try { await this.cleanup(client, scope, revision); return true; }
        catch (error) {
            const cause = /** @type {any} */ (error);
            if (scope.disposed || isCancelled(error) || this.deps.transport &&
                (cause.code === "AUTH_REQUIRED" || cause.details?.cleanupAccountChanged)) throw error;
            await this.assertCurrent(scope, revision);
            await this.deps.store.update(async (/** @type {any} */ value) => {
                await this.assertCurrent(scope, revision);
                value.cleanupError = "同步已成功，历史文件清理未完成，将在后续同步重试";
                if (!requiresPause(error)) {
                    value.cleanupFailures = (value.cleanupFailures || 0) + 1;
                    value.cleanupRetryAt = this.clock() + RETRIES[Math.min(value.cleanupFailures - 1, RETRIES.length - 1)] * 60000;
                }
            });
            if (requiresPause(error)) throw error;
            return false;
        }
    }
    /** @param {any[]} files @param {any} state */
    assertCleanupListing(files, state) {
        if (files.some(file => file.schema !== 1)) throw Object.assign(new Error("同步目录含更新协议，请更新 JHS"), { code: "SYNC_FUTURE_VERSION" });
        for (const [id, confirmed] of Object.entries(/** @type {Record<string, any>} */ (state.confirmed))) if (!files.some(file => file.replicaId === id && (file.seq > confirmed.seq || file.seq === confirmed.seq && file.name === confirmed.name))) throw new Error("目录确认中，暂停清理");
    }
    /** @param {any} client @param {any} scope @param {string} revision */
    async cleanup(client, scope, revision) {
        const files = await client.listSyncFiles(), state = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
        this.assertCleanupListing(files, state);
        const { count, days } = syncRetention((await this.deps.store.readData(["setting"])).setting);
        const keep = retainedSyncFiles(files, state.replicaId, count, days, this.clock());
        const remove = new Set([...(state.deleting || []), ...files.filter((/** @type {any} */ file) => file.replicaId === state.replicaId && !keep.has(file.name)).map((/** @type {any} */ file) => file.name)]);
        for (const name of remove) {
            const file = parseSyncFileName(name);
            if (!file || file.replicaId !== state.replicaId || this.deps.transport && state.known?.[name] !== file.hash) continue;
            if (keep.has(name)) {
                await this.deps.store.update(async (/** @type {any} */ value) => { await this.assertCurrent(scope, revision); value.deleting = value.deleting.filter((/** @type {string} */ item) => item !== name); });
                continue;
            }
            await this.assertCurrent(scope, revision);
            const content = await client.readSyncFile(name, true);
            if (content != null) {
                await this.readEnvelope(client, file, scope);
                await this.deps.store.update(async (/** @type {any} */ value) => { await this.assertCurrent(scope, revision); if (!value.deleting.includes(name)) value.deleting.push(name); });
                const latestFiles = await client.listSyncFiles(), latestState = await (this.deps.store.readForRound?.() ?? this.deps.store.read());
                this.assertCleanupListing(latestFiles, latestState);
                const retention = syncRetention((await this.deps.store.readData(["setting"])).setting);
                if (retainedSyncFiles(latestFiles, state.replicaId, retention.count, retention.days, this.clock()).has(name)) {
                    await this.deps.store.update(async (/** @type {any} */ value) => { await this.assertCurrent(scope, revision); value.deleting = value.deleting.filter((/** @type {string} */ item) => item !== name); });
                    continue;
                }
                await this.assertCurrent(scope, revision);
                await client.deleteSyncFile(name, state.replicaId);
                if (await client.readSyncFile(name, true) != null) throw new Error("历史文件删除尚未确认");
            }
            await this.deps.store.update(async (/** @type {any} */ value) => { await this.assertCurrent(scope, revision); value.deleting = value.deleting.filter((/** @type {string} */ item) => item !== name); delete value.known[name]; });
        }
        await this.deps.store.update(async (/** @type {any} */ value) => { await this.assertCurrent(scope, revision); value.cleanupError = ""; value.cleanupFailures = 0; value.cleanupRetryAt = 0; });
    }
    /** @param {any} [scope] */
    async listRecoveryFiles(scope = this.owner) {
        const { profile, revision } = await this.deps.shared.snapshot();
        const client = this.deps.webdav.createClient(profile, { scope });
        this.deps.urlPolicy?.authorizeLocalOrigin(new URL(profile.url).origin);
        const files = await client.listSyncFiles();
        if (scope) await this.assertConnectionCurrent(scope, revision);
        return files;
    }
    /** @param {string} name @param {any} scope */
    async recoveryEnvelope(name, scope) {
        const file = parseSyncFileName(name);
        if (!file) throw new Error("恢复文件名无效");
        const { profile, revision } = await this.deps.shared.snapshot();
        this.deps.urlPolicy?.authorizeLocalOrigin(new URL(profile.url).origin);
        const envelope = await this.readEnvelope(this.deps.webdav.createClient(profile, { scope }), file, scope);
        if (scope) await this.assertConnectionCurrent(scope, revision);
        return { envelope, revision };
    }
    /** @param {any} envelope @param {any} local @param {boolean} layout @param {{data?:boolean,preferences?:boolean}} selection */
    recoveryData(envelope, local, layout, selection) {
        const restored = materializeSyncData(envelope.state, local);
        /** @type {Record<string, any>} */ const data = { data_version: CURRENT_DATA_VERSION };
        if (selection.data) for (const key of Object.keys(restored)) if (key !== "setting") data[key] = restored[key];
        if (selection.preferences || layout) data.setting = selection.preferences ? withSyncRetentionDefaults(restored.setting, true) : { ...local.setting };
        if (layout) Object.assign(data.setting, syncLayout(envelope.recovery?.layout));
        return data;
    }
    /** @param {any} local @param {any} data */
    recoveryDiff(local, data) {
        const diff = this.deps.backup.diffData({ data_version: CURRENT_DATA_VERSION, ...local }, { ...local, ...data });
        return { ...diff, resetUndo: previewUndoReset(local, data) };
    }
    /** @param {number} [now] */
    pruneRecoveryPreviews(now = this.clock()) {
        for (const [id, session] of this.recoveryPreviews) {
            if (session.expiresAt <= now) this.recoveryPreviews.delete(id);
        }
    }
    /** Create a serializable recovery preview session for cross-process / extension messaging.
     * @param {string} name @param {boolean} [layout] @param {any} [scope] @param {{data?:boolean,preferences?:boolean}} [selection] */
    async createRecoveryPreview(name, layout = false, scope = this.owner, selection = { data: true, preferences: true }) {
        const normalizedSelection = { data: Boolean(selection?.data), preferences: Boolean(selection?.preferences) };
        const useLayout = Boolean(layout);
        if (!normalizedSelection.data && !normalizedSelection.preferences && !useLayout) throw new Error("请至少选择数据、偏好或布局中的一项");
        const { envelope, revision } = await this.recoveryEnvelope(name, scope);
        const local = await this.deps.store.readData();
        scope?.assertActive();
        const data = this.recoveryData(envelope, local, useLayout, normalizedSelection);
        const diff = this.recoveryDiff(local, data);
        const now = this.clock();
        this.pruneRecoveryPreviews(now);
        const previewId = globalThis.crypto?.randomUUID?.() || `preview_${now}_${Math.random().toString(36).slice(2, 10)}`;
        const expiresAt = now + RECOVERY_PREVIEW_TTL_MS;
        this.recoveryPreviews.set(previewId, {
            id: previewId,
            name,
            layout: useLayout,
            selection: normalizedSelection,
            preview: { envelope, revision, local },
            expiresAt,
        });
        return { previewId, diff, name, layout: useLayout, selection: normalizedSelection, expiresAt };
    }
    /** Apply a previously created recovery preview session.
     * @param {string} previewId @param {any} [scope] */
    async applyRecoveryPreview(previewId, scope = this.owner) {
        this.pruneRecoveryPreviews();
        const session = this.recoveryPreviews.get(previewId);
        if (!session) throw new Error("恢复预览已过期或已取消，请重新预览差异");
        this.recoveryPreviews.delete(previewId);
        await this.restore(session.name, session.layout, scope, session.selection, session.preview);
    }
    /** Cancel and discard a pending recovery preview session.
     * @param {string} previewId */
    cancelRecoveryPreview(previewId) {
        return this.recoveryPreviews.delete(previewId);
    }
    /** @param {string} name @param {boolean} layout @param {any} scope @param {{data?:boolean,preferences?:boolean}} selection */
    async previewRecovery(name, layout, scope, selection) {
        if (!selection.data && !selection.preferences && !layout) throw new Error("请至少选择数据、偏好或布局中的一项");
        const { envelope, revision } = await this.recoveryEnvelope(name, scope);
        const local = await this.deps.store.readData();
        scope?.assertActive();
        const data = this.recoveryData(envelope, local, layout, selection);
        const diff = this.recoveryDiff(local, data);
        return { diff, apply: (/** @type {any} */ previewScope) => this.restore(name, layout, previewScope, selection, { envelope, revision, local }) };
    }
    /** @param {string} name @param {boolean} [layout] @param {any} [scope] @param {{data?: boolean, preferences?: boolean}} [selection] @param {{envelope:any,revision:string,local:any}} [preview] */
    async restore(name, layout = false, scope = this.owner, selection = { data: true, preferences: true }, preview) {
        if (!selection.data && !selection.preferences && !layout) throw new Error("请至少选择数据、偏好或布局中的一项");
        const { envelope, revision } = preview ?? await this.recoveryEnvelope(name, scope);
        await this.deps.backup.importDataWithGuard({ data_version: CURRENT_DATA_VERSION }, {
            assertActive: () => this.assertConnectionCurrent(scope ?? { assertActive() {} }, revision),
            resetActressProfileBackfill: Boolean(selection.data),
            snapshotSource: "auto-restore",
            signal: scope?.signal,
            prepareData: async () => {
                const local = await this.deps.store.readData();
                const data = this.recoveryData(envelope, local, layout, selection);
                if (preview && Object.keys(data).some(key => key !== "data_version" && syncJson(local[key]) !== syncJson(preview.local[key]))) throw new Error("本地数据已更新，请重新预览差异");
                return data;
            },
        });
        await this.deps.store.flushPending({ full: true });
        this.schedule(0);
    }
}

/** The eager sync feature owns both independent page lifetimes. */
export class WebDavSyncService extends SnapshotSyncService {
    /** @type {One115SyncService | undefined} */ one115;
    attachOne115() {
        const offline = offlineForSettings.get(this.deps.settings);
        if (!this.one115 && offline && this.deps.store.deps) {
            this.one115 = new One115SyncService(this.deps, offline, options => new SnapshotSyncService(options));
        }
    }
    async initializeStoreWithoutLock() {
        this.attachOne115();
        if (this.one115 && await this.one115.store.storage.get(this.one115.store.journalKey)) await this.one115.store.recoverWithoutLock();
        await super.initializeStoreWithoutLock();
    }
    /** @param {LifecycleScope} scope @param {EventTarget & {hidden:boolean}} document @param {()=>boolean} [canRun] */
    start(scope, document, canRun) {
        this.attachOne115();
        super.start(scope, document, canRun);
        this.one115?.start(scope, document, canRun);
    }
}
