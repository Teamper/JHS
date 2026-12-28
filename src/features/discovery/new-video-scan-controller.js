// @ts-check
import { findMatchedTitleKeyword } from "../../core/keyword-match.js";

import { isMissingActorSource } from "./actor-source-health.js";
import { collectActressLookupNames, isSameActressProfile, normalizeActressProfileData, readVerifiedActressProfile } from "../../core/actress-measurements.js";
import { CACHE_TTL } from "../../core/cache-policy.js";
import { selectLatestPublishTime, shouldSkipStopped, parseTaskTimestamp } from "../../core/feature-helpers.js";
import { assertJavDbScanAllowed } from "../../core/javdb-scan-guard.js";
import { JhsError, isAbortError, isTransientBlockError } from "../../core/jhs-error.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { getMovieStateEligibility, normalizeMovieCarNum } from "../../core/movie-identity.js";

const MAX_INCREMENTAL_PAGES = 3;
const MAX_BACKFILL_PAGES = 200;
const ACTOR_ATTEMPTS_KEY = "jhs_new_video_actor_attempts_v1";
const ACTOR_ATTEMPT_BACKOFF_MS = 5 * 60 * 1000;
const ACTOR_ATTEMPT_MAX_BACKOFF_MS = 60 * 60 * 1000;
const JAVDB_SCAN_PAUSE_KEY = "jhs_javdb_scan_pause_until";
const NEW_VIDEO_NEXT_KEY = "jhs_time_checkNewVideo_next";

/** @param {string} baseUrl @param {string} starId */
function actorAttemptKey(baseUrl, starId) {
    try { return `${new URL(baseUrl).origin}/actors/${encodeURIComponent(starId)}`; }
    catch { return String(starId); }
}

/** @param {any} error */
function isRestrictionError(error) {
    return ["RATE_LIMITED", "AUTH_REQUIRED", "CF_BLOCKED"].includes(error?.code);
}

/** @param {any} storage @param {() => number} clock */
function createRestrictionGuard(storage, clock) {
    const rememberRestriction = (/** @type {any} */ error) => {
        if (!isRestrictionError(error) || !storage?.setLocal) return;
        const until = Math.max(Number(storage.getLocal(JAVDB_SCAN_PAUSE_KEY)) || 0,
            Number(error.details?.resumeAt) || clock() + (error.code === "RATE_LIMITED" ? 86400000 : 300000));
        storage.setLocal(JAVDB_SCAN_PAUSE_KEY, String(until));
        storage.setLocal(NEW_VIDEO_NEXT_KEY, String(until));
    };
    const assertScanAllowed = (/** @type {string | undefined} */ pageText) => {
        const until = Number(storage?.getLocal?.(JAVDB_SCAN_PAUSE_KEY));
        if (until > clock()) throw new JhsError("RATE_LIMITED", "JavDB 检测已暂停", { details: { resumeAt: until } });
        try { assertJavDbScanAllowed(pageText); }
        catch (error) { rememberRestriction(error); throw error; }
    };
    return { rememberRestriction, assertScanAllowed };
}

/** @param {unknown} [cause] */
function createScanAbortError(cause) {
    return Object.assign(new Error("New-video scan is closed"), { name: "AbortError", code: "ABORTED", cause });
}

/** @param {number} ms @param {AbortSignal | undefined} signal */
function sleepAbortable(ms, signal) {
    if (signal?.aborted) return Promise.reject(createScanAbortError(signal.reason));
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(createScanAbortError(signal?.reason));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener?.("abort", onAbort);
            resolve(undefined);
        }, ms);
        signal?.addEventListener?.("abort", onAbort, { once: true });
    });
}

/** Converts discovered actor titles into the existing 6.5.1 actress record shape. */
export class NewVideoScanController {
    /** @param {{state: any, readTitleKeywords: () => Promise<string[]>, actressInfo?: any, scope?: any, logger?: any, getTimestamp: () => string, backgroundWork?: any, sourceHealth?: any, events?: any, jquery?: (selector: string) => any, window?: Window, preserveNewVideo?: boolean, allowHidden?: boolean, onNewItems: (name: string, count: number) => void}} options */
    constructor(options) {
        this.state = options.state;
        this.readTitleKeywords = options.readTitleKeywords;
        this.actressInfo = options.actressInfo;
        this.scope = options.scope;
        this.backgroundWork = options.backgroundWork;
        this.allowHidden = options.allowHidden === true;
        this.preserveNewVideo = options.preserveNewVideo === true;
        this.sourceHealth = options.sourceHealth;
        this.events = options.events;
        this.jquery = options.jquery;
        this.window = options.window;
        this.logger = options.logger;
        this.getTimestamp = options.getTimestamp;
        this.onNewItems = options.onNewItems;
        this.disposed = false;
        /** @type {Set<() => void>} */ this.visibilityWaits = new Set();
        /** @type {Map<string, {lastAttemptTime: number, retryAt: number, failures: number}>} */ this.actorAttempts = new Map();
    }

