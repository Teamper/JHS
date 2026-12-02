// @ts-check
import { sleep } from "../../core/timing.js";
import { getNowStr, getHourDifference } from "../../core/ui-date-time.js";

import { _, normalizeCarNum } from "../../core/constants.js";
import { isAbortError } from "../../core/jhs-error.js";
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
        this.lastCheckFavoriteActressAttemptKey = "jhs_time_checkFavoriteActress_attempt";
        this.lastCheckFavoriteActressNextKey = "jhs_time_checkFavoriteActress_next";
        this.lastCheckBlacklistAttemptKey = "jhs_time_checkBlacklist_attempt";
        this.lastCheckBlacklistNextKey = "jhs_time_checkBlacklist_next";
        this.lastCheckNewVideoAttemptKey = "jhs_time_checkNewVideo_attempt";
        this.lastCheckNewVideoNextKey = "jhs_time_checkNewVideo_next";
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
        return isAbortError(e) || [ "CF_BLOCKED", "CIRCUIT_OPEN", "ABORTED" ].includes(e?.code) || !0 === e?._cfBlocked || !0 === e?._circuitBroken;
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
            if (this.isNetworkBlocked(error)) throw error;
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
        /** @type {Record<string, { completedKey: string, attemptKey: string, nextKey: string, intervalSetting: string, defaultInterval: number }>} */
        const schedules = {
            blacklist: { completedKey: this.lastCheckBlacklistTimeKey, attemptKey: this.lastCheckBlacklistAttemptKey, nextKey: this.lastCheckBlacklistNextKey, intervalSetting: getTaskIntervalDefinition("blacklist").key, defaultInterval: getTaskIntervalDefinition("blacklist").fallback },
            favoriteActress: { completedKey: this.lastCheckFavoriteActressTimeKey, attemptKey: this.lastCheckFavoriteActressAttemptKey, nextKey: this.lastCheckFavoriteActressNextKey, intervalSetting: getTaskIntervalDefinition("favoriteActress").key, defaultInterval: getTaskIntervalDefinition("favoriteActress").fallback },
            newVideo: { completedKey: this.lastCheckNewVideoTimeKey, attemptKey: this.lastCheckNewVideoAttemptKey, nextKey: this.lastCheckNewVideoNextKey, intervalSetting: getTaskIntervalDefinition("newVideo").key, defaultInterval: getTaskIntervalDefinition("newVideo").fallback }
        };
        if (!schedules[name]) throw new Error(`未知任务调度: ${name}`);
        return schedules[name];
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
        if (force) return !0;
        const storage = this.getRuntimeService("storage"), schedule = this.getTaskSchedule(name), interval = await this.getLatestTaskInterval(name);
        const completed = parseTaskTimestamp(storage.getLocal(schedule.completedKey)), attempt = parseTaskTimestamp(storage.getLocal(schedule.attemptKey));
        let next = parseTaskTimestamp(storage.getLocal(schedule.nextKey));
        if (null == next) {
            const pending = null != attempt && (null == completed || attempt > completed);
            next = pending ? attempt + 3e5 : null == completed ? 0 : completed + 36e5 * interval;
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
    async doTask() {
        if (!this.getHostListPageFlag()) return;
        await this.loadConfig(), this.javDbUrl = this.getConfiguredSiteOrigin("javDbBtn");
        let allowProfileBackfill = !1;
        await this.window.navigator.locks.request(this.singleTaskKey, {
            ifAvailable: !0
        }, (async e => {
            if (e) {
                if (this.getHostListPageFlag() && (this.taskConfig.enableCheckBlacklist === _ ? await this.runBackgroundTask("黑名单整批检测", (() => this.checkBlacklist())) : this.logger.warn("自动检测屏蔽黑名单-禁用"),
                !detectSite(this.window.location).isJavBus)) {
                    const loggedInJavDb = this.jquery('a[href*="/users/profile"]').length > 0;
                    const favoriteEnabled = this.taskConfig.enableCheckFavoriteActress === _ && (this.runtimeServices.runWithoutPage || loggedInJavDb);
                    const newVideoEnabled = this.taskConfig.enableCheckNewVideo === _;
                    const favoriteDue = favoriteEnabled && await this.shouldStartTask("favoriteActress");
                    const newVideoDue = newVideoEnabled && await this.shouldStartTask("newVideo");
                    if (this.taskConfig.enableCheckFavoriteActress === _) {
                        this.runtimeServices.runWithoutPage || loggedInJavDb ? await this.runBackgroundTask("演员收藏同步", (() => this.checkFavoriteActress())) : this.logger.debug("未登录 JavDB，跳过自动同步演员");
                    } else this.logger.warn("自动同步已收藏的演员-禁用");
                    this.taskConfig.enableCheckNewVideo === _ ? await this.runBackgroundTask("新作品整批检测", (() => this.checkNewVideo())) : this.logger.warn("自动检测已收藏演员的最新作品-禁用");
                    allowProfileBackfill = favoriteDue || newVideoDue || ((favoriteEnabled || newVideoEnabled)
                        && Boolean(await this.featureNewVideoScanController?.needsProfileBackfillInit?.()));
                }
            } else this.logger.debug("争夺任务锁失败, 跳过执行");
        })).catch((e => {
            this.isNetworkBlocked(e) ? this.logger.warn(`后台检测已停止: ${e.message}`) : this.logger.error("锁任务出现错误:", e);
        }));
        if (!allowProfileBackfill || this.disposed || !this.getHostListPageFlag()) return;
        return this.triggerProfileBackfill({ requireListPage: true });
    }

    /** @param {Record<string, any>} [options] */
    async triggerProfileBackfill(options = {}) {
        const scanner = this.featureNewVideoScanController;
        if (this.disposed || !scanner) return null;
        const scope = await this.runtimeServices.scope?.();
        return scanner.triggerProfileBackfill(options, { signal: scope?.signal, isListPage: () => Boolean(this.getHostListPageFlag()) });
    }
    async loadConfig() {
        if (this.configLoadPromise) return this.configLoadQueued = !0, this.configLoadPromise;
        return this.configLoadPromise = (async () => {
            do {
                this.configLoadQueued = !1;
                const e = await this.settings.readStoredSnapshot(), nextConfig = {
                    checkConcurrencyCount: parseNumberSetting(e.checkConcurrencyCount, 2, { min: 2, max: 5 }),
                    checkRequestSleep: parseNumberSetting(e.checkRequestSleep, 100, { min: 0, max: 3e3 }),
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
                const concurrency = this.taskConfig.checkConcurrencyCount, sleep = this.taskConfig.checkRequestSleep, interval = this.taskConfig.checkBlacklist_intervalTime, rule = this.taskConfig.checkBlacklist_ruleTime;
                const scan = await scanner.scan({
                    currentHostname: new URL(this.window.location.href).hostname,
                    concurrency, sleepMs: sleep, intervalHours: interval, ruleHours: rule, force,
                    isUnnecessaryCheck: (/** @type {string} */ date, /** @type {number} */ hours) => this.isUnnecessaryCheck(date, hours),
                    isNetworkBlocked: (/** @type {unknown} */ error) => this.isNetworkBlocked(error),
                    sleep: (/** @type {number} */ ms) => this.sleep(ms), getTimestamp: () => getNowStr(), requestConfig: this.taskConfig,
                    onActorStart: (/** @type {TaskRecord} */ item) => {
                        this.logger.log("正在检屏黑名单演员:", item.name, item.url);
                        this.jquery("#checkBlacklistMsg").text(`正在检测：${item.name}`);
                    },
                    onError: (/** @type {string} */ message, /** @type {TaskRecord} */ item, /** @type {unknown} */ error) => this.logger.error(message, item.url, error),
                    onRemaining: (/** @type {number} */ remaining) => remaining > 0 && this.logger.htmlDebug(`剩余任务数: <span class="jhs-task-emphasis">${remaining}</span>`),
                });
                Object.assign(result, {
                    success: scan.success, networkFailed: scan.networkFailed, parseFailed: scan.parseFailed,
                    aborted: scan.aborted, skippedInterval: scan.skippedInterval, skippedStopped: scan.skippedStopped,
                    skippedHost: scan.skippedHost, fatal: scan.fatal,
                });
                const { blockedError } = scan;
                const completed = 0 === result.parseFailed + result.networkFailed + result.aborted;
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
        const retry = completed ? "" : "，5 分钟后补偿未完成项", message = `黑名单整批检测：成功 ${result.success}，解析/存储失败 ${result.parseFailed}，网络失败 ${result.networkFailed}，来源不可用 ${(result.unavailable || 0) + (result.skippedUnavailable || 0)}，停更跳过 ${result.skippedStopped}，间隔跳过 ${result.skippedInterval}，异站跳过 ${result.skippedHost}${result.aborted ? `，未执行 ${result.aborted}` : ""}${retry}`;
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
                result.completed = !1, taskError?._taskNetwork ? result.networkFailed++ : result.parseFailed++, result.fatal = this.isNetworkBlocked(taskError), await this.finalizeTask("favoriteActress", !1), this.jquery("#checkNewVideoMsg").text("演员同步失败，5 分钟后重试整轮"), this.logger.error("同步收藏演员失败", taskError);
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
                const concurrency = this.taskConfig.checkConcurrencyCount, sleep = this.taskConfig.checkRequestSleep, interval = this.taskConfig.checkNewVideo_intervalTime, rule = this.taskConfig.checkNewVideo_ruleTime;
                const scan = await scanner.scanActresses({
                    baseUrl: this.javDbUrl, concurrency, sleepMs: sleep, intervalHours: interval, ruleHours: rule, force,
                    isUnnecessaryCheck: (/** @type {string} */ date, /** @type {number} */ hours) => this.isUnnecessaryCheck(date, hours),
                    isNetworkBlocked: (/** @type {unknown} */ error) => this.isNetworkBlocked(error),
                    sleep: (/** @type {number} */ ms) => this.sleep(ms),
                    onActorStart: (/** @type {TaskRecord} */ actress, /** @type {string} */ url) => {
                        this.logger.log("正在检测最新作品, 演员:", actress.name, url);
                        this.jquery("#checkNewVideoMsg").text(`正在检测：${actress.name}`);
                    },
                });
                Object.assign(result, {
                    success: scan.success, parseFailed: scan.parseFailed, networkFailed: scan.networkFailed, skippedUnreliable: scan.skippedUnreliable, unavailable: scan.unavailable || 0, skippedUnavailable: scan.skippedUnavailable || 0,
                    aborted: scan.aborted, skippedInterval: scan.skippedInterval, skippedStopped: scan.skippedStopped,
                    fatal: scan.fatal,
                });
                const { actressCount, blockedError } = scan;
                const completed = 0 === result.parseFailed + result.networkFailed + result.aborted;
                result.completed = completed, await this.finalizeTask("newVideo", completed), finalized = !0;
                this.logger.html('<span class="jhs-task-emphasis">检测最新作品---结束</span>');
                try { this.renderCheckResult(result, completed ? (result.unavailable || result.skippedUnavailable) ? "完成，有异常项；来源不可用，24 小时后重查" : actressCount ? "整批检测结束" : "收藏为空，整批检测完成" : "整批检测未完成，5 分钟后补偿未完成项"); }
                catch (error) { this.reportCompletedNoticeFailure("新作品整批检测", error); }
                if (result.success > 0) await this.emitNewVideoChanged("task-completed");
                if (blockedError) throw blockedError;
                return result;
            } catch (error) {
                if (isAbortError(error)) throw error;
                finalized || await this.finalizeTask("newVideo", !1), result.completed = !1, result.fatal = this.isNetworkBlocked(error);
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
        const {name, starId} = e, url = `${this.javDbUrl}/actors/${starId}?t=d`;
        const l = this.jquery("#checkNewVideoMsg");
        try {
            this.logger.log("正在检测最新作品, 演员:", name, url), l.text(`正在检测：${name}`);
            await scanner.scanActress(e, {
                baseUrl: this.javDbUrl,
                onActorStart: (/** @type {TaskRecord} */ actress) => l.text(`正在检测：${actress.name}`),
            });
        } catch (c) {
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
