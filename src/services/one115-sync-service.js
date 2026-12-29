// @ts-check
import { WebDavSyncStore } from "../core/webdav-sync-store.js";
import { SYNC_FOLDER, parseSyncFileName, syncHash } from "../core/webdav-sync-model.js";

export const ONE115_SYNC_CONFIG = "jhs_one115_sync_config_v1";
export const ONE115_SYNC_KEYS = Object.freeze({
    stateKey: "jhs_one115_sync_state_v1", pendingKey: "jhs_one115_sync_pending_v1", journalKey: "jhs_one115_sync_journal_v1",
});

/** @param {any} offline @param {any} scope */
async function identity(offline, scope) {
    const { accountId } = await offline.getAccountIdentity("one115", { scope, force: true, sync: true });
    if (!/^[1-9]\d{0,39}$/.test(accountId)) throw new Error("请先登录 115");
    return { accountId, binding: await syncHash("one115:" + accountId) };
}

/** @typedef {import("../contracts/snapshot-transport.js").SnapshotTransport} SnapshotTransport */
/** @implements {SnapshotTransport} */
export class One115SnapshotTransport {
    /** @param {any} offline @param {string} binding @param {any} scope @param {()=>Promise<void>} assertCurrent */
    constructor(offline, binding, scope, assertCurrent) {
        this.offline = offline;
        this.binding = binding;
        this.options = { scope, accountId: "", assertCurrent };
        this.folder = "";
        /** @type {Map<string, import("../contracts/cloud-files.js").DirectoryEntry>} */
        this.entries = new Map();
        this.verified = new Map();
    }
    async verifyAccount() {
        await this.options.assertCurrent();
        const { accountId, binding } = await identity(this.offline, this.options.scope);
        if (binding !== this.binding) throw Object.assign(new Error("115 账号已切换，请重新开启同步"), { code: "AUTH_REQUIRED" });
        this.options.accountId = accountId;
        await this.options.assertCurrent();
    }
    /** @param {string} name */
    async ensureFolder(name) {
        if (name !== SYNC_FOLDER) throw new Error("115 同步目录无效");
        await this.verifyAccount();
        this.folder = await this.offline.syncDirectory(this.options);
    }
    async listSyncFiles() {
        const entries = await this.offline.syncEntries(this.folder, this.options);
        this.entries.clear();
        const files = [];
        for (const entry of entries) {
            const file = parseSyncFileName(entry.name);
            if (!file || this.entries.has(entry.name) || entry.isFolder || entry.folderId !== this.folder) throw new Error("115 同步目录无效");
            this.entries.set(entry.name, entry);
            files.push(file);
        }
        return files;
    }
    /** @param {string} name @param {boolean} [missingOK] @returns {Promise<string|null>} */
    async readSyncFile(name, missingOK = false) {
        const row = this.entries.get(name);
        if (!row && missingOK) return null;
        if (!row) throw new Error("115 同步快照不存在");
        const content = await this.offline.downloadSnapshot(row, this.options);
        if (await syncHash(content) !== parseSyncFileName(name)?.hash) throw new Error("115 同步快照哈希不一致");
        this.verified.set(name, row);
        return content;
    }
    /** @param {string} name @param {string} content */
    async writeSyncFile(name, content) {
        const file = parseSyncFileName(name);
        if (file?.schema !== 1 || await syncHash(content) !== file.hash) throw new Error("115 待上传快照无效");
        const latest = await this.listSyncFiles();
        if (latest.some(other => other.replicaId === file.replicaId && other.seq >= file.seq)) throw new Error("115 同步快照序号冲突");
        await this.verifyAccount();
        const result = await this.offline.uploadSmallFile("one115", { purpose: "sync", accountId: this.options.accountId,
            folderId: this.folder, filename: name, bytes: new TextEncoder().encode(content).buffer },
        { scope: this.options.scope, beforeDispatch: () => this.verifyAccount() });
        await this.listSyncFiles();
        const row = this.entries.get(name);
        if (!row || !result.success || result.fileId && result.fileId !== row.fileId) throw new Error("115 上传结果待核实");
    }
    /** @param {string} name @param {string} replicaId */
    async deleteSyncFile(name, replicaId) {
        const row = this.verified.get(name);
        if (!row || parseSyncFileName(name)?.replicaId !== replicaId) throw new Error("115 未确认快照归属");
        await this.verifyAccount();
        await this.offline.pruneSnapshot(row, replicaId, this.options);
        await this.listSyncFiles();
    }
}

