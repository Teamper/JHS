// @ts-check
import { waitForDom } from "../../core/dom-actions.js";
import { MediaPreviewSession, waitForPreviewReady } from "../../core/media-preview-session.js";
import { invalidateDmmPreview } from "../../services/preview-service.js";

import { createStateActions } from "../../ui/detail/state-actions.js";

import { L } from "../../core/constants.js";
import { safePlay } from "../../core/feature-helpers.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { bindPreviewShortcuts, mountPreviewShortcutHint } from "../../core/preview-shortcuts.js";
import { Z, canUseDmmPreview, fetchDmmPreview, isDmmEnabled, isPreviewEnabled } from "../../services/preview-service.js";

/** @typedef {any} JQueryHandle */
/** @typedef {{ code?: string, message?: string, retryable?: boolean }} PreviewFailure */

export const JAVDB_PREVIEW_STYLES = ".jhs-dmm-preview-player{display:none;width:100%;height:auto}.jhs-dmm-preview-player.is-active{display:block}.jhs-native-preview-hidden{display:none!important}";

export class JavDbPreviewController {
    /** @param {{settings?: any, events?: any, scope?: any, isStartupReady?: () => boolean, storage?: any, movie?: any, dialog?: any, hostAdapter?: any, route?: string, detailActions?: any, utilities?: any, logger?: Pick<Console, "debug" | "warn" | "error">, notifications?: {error: (message: string) => unknown}}} [options] */
    constructor(options = {}) {
        /** @type {number} */ this.previewGeneration = 0;
        /** @type {any} */ this.previewSession = null;
        this.settings = options.settings ?? null;
        this.events = options.events ?? null;
        this.isStartupReady = options.isStartupReady;
        this.scope = options.scope ?? null;
        this.storage = options.storage ?? null;
        this.movie = options.movie ?? null;
        this.dialog = options.dialog ?? null;
        this.hostAdapter = options.hostAdapter ?? null;
        this.route = options.route ?? null;
        this.detailActions = options.detailActions ?? null;
        this.utilities = options.utilities;
        this.logger = options.logger ?? console;
        this.warnPlayback = this.logger.warn.bind(this.logger);
        this.notifications = options.notifications;
        /** @type {any} */ this.lifecycleScope = null;
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
    }
    getName() {
        return "PreviewVideoPlugin";
    }
    async initCss() {
        return JAVDB_PREVIEW_STYLES;
    }
    /** Compatibility accessors keep older consumers stable while the Feature owns execution. */
    /** @param {string} name @returns {any} */
    getRuntimeService(name) {
        /** @type {Record<string, any>} */
        const services = {
            settings: this.settings, events: this.events, storage: this.storage, movie: this.movie, dialog: this.dialog,
            scope: () => Promise.resolve(this.lifecycleScope ?? this.scope),
        };
        return services[name];
    }
    /** @param {string} name */
    getOptionalDependency(name) {
        return name === "DetailPageButtonPlugin" ? this.detailActions : null;
    }
    getPageInfo() {
        return this.detailActions?.getPageInfo?.() ?? this.hostAdapter?.readMovieRef?.() ?? { carNum: null, url: globalThis.location?.href ?? "" };
    }
    async handle() {
        if (this.route ? this.route !== "detail" : !globalThis.window?.isDetailPage) return false;
        const settingsService = this.getRuntimeService("settings"), events = this.getRuntimeService("events");
        if (!this.lifecycleScope) this.lifecycleScope = await this.getRuntimeService("scope")();
        if (!this._settingsListenerBound) {
            this._settingsListenerBound = true;
            let legacyPluginsReady = false;
            const onSettingsChanged = (/** @type {any} */ event) => {
                const names = /** @type {string[] | undefined} */ (event.detail?.names);
                if (!legacyPluginsReady || !names?.some((name) => name === "enablePreviewVideo" || name === "enableLoadPreviewVideo")) return;
                this.reconfigure();
            };
            settingsService.addEventListener("settings.changed", onSettingsChanged);
            this.lifecycleScope.addCleanup((() => {
                settingsService.removeEventListener("settings.changed", onSettingsChanged);
                this._settingsListenerBound = false;
                this.lifecycleScope = null;
                this.unmountPreview();
            }));
            const ready = () => {
                if (legacyPluginsReady || !this.lifecycleScope || this.lifecycleScope.disposed) return;
                legacyPluginsReady = true;
                this.reconfigure();
            };
            if (this.isStartupReady?.()) ready();
            else this.lifecycleScope.addCleanup(events.on("jhs-features-ready", ready));
        }
        return true;
    }
    start() { return this.handle(); }
    stop() { this.previewGeneration++; this.unmountPreview(); }
    /** 统一 reconfigure：总开关与 DMM 子开关都从这里走，禁止递归 handle()。 */
    reconfigure() {
        this.previewGeneration++;
        const settings = this.getRuntimeService("settings").snapshot();
        if (!isPreviewEnabled(settings)) return void this.unmountPreview();
        this.mountPreview();
        if (canUseDmmPreview(settings)) void this.initDmm(this.lifecycleScope).catch((error => this.logger.error("预加载 DMM 失败", error)));
        else {
            this.unmountDmmPlayer();
            if ($(".fancybox-content #preview-video").length && !$("#video-bottom-toolbar").length) void this.handleVideo().catch(error => this.logger.error("恢复原生预览操作失败", error));
        }
    }
    /** 幂等挂载：入口可见、click 绑定；gallery/autoPlay 只处理一次。 */
    mountPreview() {
        if (this._previewMounted) return;
        this._previewMounted = true;
        $(".preview-video-container").removeClass("jhs-native-preview-hidden");
        const trigger = $(".preview-video-container"), openVideo = () => {
            this.cancelOpenWait?.();
            this.cancelOpenWait = waitForDom((() => $(".fancybox-content #preview-video").length > 0), (() => {
                this.handleVideo().catch((error => this.logger.error("预览视频处理失败", error)));
            }), 20, 1e4, !0, this.lifecycleScope);
        };
        trigger.off("click.jhsVideo").on("click.jhsVideo", openVideo);
        this.lifecycleScope.addCleanup((() => trigger.off("click.jhsVideo", openVideo)));
        const url = window.location.href;
        (url.includes("gallery-1") || url.includes("gallery-2")) && openVideo(), url.includes("autoPlay=1") && this.consumePreviewIntent(trigger[0]);
    }
    /** @param {HTMLElement | undefined} trigger */
    consumePreviewIntent(trigger) {
        if (this._previewIntentConsumed || !trigger || !window.location.href.includes("autoPlay=1")) return;
        this._previewIntentConsumed = true; trigger.scrollIntoView?.({block:"center"}); trigger.focus?.(); trigger.click();
    }
    /** 只销毁 JHS DMM 播放器并把控制权交回宿主原生预览（总开关仍开启时保留入口）。 */
    unmountDmmPlayer() {
        this.dmmRequestScope?.dispose();
        $('[data-jhs-dmm-trigger]').remove();
        const $dmm = $("#jhs-preview-video"), dmm = $dmm[0];
        const native = this.previewSession?.native;
        if (native && dmm && this.isSessionOpen(this.previewSession)) {
            this.seekVideo(native, dmm.currentTime);
            if (!dmm.paused && isPreviewEnabled(this.getRuntimeService("settings").snapshot())) void safePlay(native, { context: "恢复原生预览", notify: false, warn: this.warnPlayback }).then(() => {
                if (this.previewSession?.native !== native) native.pause();
            });
            else native.pause();
        }
        dmm && (dmm.pause(), $dmm.removeAttr("src"), dmm.load(), $dmm.remove());
        $("#video-bottom-toolbar .jhs-video-quality-list").empty();
        $("#preview-video").removeClass("jhs-native-preview-hidden");
        this.dmmPreviewPromise = null;
        if (this.previewSession && !native) this.disposePreviewSession();
    }
    /** 总开关 OFF：卸载播放器、隐藏入口。 */
    unmountPreview() {
        this._previewMounted = false;
        this.cancelOpenWait?.();
        this.disposePreviewSession();
        this.unmountDmmPlayer();
        $("#video-bottom-toolbar").remove();
        $(".preview-video-container").addClass("jhs-native-preview-hidden");
    }
    /** @param {any} scope */
    async initDmm(scope) {
        const generation = this.previewGeneration, settings = this.getRuntimeService("settings");
        try {
            const {sources} = await this.getDmmPreview(scope);
            if (generation !== this.previewGeneration || scope?.disposed || !isPreviewEnabled(settings.snapshot()) || !isDmmEnabled(settings.snapshot())) return;
            if (!sources) return;
            if ($(".fancybox-content #preview-video").length) { await this.handleVideo(); return; }
            const $video = $("#preview-video"), video = $video[0];
            if (video) return;
            this.logger.debug("JavDB没有视频播放元素, 开始创建...");
            const cover = $(".column-video-cover img").attr("src");
            if ($('[data-jhs-dmm-trigger]').length) return;
            const trigger = $('<button type="button" class="jhs-btn preview-video-container" data-jhs-dmm-trigger="true"><span>预告片</span></button>');
            trigger.append($('<img class="video-cover jhs-preview-cover" alt="">').attr("src", cover || ""));
            $(".preview-images").first().prepend(trigger);
            trigger.on("click.jhsVideo", () => this.openDmmDialog());
            this.consumePreviewIntent(trigger[0]);
        } catch (error) {
            this.logger.error("预加载 DMM 失败:", error);
        }
    }
    /** 复用单次 DMM 请求，避免预加载和点击处理重复抓取。 */
    /** @param {any} [scope] @returns {Promise<import("../../services/preview-service.js").PreviewResult>} */
    getDmmPreview(scope = this.lifecycleScope) {
        if (this.dmmPreviewPromise) return this.dmmPreviewPromise;
        const requestScope = new LifecycleScope("javdb-dmm-request");
        this.dmmRequestScope = requestScope;
        /** @type {(() => void) | undefined} */ let releaseOwner;
        /** @type {Promise<import("../../services/preview-service.js").PreviewResult>} */
        const pending = Promise.resolve(scope || this.getRuntimeService("scope")()).then(owner => {
            if (owner?.disposed || requestScope.disposed) throw new Error("预览请求已取消");
            releaseOwner = owner?.addCleanup?.(() => requestScope.dispose());
            return fetchDmmPreview(this.getPageInfo().carNum, this.getRuntimeService("storage"), this.getRuntimeService("movie"), requestScope, this.logger);
        }).then((result => {
            if (this.dmmPreviewPromise === pending && (result.error?.retryable || "HTTP_ERROR" === result.error?.code)) this.dmmPreviewPromise = null;
            return result;
        }), (error => {
            if (this.dmmPreviewPromise === pending) this.dmmPreviewPromise = null;
            throw error;
        })).finally(() => { requestScope.dispose(); if (typeof releaseOwner === "function") releaseOwner(); });
        this.dmmPreviewPromise = pending;
        return pending;
    }
    /** 创建与 JavDB HLS 生命周期完全隔离的 DMM 播放器。 */
    /** @param {JQueryHandle} $nativeVideo @returns {JQueryHandle} */
    createDmmPlayer($nativeVideo) {
        const $host = $nativeVideo.length ? $nativeVideo.parent() : $(this.previewSession?.host), existing = $host.find("#jhs-preview-video");
        if (existing.length) return existing;
        const $player = $('<video id="jhs-preview-video" class="jhs-video-player jhs-dmm-preview-player" controls playsinline></video>');
        return $host.append($player), $player;
    }
    /** @param {any} session */
    isSessionOpen(session) {
        if (!session || session.scope.disposed || !session.host.isConnected || session.native && !session.host.contains(session.native)) return false;
        for (let node = session.host; node; node = node.parentElement) if (node.getAttribute("aria-hidden") === "true" || getComputedStyle(node).display === "none") return false;
        return true;
    }
    /** @param {HTMLVideoElement} video @param {number} time */
    seekVideo(video, time) {
        const seek = () => { try { video.currentTime = Math.max(0, Math.min(time || 0, Number.isFinite(video.duration) ? video.duration : Infinity)); } catch { /* Media metadata can arrive after the first seek attempt. */ } };
        seek();
        const session = this.previewSession;
        session?.seekCleanups?.get(video)?.();
        if (!video.readyState && session) {
            session.seekCleanups ||= new Map();
            const loaded = () => { cleanup(); if (this.isSessionOpen(session)) seek(); };
            const failed = () => cleanup();
            const timer = setTimeout(failed, 5000);
            const cleanup = session.scope.addCleanup(() => {
                clearTimeout(timer); video.removeEventListener("loadedmetadata", loaded); video.removeEventListener("error", failed); session.seekCleanups.delete(video);
            });
            video.addEventListener("loadedmetadata", loaded, {once:true}); video.addEventListener("error", failed, {once:true});
            session.seekCleanups.set(video, cleanup);
        }
    }
    disposePreviewSession() {
        const session = this.previewSession;
        this.previewSession = null;
        if (!session) return;
        this.dmmRequestScope?.dispose();
        this.dmmPreviewPromise = null;
        session.scope.dispose();
        session.host.querySelector("#video-bottom-toolbar")?.remove();
        session.host.querySelector(".jhs-preview-status")?.remove();
        const player = session.host.querySelector("#jhs-preview-video");
        if (player) { player.pause(); player.removeAttribute("src"); player.load(); player.remove(); }
        session.native?.classList.remove("jhs-native-preview-hidden");
        session.native?.pause();
        if (session.dialogId != null) this.getRuntimeService("dialog").close(session.dialogId);
    }
    openDmmDialog() {
        if (!canUseDmmPreview(this.getRuntimeService("settings").snapshot()) || this.previewSession) return;
        /** @type {HTMLElement | null} */ let host = null;
        this.getRuntimeService("dialog").open({ type: 1, title: "预告片", ui: { body: "media" }, content: '<div data-jhs-preview-host="true"></div>', area: this.utilities.getDialogArea("lg"),
            success: (/** @type {any} */ layer, /** @type {number} */ id) => {
                // Layui 1.x 不能把未挂载的 jQuery 节点作为 type 1 内容，否则只会留下遮罩。
                host = $(layer).find('[data-jhs-preview-host]')[0] || null;
                if (!host) { this.getRuntimeService("dialog").close(id); return; }
                void this.handleVideo(host, id).catch(error => this.logger.error("预览失败", error));
            },
            end: () => {
                if (this.previewSession?.host === host) this.disposePreviewSession();
            }
        });
    }
    /** 销毁 JHS 播放器并把播放权完整交回 JavDB。 */
    /** Wait for decodable media without treating a paused player as loaded. @param {HTMLVideoElement} video */
    waitForDmmReady(video) {
        const scope = this.previewSession?.scope;
        return scope ? waitForPreviewReady(video,scope,5000) : Promise.resolve(false);
    }
    /** @param {JQueryHandle} $nativeVideo @param {HTMLVideoElement | undefined} nativeVideo @param {boolean} [notify] */
    async restoreNativePlayer($nativeVideo, nativeVideo, notify = !1, shouldPlay = !0) {
        if (!nativeVideo || !this.isSessionOpen(this.previewSession)) return false;
        const $dmmVideo = $nativeVideo.parent().find("#jhs-preview-video"), dmmVideo = $dmmVideo[0];
        dmmVideo && (dmmVideo.pause(), $dmmVideo.removeAttr("src"), dmmVideo.load(), $dmmVideo.remove());
        $nativeVideo.removeClass("jhs-native-preview-hidden");
        if (!shouldPlay) { nativeVideo.pause(); return true; }
        return safePlay(nativeVideo, {
            context: "JavDB 原生预览回退",
            warn: this.warnPlayback,
            notify,
            notifyUser: message => this.notifications?.error(message)
        });
    }
    /** @returns {Promise<void>} */
    async handleVideo(/** @type {HTMLElement | null} */ ownedHost = null, /** @type {number | null} */ dialogId = null) {
        const $nativeVideo = ownedHost ? $() : $(".fancybox-content #preview-video");
        const host = ownedHost || $nativeVideo[0]?.closest(".fancybox-content");
        if (!host || !isPreviewEnabled(this.getRuntimeService("settings").snapshot()) || getComputedStyle(host).display === "none") return;
        if (this.previewSession?.host !== host) {
            this.disposePreviewSession();
            const session = new MediaPreviewSession(), scope = session.scope;
            this.previewSession = Object.assign(session, {host, native:$nativeVideo[0] || null, dialogId});
            scope.observe(document.body, () => { if (this.previewSession?.host === host && !this.isSessionOpen(this.previewSession)) this.disposePreviewSession(); }, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "aria-hidden"] });
            bindPreviewShortcuts({
                scope,
                document: host.ownerDocument ?? document,
                settings: this.getRuntimeService("settings"),
                getVideo: () => {
                    const activeDmm = /** @type {HTMLVideoElement | null} */ (host.querySelector("#jhs-preview-video.is-active"));
                    if (activeDmm) return activeDmm;
                    const nativeVideo = /** @type {HTMLVideoElement | null} */ (this.previewSession?.native ?? null);
                    return nativeVideo && !nativeVideo.classList.contains("jhs-native-preview-hidden") ? nativeVideo : null;
                },
                getContainer: () => /** @type {HTMLElement | null} */ (host),
                isActive: () => this.previewSession === session && this.isSessionOpen(session) && isPreviewEnabled(this.getRuntimeService("settings").snapshot()),
            });
            mountPreviewShortcutHint({ scope, container: /** @type {HTMLElement} */ (host), document: host.ownerDocument ?? document });
        }
        const session = this.previewSession;
        if (session.generation === this.previewGeneration) return;
        session.generation = this.previewGeneration;
        const alive = () => this.previewSession === session && this.isSessionOpen(session) && generation === this.previewGeneration && isPreviewEnabled(this.getRuntimeService("settings").snapshot());
        const settings = this.getRuntimeService("settings"), $host = $(host), nativeVideo = /** @type {HTMLVideoElement | undefined} */ ($nativeVideo[0]), muted = settings.snapshot().videoMuted;
        const generation = this.previewGeneration;
        const dmmEnabled = isDmmEnabled(settings.snapshot());
        $host.find(".jhs-preview-status").remove();
        const $status = $('<p class="jhs-preview-status" role="status"></p>').appendTo($host);
        const setStatus = (/** @type {string} */ message, failed = false) => $status.text(message).toggleClass("jhs-field-error", failed).prop("hidden", !message);
        setStatus(dmmEnabled ? "正在加载预览…" : "");
        let dmmResult;
        try { dmmResult = dmmEnabled ? await this.getDmmPreview() : { sources: null, error: null }; }
        catch (error) {
            this.logger.error("加载预览失败", error);
            if (!alive()) return;
            setStatus("视频预览加载失败，请重试", true);
            dmmResult = { sources: null, error };
        }
        if (!alive()) return;
        const {sources, error} = dmmResult, $toolbar = $("<div></div>").attr("id", "video-bottom-toolbar").addClass("jhs-video-toolbar"), $qualityList = $("<div></div>").addClass("jhs-video-quality-list").attr({
            role: "group",
            "aria-label": "视频画质"
        });
        $host.find("#video-bottom-toolbar").remove();
        let dmmPlayed = !1;
        /** @type {JQueryHandle | null} */
        let $dmmVideo = null;
        /** @type {any} Legacy jQuery media handle promoted to an HTMLVideoElement at runtime. */
        let dmmVideo = null;
        if (sources) {
            const preferredQuality = this.getRuntimeService("settings").snapshot().videoQuality, selectedQuality = /** @type {string} */ (Z(Object.keys(sources), preferredQuality)), source = /** @type {string} */ (sources[selectedQuality]);
            const currentTime = nativeVideo?.currentTime || 0, shouldPlay = !nativeVideo || !nativeVideo.paused;
            $dmmVideo = this.createDmmPlayer($nativeVideo), dmmVideo = $dmmVideo[0];
            let internalMute = dmmVideo.muted = muted == null || muted === true;
            $dmmVideo.off("volumechange.jhsVideo").on("volumechange.jhsVideo", (() => {
                const value = dmmVideo.muted;
                if (value === internalMute) return;
                internalMute = value;
                void settings.set("videoMuted", value).catch((/** @type {unknown} */ error) => this.logger.error("保存视频静音设置失败", error));
            })), $dmmVideo.attr("src", source), dmmVideo.load(), this.seekVideo(dmmVideo, currentTime), $dmmVideo.addClass("is-active");
            const ready = await this.waitForDmmReady(dmmVideo);
            if (!ready && alive() && dmmVideo.error && !session.cacheRefreshed) {
                session.cacheRefreshed=true; invalidateDmmPreview(this.getPageInfo().carNum,this.getRuntimeService("storage")); this.dmmPreviewPromise=null; session.generation=null;
                return this.handleVideo(ownedHost,dialogId);
            }
            if (!alive()) { dmmVideo.pause(); return; }
            dmmPlayed = ready && (!shouldPlay || await safePlay(dmmVideo, {
                context: "JavDB 高画质预览",
                warn: this.warnPlayback,
                notify: !1
            }));
            if (!alive()) { dmmVideo.pause(); return; }
            if (ready && !dmmPlayed && !dmmVideo.muted) {
                internalMute = true;
                dmmVideo.muted = true;
                dmmPlayed = await safePlay(dmmVideo, {
                    context: "JavDB 高画质预览静音重试",
                    warn: this.warnPlayback,
                    notify: false
                });
            }
            if (!alive()) { dmmVideo.pause(); return; }
            dmmPlayed ? (nativeVideo?.pause(), $nativeVideo.addClass("jhs-native-preview-hidden")) : ($dmmVideo.removeClass("is-active"),
            await this.restoreNativePlayer($nativeVideo, nativeVideo, !0, shouldPlay));
            if (!alive()) return;
            if (!dmmPlayed) {
                if (!nativeVideo) {
                    this.disposePreviewSession();
                    this.notifications?.error("当前视频源无法播放，请重试");
                    return;
                }
                setStatus("高画质视频加载失败，已切回站内预览", true);
            } else setStatus("");
            dmmPlayed && L.forEach((quality => {
                const qualitySource = sources[quality.quality];
                if (!qualitySource) return;
                const active = dmmPlayed && selectedQuality === quality.quality;
                $qualityList.append($('<button type="button" class="jhs-btn jhs-video-quality-btn"></button>').toggleClass("active", active).attr({ "data-quality": quality.quality, "data-video-src": qualitySource, "aria-pressed": String(active) }).text(quality.text));
            }));
        }
        if (dmmEnabled && !sources) {
            if (!nativeVideo) {
                this.disposePreviewSession();
                this.notifications?.error("视频预览加载失败，请重试");
                return;
            }
            setStatus("高画质预览暂不可用，已保留站内预览", true);
        }
        $toolbar.append($qualityList);
        const $actions = $("<div></div>").addClass("jhs-toolbar");
        const hasDetailActions = !!this.getOptionalDependency("DetailPageButtonPlugin");
        if (hasDetailActions) $actions.append(createStateActions({ actions: ["blocked", "favorite"], ids: { blocked: "video-filterBtn", favorite: "video-favoriteBtn" } }));
        $actions.append('<button type="button" class="jhs-btn jhs-btn--secondary" data-jhs-seek="-10">后退 10 秒</button><button type="button" class="jhs-btn jhs-btn--secondary" id="speed-btn" data-jhs-seek="10">快进 10 秒</button>');
        if (!alive()) return;
        $toolbar.append($actions); $host.append($toolbar);
        let needsQualityRetry = false;
        $toolbar.off("click.jhsVideo").on("click.jhsVideo", ".jhs-video-quality-btn", (async (/** @type {MouseEvent} */ event) => {
            const $button = $(event.currentTarget);
            if ($button.prop("disabled") || ($button.hasClass("active") && !needsQualityRetry)) return;
            if (!dmmVideo?.isConnected || !alive() || $qualityList.attr("aria-busy") === "true") return;
            $qualityList.attr("aria-busy", "true").find("button").prop("disabled", true);
            setStatus("正在切换画质…");
            try {
                const currentTime = dmmVideo.currentTime, previousSource = $dmmVideo.attr("src"), shouldPlay = !dmmVideo.paused;
                const nextSource = $button.data("video-src");
                $dmmVideo.attr("src", nextSource), dmmVideo.load();
                this.seekVideo(dmmVideo, currentTime);
                const ready = await this.waitForDmmReady(dmmVideo);
                if (!alive()) return;
                const played = ready && (!shouldPlay || await safePlay(dmmVideo, {
                    context: "JavDB 画质切换",
                    warn: this.warnPlayback,
                    notify: !1
                }));
                if (!alive()) return;
                if (!shouldPlay) dmmVideo.pause();
                if (played) {
                    needsQualityRetry = false;
                    $toolbar.find(".jhs-video-quality-btn").removeClass("active").attr("aria-pressed", "false");
                    $button.addClass("active").attr("aria-pressed", "true");
                    setStatus("");
                } else {
                    const canRestore = previousSource && previousSource !== nextSource;
                    if (canRestore) {
                        $dmmVideo.attr("src", previousSource), dmmVideo.load();
                        this.seekVideo(dmmVideo, currentTime);
                    }
                    const restored = canRestore && await this.waitForDmmReady(dmmVideo) && (!shouldPlay || await safePlay(dmmVideo, {
                        context: "JavDB 画质切换回退",
                        warn: this.warnPlayback,
                        notify: !1
                    }));
                    if (!alive()) return;
                    needsQualityRetry = !restored;
                    if (restored) {
                        if (!shouldPlay) dmmVideo.pause();
                        setStatus("画质切换失败，已恢复上一视频源", true);
                    } else if (nativeVideo) {
                        $qualityList.prop("hidden", true).hide();
                        await this.restoreNativePlayer($nativeVideo, nativeVideo, !0, shouldPlay);
                        if (alive()) setStatus("画质切换失败，已切回站内预览", true);
                    } else setStatus("画质切换失败，请重试", true);
                }
            } catch (playbackError) {
                this.logger.error("切换画质失败:", playbackError);
                if (alive()) {
                    needsQualityRetry = true;
                    setStatus("画质切换失败，请重试", true);
                }
            } finally {
                if (alive()) $qualityList.removeAttr("aria-busy").find("button").prop("disabled", Boolean($qualityList.prop("hidden")));
            }
        })), $actions.on("click.jhsVideo", "[data-jhs-seek]", (/** @type {MouseEvent} */ event) => {
            const current = $host.find("#jhs-preview-video.is-active")[0] || nativeVideo;
            if (current?.isConnected && alive()) this.seekVideo(current, current.currentTime + Number($(event.currentTarget).attr("data-jhs-seek")));
        }),
        $toolbar.off("contextmenu.jhsVideo"),
        $("#video-filterBtn").off("click.jhsVideo").on("click.jhsVideo", ((/** @type {MouseEvent} */ event) => this.getOptionalDependency("DetailPageButtonPlugin")?.filterOne?.(event))),
        $("#video-favoriteBtn").off("click.jhsVideo").on("click.jhsVideo", ((/** @type {MouseEvent} */ event) => this.getOptionalDependency("DetailPageButtonPlugin")?.favoriteOne?.(event)));
        const detail = this.getOptionalDependency("DetailPageButtonPlugin"), controller = detail?.getDetailStateController?.();
        if (controller) {
            $toolbar.find("#video-filterBtn,#video-favoriteBtn").off("click.jhsVideo");
            const config = controller.bind({ root: $toolbar[0], closeRoot: document.documentElement, carNum: this.getPageInfo().carNum, layerIndex: this.utilities.getOwningLayerIndex({ root: document.documentElement }), getRecord: () => detail.getStateRecord(), scope: session.scope, isActive: alive, selectors: { blocked: "#video-filterBtn", favorite: "#video-favoriteBtn" } });
            session.stateCleanup?.();
            session.stateCleanup = this.getRuntimeService("events")?.on("car-state-changed", (/** @type {any} */ payload) => { if ((payload?.scope === "all" || payload?.carNums?.includes(config.carNum)) && this.isSessionOpen(session)) return controller.render(config); });
            if (session.stateCleanup) session.scope.addCleanup(session.stateCleanup);
        }
    }
}

export { JavDbPreviewController as PreviewVideoPlugin };
