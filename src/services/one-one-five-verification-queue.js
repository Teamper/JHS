// @ts-check
import { bind115Account, One115VerificationHistory } from "./offline-submission-receipt-service.js";
import { normalizeCarNum } from "../core/constants.js";
import { extractInfoHash, parseEd2kFile } from "../core/info-hash.js";
import { createChildScope, LifecycleScope } from "../core/lifecycle-scope.js";
import { throwIfAborted } from "../core/jhs-error.js";

const legacyKey = "jhs_115_verify_queue_v1";
const fields = ["attemptId", "taskId", "infoHash", "resource", "ed2kSize", "ed2kName", "folderId", "carNum",
    "title", "actors", "filesSelected", "existingTask", "taskIdIsHash", "readOnly"];
const movieFields = ["carNum", "movieId", "title", "actress", "names", "publishTime", "source", "detailUrl", "surface", "cover"];

/** @typedef {Record<string,any>} Row */
/** @typedef {{verify?: {afterSubmit: (payload: Row, options: Row) => Promise<Row>}, markDownloaded?: (movie: Row) => Promise<boolean>}} Handlers */
/** @param {Row} source @param {string[]} keys */
function pick(source, keys) {
    return Object.fromEntries(keys.filter(k => ["boolean", "string", "number"].includes(typeof source[k])).map(k => [k, source[k]]));
}

/** @param {Row} row */
function pending(row) {
    return { status: "pending", code: row.lastCode, summary: row.lastSummary, carNum: row.carNum, attemptId: row.attemptId };
}

/** One lock covers one poll, including mutations. No lock is held during a download delay. */
export class OneOneFiveVerificationQueue {
    /** @type {Map<string,Row>} */ #local = new Map();
    /** @type {Map<string,Row>} */ #seen = new Map();
    /** @type {LifecycleScope | undefined} */ #scope;
    /** @type {Handlers | undefined} */ #handlers;
    #defaults;
    #timer = 0;
    #busy = false;
    #owner = globalThis.crypto.randomUUID();

    /** @param {Row} [options] */
    constructor({ verify, offline, state, settings, storage, localStorage, window: win, origin, notifications, ttlMs = 1800000, getVerifier, markDownloaded } = {}) {
        this.#defaults = { verify, getVerifier, markDownloaded };
        this.offline = offline;
        this.state = state;
        this.settings = settings;
        this.storage = storage?.getValue && storage?.setValue ? storage : null;
        this.win = win ?? globalThis.window;
        this.local = localStorage ?? (!this.storage && this.win?.localStorage);
        this.history = new One115VerificationHistory({ storage, localStorage, window: this.win, origin });
        this.origin = this.history.origin;
        this.key = legacyKey + ":" + this.origin;
        this.completed = this.key + "_completion";
        this.worker = "jhs_115_verify_queue_worker_v1:" + this.origin;
        this.notifications = notifications;
        this.ttlMs = ttlMs;
    }

