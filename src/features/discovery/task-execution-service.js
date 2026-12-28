// @ts-check
import { sleep } from "../../core/timing.js";
import { getNowStr, getHourDifference } from "../../core/ui-date-time.js";

import { _, normalizeCarNum } from "../../core/constants.js";
import { assertJavDbScanAllowed } from "../../core/javdb-scan-guard.js";
import { JhsError, isAbortError, isTransientBlockError } from "../../core/jhs-error.js";
import { parseNumberSetting, parseTaskTimestamp } from "../../core/feature-helpers.js";
import { ACTRESS_SCAN_LOCK, detectSite } from "../../core/site-context.js";
import { getTaskIntervalDefinition, parseTaskInterval } from "./task-intervals.js";

/** @typedef {"blacklist" | "favoriteActress" | "newVideo"} TaskName */
/** @typedef {Record<string, any>} TaskRecord */
/** @typedef {{ attempted: boolean, completed: boolean, fatal: boolean, success: number, networkFailed: number, parseFailed: number, aborted: number, skippedInterval: number, skippedStopped: number, [key: string]: any }} TaskResult */

/** Runs due background scans behind the Scheduler Feature and preserves the 6.5.1 task metadata contract. */
export class TaskExecutionService {
    /** @param {{runtimeServices: Record<string, any> & {settings: Pick<import("../../services/settings-service.js").SettingsService, "readStoredSnapshot" | "snapshot">}, blacklist?: {available: () => boolean, resetStatus?: () => Promise<unknown>}, sleep?: (ms: number) => Promise<unknown>, logger: any, jquery: (selector: any) => any, window: Window & typeof globalThis, notifications: any, getNewVideoScanner?: () => any, getBlacklistScanner?: () => any}} options */
    constructor(options) {
        this.runtimeServices = Object.freeze({ ...options.runtimeServices });
        this.settings = options.runtimeServices.settings;
        this.blacklist = options.blacklist;
        this.sleep = options.sleep ?? sleep;
        this.logger = options.logger;
        this.jquery = options.jquery;
        this.window = options.window;
        this.notifications = options.notifications;
        this.singleTaskKey = ACTRESS_SCAN_LOCK;
        /** @type {any} */ this.taskConfig = null;
        this.lastCheckFavoriteActressTimeKey = "jhs_time_checkFavoriteActress";
        this.lastCheckBlacklistTimeKey = "jhs_time_checkBlacklist";
        this.lastCheckNewVideoTimeKey = "jhs_time_checkNewVideo";
        this.taskConfigDirty = !1;
        /** @type {Promise<any> | null} */ this.configLoadPromise = null;
        this.configLoadQueued = !1;
        /** @type {Promise<any> | null} */ this.configRefreshPromise = null;
        this.configRefreshQueued = !1;
        /** @type {Set<string>} */ this.activeTasks = new Set();
        this.getNewVideoScanner = options.getNewVideoScanner ?? (() => null);
        this.getBlacklistScanner = options.getBlacklistScanner ?? (() => null);
        this.disposed = false;
    }
    /** @param {string} name */
    getRuntimeService(name) {
        if (!Object.prototype.hasOwnProperty.call(this.runtimeServices, name)) throw new Error(`TaskExecutionService 未注入运行时依赖 ${name}`);
        return this.runtimeServices[name];
    }
    /** Read the host list-page flag without assuming it exists. */
    getHostListPageFlag() { return /** @type {{ isListPage?: boolean }} */ (this.window).isListPage; }
    get featureNewVideoScanController() { return this.disposed ? null : this.getNewVideoScanner(); }
    get featureBlacklistScanController() { return this.disposed ? null : this.getBlacklistScanner(); }
    dispose() { this.disposed = true; }
    /** @param {any} e */
    isNetworkBlocked(e) {
        return isAbortError(e) || isTransientBlockError(e) || !0 === e?._cfBlocked || !0 === e?._circuitBroken;
    }
    /** @param {Record<string, any>} [extra] @returns {TaskResult} */
    createTaskResult(extra = {}) {
        return { attempted: !1, completed: !1, fatal: !1, success: 0, networkFailed: 0, parseFailed: 0, aborted: 0, skippedInterval: 0, skippedStopped: 0, ...extra };
    }
    /** @param {string} name @param {() => Promise<any>} runner */
    async runBackgroundTask(name, runner) {
        try {
            return await runner();
        } catch (error) {
            if (this.isNetworkBlocked(error) || /** @type {any} */ (error)?.code === "AUTH_REQUIRED") throw error;
            return this.logger.error(`${name}执行失败，继续后续后台任务`, error), this.createTaskResult({ attempted: !0, error });
        }
    }
    /** @param {string | number | Date} e @param {string | number} t */
    isUnnecessaryCheck(e, t) {
        if (!t) throw new Error("未传入checkIntervalTime");
        t = parseInt(String(t));
        return getHourDifference(new Date(e), new Date) < t;
    }
    /** @param {TaskName} name */
    getTaskSchedule(name) {
        const completedKey = { blacklist: this.lastCheckBlacklistTimeKey, favoriteActress: this.lastCheckFavoriteActressTimeKey, newVideo: this.lastCheckNewVideoTimeKey }[name];
        return { completedKey, attemptKey: completedKey + "_attempt", nextKey: completedKey + "_next", intervalSetting: getTaskIntervalDefinition(name).key };
    }
    /** @param {TaskName} name */
    getTaskScheduleState(name) {
        const storage = this.getRuntimeService("storage"), schedule = this.getTaskSchedule(name), completed = parseTaskTimestamp(storage.getLocal(schedule.completedKey)), attempt = parseTaskTimestamp(storage.getLocal(schedule.attemptKey));
        return { ...schedule, completed, attempt, pending: null != attempt && (null == completed || attempt > completed) };
    }
    /** 返回当前标签页可证明的任务状态，不写入调度数据。 */
    /** @param {TaskName} name */
    getTaskStatusSnapshot(name) {
        const state = this.getTaskScheduleState(name), storedNext = parseTaskTimestamp(this.getRuntimeService("storage").getLocal(state.nextKey));
        const nextAt = null == storedNext ? state.pending && null != state.attempt ? state.attempt + 3e5 : 0 : storedNext, now = Date.now();
        let status = "idle";
        if (this.activeTasks.has(name)) status = "running";
        else if (state.pending && now < nextAt) status = "pending";
        else if (null == storedNext || now >= nextAt) status = "due";
        const sourceHealth = name === "newVideo" ? this.featureNewVideoScanController?.sourceHealth : null;
        const unavailableCount = sourceHealth?.list(this.javDbUrl || this.getConfiguredSiteOrigin("javDbBtn")).length ?? 0;
        return { name, ready: this.getHostListPageFlag() !== false, state: status, completedAt: state.completed, attemptAt: state.attempt, nextAt, isPending: state.pending, unavailableCount, pendingUntil: state.pending ? nextAt : null };
    }
    /** @param {string} name @param {string} phase */
    async emitTaskStatus(name, phase) {
        try {
            await this.getRuntimeService("events")?.emit?.("task-status-changed", { taskName: name, phase }, { broadcast: this.runtimeServices.runWithoutPage === true });
        } catch (error) {
            this.logger.error(`任务状态通知失败: ${name}/${phase}`, error);
        }
    }
    /** @param {string} reason @param {unknown[]} [carNums] */
    async emitNewVideoChanged(reason, carNums = []) {
        try {
            await this.getRuntimeService("events")?.emit?.("new-video-changed", { reason, carNums: carNums.map(normalizeCarNum).filter(Boolean) });
        } catch (error) {
            this.logger.error("新作品状态通知失败", error);
        }
    }
    /** @param {string} taskName @param {unknown} error */
    reportCompletedNoticeFailure(taskName, error) {
        this.logger.warn?.(`${taskName}状态已记录，但结束通知失败`, error);
    }
    /** @param {TaskName} name @param {() => Promise<any>} runner */
    async withActiveTask(name, runner) {
        this.activeTasks.add(name);
        try {
            await this.emitTaskStatus(name, "started");
            return await runner();
        } finally {
            this.activeTasks.delete(name), await this.emitTaskStatus(name, "finished");
        }
    }
    /** @param {TaskName} name */
    async getLatestTaskInterval(name) {
        const schedule = this.getTaskSchedule(name);
        const settings = await this.settings.readStoredSnapshot();
        return parseTaskInterval(name, settings[schedule.intervalSetting]);
    }
    /** @param {TaskName} name @param {boolean} [force] */
    async shouldStartTask(name, force = !1) {
        if (name === "newVideo" || name === "favoriteActress") this.assertScanAllowed();
        if (force && name === "newVideo") {
            const { attempt } = this.getTaskScheduleState(name);
            if (this.activeTasks.has(name) || attempt != null && Date.now() - attempt < 300000) {
                this.jquery("#checkNewVideoMsg").text("距上次检测不足 5 分钟，本次未发起请求");
                return false;
            }
        }
        if (force) return !0;
        const storage = this.getRuntimeService("storage"), schedule = this.getTaskSchedule(name);
        let next = parseTaskTimestamp(storage.getLocal(schedule.nextKey));
        if (null == next) {
            const { completed, attempt, pending } = this.getTaskScheduleState(name);
            next = pending && attempt != null ? attempt + 3e5 : null == completed ? 0 : completed + 36e5 * await this.getLatestTaskInterval(name);
            storage.setLocal(schedule.nextKey, String(next));
        }
        return Date.now() >= next;
    }
    /** @param {TaskName} name */
    beginTaskAttempt(name) {
        const storage = this.getRuntimeService("storage"), schedule = this.getTaskSchedule(name), completed = parseTaskTimestamp(storage.getLocal(schedule.completedKey));
        const now = Math.floor(Date.now() / 1e3) * 1e3, attempt = null == completed ? now : Math.max(now, completed + 1e3);
        storage.setLocal(schedule.attemptKey, String(attempt)), storage.setLocal(schedule.nextKey, String(attempt + 3e5));
        return attempt;
    }
    /** @param {TaskName} name @param {boolean} completed */
    async finalizeTask(name, completed) {
        const storage = this.getRuntimeService("storage"), schedule = this.getTaskSchedule(name);
        if (!completed) return storage.setLocal(schedule.nextKey, String(Date.now() + 3e5));
        const attempt = parseTaskTimestamp(storage.getLocal(schedule.attemptKey)) || 0, completedAt = Math.max(Math.floor(Date.now() / 1e3) * 1e3, attempt), interval = await this.getLatestTaskInterval(name);
        storage.setLocal(schedule.completedKey, getNowStr("-", ":", completedAt)), storage.setLocal(schedule.nextKey, String(completedAt + 36e5 * interval));
    }
    async recalculateSchedules() {
        await this.loadConfig();
        for (const [name, interval] of /** @type {Array<[TaskName, number]>} */ ([ [ "blacklist", this.taskConfig.checkBlacklist_intervalTime ], [ "favoriteActress", this.taskConfig.checkFavoriteActress_IntervalTime ], [ "newVideo", this.taskConfig.checkNewVideo_intervalTime ] ])) {
            const state = this.getTaskScheduleState(name);
            if (state.pending) continue;
            this.getRuntimeService("storage").setLocal(state.nextKey, String(null == state.completed ? Date.now() : state.completed + 36e5 * interval));
        }
    }
    async invalidateConfig(recalculate = !1) {
        this.taskConfigDirty = !0;
        if (!recalculate) return;
        if (this.configRefreshPromise) return this.configRefreshQueued = !0, this.configRefreshPromise;
        return this.configRefreshPromise = (async () => {
            do {
                this.configRefreshQueued = !1, await this.recalculateSchedules();
            } while (this.configRefreshQueued);
        })().finally((() => {
            this.configRefreshPromise = null;
        })), this.configRefreshPromise;
    }
    /** Remember server restrictions independently of task completion or settings changes. */
    /** @param {any} error */
    rememberRestriction(error) {
        if (!["RATE_LIMITED", "AUTH_REQUIRED", "CF_BLOCKED"].includes(error?.code)) return;
        const storage = this.getRuntimeService("storage");
        const until = Math.max(Number(storage.getLocal("jhs_javdb_scan_pause_until")) || 0,
            Number(error.details?.resumeAt) || Date.now() + (error.code === "RATE_LIMITED" ? 86400000 : 300000));
        storage.setLocal("jhs_javdb_scan_pause_until", String(until));
        storage.setLocal(this.getTaskSchedule("newVideo").nextKey, String(until));
    }
    assertScanAllowed() {
        const until = Number(this.getRuntimeService("storage").getLocal("jhs_javdb_scan_pause_until"));
        if (until > Date.now()) throw new JhsError("RATE_LIMITED", "JavDB 检测已暂停", { details: { resumeAt: until } });
        try { assertJavDbScanAllowed(this.window?.document?.body?.innerText); }
        catch (error) { this.rememberRestriction(error); throw error; }
    }
    async doTask() {
        if (!this.getHostListPageFlag()) return;
        await this.loadConfig();
        this.javDbUrl = this.getConfiguredSiteOrigin("javDbBtn");
        const allowProfileBackfill = await this.window.navigator.locks.request(this.singleTaskKey, { ifAvailable: true }, async lock => {
            if (!lock || !this.getHostListPageFlag()) return false;
            if (!detectSite(this.window.location).isJavBus) this.assertScanAllowed();
            const config = this.taskConfig;
            if (config.enableCheckBlacklist === _) await this.runBackgroundTask("黑名单检测", () => this.checkBlacklist());
            if (detectSite(this.window.location).isJavBus) return false;

            const sync = config.enableCheckFavoriteActress === _ && (this.runtimeServices.runWithoutPage || this.jquery('a[href*="/users/profile"]').length);
            const discover = config.enableCheckNewVideo === _;
            if (!sync && !discover) return false;
            const favorites = sync && await this.runBackgroundTask("演员收藏同步", () => this.checkFavoriteActress());
            const videos = discover && await this.runBackgroundTask("新作品检测", () => this.checkNewVideo());
            if (videos?.timedOut) return false;
            return favorites?.attempted || videos?.attempted || await this.featureNewVideoScanController?.needsProfileBackfillInit();
        }).catch(error => {
            if (this.isNetworkBlocked(error)) this.logger.warn("后台检测已停止", error);
            else this.logger.error("后台任务失败", error);
        });
        if (!allowProfileBackfill || this.disposed || !this.getHostListPageFlag()) return;
        return this.triggerProfileBackfill({ requireListPage: true, concurrency: 1, delayMs: 3000, limit: 3 });
    }