    /** @param {any} [storage] */
    readActorAttempts(storage = this.sourceHealth?.storage) {
        if (!storage?.getLocal) return null;
        const raw = storage.getLocal(ACTOR_ATTEMPTS_KEY);
        if (!raw) return {};
        try {
            const parsed = JSON.parse(raw);
            if (Number.isInteger(parsed?.schema) && parsed.schema > 1) {
                throw new Error("演员尝试时间记录由更新版本创建");
            }
            if (parsed?.schema !== 1 || !parsed.entries || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
                throw new TypeError("演员尝试时间记录格式无效");
            }
            return /** @type {Record<string, {lastAttemptTime: number, retryAt: number, failures: number}>} */ (parsed.entries);
        } catch (error) {
            if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
            storage.setLocal?.(ACTOR_ATTEMPTS_KEY, JSON.stringify({ schema: 1, entries: {} }));
            this.logger?.warn?.("演员尝试时间记录已损坏，已重置", error);
            return {};
        }
    }

    /** @param {string} baseUrl @param {string} starId @param {any} [storage] @param {number} [now] */
    recordActorAttempt(baseUrl, starId, storage = this.sourceHealth?.storage, now = this.sourceHealth?.clock?.() ?? Date.now()) {
        if (!starId) return;
        const key = actorAttemptKey(baseUrl, starId);
        const persisted = this.readActorAttempts(storage);
        const prev = persisted?.[key] ?? this.actorAttempts.get(key);
        const failures = (Number(prev?.failures) || 0) + 1;
        const backoffMs = Math.min(ACTOR_ATTEMPT_MAX_BACKOFF_MS, ACTOR_ATTEMPT_BACKOFF_MS * (2 ** Math.min(failures - 1, 4)));
        const entry = { lastAttemptTime: now, retryAt: now + backoffMs, failures };
        this.actorAttempts.set(key, entry);
        if (persisted && storage?.setLocal) {
            persisted[key] = entry;
            storage.setLocal(ACTOR_ATTEMPTS_KEY, JSON.stringify({ schema: 1, entries: persisted }));
        }
    }

    /** @param {string} baseUrl @param {string} starId @param {any} [storage] */
    clearActorAttempt(baseUrl, starId, storage = this.sourceHealth?.storage) {
        if (!starId) return;
        const key = actorAttemptKey(baseUrl, starId);
        this.actorAttempts.delete(key);
        const persisted = this.readActorAttempts(storage);
        if (persisted && Object.hasOwn(persisted, key) && storage?.setLocal) {
            delete persisted[key];
            storage.setLocal(ACTOR_ATTEMPTS_KEY, JSON.stringify({ schema: 1, entries: persisted }));
        }
    }

    /** @param {any} actress @param {string} baseUrl @param {Record<string, {lastAttemptTime: number, retryAt: number, failures: number}> | null} persisted */
    getActorScheduleTime(actress, baseUrl, persisted) {
        const lastCheckMs = parseTaskTimestamp(actress?.lastCheckTime) ?? 0;
        const recordAttemptMs = parseTaskTimestamp(actress?.lastAttemptTime) ?? 0;
        const key = actorAttemptKey(baseUrl, actress?.starId || "");
        const attempt = persisted?.[key] ?? this.actorAttempts.get(key);
        const localAttemptMs = attempt ? Math.max(Number(attempt.lastAttemptTime) || 0, Number(attempt.retryAt) || 0) : 0;
        return Math.max(lastCheckMs, recordAttemptMs, localAttemptMs);
    }

    /** Fetch and persist one actor's manual scan through the same feature-owned write path. */
    /** @param {{starId: string, name: string}} actress @param {{baseUrl: string, onActorStart?: (actress: any, url: string) => void}} options */
    async scanActress(actress, options) {
        this.assertActive();
        const { starId, name } = actress, url = `${options.baseUrl}/actors/${starId}?t=d`;
        const [titleKeywords, blacklistCars] = await Promise.all([
            this.readTitleKeywords(), this.state.getBlacklistCarList(),
        ]);
        this.assertActive();
        const blacklistSet = new Set(blacklistCars.map((/** @type {any} */ item) => item.carNum));
        options.onActorStart?.(actress, url);
        try {
            const workIndex = await this.state.getActressWorkIndex?.();
            const movies = await this.readIncrementalMovies(starId, options.baseUrl, workIndex?.actors[starId]?.works, async () => {
                await sleepAbortable(10000, this.scope?.signal);
                return true;
            });
            this.assertActive();
            const result = await this.parseActorMovies(movies.items, starId, name, titleKeywords, blacklistSet, undefined, movies);
            this.sourceHealth?.clear(options.baseUrl, starId);
            return result;
        } catch (error) {
            if (isMissingActorSource(error)) this.sourceHealth?.unavailable(options.baseUrl, actress);
            throw error;
        }
    }

    /** @param {string} actorId @param {string} baseUrl @param {string[]} [works] @param {() => Promise<boolean>} [beforeNextPage] */
    async readIncrementalMovies(actorId, baseUrl, works, beforeNextPage) {
        this.assertActive();
        const actorRef = { actorId, baseUrl }, options = { scope: this.scope, ttlMs: 0 };
        const known = new Set(works);
        if (!this.actressInfo.moviePage) {
            return { items: await this.actressInfo.movies("javdb", actorRef, options), known, partial: false };
        }
        const items = [];
        /** @type {string | null | undefined} */
        let pageUrl;
        let partial = false, confirmedEmpty = false;
        for (let page = 1; page <= MAX_INCREMENTAL_PAGES; page++) {
            if (page > 1 && beforeNextPage && !await beforeNextPage()) break;
            this.assertActive();
            const result = await this.actressInfo.moviePage("javdb", actorRef, { ...options, pageUrl });
            this.assertActive();
            if (page === 1) confirmedEmpty = result.confirmedEmpty === true || result.state === "confirmed-empty";
            items.push(...result.items);
            pageUrl = result.nextUrl;
            partial = Boolean(pageUrl);
            if (!partial || !known.size || result.items.some((/** @type {any} */ item) => {
                const code = normalizeMovieCarNum(item.carNum);
                return code && known.has(code) && getMovieStateEligibility(item).eligible;
            })) break;
        }
        return { items, known, partial, confirmedEmpty };
    }

