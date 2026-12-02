// @ts-check

/** Compare persisted settings values, including ordered arrays and unordered object fields.
 * @param {unknown} left @param {unknown} right @param {WeakMap<object, WeakSet<object>>} [seen] @returns {boolean} */
function sameSettingValue(left, right, seen) {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
    const kind = Object.prototype.toString.call(left);
    if (kind !== Object.prototype.toString.call(right)) return false;
    if (kind === "[object Date]") return Object.is(Date.prototype.getTime.call(left), Date.prototype.getTime.call(right));
    if (Array.isArray(left)) {
        if (left.length !== /** @type {unknown[]} */ (right).length) return false;
    } else if (kind !== "[object Object]") return false;
    seen ??= new WeakMap();
    const matches = seen.get(left) ?? new WeakSet();
    if (matches.has(right)) return true;
    matches.add(right);
    seen.set(left, matches);
    const a = /** @type {Record<string, unknown>} */ (left), b = /** @type {Record<string, unknown>} */ (right);
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameSettingValue(a[key], b[key], seen));
}

/** @param {Readonly<Record<string, unknown>>} before @param {Readonly<Record<string, unknown>>} after */
function changedSettingNames(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name =>
        Object.hasOwn(before, name) !== Object.hasOwn(after, name) || !sameSettingValue(before[name], after[name]));
}

export class SettingsService extends EventTarget {
    /** @param {{get: (key: string) => Promise<unknown>, set: (key: string, value: unknown) => Promise<void>}} storage @param {{validators?: Record<string, (value: unknown) => boolean>, normalizers?: Record<string, (value: unknown) => unknown>, mutationCoordinator?: {runExclusive: (operation: () => any) => Promise<any>} | null, logger?: Pick<Console, 'error'>, afterPersist?: (snapshot: Readonly<Record<string, unknown>>, changedNames: readonly string[]) => Promise<void> | void}} [options] */
    constructor(storage, options = {}) {
        super();
        this.storage = storage;
        this.validators = options.validators ?? {};
        this.mutationCoordinator = options.mutationCoordinator ?? null;
        this.normalizers = options.normalizers ?? {};
        this.afterPersist = options.afterPersist ?? null;
        this.logger = options.logger;
        /** @type {Readonly<Record<string, unknown>>} */ this.snapshotValue = Object.freeze({});
        this.writeChain = Promise.resolve();
    }

    /** @param {string} key */
    async load(key = "setting") {
        return this._enqueue(() => this._withSettingLock(() => this._readSnapshot(key)));
    }

    /** Refreshes the in-memory snapshot after a transitional legacy or remote write; emits settings.changed only when values actually changed. */
    async refresh(key = "setting") {
        return this._enqueue(() => this._withSettingLock(async () => {
            const previous = this.snapshotValue;
            const next = await this._readSnapshot(key);
            const changed = changedSettingNames(previous, next);
            if (changed.length) this._emitChange(changed, next);
            return next;
        }));
    }

    snapshot() { return this.snapshotValue; }

    /** Returns the current write queue; resolves when all queued writes have settled. */
    waitForIdle() { return this.writeChain; }

    /** @param {string} name @param {unknown} value @param {string} [storageKey] */
    async set(name, value, storageKey = "setting") {
        return this.update((draft) => { draft[name] = value; }, storageKey);
    }

    /** @param {Record<string, unknown>} values @param {string} [storageKey] */
    async patch(values, storageKey = "setting") {
        if (!values || typeof values !== "object" || Array.isArray(values)) throw new TypeError("Settings patch must be an object");
        return this.update((draft) => { Object.assign(draft, values); }, storageKey);
    }

    /** @param {Record<string, unknown>} values @param {string} [storageKey] */
    async replace(values, storageKey = "setting") {
        if (!values || typeof values !== "object" || Array.isArray(values)) throw new TypeError("Settings replacement must be an object");
        return this.update((draft) => {
            for (const key of Object.keys(draft)) delete draft[key];
            Object.assign(draft, values);
        }, storageKey);
    }

    /** @param {string|readonly string[]} names @param {string} [storageKey] */
    async unset(names, storageKey = "setting") {
        const list = Array.isArray(names) ? names : [ names ];
        if (!list.every((name) => typeof name === "string" && name)) throw new TypeError("unset names must be non-empty strings");
        return this.update((draft) => { for (const name of list) delete draft[name]; }, storageKey);
    }

