// @ts-check
import { waitForSettlement } from "../core/async-settlement.js";
import { parseBooleanSetting } from "../core/feature-helpers.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";

const KEY = "jhs_extension_offline_tasks_v1";
// Evidence belongs only to the live refresh result. Storage and extension messages get display fields only.
/** @type {WeakMap<object, {page:any, identity?:string}>} */
const evidence = new WeakMap();

/** @param {any} cloud @param {string} [identity] */
export function readTaskEvidence(cloud, identity) {
    const fresh = evidence.get(cloud);
    if (fresh?.identity && fresh.identity !== identity) throw new Error("云盘账号已变化，请重新核对");
    return fresh?.page ?? cloud;
}

export class OfflineTaskQueryService {
    /** @param {{offline: any, storage: any, settings: any, token: () => Promise<string>, account115?: (scope: LifecycleScope) => Promise<string>, clock?: () => number}} dependencies */
    constructor(dependencies) {
        this.deps = dependencies;
        this.clock = dependencies.clock ?? Date.now;
        /** @type {Promise<any>|null} */ this.running = null;
        /** @type {LifecycleScope|null} */ this.query = null;
    }
    async read() { return await this.deps.storage.get(KEY) || {}; }
    /** @param {string} providerId */
    async resetProvider(providerId) {
        this.query?.dispose();
        const previous = this.running;
        this.running = (async () => {
            await waitForSettlement(previous);
            const state = { ...await this.read() };
            delete state[providerId];
            await this.deps.storage.set(KEY, state);
            return state;
        })();
        const reset = this.running;
        try { await reset; }
        finally { if (this.running === reset) this.running = null; }
    }
    /** @param {boolean} [force] @param {AbortSignal} [signal] */
    refresh(force = false, signal) {
        if (this.running) return this.running;
        const query = this.query = new LifecycleScope("offline-task-query");
        const cancel = () => query.dispose();
        if (signal?.aborted) cancel();
        signal?.addEventListener("abort", cancel, { once: true });
        const refresh = this.execute(force, query).finally(() => {
            signal?.removeEventListener("abort", cancel);
            query.dispose();
            if (this.query === query) this.query = null;
            if (this.running === refresh) this.running = null;
        });
        this.running = refresh;
        return refresh;
    }
    /** @param {boolean} force @param {LifecycleScope} query */
    async execute(force, query) {
        const state = { ...await this.read() };
        const fresh = new Map();
        const providers = ["pan123", "one115"];
        const enabled = (/** @type {string} */ id) => {
            const settings = this.deps.settings.snapshot();
            return id === "pan123" ? parseBooleanSetting(settings.enable123Offline, true) : parseBooleanSetting(settings.enable115Offline, false);
        };
        for (const id of providers) {
            query.assertActive();
            if (!enabled(id)) continue;
            const token = id === "pan123" ? await this.deps.token() : undefined;
            query.assertActive();
            if (!enabled(id)) continue;
            const previous = state[id] || {};
            if (id === "pan123" && !token) {
                state[id] = { enabled: true, needsLogin: true, items: [], reason: "请登录 123 云盘" };
                continue;
            }
            if (!force && previous.nextPollAt > this.clock()) continue;
            try {
                const identity = force && id === "one115" ? await this.deps.account115?.(query) : token;
                query.assertActive();
                if (!enabled(id)) continue;
                const page = await this.deps.offline.listTasks(id, { token, page: 1, scope: query, includeEvidence: force });
                const items = page.items.map((/** @type {Record<string,any>} */ { resourceUrl, resourceId, ...item }) => item);
                state[id] = { ...page, items, enabled: true, checkedAt: this.clock(), nextPollAt: this.clock() + (items.length ? 60000 : 300000), failures: 0 };
                if (force) fresh.set(id, { page, identity });
            } catch (error) {
                query.assertActive();
                const failures = (previous.failures || 0) + 1;
                const expired = /** @type {{code?: string}|null} */ (error)?.code === "AUTH_REQUIRED";
                const retained = expired ? { items: [], total: 0, needsLogin: true } : previous;
                state[id] = { ...retained, items: retained.items || [], total: retained.total || 0, enabled: true,
                    reason: expired ? "授权已失效，请重新登录" : error instanceof Error ? error.message : String(error),
                    failures, nextPollAt: this.clock() + Math.min(30, 2 ** Math.min(failures - 1, 5)) * 60000 };
            }
        }
        query.assertActive();
        for (const id of providers) {
            if (enabled(id)) continue;
            fresh.delete(id);
            state[id] = { enabled: false, needsLogin: false, items: [], reason: "服务已关闭" };
        }
        await this.deps.storage.set(KEY, state);
        query.assertActive();
        const result = { ...state };
        for (const [id, snapshot] of fresh) {
            result[id] = { ...state[id] };
            evidence.set(result[id], snapshot);
        }
        return result;
    }
}