    /** Fetch every saved-actress page and persist only after pagination validates completely. */
    /** @param {{baseUrl: string, startUrl: string, force?: boolean, delayMs?: number, onPage?: (url: string, page: number) => void}} options */
    async syncFavoriteActresses(options) {
        this.assertActive();
        const expected = new URL("/users/collection_actors", options.baseUrl);
        /** @type {URL | null} */
        let currentUrl = new URL(options.startUrl, options.baseUrl);
        const visitedUrls = new Set();
        /** @type {any[]} */
        const actors = [];
        let pages = 0;

        while (currentUrl) {
            this.assertActive();
            if (currentUrl.origin !== expected.origin || currentUrl.pathname !== expected.pathname) {
                throw markCollectionParseError(new Error(`收藏演员分页地址越界: ${currentUrl.href}`));
            }
            if (visitedUrls.has(currentUrl.href)) {
                throw markCollectionParseError(new Error(`收藏演员分页循环: ${currentUrl.href}`));
            }
            if (pages >= 200) throw markCollectionParseError(new Error("收藏演员分页超过 200 页"));

            if (pages && options.delayMs) await sleepAbortable(options.delayMs, this.scope?.signal);
            if (!options.force) await this.backgroundWork?.waitForTurn({ signal: this.scope?.signal });
            this.assertActive();
            /** @type {string} */
            const pageUrl = currentUrl.href;
            visitedUrls.add(pageUrl);
            pages++;
            this.logger?.log?.(`正在抓取页面: ${pageUrl}`);
            options.onPage?.(pageUrl, pages);

            let parsed;
            try {
                parsed = await this.actressInfo.collection("javdb", { baseUrl: options.baseUrl, pageUrl }, { scope: this.scope });
                this.assertActive();
                if (parsed?.state !== "valid" || !Array.isArray(parsed.actors)) {
                    throw markCollectionParseError(new Error(`收藏演员页面无效: ${parsed?.state ?? "invalid"}`));
                }
                if (parsed.isEmpty && parsed.nextUrl) {
                    throw markCollectionParseError(new Error("收藏演员空页面包含下一页"));
                }
            } catch (error) {
                this.assertActive();
                if (isAbortError(error)) throw error;
                const taskError = markCollectionError(error);
                this.logger?.error?.(`抓取 ${pageUrl} 时发生错误，停止本轮同步:`, taskError);
                throw taskError;
            }

            actors.push(...parsed.actors);
            try {
                currentUrl = parsed.nextUrl ? new URL(parsed.nextUrl, pageUrl) : null;
            } catch (error) {
                throw markCollectionParseError(error);
            }
        }

        this.assertActive();
        if (actors.length) await this.state.addFavoriteActressList(actors);
        return { actors, pages };
    }