    /**
     * Single write primitive for all settings mutations. Every writer enters the
     * shared write chain and re-reads the freshest persisted value inside the
     * jhs_setting_lock before applying a synchronous mutator.
     *
     * @param {(draft: Record<string, unknown>) => unknown} mutator
     * @param {string} [storageKey]
     */
    async update(mutator, storageKey = "setting") {
        if (typeof mutator !== "function") throw new TypeError("Settings update mutator must be a function");
        return this._enqueue(() => this._withSettingLock(() => this._updateWithoutLock(mutator, storageKey)));
    }

    /** Run a related operation with a fresh snapshot under the existing settings queue/lock. Inside, use updateWithoutLock instead of re-entering the queue. @template T @param {() => Promise<T> | T} operation @param {string} [storageKey] @returns {Promise<T>} */
    async runExclusive(operation, storageKey = "setting") {
        if (typeof operation !== "function") throw new TypeError("Settings operation must be a function");
        return this._enqueue(() => this._withSettingLock(async () => {
            await this._readSnapshot(storageKey);
            return operation();
        }));
    }

    /** Only for a caller already holding StorageMutationCoordinator's lock. */
    /** @param {(draft: Record<string, unknown>) => unknown} mutator @param {string} [storageKey] */
    async updateWithoutLock(mutator, storageKey = "setting") {
        if (typeof mutator !== "function") throw new TypeError("Settings update mutator must be a function");
        // The caller already owns the shared mutation lock. Queueing behind a
        // regular update here can deadlock: that update may be ahead in
        // writeChain while waiting to acquire the same lock.
        return this._updateWithoutLock(mutator, storageKey);
    }

    /** @param {(draft: Record<string, unknown>) => unknown} mutator @param {string} storageKey */
    async _updateWithoutLock(mutator, storageKey) {
            const stored = await this.storage.get(storageKey);
            const base = /** @type {Record<string, unknown>} */ (stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {});
            const draft = structuredClone(base);
            const maybePromise = mutator(draft);
            if (maybePromise && typeof maybePromise === "object" && typeof /** @type {PromiseLike<unknown>} */ (maybePromise).then === "function") throw new TypeError("Settings update mutator must be synchronous");
            for (const [name, normalizer] of Object.entries(this.normalizers)) {
                if (Object.hasOwn(draft, name)) draft[name] = normalizer(draft[name]);
            }
            const next = Object.freeze(draft);
            const changedNames = changedSettingNames(base, next);
            for (const name of changedNames) {
                const validator = this.validators[name];
                if (validator && Object.prototype.hasOwnProperty.call(next, name) && !validator(next[name])) throw new TypeError(`Invalid setting: ${name}`);
            }
            if (!changedNames.length) {
                this.snapshotValue = next;
                return next;
            }
            await this.storage.set(storageKey, next);
            this.snapshotValue = next;
            const changed = this._emitChange(changedNames, next);
            try {
                await this.afterPersist?.(next, changed);
            } catch (error) {
                // Storage and local snapshot are already committed. Post-commit
                // side effects (legacy cache invalidation / BroadcastChannel) must
                // never turn a successful persistence into a reported failure.
                this.logger?.error("[settings] afterPersist failed (ignored)", error);
            }
            return next;
    }

    /** @param {string[]} changedNames @param {Readonly<Record<string, unknown>>} snapshot */
    _emitChange(changedNames, snapshot) {
        const names = Object.freeze(changedNames);
        const name = names.length === 1 ? names[0] : null;
        this.dispatchEvent(new CustomEvent("settings.changed", { detail: Object.freeze({ name, value: name === null ? undefined : snapshot[name], names, snapshot }) }));
        return names;
    }

    /** Read durable settings without entering the write queue or emitting a change.
     * @returns {Promise<Readonly<Record<string, unknown>>>}
     */
    async readStoredSnapshot(storageKey = "setting") {
        const stored = await this.storage.get(storageKey);
        return Object.freeze(stored && typeof stored === "object" && !Array.isArray(stored) ? { ...stored } : {});
    }

    /** @param {string} storageKey */
    async _readSnapshot(storageKey) {
        this.snapshotValue = await this.readStoredSnapshot(storageKey);
        return this.snapshotValue;
    }

    /** Keeps reads and writes ordered while allowing the queue to recover after failures. @template T @param {() => Promise<T>} fn */
    _enqueue(fn) {
        const operation = this.writeChain.then(fn);
        this.writeChain = operation.then(() => undefined, () => undefined);
        return operation;
    }

    /** Runs a settings operation inside the shared lock so it serializes with legacy writers and other tabs. @template T @param {() => Promise<T>} fn */
    async _withSettingLock(fn) {
        if (this.mutationCoordinator) return this.mutationCoordinator.runExclusive(fn);
        const locks = globalThis.navigator?.locks;
        if (!locks?.request) return fn();
        return locks.request("jhs_setting_lock", () => fn());
    }
}