    /** @param {string} name */
    #read(name) {
        if (this.storage) return this.storage.getValue(name, null);
        try { return JSON.parse(this.local?.getItem(name) || "null"); }
        catch { return null; }
    }

    /** @param {string} name @param {unknown} value */
    #write(name, value) {
        if (this.storage) {
            if (value === null && this.storage.removeValue) this.storage.removeValue(name);
            else this.storage.setValue(name, value);
        } else if (value === null) this.local.removeItem(name);
        else this.local.setItem(name, JSON.stringify(value));
    }

    /** @returns {Row[]} */
    #rows() {
        const rows = this.#read(this.key);
        return Array.isArray(rows) ? rows.filter(row => row?.origin === this.origin && row.attemptId && Number.isFinite(row.expiresAt)).slice(-32) : [];
    }

    #restoreLegacy() {
        const legacy = this.#read(legacyKey);
        if (!Array.isArray(legacy)) return;
        const rows = this.#rows(), remaining = [];
        for (const row of legacy) {
            if (!row?.attemptId || !Number.isFinite(row.expiresAt) || row.expiresAt <= Date.now()) continue;
            // GM values are shared between sites. An untagged GM job has no trustworthy owner.
            const owned = row.origin === this.origin || !this.storage && !row.origin;
            if (!owned || rows.length >= 32) {
                remaining.push(row);
                continue;
            }
            if (!rows.some(item => item.attemptId === row.attemptId)) rows.push({ ...row, origin: this.origin,
                readOnly: row.readOnly || !row.accountBinding || row.filesSelected !== false });
        }
        if (remaining.length === legacy.length) return;
        if (rows.length) this.#write(this.key, rows);
        this.#write(legacyKey, remaining.length ? remaining : null);
    }

    /** Serialize read-modify-write without waiting for an in-flight network request.
     * @param {(rows:Row[])=>Row[]} change */
    async #edit(change) {
        const apply = () => {
            const rows = change(this.#rows()).slice(-32);
            this.#write(this.key, rows.length ? rows : null);
        };
        const locks = this.win?.navigator?.locks;
        if (locks) await locks.request(this.key, {}, apply);
        else apply();
    }

    listPending() { return this.#rows().filter(row => row.expiresAt > Date.now()).map(pending); }
    /** @param {string} carNum */
    getPendingByCarNum(carNum) {
        const code = normalizeCarNum(carNum);
        return code && this.listPending().reverse().find(row => normalizeCarNum(row.carNum) === code) || null;
    }

    /** The first active owner supplies the handlers for this run, including restored jobs.
     * @param {LifecycleScope} owner @param {Handlers} [handlers] */
    start(owner, handlers = {}) {
        owner.assertActive();
        if (this.#scope && !this.#scope.disposed) return;
        this.#restoreLegacy();
        const { key, completed } = this;
        const scope = this.#scope = createChildScope(owner, "115-queue");
        this.#handlers = handlers;
        scope.addCleanup(() => {
            clearTimeout(this.#timer);
            this.#handlers = undefined;
            this.#scope = undefined;
            this.#busy = false;
            for (const entry of this.#local.values()) {
                entry.markDownloaded = undefined;
                entry.resolve(pending(entry.row));
            }
            this.#local.clear();
            this.#seen.clear();
        });
        const sync = () => {
            if (scope.disposed) return;
            for (const row of this.#rows()) if (row.expiresAt > Date.now()) this.#publish(row);
            this.#wake();
        };
        /** @param {string} name @param {any} value */
        const changed = (name, value) => {
            if (scope.disposed) return;
            if (name === key) sync();
            if (name === completed && value?.origin === this.origin && value?.verification && this.#seen.has(value.attemptId)) this.#finish(value, value.verification);
        };
        for (const name of [key, completed]) {
            const listener = this.storage?.listenValue?.(name,
                (/** @type {string} */ k, /** @type {unknown} */ old, /** @type {unknown} */ value, /** @type {boolean} */ remote) => {
                    if (remote !== false) changed(k, value);
                });
            if (listener != null) scope.addCleanup(() => typeof listener === "function" ? listener() : this.storage.unlistenValue?.(listener));
        }
        if (this.win?.addEventListener) scope.listen(this.win, "storage", event => {
            const { key: name, newValue } = /** @type {StorageEvent} */ (event);
            if (name === key) sync();
            if (name === completed && newValue) {
                try { changed(name, JSON.parse(newValue)); } catch { /* Ignore malformed storage events. */ }
            }
        });
        if (this.win?.document) scope.listen(this.win.document, "visibilitychange", sync);
        sync();
        return () => scope.dispose();
    }

    dispose() { this.#scope?.dispose(); }

    /** @param {Row} row */
    #publish(row) {
        const stamp = row.createdAt + ":" + row.nextPollAt;
        const previous = this.#seen.get(row.attemptId);
        if (previous?.stamp === stamp) return;
        if (previous?.publish) {
            previous.stamp = stamp;
            previous.publish(pending(row), true);
        } else {
            this.#seen.set(row.attemptId, { stamp, publish: this.offline.beginVerification(row, pending(row)) });
        }
    }

    /** @param {Row} payload @param {Row|null} [movie] @param {Row} [options] */
    async enqueue(payload, movie = null, options = {}) {
        throwIfAborted(options.scope?.signal);
        if (payload.origin && payload.origin !== this.origin) throw new TypeError("115 核验任务来源不一致");
        if (!this.#scope) this.start(options.scope ?? new LifecycleScope("115-queue-owner"));
        const scope = this.#scope;
        const accountId = payload.accountId || (await this.offline.getAccountIdentity("one115", { scope, force: true })).accountId;
        if (!accountId) throw new Error("无法确认 115 账号");
        const accountBinding = await bind115Account(accountId);
        scope?.assertActive();
        throwIfAborted(options.scope?.signal);
        const createdAt = Date.now();
        const attemptId = payload.attemptId || globalThis.crypto.randomUUID();
        if (payload.carNum && movie?.carNum && normalizeCarNum(payload.carNum) !== normalizeCarNum(movie.carNum)) {
            throw new TypeError("核验任务与影片番号不一致");
        }
        const file = payload.resource && parseEd2kFile(payload.resource);
        const row = { ...pick({ title: movie?.title, actors: movie?.actress || movie?.names, ...payload }, fields),
            infoHash: payload.infoHash || file?.hash || extractInfoHash(payload.resource),
            ...(file && { ed2kSize: file.size, ed2kName: payload.resource.split("|")[2] }),
            carNum: payload.carNum || movie?.carNum, attemptId, accountBinding, origin: this.origin,
            movie: movie && pick(movie, movieFields), createdAt, expiresAt: createdAt + this.ttlMs, nextPollAt: createdAt,
            phase: "download:0", indexRetries: 0, lastCode: "VERIFYING", lastSummary: "核验中…" };
        if (!options.reverify && payload.accountId) await this.history.remember({ ...row, accountId });
        scope?.assertActive();
        throwIfAborted(options.scope?.signal);
        const existing = this.#local.get(attemptId);
        if (existing) return existing.promise;
        const local = /** @type {Row} */ ({ accountId, row, notify: options.notifyOnComplete !== false, markDownloaded: options.markDownloaded });
        local.promise = new Promise(resolve => { local.resolve = resolve; });
        this.#local.set(attemptId, local);
        try {
            await this.#edit(rows => {
                if (rows.some(item => item.attemptId === attemptId)) return rows;
                if (rows.length >= 32) throw new Error("115 核验队列已满，请稍后重试");
                return [...rows, row];
            });
        } catch (error) {
            if (this.#local.get(attemptId) === local) this.#local.delete(attemptId);
            throw error;
        }
        if (scope?.disposed) return pending(row);
        this.#publish(row);
        this.#wake();
        return local.promise;
    }

    /** @param {Row} record @param {Row} [options] */
    async reverify(record, { scope, movie, notifyOnComplete, markDownloaded } = {}) {
        const metadata = movie || record.movie || record;
        const carNum = record.carNum || metadata.carNum;
        const settings = this.settings.snapshot();
        const release = this.offline.reserveVerification?.(record.id);
        try {
            const { payload, blocked } = await this.history.prepare({ ...record, carNum }, this.offline, scope,
                settings.oneOneFiveOfflineFolderId || "", settings.oneOneFiveOfflineFolderBinding);
            if (blocked) return blocked;
            return await this.enqueue(payload, { ...metadata, carNum }, {
                scope, reverify: true, ...(notifyOnComplete !== undefined && { notifyOnComplete }),
                ...(markDownloaded && { markDownloaded }),
            });
        } finally { release?.(); }
    }

    #wake() {
        if (!this.#scope || this.#scope.disposed || this.#busy) return;
        clearTimeout(this.#timer);
        const rows = this.#rows();
        if (!rows.length) return;
        const next = Math.min(...rows.map(row => Math.min(row.expiresAt, row.nextPollAt || 0)));
        this.#timer = setTimeout(() => void this.#tick(), Math.max(0, next - Date.now()));
    }

    async #tick() {
        const scope = this.#scope;
        if (!scope || scope.disposed || this.#busy) return;
        this.#busy = true;
        const { worker } = this;
        let retry = false;
        const run = async (pollScope = scope) => {
            const row = this.#rows().find(item => Math.min(item.expiresAt, item.nextPollAt || 0) <= Date.now());
            if (row && pollScope && !pollScope.disposed) await this.#poll(row, pollScope);
        };
        try {
            const locks = this.win?.navigator?.locks;
            if (locks) await locks.request(worker, { ifAvailable: true }, (/** @type {any} */ lock) => {
                if (lock) return run();
                retry = true;
            });
            else {
                const renew = () => this.#write(worker, { owner: this.#owner, until: Date.now() + 15000 });
                if (this.#read(worker)?.until > Date.now()) { retry = true; return; }
                renew();
                if (this.#read(worker)?.owner !== this.#owner) { retry = true; return; }
                const pollScope = new LifecycleScope("115-lease");
                const timer = setInterval(() => {
                    if (this.#read(worker)?.owner === this.#owner) renew();
                    else pollScope.dispose();
                }, 5000);
                const release = scope.addCleanup(() => {
                    clearInterval(timer);
                    pollScope.dispose();
                    if (this.#read(worker)?.owner === this.#owner) this.#write(worker, null);
                });
                try { await run(pollScope); }
                finally { release(); }
            }
        } catch { retry = true; }
        finally {
            if (this.#scope === scope) {
                this.#busy = false;
                if (retry) this.#timer = setTimeout(() => this.#wake(), 2000);
                else this.#wake();
            }
        }
    }

    /** @param {Row} row @param {LifecycleScope} scope */
    async #poll(row, scope) {
        const local = this.#local.get(row.attemptId);
        const movie = row.movie;
        let outcome;
        const enabled = () => {
            const settings = this.settings.snapshot();
            return settings.enable115Offline && settings.enable115OfflineVerify;
        };
        const markDownloaded = async () => {
            if (row.readOnly || scope.disposed || !enabled()) return false;
            const mark = local?.markDownloaded ?? this.#handlers?.markDownloaded ?? this.#defaults.markDownloaded;
            try {
                if (mark) return Boolean(await mark(movie));
                await this.state.patch(movie.carNum, { downloaded: true }, {
                    type: "offline-mark-downloaded", record: { ...movie, names: movie.actress || movie.names || "" },
                });
                return true;
            } catch { return false; }
        };
        if (row.expiresAt <= Date.now()) outcome = { status: "unverified", code: "PENDING", summary: "核验超时" };
        else if (!enabled()) outcome = { status: "disabled", code: "DISABLED", summary: "核验已关闭" };
        else {
            let accountId = local?.accountId;
            if (!accountId) {
                try { accountId = (await this.offline.getAccountIdentity("one115", { scope, force: true })).accountId; }
                catch {
                    throwIfAborted(scope.signal);
                    return this.#defer(row, { code: "WAIT_TASK", summary: "账号暂时无法确认，后台自动复查…" }, scope);
                }
            }
            if (!accountId || !row.accountBinding || row.accountBinding !== await bind115Account(accountId)) {
                outcome = { status: "unverified", code: "ACCOUNT_CHANGED", summary: "账号已切换，已停止核验" };
            } else {
                throwIfAborted(scope.signal);
                const verifier = this.#handlers?.verify ?? this.#defaults.getVerifier?.() ?? this.#defaults.verify;
                try {
                    outcome = await verifier.afterSubmit({ ...row, accountId }, { scope, singleStep: true,
                        allowSlowDownloadPoll: true, maxWaitMs: row.expiresAt - Date.now(),
                        ...(!row.readOnly && movie?.carNum && { markDownloaded }) });
                } catch {
                    throwIfAborted(scope.signal);
                    outcome = { status: "unverified", code: "TASK_UNVERIFIED", summary: "核验异常，请在 115 确认" };
                }
            }
        }
        throwIfAborted(scope.signal);
        if (outcome.status === "pending") return this.#defer(row, outcome, scope);
        if (outcome.status === "verified" && row.readOnly) outcome = { ...outcome, marked: false, readOnly: true };
        if (outcome.status === "verified" && outcome.marked === undefined && movie?.carNum && enabled()) {
            try {
                const { accountId } = await this.offline.getAccountIdentity("one115", { scope, force: true });
                if (!accountId || await bind115Account(accountId) !== row.accountBinding) {
                    outcome = { status: "unverified", code: "ACCOUNT_CHANGED", summary: "账号已切换，已停止核验" };
                } else {
                    const marked = await markDownloaded();
                    outcome = { ...outcome, marked, summary: (outcome.summary || "核验通过") + (marked ? "，已标记下载" : "，未标记下载") };
                }
            } catch {
                outcome = { status: "unverified", code: "ACCOUNT_UNVERIFIED", summary: "无法确认提交账号" };
            }
            throwIfAborted(scope.signal);
        }
        const { attemptId, resource, carNum, taskId, infoHash } = row;
        try {
            if (!row.readOnly) await this.state?.updateOfflineVerification?.({ attemptId, resource, carNum, verification: outcome });
        } catch {
            // A failed history write must never replay a completed cloud mutation.
            outcome = { ...outcome, summary: outcome.summary + "，历史记录保存失败" };
        }
        await this.#edit(rows => rows.filter(item => item.attemptId !== attemptId));
        throwIfAborted(scope.signal);
        if (local?.notify !== false && outcome.status !== "disabled") {
            const tone = outcome.status === "verified" && !outcome.renameWarning && !outcome.cleanupWarning && outcome.marked !== false
                ? this.notifications?.ok
                : ["failed", "undersized"].includes(outcome.status) ? this.notifications?.error : this.notifications?.info;
            (tone ?? this.notifications?.info)?.call(this.notifications, [carNum, outcome.summary].filter(Boolean).join(" · "));
            outcome = { ...outcome, notified: true };
        }
        this.#finish(row, outcome);
        this.#write(this.completed, { attemptId, carNum, taskId, infoHash, origin: this.origin,
            verification: pick(outcome, ["status", "code", "summary", "marked", "readOnly", "basis", "renameCode", "renameSummary", "renameWarning", "cleanupWarning"]) });
        this.#write(this.completed, null);
    }

    /** @param {Row} row @param {Row} outcome @param {LifecycleScope} scope */
    async #defer(row, outcome, scope) {
        const { taskScan, scanRetries, ...previous } = row;
        const next = { ...previous, phase: outcome.phase ?? row.phase, indexRetries: outcome.indexRetries ?? row.indexRetries,
            ...(outcome.taskScan && { taskScan: outcome.taskScan }),
            ...((outcome.code === "WAIT_SCAN" || outcome.taskScan) && { scanRetries: outcome.scanRetries ?? scanRetries ?? 0 }),
            nextPollAt: outcome.nextPollAt ?? Date.now() + 30000, lastCode: outcome.code, lastSummary: outcome.summary };
        await this.#edit(rows => rows.map(item => item.attemptId === row.attemptId ? next : item));
        if (!scope.disposed) this.#publish(next);
    }

    /** @param {Row} row @param {Row} outcome */
    #finish(row, outcome) {
        const previous = this.#seen.get(row.attemptId);
        this.#seen.delete(row.attemptId);
        this.#local.get(row.attemptId)?.resolve(outcome);
        this.#local.delete(row.attemptId);
        if (previous?.publish) previous.publish(outcome);
        else this.offline.beginVerification(row, outcome);
    }
}