    /** Run the feature-owned actor scan while preserving the legacy scheduler result contract. */
    /** @param {{baseUrl: string, concurrency: number, sleepMs: number, batchSize?: number, intervalHours: number, ruleHours: number, force: boolean, storage?: any, isUnnecessaryCheck: (date: string, interval: number) => boolean, isNetworkBlocked: (error: unknown) => boolean, sleep: (ms: number) => Promise<unknown>, onActorStart?: (actress: any, url: string) => void}} options */
    async scanActresses(options) {
        this.assertActive();
        const actresses = await this.state.getFavoriteActressList();
        this.assertActive();
        const sorted = options.force || !options.batchSize ? sortActresses(actresses) : actresses;
        const result = {
            actressCount: sorted.length, eligibleCount: 0, success: 0, parseFailed: 0,
            networkFailed: 0, timedOut: 0, unavailable: 0, skippedUnavailable: 0, skippedUnreliable: 0, aborted: 0, skippedInterval: 0, skippedStopped: 0, fatal: false,
        };
        const attemptStorage = options.storage ?? this.sourceHealth?.storage;
        const persistedAttempts = this.readActorAttempts(attemptStorage);
        const hasAttempts = this.actorAttempts.size || Object.keys(persistedAttempts ?? {}).length;
        const now = this.sourceHealth?.clock?.() ?? Date.now();
        let retrying = false;
        /** @type {any[]} */
        const eligible = [];
        for (const actress of sorted) {
            if (!options.force && this.sourceHealth?.isDeferred(options.baseUrl, actress.starId)) result.skippedUnavailable++;
            else if (!options.force && actress.lastCheckTime && options.isUnnecessaryCheck(actress.lastCheckTime, options.intervalHours)) result.skippedInterval++;
            else if (shouldSkipStopped(actress.lastPublishTime, options.ruleHours)) result.skippedStopped++;
            else {
                result.eligibleCount++;
                if (!options.force && hasAttempts) {
                    const key = actorAttemptKey(options.baseUrl, actress.starId);
                    const attempt = persistedAttempts?.[key] ?? this.actorAttempts.get(key);
                    if (Number(attempt?.retryAt) > now) continue;
                    if (attempt) retrying = true;
                }
                eligible.push(actress);
            }
        }
        // Actors in backoff are still pending, even when there is no work ready in this batch.
        const batchSize = Math.min(eligible.length, options.batchSize ?? Infinity);
        const remaining = result.eligibleCount - batchSize;
        this.logger?.html?.(`<span class="jhs-task-emphasis">检测最新作品, 总任务数: ${eligible.length}, 并发限制:${options.concurrency}, 请求间隔时间:${options.sleepMs}ms</span>`);
        if (!eligible.length) return { ...result, remaining, blockedError: null };

        const [titleKeywords, blacklistCars, workIndex] = await Promise.all([
            this.readTitleKeywords(), this.state.getBlacklistCarList(), this.state.getActressWorkIndex?.(),
        ]);
        this.assertActive();
        const blacklistSet = new Set(blacklistCars.map((/** @type {any} */ item) => item.carNum));
        // A timeout stops the batch. Give untouched actors a turn even when all fit in one batch.
        if (retrying || eligible.length > batchSize) {
            eligible.sort((a, b) => {
                const timeDiff = this.getActorScheduleTime(a, options.baseUrl, persistedAttempts)
                    - this.getActorScheduleTime(b, options.baseUrl, persistedAttempts);
                if (timeDiff !== 0) return timeDiff;
                return (a.lastCheckTime || "").localeCompare(b.lastCheckTime || "");
            });
            eligible.length = batchSize;
        }
        let nextIndex = 0, stopWorkers = false, blockedError = null;
        const workerCount = Math.max(1, Math.min(options.concurrency, eligible.length));
        const workers = Array.from({ length: workerCount }, async () => {
            while (!stopWorkers && !this.disposed) {
                const index = nextIndex++;
                if (index >= eligible.length) return;
                if (!options.force) { await this.waitForVisible(); await this.backgroundWork?.waitForTurn({ signal: this.scope.signal }); }
                this.assertActive();
                if (stopWorkers) return;
                const actress = eligible[index], { name, starId } = actress, url = `${options.baseUrl}/actors/${starId}?t=d`;
                let movies;
                try {
                    this.assertActive();
                    options.onActorStart?.(actress, url);
                    movies = await this.readIncrementalMovies(starId, options.baseUrl, workIndex?.actors[starId]?.works, async () => {
                        if (stopWorkers) return false;
                        await options.sleep(options.sleepMs);
                        if (stopWorkers) return false;
                        if (!options.force) {
                            await this.waitForVisible();
                            await this.backgroundWork?.waitForTurn({ signal: this.scope.signal });
                        }
                        return !stopWorkers;
                    });
                    this.assertActive();
                    if (stopWorkers) return;
                } catch (error) {
                    this.assertActive();
                    if (isAbortError(error)) { stopWorkers = true; throw error; }
                    const failure = /** @type {any} */ (error);
                    if (failure?.code === "TIMEOUT") {
                        stopWorkers = true;
                        result.networkFailed++;
                        result.timedOut++;
                        this.recordActorAttempt(options.baseUrl, starId, attemptStorage);
                        const transport = failure.details?.transport;
                        this.logger?.warn?.(`演员作品请求超时（TIMEOUT${transport ? "，" + transport : ""}），保留原有记录，本轮暂停`);
                        return;
                    }
                    if (options.isNetworkBlocked(error)) {
                        // The open circuit refused dispatch, so this actor also remains unexecuted.
                        if (failure?.code !== "CIRCUIT_OPEN") result.networkFailed++;
                        stopWorkers = true;
                        throw error;
                    }
                    if (error instanceof JhsError && error.code === "PARSE_ERROR") {
                        result.parseFailed++;
                        this.recordActorAttempt(options.baseUrl, starId, attemptStorage);
                    } else if (isMissingActorSource(error)) {
                        this.sourceHealth?.unavailable(options.baseUrl, actress);
                        result.unavailable++;
                    } else {
                        result.networkFailed++;
                        this.recordActorAttempt(options.baseUrl, starId, attemptStorage);
                    }
                    this.logger?.error?.("检测演员来源失败:", url, error);
                    if (!stopWorkers && eligible.length - nextIndex > 0) await options.sleep(options.sleepMs);
                    continue;
                }
                try {
                    let actorSkipped = 0;
                    await this.parseActorMovies(movies.items, starId, name, titleKeywords, blacklistSet, skipped => {
                        actorSkipped += skipped;
                        result.skippedUnreliable += skipped;
                    }, movies);
                    this.sourceHealth?.clear(options.baseUrl, starId);
                    if (actorSkipped > 0) this.recordActorAttempt(options.baseUrl, starId, attemptStorage);
                    else this.clearActorAttempt(options.baseUrl, starId, attemptStorage);
                    result.success++;
                } catch (error) {
                    this.assertActive();
                    if (isAbortError(error)) { stopWorkers = true; throw error; }
                    result.parseFailed++;
                    this.recordActorAttempt(options.baseUrl, starId, attemptStorage);
                    this.logger?.error?.("解析或保存演员作品失败:", url, error);
                }
                if (!stopWorkers && eligible.length - nextIndex > 0) await options.sleep(options.sleepMs);
            }
            this.assertActive();
        });
        const settled = await Promise.allSettled(workers);
        this.assertActive();
        for (const worker of settled) if (worker.status === "rejected" && isAbortError(worker.reason)) throw worker.reason;
        const failure = settled.find((item) => item.status === "rejected");
        if (stopWorkers) result.aborted = Math.max(0, eligible.length - result.success - result.parseFailed - result.networkFailed - result.unavailable);
        if (failure?.status === "rejected") {
            if (!options.isNetworkBlocked(failure.reason)) throw failure.reason;
            blockedError = failure.reason;
            result.fatal = true;
            const seconds = blockedError?.details?.remainingSeconds;
            const reason = blockedError?.code === "CIRCUIT_OPEN"
                ? `JavDB 请求已熔断（CIRCUIT_OPEN）${seconds > 0 ? "，剩余 " + seconds + " 秒" : ""}`
                : `JavDB 访问受限（${blockedError?.code || "网络阻断"}）`;
            this.logger?.warn?.(`${reason}，本轮停止，未执行 ${result.aborted}`);
        }
        return { ...result, remaining, blockedError };
    }

