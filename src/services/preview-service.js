// @ts-check
import { createCapabilityFallback } from "./capability-fallback.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";

import { ProviderError } from "../core/cache-policy.js";
import { L, normalizeCarNum } from "../core/constants.js";

/**
 * 预览视频唯一策略源：JavDB / JavBus / 列表卡片共用同一 DMM 解析与开关语义。
 *
 * - enablePreviewVideo: 预览视频总开关（OFF 时任何入口、播放器、DMM 请求都不存在）
 * - enableLoadPreviewVideo: DMM 高画质增强子开关（OFF 时仍允许宿主原生预览，但不发起 DMM 请求）
 */

/** @param {string[]} e @param {string | undefined} t @returns {string | null} */
export const Z = (e, t) => {
    if (!e || 0 === e.length) return null;
    e = e.filter(key => key !== "time");
    const n = new Set(e);
    if (t && n.has(t)) return t;
    const a = L.map((e => e.quality)).reverse();
    for (const i of a) if (n.has(i)) return i;
    return e[0] || null;
}, ee = "jhs_dmm_video";

const DMM_CACHE_TTL = 30 * 864e5, DMM_CACHE_LIMIT = 500;

/** @param {string | null} raw 坏 JSON 返回空对象而不是让整个预览链路瘫痪 */
function parseJsonMap(raw) {
    if (!raw) return {};
    try {
        const value = JSON.parse(raw);
        return value && "object" == typeof value && !Array.isArray(value) ? value : {};
    } catch { return {}; }
}

/** @param {Record<string, any>} cache 裁掉过期与超量条目 */
function pruneDmmCache(cache) {
    const now = Date.now();
    for (const key of Object.keys(cache)) {
        const entry = cache[key];
        // 无时间戳的历史条目视为仍然有效，避免升级后缓存整体失效
        (!entry || (entry.time && now - entry.time > DMM_CACHE_TTL)) && delete cache[key];
    }
    const keys = Object.keys(cache);
    if (keys.length > DMM_CACHE_LIMIT) {
        keys.sort(((a, b) => (cache[a].time || 0) - (cache[b].time || 0)));
        for (const key of keys.slice(0, keys.length - DMM_CACHE_LIMIT)) delete cache[key];
    }
    return cache;
}

/** A denied read must not turn a later update into an overwrite of the whole cache.
 * @param {any} storage @param {string} key */
function readDmmCache(storage, key) {
    try { return pruneDmmCache(parseJsonMap(storage.getLocal(key))); }
    catch { return null; }
}

/** Both the source cache and the detail link cache are optional.
 * @param {any} storage @param {string} key @param {string} carNum @param {Record<string, any> | null} value */
function updateDmmCache(storage, key, carNum, value) {
    const cache = readDmmCache(storage, key);
    if (!cache || !value && !Object.hasOwn(cache, carNum)) return;
    if (value) cache[carNum] = { ...value, time: Date.now() };
    else delete cache[carNum];
    try { storage.setLocal(key, JSON.stringify(cache)); }
    catch { /* A quota or permission failure has no bearing on the remote source. */ }
}

/** @param {Record<string, any>} settings */
export function isPreviewEnabled(settings) {
    return settings?.enablePreviewVideo !== "no";
}

/** @param {Record<string, any>} settings */
export function isDmmEnabled(settings) {
    return settings?.enableLoadPreviewVideo !== "no";
}

/** DMM 高画质能力：总开关与 DMM 子开关都开。 @param {Record<string, any>} settings */
export function canUseDmmPreview(settings) {
    return isPreviewEnabled(settings) && isDmmEnabled(settings);
}

const previewFallback = createCapabilityFallback();

/** @param {any} sources */
function videoSources(sources) {
    const entries = Object.entries(sources ?? {}).filter(([key, value]) => key !== "time" && typeof value === "string" && value);
    return entries.length ? Object.fromEntries(entries) : null;
}