/** Device-only opt-in. The account fingerprint is never a credential or a portable setting. */
class One115Connection extends EventTarget {
    /** @param {any} storage */
    constructor(storage) { super(); this.storage = storage; }
    async migrate() {}
    async snapshot() {
        const value = await this.storage.getValue(ONE115_SYNC_CONFIG);
        if (value && (value.schema !== 1 || typeof value.revision !== "string" || !value.revision ||
            typeof value.binding !== "string" || value.binding && !/^[0-9a-f]{64}$/.test(value.binding))) throw new Error("115 同步配置无效");
        return { profile: { binding: value?.binding || "" }, revision: value?.revision || "", reason: value?.reason || "" };
    }
    async paused() { return !(await this.snapshot()).profile.binding; }
    /** @param {string} binding @param {string} [reason] */
    async save(binding, reason = "") {
        await this.storage.setValue(ONE115_SYNC_CONFIG, { schema: 1, revision: crypto.randomUUID(), binding, reason });
        this.dispatchEvent(new Event("changed"));
    }
    /** @param {any} scope */
    watch(scope) {
        const id = this.storage.listenValue?.(ONE115_SYNC_CONFIG, () => this.dispatchEvent(new Event("changed")));
        if (id != null) scope.addCleanup(() => this.storage.unlistenValue?.(id));
    }
}

export class One115SyncService extends EventTarget {
    /** @param {any} deps @param {any} offline @param {(options:any)=>any} createEngine */
    constructor(deps, offline, createEngine) {
        super();
        this.offline = offline;
        this.generation = 0;
        this.shared = new One115Connection(deps.store.storage);
        this.store = new WebDavSyncStore({ ...deps.store.deps, ...ONE115_SYNC_KEYS, primary: deps.store });
        deps.store.companion = this.store;
        this.engine = createEngine({ ...deps, store: this.store, shared: this.shared, preferences: null, webdav: null,
            transport: (/** @type {any} */ profile, /** @type {any} */ scope, /** @type {any} */ guard) =>
                new One115SnapshotTransport(offline, profile.binding, scope, guard),
            onAccountChanged: () => this.onAccountChanged(), maxSnapshotBytes: 10 * 1024 * 1024,
        });
        this.engine.addEventListener("status", () => this.dispatchEvent(new Event("status")));
    }
    /** @param {any} scope @param {any} document @param {()=>boolean} [canRun] */
    start(scope, document, canRun) {
        this.engine.start(scope, document, () => this.store.enabled && canRun?.() !== false);
        this.store.enabled = false;
        const refresh = async () => {
            const enabled = !await this.shared.paused();
            if (scope.disposed) return;
            this.store.enabled = enabled;
            if (enabled) this.engine.schedule(0);
            this.dispatchEvent(new Event("status"));
        };
        scope.listen(this.shared, "changed", () => { void refresh().catch(() => this.engine.cancel()); });
        void refresh().catch(() => this.engine.cancel());
        if (this.offline.accountEvents) scope.listen(this.offline.accountEvents, "changed", () => {
            if (this.store.enabled) void this.onAccountChanged().catch(() => this.engine.cancel());
        });
        const unsubscribe = this.offline.login115?.subscribe(() => {
            // A cached login badge can be stale. Stop the round immediately and
            // confirm the session against downpath before revoking consent.
            if (this.store.enabled && this.offline.login115.state === "signedOut") {
                this.engine.cancel();
                this.engine.schedule(0, true);
            }
        });
        if (unsubscribe) scope.addCleanup(unsubscribe);
    }
    /** @param {any} [scope] */
    async enable(scope) {
        const generation = ++this.generation;
        const assertCurrent = () => {
            scope?.assertActive();
            if (generation !== this.generation) throw new DOMException("已停止 115 同步", "AbortError");
        };
        const { binding } = await identity(this.offline, scope);
        assertCurrent();
        const state = await this.store.initialize();
        if (state.binding && state.binding !== binding && state.pending) throw new Error("原 115 账号还有待上传快照，请先切回并完成同步");
        assertCurrent();
        await this.shared.save(binding);
        assertCurrent();
        this.store.enabled = true;
        this.engine.needsReconcile = true;
        this.engine.schedule(0, true);
        this.dispatchEvent(new Event("status"));
    }
    async disable() {
        this.generation++;
        this.store.enabled = false;
        this.engine.cancel();
        await this.shared.save("");
        this.dispatchEvent(new Event("status"));
    }
    async onAccountChanged() {
        this.generation++;
        this.store.enabled = false;
        this.engine.cancel();
        if (!await this.shared.paused()) await this.shared.save("", "115 会话已变化，请登录后重新开启同步");
        this.dispatchEvent(new Event("status"));
    }
    async syncNow() {
        if (await this.shared.paused()) return;
        await this.store.ensureInitialized();
        await this.engine.retry();
    }
    async runAutomatic() { if (!await this.shared.paused()) await this.engine.check({ scheduled: true }); }
    async status() {
        const { profile, reason } = await this.shared.snapshot();
        const state = await this.engine.getStatus();
        return { ...state, enabled: !!profile.binding, message: profile.binding ? state.message : reason };
    }
    async hasPendingChanges() { return (await this.status()).pendingChanges > 0; }
}