    /** @param {any[]} items @param {string} starId @param {string} name @param {string[]} titleKeywords @param {Set<string>} blacklistSet @param {(count: number) => void} [onSkipped] @param {{known?: Set<string>, partial?: boolean, confirmedEmpty?: boolean}} [scan] */
    async parseActorMovies(items, starId, name, titleKeywords, blacklistSet, onSkipped = count => this.logger?.warn?.("已跳过番号待确认的作品", count), { known, partial = false, confirmedEmpty } = {}) {
        this.assertActive();
        if (!items.length) {
            if (confirmedEmpty === false) {
                throw new JhsError("PARSE_ERROR", "未确认演员作品列表为空，已保留原有新作记录", { details: { reason: "unconfirmed-empty" } });
            }
            const saved = await this.state.updateFavoriteActress({ starId, lastCheckTime: this.getTimestamp(), newVideoList: [] }, { scan: true });
            if (saved === false) throw new Error("演员记录已不存在");
            return 0;
        }

        const verified = items.filter(item => getMovieStateEligibility(item).eligible);
        const incomplete = verified.length < items.length;
        if (incomplete) onSkipped(items.length - verified.length);
        if (!verified.length) return 0;
        const publishTimes = verified.map((item) => item.publishTime).filter(Boolean);
        const candidates = verified.filter((item) => {
            if (!item.carNum || blacklistSet.has(item.carNum)) return false;
            return !findMatchedTitleKeyword(titleKeywords, item.title || "", item.displayCarNum ?? item.carNum);
        }).map((item) => ({
            carNum: item.carNum, coverUrl: item.coverUrl || "", title: item.title || "", publishTime: item.publishTime || "",
            score: Number(item.score) || 0, voteCount: Number(item.voteCount) || 0, url: item.url || "",
        }));
        const [carMap, decisions, actresses] = await Promise.all([
            this.state.getCarMap(), this.state.getNewVideoDecisions(),
            this.preserveNewVideo || incomplete || known?.size ? this.state.getFavoriteActressList() : [],
        ]);
        this.assertActive();
        const previous = actresses.find((/** @type {any} */ actress) => actress.starId === starId);
        const queued = new Set((previous?.newVideoList || []).map((/** @type {any} */ entry) =>
            normalizeMovieCarNum(typeof entry === "string" ? entry : entry.carNum)));
        const freshItems = candidates.filter(item => {
            const code = normalizeMovieCarNum(item.carNum);
            return queued.has(code) || (!carMap.has(item.carNum) && (!code || !known?.has(code)));
        });
        const fresh = freshItems.filter(item => !carMap.has(item.carNum) && decisions[item.carNum]?.action !== "dismissed");
        const verifiedCodes = new Set(verified.map(item => normalizeMovieCarNum(item.carNum)));
        const retained = incomplete ? (previous?.newVideoList ?? []).filter((/** @type {any} */ entry) =>
            !verifiedCodes.has(normalizeMovieCarNum(typeof entry === "string" ? entry : entry.carNum))) : [];
        const saved = await this.state.updateFavoriteActress({
            starId, ...(!incomplete && { lastCheckTime: this.getTimestamp() }), newVideoList: [...freshItems, ...retained],
            lastPublishTime: selectLatestPublishTime(incomplete ? [...publishTimes, previous?.lastPublishTime].filter(Boolean) : publishTimes),
        }, { scan: true, ...(partial && { keepUnseen: true }) });
        if (saved === false) throw new Error("演员记录已不存在");
        if (!this.disposed && !this.scope?.disposed) {
            await this.state.mergeActressWorkIndex?.(starId, verified.map(item => item.carNum));
        }
        if (!this.disposed && !this.scope?.disposed && fresh.length) {
            try { this.onNewItems(name, fresh.length); }
            catch (error) {
                this.logger?.warn?.("新作品扫描结果已保存，但提示通知失败", error);
            }
        }
        return fresh.length;
    }

    async needsProfileBackfillInit() {
        return !(await this.state.getActressProfileBackfillState()).initialized;
    }