class DmmPreviewParser {
    /** @param {string | null} e @param {any} storage @param {any} movie @param {any} scope */
    constructor(e, storage, movie, scope, /** @type {Pick<Console, "debug" | "warn" | "error">} */ logger = console) {
        this.logger = logger;
        /** @type {string} */
        this.carNum = e || "", this.storage = storage, this.movie = movie, this.scope = scope, this.lastError = null;
    }
    _checkCache() {
        const cached = readDmmCache(this.storage, ee)?.[this.carNum];
        return videoSources(cached);
    }
    async _fetchRemote() {
        const result = await previewFallback.execute("movie.preview", ["web", "graphql"].map(source => ({
            source: "dmm-" + source,
            run: () => this.movie.preview("dmm", { carNum: this.carNum }, { scope: this.scope, source }),
            accept: (/** @type {any} */ value) => Boolean(videoSources(value?.sources)),
            stop: (/** @type {any} */ error) => error?.code === "REGION_BLOCKED",
        })), { signal: this.scope?.signal });
        if (this.scope?.disposed) return null;
        if (!videoSources(result?.sources)) {
            this.logger.warn("所有关键词尝试均未找到匹配的Content ID, 解析Dmm视频失败");
            return null;
        }
        updateDmmCache(this.storage, "jhs_other_site_dmm", this.carNum, { type: result.matchType, url: result.pageUrl });
        return videoSources(result.sources);
    }
    async fetchVideo() {
        const carNum = normalizeCarNum(this.carNum);
        if (!carNum) return this.logger.warn("跳过 DMM 解析：番号不可用"), null;
        this.carNum = carNum;
        const e = this._checkCache();
        if (e) return e;
        try {
            const e = this.carNum.toLowerCase();
            if (e.startsWith("heyzo") || /^(n\d+|\d+(-\d+)*)$/.test(e) || /^n\d+$/.test(e)) return this.logger.debug("无码番号类型，取消 DMM 解析"), null;
            if (this.carNum.includes("VR-")) return this.logger.debug("VR 类型，取消 DMM 解析"), null;
            const sources = await this._fetchRemote();
            if (!sources) return null;
            updateDmmCache(this.storage, ee, this.carNum, sources);
            return sources;
        } catch (n) {
            const error = /** @type {PreviewFailure} */ (n);
            this.lastError = n instanceof ProviderError ? n : new ProviderError("dmm", error?.code || "PARSE_ERROR", error?.message || String(n), {
                cause: n,
                retryable: error?.retryable === true
            }), this.logger.error("DMM API 搜索失败:", this.lastError);
            return null;
        }
    }
}

/** @typedef {{ code?: string, message?: string, retryable?: boolean }} PreviewFailure */
/** @typedef {{ sources: Record<string, string> | null, error: PreviewFailure | null }} PreviewResult */

/** 获取 DMM 预览源及可供界面判断的失败原因。 */
/** @param {string | null} carNum @param {any} storage @param {any} movie @param {any} scope @returns {Promise<PreviewResult>} */
const pendingByStorage = new WeakMap();

/** Only evict the failed movie candidate. @param {string | null} carNum @param {any} storage */
export function invalidateDmmPreview(carNum, storage) {
    const key = normalizeCarNum(carNum);
    if (key) updateDmmCache(storage, ee, key, null);
}

/** Deduplicate resolution with consumer-owned cancellation. @param {string | null} carNum @param {any} storage @param {any} movie @param {any} scope @returns {Promise<PreviewResult>} */
export async function fetchDmmPreview(carNum, storage, movie, scope, /** @type {Pick<Console, "debug" | "warn" | "error">} */ logger = console) {
    const key = normalizeCarNum(carNum) || "";
    let requests = pendingByStorage.get(storage);
    if (!requests) pendingByStorage.set(storage, requests = new Map());
    let entry = requests.get(key);
    if (!entry) {
        const requestScope = new LifecycleScope("preview-resolver");
        const parser = new DmmPreviewParser(key, storage, movie, requestScope, logger);
        entry = {scope:requestScope, consumers:0, promise:null};
        entry.promise = Promise.resolve().then(() => parser.fetchVideo()).then(sources => ({sources,error:parser.lastError})).finally(() => {
            if (requests.get(key) === entry) requests.delete(key);
            requestScope.dispose();
        });
        requests.set(key,entry);
    }
    entry.consumers++;
    let released = false;
    const release = () => { if (released) return; released = true; if (--entry.consumers === 0) { entry.scope.dispose(); if (requests.get(key) === entry) requests.delete(key); } };
    const unregister = scope?.addCleanup?.(release);
    try { return await entry.promise; }
    finally { unregister?.(); release(); }
}

/** DMM 子开关门禁：关闭时直接返回无源结果，不发起任何 DMM 请求。 */
/** @param {string | null} carNum @param {any} storage @param {any} movie @param {any} scope @param {Record<string, any>} settings @returns {Promise<PreviewResult>} */
export async function fetchDmmPreviewIfEnabled(carNum, storage, movie, scope, settings, /** @type {Pick<Console, "debug" | "warn" | "error">} */ logger = console) {
    if (!isDmmEnabled(settings)) return { sources: null, error: null };
    return fetchDmmPreview(carNum, storage, movie, scope, logger);
}