    /** @param {Record<string, any>} [options] */
    async triggerProfileBackfill(options = {}) {
        const scanner = this.featureNewVideoScanController;
        if (this.disposed || !scanner) return null;
        const scope = await this.runtimeServices.scope?.();
        return scanner.triggerProfileBackfill(options, { signal: scope?.signal, isListPage: () => Boolean(this.getHostListPageFlag()) });
    }
    /** @param {Record<string, any>} [options] */
    async triggerWorkIndexBackfill(options = {}) {
        const scanner = this.featureNewVideoScanController;
        if (this.disposed || !scanner) return null;
        try {
            this.assertScanAllowed();
        } catch (error) {
            this.rememberRestriction(error);
            this.jquery("#checkNewVideoMsg").text("访问受限，已保存进度，稍后可继续");
            this.logger.warn?.("作品索引补齐已暂停", error);
            return { total: 0, completed: 0, blocked: true };
        }
        return scanner.triggerWorkIndexBackfill({
            ...options,
            storage: this.getRuntimeService("storage"),
            assertScanAllowed: () => this.assertScanAllowed(),
            rememberRestriction: (/** @type {any} */ error) => this.rememberRestriction(error),
        });
    }
    async loadConfig() {
        if (this.configLoadPromise) return this.configLoadQueued = !0, this.configLoadPromise;
        return this.configLoadPromise = (async () => {
            do {
                this.configLoadQueued = !1;
                const e = await this.settings.readStoredSnapshot(), nextConfig = {
                    checkConcurrencyCount: parseNumberSetting(e.checkConcurrencyCount, 1, { min: 1, max: 5 }),
                    checkRequestSleep: parseNumberSetting(e.checkRequestSleep, 1000, { min: 0, max: 3e3 }),
                    enableCheckBlacklist: e.enableCheckBlacklist || _,
                    checkBlacklist_intervalTime: parseTaskInterval("blacklist", e.checkBlacklist_intervalTime),
                    checkBlacklist_ruleTime: parseNumberSetting(e.checkBlacklist_ruleTime, 8760, { min: 0 }),
                    enableCheckFavoriteActress: e.enableCheckFavoriteActress || _,
                    checkFavoriteActress_IntervalTime: parseTaskInterval("favoriteActress", e.checkFavoriteActress_IntervalTime),
                    enableCheckNewVideo: e.enableCheckNewVideo || _,
                    checkNewVideo_intervalTime: parseTaskInterval("newVideo", e.checkNewVideo_intervalTime),
                    checkNewVideo_ruleTime: parseNumberSetting(e.checkNewVideo_ruleTime, 8760, { min: 0 }),
                    httpTimeout: parseNumberSetting(e.httpTimeout, 5e3, { min: 1000, max: 120e3 }),
                    httpRetryCount: parseNumberSetting(e.httpRetryCount, 3, { min: 0, max: 5 }),
                    circuitBreakerThreshold: parseNumberSetting(e.circuitBreakerThreshold, 3, { min: 1, max: 20 }),
                    circuitBreakerCooldown: parseNumberSetting(e.circuitBreakerCooldown, 6e4, { min: 1000, max: 36e5 })
                };
                this.taskConfig = nextConfig, this.taskConfigDirty = !1;
            } while (this.configLoadQueued || this.taskConfigDirty);
            return this.taskConfig;
        })().finally((() => {
            this.configLoadPromise = null;
        })), this.configLoadPromise;
    }
    /** 确保所有任务入口均已具备配置和站点地址。 */
    async ensureReady() {
        (!this.taskConfig || this.taskConfigDirty) && await this.loadConfig(), this.javDbUrl || (this.javDbUrl = this.getConfiguredSiteOrigin("javDbBtn"));
        if (!this.javDbUrl) throw new Error("JavDB 地址未配置");
    }
    /** @param {string} siteId */
    getConfiguredSiteOrigin(siteId) {
        return this.getRuntimeService("movie").externalSiteOrigin(siteId, this.settings.snapshot());
    }
    /** @param {boolean} force */
    scanOptions(force) {
        return {
            force, concurrency: force ? this.taskConfig.checkConcurrencyCount : 1,
            sleepMs: force ? this.taskConfig.checkRequestSleep : 3000,
            batchSize: force ? Infinity : 5,
            storage: this.getRuntimeService("storage"),
            isUnnecessaryCheck: (/** @type {string} */ date, /** @type {number} */ hours) => this.isUnnecessaryCheck(date, hours),
            isNetworkBlocked: (/** @type {unknown} */ error) => this.isNetworkBlocked(error),
            sleep: (/** @type {number} */ ms) => this.sleep(ms),
        };
    }
    async checkBlacklist(force = !1) {
        const result = this.createTaskResult({ skippedHost: 0 });
        const blacklist = this.blacklist, scanner = this.featureBlacklistScanController;
        if (!scanner || !blacklist?.available()) return this.logger.warn("黑名单功能已禁用，跳过自动检测"), result;
        await this.ensureReady();
        if (!await this.shouldStartTask("blacklist", force)) return this.logger.debug("检测黑名单未到整批执行时间"), result;
        this.beginTaskAttempt("blacklist"), result.attempted = !0;
        return this.withActiveTask("blacklist", async () => {
            let finalized = false;
            try {
                const scan = await scanner.scan({
                    currentHostname: new URL(this.window.location.href).hostname,
                    ...this.scanOptions(force),
                    intervalHours: this.taskConfig.checkBlacklist_intervalTime, ruleHours: this.taskConfig.checkBlacklist_ruleTime,
                    getTimestamp: () => getNowStr(), requestConfig: this.taskConfig,
                    onActorStart: (/** @type {TaskRecord} */ item) => {
                        this.logger.log("正在检屏黑名单演员:", item.name, item.url);
                        this.jquery("#checkBlacklistMsg").text(`正在检测：${item.name}`);
                    },
                    onError: (/** @type {string} */ message, /** @type {TaskRecord} */ item, /** @type {unknown} */ error) => this.logger.error(message, item.url, error),
                    onRemaining: (/** @type {number} */ remaining) => remaining > 0 && this.logger.htmlDebug(`剩余任务数: <span class="jhs-task-emphasis">${remaining}</span>`),
                });
                const { blockedError, ...counts } = scan;
                Object.assign(result, counts);
                const completed = !scan.remaining && 0 === result.parseFailed + result.networkFailed + result.aborted;
                result.completed = completed, result.fatal = !!blockedError, await this.finalizeTask("blacklist", completed), finalized = !0;
                try { this.renderBlacklistResult(result, completed); }
                catch (error) { this.reportCompletedNoticeFailure("黑名单整批检测", error); }
                try { await blacklist?.resetStatus?.(); }
                catch (error) { this.reportCompletedNoticeFailure("黑名单整批检测", error); }
                if (blockedError) throw blockedError;
                return result;
            } catch (error) {
                finalized || await this.finalizeTask("blacklist", !1), result.completed = !1, result.fatal = this.isNetworkBlocked(error);
                if (result.fatal) throw error;
                return result.parseFailed++, this.logger.error("黑名单整批检测失败", error), result;
            }
        });
    }
    /** @param {TaskResult} result @param {boolean} completed */
    renderBlacklistResult(result, completed) {
        const retry = completed ? "" : result.remaining ? `，剩余 ${result.remaining} 位待检测` : "，5 分钟后补偿未完成项", message = `黑名单整批检测：成功 ${result.success}，解析/存储失败 ${result.parseFailed}，网络失败 ${result.networkFailed}，来源不可用 ${(result.unavailable || 0) + (result.skippedUnavailable || 0)}，停更跳过 ${result.skippedStopped}，间隔跳过 ${result.skippedInterval}，异站跳过 ${result.skippedHost}${result.aborted ? `，未执行 ${result.aborted}` : ""}${retry}`;
        this.jquery("#checkBlacklistMsg").text(message), this.logger.log(message);
    }
    async checkFavoriteActress(force = !1) {
        const result = this.createTaskResult({ pages: 0, actorCount: 0 });
        const scanner = this.featureNewVideoScanController;
        if (!scanner) return result;
        await this.ensureReady();
        if (!await this.shouldStartTask("favoriteActress", force)) return this.logger.debug("同步收藏演员未到整批执行时间"), result;
        this.beginTaskAttempt("favoriteActress"), result.attempted = !0;
        return this.withActiveTask("favoriteActress", async () => {
            try {
                const { actors, pages } = await scanner.syncFavoriteActresses({
                    baseUrl: this.javDbUrl,
                    startUrl: `${this.javDbUrl}/users/collection_actors`,
                    force, delayMs: force ? this.taskConfig.checkRequestSleep : 3000,
                    onPage: () => this.jquery("#checkNewVideoMsg").text("正在同步收藏演员…"),
                });
                result.success = actors.length, result.actorCount = actors.length, result.pages = pages;
                await this.finalizeTask("favoriteActress", !0);
                result.completed = !0;
                this.logger.log("所有演员信息已收集, 总计数量:", actors.length);
                try { this.jquery("#checkNewVideoMsg").text(`完整同步完成：演员 ${actors.length}，页面 ${pages}`); }
                catch (error) { this.reportCompletedNoticeFailure("收藏演员同步", error); }
                if (actors.length > 0) await this.emitNewVideoChanged("favorite-actress-sync");
                return result;
            } catch (error) {
                if (isAbortError(error)) throw error;
                const taskError = /** @type {any} */ (error);
                result.completed = !1, taskError?._taskNetwork ? result.networkFailed++ : result.parseFailed++, result.fatal = this.isNetworkBlocked(taskError) || taskError?.code === "AUTH_REQUIRED", await this.finalizeTask("favoriteActress", !1), this.rememberRestriction(taskError), this.jquery("#checkNewVideoMsg").text(result.fatal ? "站点访问受限，已停止同步" : "演员同步失败，5 分钟后重试整轮"), this.logger.error("同步收藏演员失败", taskError);
                if (result.fatal) throw error;
                return result;
            }
        });
    }
    async checkNewVideo(force = !1) {
        const result = this.createTaskResult({ skippedUnreliable: 0 });
        const scanner = this.featureNewVideoScanController;
        if (!scanner) return result;
        await this.ensureReady();
        if (!await this.shouldStartTask("newVideo", force)) return this.logger.debug("检测新作品未到整批执行时间"), result;
        this.beginTaskAttempt("newVideo"), result.attempted = !0;
        return this.withActiveTask("newVideo", async () => {
            let finalized = false;
            try {
                const scan = await scanner.scanActresses({
                    baseUrl: this.javDbUrl, ...this.scanOptions(false),
                    // Manual runs may start early, but cannot bypass actor freshness or increase throughput.
                    sleepMs: 10000,
                    isNetworkBlocked: (/** @type {any} */ error) => this.isNetworkBlocked(error) || error?.code === "AUTH_REQUIRED",
                    intervalHours: this.taskConfig.checkNewVideo_intervalTime, ruleHours: this.taskConfig.checkNewVideo_ruleTime,
                    onActorStart: (/** @type {TaskRecord} */ actress, /** @type {string} */ url) => {
                        this.logger.log("正在检测最新作品, 演员:", actress.name, url);
                        this.jquery("#checkNewVideoMsg").text(`正在检测：${actress.name}`);
                    },
                });
                const { blockedError, ...counts } = scan;
                Object.assign(result, counts);
                const completed = !blockedError && !scan.remaining && 0 === result.parseFailed + result.networkFailed + result.aborted;
                result.completed = completed, await this.finalizeTask("newVideo", completed), finalized = !0;
                this.logger.html('<span class="jhs-task-emphasis">检测最新作品---结束</span>');
                const summary = blockedError?.code === "CIRCUIT_OPEN" ? "JavDB 请求已熔断，本轮暂停"
                    : scan.timedOut ? "演员作品请求超时，本轮暂停，最早 5 分钟后继续"
                    : scan.remaining ? `剩余 ${scan.remaining} 位待检测`
                    : completed ? (result.unavailable || result.skippedUnavailable) ? "完成，有异常项；来源不可用，24 小时后重查" : scan.actressCount ? "整批检测结束" : "收藏为空，整批检测完成"
                    : "整批检测未完成，5 分钟后补偿未完成项";
                try { this.renderCheckResult(result, summary); }
                catch (error) { this.reportCompletedNoticeFailure("新作品整批检测", error); }
                if (result.success > 0) await this.emitNewVideoChanged("task-completed");
                if (blockedError) throw blockedError;
                return result;
            } catch (error) {
                if (isAbortError(error)) throw error;
                finalized || await this.finalizeTask("newVideo", !1);
                this.rememberRestriction(error);
                result.completed = false;
                result.fatal = this.isNetworkBlocked(error) || /** @type {any} */ (error)?.code === "AUTH_REQUIRED";
                if (result.fatal && /** @type {any} */ (error)?.code !== "CIRCUIT_OPEN") this.jquery("#checkNewVideoMsg").text("站点访问受限，检测已停止，请勿连续重试");
                if (result.fatal) throw error;
                return result.parseFailed++, this.renderCheckResult(result, "整批检测失败，5 分钟后补偿"), this.logger.error("新作品整批检测失败", error), result;
            }
        });
    }
    /** @param {TaskResult} result @param {string} [prefix] */
    renderCheckResult(result, prefix = "检测结束") {
        const message = `${prefix}：成功 ${result.success}，解析/存储失败 ${result.parseFailed}，网络失败 ${result.networkFailed}，番号待确认 ${result.skippedUnreliable ?? 0}，停更跳过 ${result.skippedStopped}，间隔跳过 ${result.skippedInterval}${result.aborted ? `，未执行 ${result.aborted}` : ""}`;
        this.jquery("#checkNewVideoMsg").text(message), this.logger.log(message);
    }
    /** @param {TaskRecord} e */
    async checkOneNewVideo(e) {
        const scanner = this.featureNewVideoScanController;
        if (!scanner) return;
        await this.ensureReady();
        this.assertScanAllowed();
        const {name, starId} = e, url = `${this.javDbUrl}/actors/${starId}?t=d`;
        const l = this.jquery("#checkNewVideoMsg");
        try {
            this.logger.log("正在检测最新作品, 演员:", name, url), l.text(`正在检测：${name}`);
            await scanner.scanActress(e, {
                baseUrl: this.javDbUrl,
                onActorStart: (/** @type {TaskRecord} */ actress) => l.text(`正在检测：${actress.name}`),
            });
        } catch (c) {
            this.rememberRestriction(c);
            if (this.isNetworkBlocked(c) || /** @type {any} */ (c)?.code === "AUTH_REQUIRED") throw c;
            this.logger.error("检测屏蔽演员信息, 发生错误:", url, c), this.notifications.error("演员信息检测失败，请重试", { gravity: "bottom", position: "right" }),
            l.text("演员信息检测失败，请重试");
            return;
        }
        this.logger.html('<span class="jhs-task-emphasis">检测最新作品---结束</span>');
        try { l.text("检测完毕"); }
        catch (error) { this.reportCompletedNoticeFailure("单个演员新作品检测", error); }
        await this.emitNewVideoChanged("single-actress-check");
    }
}