    /** @param {{baseUrl: string, scope?: LifecycleScope, concurrency?: number, delayMs?: number, storage?: any, assertScanAllowed?: () => void, rememberRestriction?: (error: unknown) => void}} options */
    async triggerWorkIndexBackfill(options) {
        const scope = options.scope ?? this.scope;
        const status = (/** @type {string} */ message) => {
            if (!this.disposed && !scope?.disposed) this.jquery?.("#checkNewVideoMsg").text(message);
        };
        const run = async () => {
            let updated = false;
            try {
                status("正在补齐演员作品索引…");
                const result = await this.backfillActorWorkIndex({ ...options, scope, onSaved: () => { updated = true; } });
                status(result.blocked ? "访问受限，已保存进度，稍后可继续"
                    : result.timedOut ? "作品索引请求超时，已保留进度，稍后可继续"
                    : `作品索引补齐：完成 ${result.completed}/${result.total}`);
                return result;
            } finally {
                if (updated && !this.scope?.disposed) await this.events?.emit("actress-changed", { reason: "favorite-work-index-backfill" });
            }
        };
        try {
            const locks = this.window?.navigator.locks ?? globalThis.navigator?.locks;
            return locks ? await locks.request("jhsBackfillActressWorks", { ifAvailable: true }, lock => {
                if (lock) return run();
                status("已有作品索引补齐任务在运行");
                return null;
            }) : await run();
        } catch (error) {
            if (isAbortError(error)) return null;
            status("作品索引补齐失败");
            this.logger?.warn?.("作品索引补齐失败", error);
            return null;
        }
    }

    /** @param {{baseUrl: string, scope?: LifecycleScope, concurrency?: number, delayMs?: number, storage?: any, assertScanAllowed?: () => void, rememberRestriction?: (error: unknown) => void, onSaved?: () => void}} options */
    async backfillActorWorkIndex({ baseUrl, scope = this.scope, concurrency = 1, delayMs = 1000, storage, assertScanAllowed, rememberRestriction, onSaved }) {
        const signal = scope?.signal;
        const assertActive = () => {
            this.assertActive();
            if (signal?.aborted) throw createScanAbortError(signal.reason);
        };
        const fallbackGuard = createRestrictionGuard(storage ?? this.sourceHealth?.storage, this.sourceHealth?.clock ?? Date.now);
        const checkAllowed = assertScanAllowed ?? (() => fallbackGuard.assertScanAllowed(this.window?.document?.body?.innerText));
        const recordRestriction = rememberRestriction ?? fallbackGuard.rememberRestriction;
        assertActive();
        try {
            checkAllowed();
        } catch (error) {
            recordRestriction(error);
            this.logger?.warn?.("演员作品索引补齐暂停:", error);
            return { total: 0, completed: 0, blocked: true };
        }
        const [actresses, index] = await Promise.all([this.state.getFavoriteActressList(), this.state.getActressWorkIndex()]);
        assertActive();
        if (!index) throw new Error("演员作品索引来自更新版本");
        const due = actresses.filter((/** @type {{starId: string}} */ actor) => actor.starId && !index.actors[actor.starId]?.backfilled);
        let offset = 0, completed = 0, blocked = false, stopped = false, timedOut = false;
        const workers = Array.from({ length: Math.min(due.length, Math.max(1, concurrency)) }, async () => {
            while (!stopped && offset < due.length) {
                const { starId } = due[offset++], entry = index.actors[starId];
                let pageUrl = entry?.nextUrl ?? undefined, page = entry?.nextPage ?? 1;
                try {
                    while (!stopped) {
                        await this.waitForVisible(signal);
                        await this.backgroundWork?.waitForTurn({ signal });
                        assertActive();
                        if (stopped) return;
                        try {
                            checkAllowed();
                        } catch (error) {
                            recordRestriction(error);
                            stopped = blocked = true;
                            this.logger?.warn?.("演员作品索引补齐暂停:", starId, error);
                            return;
                        }
                        const { items, nextUrl } = await this.actressInfo.moviePage("javdb", { actorId: starId, baseUrl }, { scope, pageUrl, page, ttlMs: 0 });
                        assertActive();
                        const backfilled = !nextUrl || page >= MAX_BACKFILL_PAGES;
                        const saved = await this.state.mergeActressWorkIndex(starId,
                            items.filter((/** @type {any} */ item) => getMovieStateEligibility(item).eligible).map((/** @type {any} */ item) => item.carNum),
                            { backfilled, nextPage: page + 1, nextUrl: backfilled ? null : nextUrl, signal });
                        if (!saved) break;
                        onSaved?.();
                        if (backfilled) {
                            completed++;
                            break;
                        }
                        pageUrl = nextUrl;
                        page++;
                        if (!stopped) await sleepAbortable(delayMs, signal);
                    }
                } catch (error) {
                    if (isAbortError(error) || signal?.aborted || this.disposed || this.scope?.disposed) {
                        stopped = true;
                        throw error;
                    }
                    if (/** @type {any} */ (error)?.code === "TIMEOUT") {
                        stopped = timedOut = true;
                    } else if (isTransientBlockError(error) || /** @type {any} */ (error)?.code === "AUTH_REQUIRED") {
                        stopped = blocked = true;
                        recordRestriction(error);
                    }
                    this.logger?.warn?.("演员作品索引补齐暂停:", starId, error);
                }
                if (!stopped && offset < due.length) await sleepAbortable(delayMs, signal);
            }
        });
        const settled = await Promise.allSettled(workers);
        const failure = settled.find(worker => worker.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        return { total: due.length, completed, blocked, ...(timedOut ? { timedOut: true } : {}) };
    }

    /** @param {Record<string, any>} [options] @param {{signal?: AbortSignal, isListPage?: () => boolean}} [caller] */
    async triggerProfileBackfill(options = {}, caller = {}) {
        const { requireListPage = false, waitForLock, onProgress, ...backfill } = options;
        const signals = new Set([this.scope?.signal, caller.signal]);
        const canRun = () => !this.disposed && (!requireListPage || caller.isListPage?.());
        if (!canRun() || [...signals].some(signal => signal?.aborted)) return null;
        const scope = !this.scope || (caller.signal && caller.signal !== this.scope.signal)
            ? new LifecycleScope("actress-profile-backfill") : this.scope;
        const ownsScope = scope !== this.scope;
        if (ownsScope) for (const signal of signals) if (signal) scope.listen(signal, "abort", () => scope.dispose(), { once: true });
        const status = (/** @type {string} */ message) => {
            if (!scope.disposed && canRun()) this.jquery?.("#checkNewVideoMsg").text(message);
        };
        const run = async () => {
            if (!canRun() || scope.disposed) return null;
            let updated = 0;
            try {
                const summary = await this.backfillFavoriteProfiles({
                    ...backfill, scope, onBatchCommitted: (/** @type {number} */ count) => { updated += count; },
                    onProgress: (/** @type {{processed: number, total: number}} */ progress) => {
                        status(`正在补齐演员资料 (${progress.processed}/${progress.total})…`);
                        onProgress?.(progress);
                    },
                });
                updated = summary.updated;
                if (summary.total) status(`演员资料补齐：更新 ${summary.updated}，未变 ${summary.unchanged}，失败 ${summary.failed}${summary.rateLimited ? `，限流 ${summary.rateLimited}` : ""}`);
                return summary;
            } finally {
                if (updated) {
                    try { await this.events?.emit("new-video-changed", { reason: "favorite-profile-backfill", carNums: [] }); }
                    catch (error) {
                        this.logger?.warn("演员资料已保存，刷新通知失败", error);
                    }
                }
            }
        };
        try {
            const locks = this.window?.navigator.locks ?? globalThis.navigator?.locks;
            if (!locks) return await run();
            const waits = waitForLock ?? (Boolean(backfill.starIds?.length) || backfill.force || backfill.refresh);
            return await locks.request("jhsBackfillActressProfiles", waits ? { signal: scope.signal } : { ifAvailable: true }, lock => lock ? run() : null);
        } catch (error) {
            if (isAbortError(error)) return null;
            status("演员资料补齐失败");
            this.logger?.error("演员身材资料补齐出现错误:", error);
            return null;
        } finally {
            if (ownsScope) scope.dispose();
        }
    }

    /**
     * Save completed lookups in batches and mark the initial sweep only after an untargeted run finishes.
     * @param {{now?: number, concurrency?: number, delayMs?: number, limit?: number, starIds?: string[], force?: boolean, refresh?: boolean, commitBatchSize?: number, scope?: any, onBatchCommitted?: (count: number) => void, onProgress?: (progress: {processed: number, total: number, updated: number, unchanged: number, failed: number, rateLimited: number}) => void}} [options]
     */
    async backfillFavoriteProfiles({ now = Date.now(), concurrency = 2, delayMs = 150, limit = Infinity, starIds, force = false, refresh = false, commitBatchSize = 10, scope = this.scope, onBatchCommitted, onProgress } = {}) {
        const signal = scope?.signal;
        const assertActive = () => {
            this.assertActive();
            if (signal?.aborted) throw createScanAbortError(signal.reason);
        };
        assertActive();
        const { actresses, state } = await this.state.getActressProfileBackfillSnapshot();
        assertActive();

        const targetIds = starIds?.length ? new Set(starIds.map(id => id.trim())) : null;
        const attempts = /** @type {Record<string, number>} */ (state.entries);
        const currentIds = new Set();
        /** @type {Array<{actress: any, starId: string, profile: ReturnType<typeof readVerifiedActressProfile>}>} */
        const due = [];
        for (const actress of actresses) {
            const starId = String(actress?.starId || "").trim();
            if (!starId) continue;
            currentIds.add(starId);
            if (targetIds && !targetIds.has(starId)) continue;
            const profile = readVerifiedActressProfile(actress);
            const cooldown = profile ? CACHE_TTL.actressInfo : CACHE_TTL.actressInfoNegative;
            if (force || !Object.hasOwn(attempts, starId) || now - attempts[starId] >= cooldown) {
                due.push({ actress, starId, profile });
            }
        }

        const total = Math.min(due.length, limit);
        const batchSize = Math.max(1, Math.trunc(Number(commitBatchSize) || 10));
        const pendingAttempts = new Map();
        /** @type {Array<{starId: string, actressProfile: NonNullable<ReturnType<typeof normalizeActressProfileData>>}>} */
        const pendingProfiles = [];
        let prune = Object.keys(attempts).some(id => !currentIds.has(id));
        let nextIndex = 0, processed = 0, updated = 0, unchanged = 0, failed = 0, rateLimited = 0;
        let stopped = false, writeFailed = false;
        let writes = Promise.resolve();

        const flush = (completeInitialRun = false) => {
            const next = writes.then(async () => {
                if (writeFailed || (!pendingAttempts.size && !prune && !completeInitialRun)) return;
                assertActive();
                const batch = pendingProfiles.splice(0);
                const attempts = new Map(pendingAttempts);
                pendingAttempts.clear();
                const committed = await this.state.batchUpdateFavoriteActressProfiles(batch, {
                    generation: state.generation, actorRevisions: state.actorRevisions, attempts, completeInitialRun, signal,
                });
                prune = false;
                updated += committed;
                unchanged += batch.length - committed;
                if (committed) onBatchCommitted?.(committed);
            });
            writes = next.catch(() => { writeFailed = true; stopped = true; });
            return next;
        };

        const lookupOptions = refresh ? { scope, refresh: true } : { scope };
        const workerCount = Math.min(total, Math.max(1, Math.trunc(Number(concurrency) || 1)));
        const workers = Array.from({ length: workerCount }, async () => {
            while (!stopped && nextIndex < total) {
                const { actress, starId, profile } = due[nextIndex++];
                await this.waitForVisible(signal);
                await this.backgroundWork?.waitForTurn?.({ signal });
                assertActive();
                if (stopped) return;
                const names = collectActressLookupNames(actress.name, actress.allName);
                try {
                    const result = names.length ? await this.actressInfo.lookupAny(names, lookupOptions) : null;
                    assertActive();
                    if (stopped) return;
                    const nextProfile = result && normalizeActressProfileData({ ...result.info, matchedName: result.matchedName });
                    pendingAttempts.set(starId, now);
                    if (nextProfile && !isSameActressProfile(profile, nextProfile)) pendingProfiles.push({ starId, actressProfile: nextProfile });
                    else unchanged += 1;
                } catch (error) {
                    if (isAbortError(error) || this.disposed || signal?.aborted) {
                        stopped = true;
                        throw error;
                    }
                    if (isTransientBlockError(error)) {
                        stopped = true;
                        rateLimited += 1;
                        this.logger?.warn?.("演员身材资料补齐触发限流，本轮停止", error);
                    } else {
                        failed += 1;
                        this.logger?.warn?.("演员身材资料补齐失败:", starId, error);
                    }
                }
                if (pendingAttempts.size >= batchSize) await flush();
                processed += 1;
                assertActive();
                try { onProgress?.({ processed, total, updated, unchanged, failed, rateLimited }); }
                catch (error) { this.logger?.warn?.("演员资料补齐进度回调失败", error); }
                if (!stopped && nextIndex < total) await sleepAbortable(delayMs, signal);
            }
        });

        const settled = await Promise.allSettled(workers);
        const failure = settled.find(item => item.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        assertActive();
        await flush(!targetIds && !state.initialized && processed === due.length && (total === 0 || failed < total) && !rateLimited);
        return { total, updated, unchanged, failed, rateLimited };
    }

    /** @param {AbortSignal} [signal] */
    async waitForVisible(signal = this.scope?.signal) {
        if (this.allowHidden) return;
        const doc = this.window?.document ?? globalThis.document;
        if (!doc?.hidden) return;
        await new Promise((resolve, reject) => {
            const cleanup = () => {
                this.visibilityWaits.delete(abort);
                doc.removeEventListener("visibilitychange", check);
                signal?.removeEventListener("abort", abort);
            };
            const check = () => { if (!doc.hidden) { cleanup(); resolve(undefined); } };
            const abort = () => { cleanup(); reject(new DOMException("Scan disposed", "AbortError")); };
            this.visibilityWaits.add(abort);
            doc.addEventListener("visibilitychange", check);
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted || this.disposed) abort(); else check();
        });
    }

    dispose() {
        for (const abort of this.visibilityWaits) abort();
        this.disposed = true;
    }

    assertActive() {
        if (this.disposed || this.scope?.disposed) throw createScanAbortError(this.scope?.signal?.reason);
    }
}

const COLLECTION_NETWORK_CODES = new Set([
    "NETWORK_ERROR", "TIMEOUT", "AUTH_REQUIRED", "RATE_LIMITED", "CF_BLOCKED", "CIRCUIT_OPEN",
]);

/** Keep the task adapter's established error categories for its retry UI. @param {unknown} error */
function markCollectionError(error) {
    const source = /** @type {any} */ (error);
    const marked = source instanceof Error ? source : new Error(String(source));
    if (COLLECTION_NETWORK_CODES.has(source?.code)) /** @type {any} */ (marked)._taskNetwork = true;
    else if (!Object.prototype.hasOwnProperty.call(marked, "_taskParse")) /** @type {any} */ (marked)._taskParse = true;
    return marked;
}

/** @param {unknown} error */
function markCollectionParseError(error) {
    const marked = error instanceof Error ? error : new Error(String(error));
    /** @type {any} */ (marked)._taskParse = true;
    return marked;
}

/** Match the legacy sort order, including missing publish times at the end. @param {any[]} actresses */
function sortActresses(actresses) {
    /** @type {any[]} */ const withPublishTime = [];
    /** @type {any[]} */ const withoutPublishTime = [];
    for (const actress of actresses) (null == actress.lastPublishTime ? withoutPublishTime : withPublishTime).push(actress);
    withPublishTime.sort((left, right) => {
        const countDifference = (right.newVideoList?.length ?? 0) - (left.newVideoList?.length ?? 0);
        if (countDifference) return countDifference;
        const leftTime = new Date(left.lastPublishTime), rightTime = new Date(right.lastPublishTime);
        const dateDifference = !Number.isNaN(leftTime.getTime()) && !Number.isNaN(rightTime.getTime())
            ? rightTime.getTime() - leftTime.getTime()
            : String(right.lastPublishTime).localeCompare(String(left.lastPublishTime));
        return dateDifference;
    });
    return [...withPublishTime, ...withoutPublishTime];
}
