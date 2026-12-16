// @ts-check

import { PRODUCT_NAMES } from "../../core/product-names.js";

import { createStateActions } from "../../ui/detail/state-actions.js";
import { mountMovieRemark } from "../../ui/detail/movie-remark.js";

import { _, k, m, v, y } from "../../core/constants.js";
import { DetailBrowseLifecycleController } from "./detail-browse-lifecycle-controller.js";
import { DetailStateController } from "../../core/detail-state-controller.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { normalizeHttpUrl, normalizeBtihHash, parseBooleanSetting } from "../../core/feature-helpers.js";
import { extractJavDbMovieId } from "../../core/movie-identity.js";
import { getJavDbWantWatchState, markJavDbWantWatch } from "../../core/javdb-api.js";
import { openJavDbLoginDialog } from "./javdb-login-dialog.js";
import { mountFc2WebReview } from "./fc2-web-review-controller.js";
import { findTranslationTitle, renderTranslatedTitle } from "../../ui/translation/title-translation.js";
import { renderScreenshotPanel } from "../../ui/detail/screenshot-panel.js";
import { createFc2SourceLinks, renderFc2Gallery, renderFc2State, renderFc2SummaryState } from "../../ui/detail/fc2-workspace-view.js";
import { RelatedPanel } from "../../ui/detail/related-panel.js";
import { ReviewPanel } from "../../ui/detail/review-panel.js";
import { createFc2DetailContext, createFc2DetailShell } from "../../ui/detail/fc2-detail-workspace.js";
import { createLatestSettingWriter } from "../../ui/settings/setting-binding-controller.js";

/** @typedef {any} JQueryHandle */
/**
 * @typedef {object} Fc2DetailContext
 * @property {JQueryHandle} root
 * @property {string} namespace
 * @property {string} carNum
 * @property {string} url
 * @property {string} source
 * @property {string | null | undefined} movieId
 * @property {import("../../core/movie-context.js").MovieContext} movieContext
 * @property {number | null | undefined} layerIndex
 * @property {() => boolean} isAlive
 * @property {(name: string) => JQueryHandle} getSlot
 * @property {(name: string) => JQueryHandle} getSection
 * @property {() => void} destroy
 * @property {(observer: { disconnect?: () => void }) => unknown} addObserver
 * @property {((enabled: boolean) => void) | undefined} [magnetFilterApply]
 * @property {Fc2Movie} [initialMovie]
 * @property {Fc2Movie} [summaryMovie]
 * @property {Set<string> | undefined} galleryUrls
 * @property {LifecycleScope} [wantScope]
 * @property {Map<"detail" | "magnets", () => Promise<void>>} [nativeAuthRetries]
 * @property {number} [nativeLoginRevision]
 * @property {number} [nativeMagnetGeneration]
 * @property {number} [wantGeneration]
 * @property {string | null} [wantRevision]
 * @property {string} [wantMovieId]
 * @property {number | undefined} translationGeneration
 * @property {(() => void) | undefined} [releaseTranslationScope]
 * @property {boolean} [translationCleanupRegistered]
 * @property {IntersectionObserver} [translationObserver]
 * @property {Element} [translationVisibilityTarget]
 * @property {number | undefined} screenshotGeneration
 * @property {(() => void) | undefined} [releaseScreenshotScope]
 * @property {boolean} [screenshotCleanupRegistered]
 * @property {LifecycleScope} [otherSitesScope]
 * @property {number | undefined} otherSiteGeneration
 * @property {((external?: boolean) => Promise<void>) | undefined} openMagnetHub
 * @property {(() => void) | undefined} syncMagnetHub
 */
/** @typedef {{ id: string, name: string, gender?: number }} MovieActor */
/** @typedef {{ title?: string, originalTitle?: string, coverUrl?: string | null, carNum?: string, releaseDate?: string, score?: number | string, duration?: number | string, actors?: MovieActor[], imageUrls?: string[] }} Fc2Movie */
/** @typedef {{ hash?: string, title?: string, hasHdTag?: boolean, hasSubtitleTag?: boolean, createdAt?: string, seeders?: number, sizeMb?: number, fileCount?: number }} NativeMagnet */
/** @typedef {{ highQuality: boolean, grade: string, score: { total: number } }} MagnetAssessment */
/** @typedef {{ movieId?: string | null, carNum: string, url: string, source: string, mode: string, layerIndex?: number, initialMovie?: Fc2Movie }} Fc2MountOptions */
/** @typedef {{ fc2Source?: string, url?: string }} Fc2SourceRecord */

/** Returns an id only for an explicit JavDB detail route. */
export function parseExplicitJavDbMovieId(/** @type {string} */ value) {
    return extractJavDbMovieId(value, window.location.origin);
}

export class Fc2WorkspaceService {
    /** @param {{runtimeServices?: Record<string, any>, readMagnetHub?: () => any, readExternalSites?: () => any, readCatalog?: () => any}} [options] */
    constructor(options = {}) {
        this.runtimeServices = Object.freeze({ ...(options.runtimeServices ?? {}) });
        this.logger = this.runtimeServices.logger ?? console;
        this.readMagnetHub = options.readMagnetHub ?? (() => null);
        this.readExternalSites = options.readExternalSites ?? (() => null);
        this.readCatalog = options.readCatalog ?? (() => null);
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
        /** @type {Set<string>} */ this.submittedWantMovieIds = new Set();
        /** @type {Set<string>} */ this.submittingWantMovieIds = new Set();
        /** @type {Set<Fc2DetailContext>} */ this.wantContexts = new Set();
        /** @type {DetailStateController | null} */
        this.detailStateController = null;
        /** @type {number} */ this.translationGeneration = 0;
    }
    getName() { return "Fc2Plugin"; }
    /** @param {string} name */
    getRuntimeService(name) {
        const service = this.runtimeServices[name];
        if (service === undefined) throw new Error(`FC2 workspace service is unavailable: ${name}`);
        return service;
    }
    get featureMagnetHubAdapter() { return this.readMagnetHub(); }
    get featureExternalSitesAdapter() { return this.readExternalSites(); }
    /** Refresh existing empty states when the optional search Feature changes. */
    refreshMagnetHubAvailability() {
        if (typeof $ !== "function") return;
        $(".jhs-fc2-workspace").each((/** @type {number} */ _, /** @type {HTMLElement} */ element) => {
            const context = /** @type {Fc2DetailContext | undefined} */ ($(element).data("jhsFc2Context"));
            if (!context?.isAlive()) return;
            context.syncMagnetHub?.();
            const message = context?.root.find('[data-jhs-role="native-magnets"]').data("jhsNativeEmptyMessage");
            if (context?.isAlive() && message) this.renderNativeMagnetEmpty(context, message);
        });
    }
    refreshExternalSites() {
        const adapter = this.readExternalSites();
        $(".jhs-fc2-workspace").each((/** @type {number} */ _index, /** @type {HTMLElement} */ element) => {
            const workspace = $(element), context = /** @type {Fc2DetailContext | undefined} */ (workspace.data("jhsFc2Context"));
            if (!context?.isAlive()) return;
            const resources = context.getSlot("resources");
            let sitesGroup = resources.find('[data-jhs-role="other-sites"]').closest(".jhs-fc2-resource-group");
            if (!adapter) {
                this.unmountFc2OtherSites(context, sitesGroup);
                sitesGroup.remove();
                return;
            }
            if (!sitesGroup.length) {
                sitesGroup = this.createResourceGroup("第三方站点", "other-sites");
                const hubGroup = resources.find('[data-jhs-role="magnet-hub"]').closest(".jhs-fc2-resource-group");
                if (hubGroup.length) sitesGroup.insertBefore(hubGroup);
                else resources.append(sitesGroup);
            }
            this.mountFc2OtherSites(context, sitesGroup, adapter);
        });
    }
    /** Exposes the narrow FC2 surface needed by the list-card controller. @returns {{resolveMovieIdForRecord: (carNum: string, url: string) => Promise<any>, resolveFc2Source: (record: Fc2SourceRecord) => Promise<any>, openFc2Page: (movieId: any, carNum: string, url: string, navigation: any, options: any) => Promise<any>, openFc2Dialog: (movieId: any, carNum: string, url: string, options: any) => any, openNativeFallback: (url: string, carNum: string, options: {event: any, newTab: boolean}) => void}} */
    getListNavigationCapability() {
        return Object.freeze({
            resolveMovieIdForRecord: (carNum, url) => this.resolveMovieIdForRecord(carNum, url),
            resolveFc2Source: (record) => this.resolveFc2Source(record),
            openFc2Page: (movieId, carNum, url, navigation, options) => this.openFc2Page(movieId, carNum, url, navigation, options),
            openFc2Dialog: (movieId, carNum, url, options) => this.openFc2Dialog(movieId, carNum, url, options),
            openNativeFallback: (url, carNum, { event, newTab }) => {
                if (newTab) this.getRuntimeService("ui").openPage(url, carNum, true, { event, newTab: true });
                else window.location.href = url;
            },
        });
    }
    getDetailStateController() {
        return this.detailStateController ??= new DetailStateController(this.getRuntimeService("state"), {
            ...this.getRuntimeService("ui"),
            reportError: this.getRuntimeService("notifications").error,
            logError: this.logger.error.bind(this.logger),
        });
    }
    /** @param {string} carNum */
    async resolveMovieId(carNum) {
        const scope = await this.getRuntimeService("scope")();
        return (await this.getRuntimeService("movie").resolve({ carNum }, { scope }))?.movieId || null;
    }
    /** @param {string} carNum @param {string} [url] */
    async resolveMovieIdForRecord(carNum, url = "") { return parseExplicitJavDbMovieId(url) || this.resolveMovieId(carNum); }
    /** @param {string | null} movieId @param {string} carNum @param {string} url @param {{ source?: string, initialMovie?: Fc2Movie }} [options] */
    openFc2Dialog(movieId, carNum, url, { source = "", initialMovie } = {}) {
        source = [ "fc2", "123av" ].includes(source) ? source : "";
        /** @type {Fc2DetailContext | null} */
        let context = null;
        return this.getRuntimeService("dialog").open({ type: 1, title: carNum, content: '<div class="jhs-fc2-dialog-host"></div>', ui: { size: "workspace", body: "scroll" }, skin: "movie-detail-layer", scrollbar: !1, shadeClose: !0,
            success: (/** @type {HTMLElement} */ layerRoot, /** @type {number} */ layerIndex) => { context = this.mountFc2Detail($(layerRoot).find(".jhs-fc2-dialog-host"), { movieId, carNum, url, source, layerIndex, mode: "dialog", initialMovie }), this.getRuntimeService("ui").setupEscClose(layerIndex); },
            end: () => context?.destroy()
        });
    }
    /** 统一挂载 FC2 与 123AV-FC2 详情。 */
    /** @param {JQueryHandle | HTMLElement} host @param {Fc2MountOptions} options @returns {Fc2DetailContext} */
    mountFc2Detail(host, options) {
        const target = $(host), previous = target.data("jhsFc2Context");
        previous?.destroy?.(), target.empty();
        const shell = createFc2DetailShell(options).appendTo(target), context = /** @type {Fc2DetailContext} */ (/** @type {unknown} */ (createFc2DetailContext(shell, options)));
        target.data("jhsFc2Context", context), context.translationGeneration = 0, context.screenshotGeneration = 0, context.otherSiteGeneration = 0;
        this.initializeWorkspace(context);
        this.bindFc2FeatureLifecycle(context);
        return context;
    }
    /** @param {Fc2DetailContext} context */
    initializeWorkspace(context) {
        context.root.attr("data-jhs-movie-code", context.carNum);
        context.addObserver({ disconnect: () => context.otherSitesScope?.dispose() });
        const settings = this.getRuntimeService("settings");
        const scope = this.wantScopeFor(context);
        void new DetailBrowseLifecycleController({ settings, state: this.getRuntimeService("state"), scope })
            .start(context.movieContext).catch(error => this.logger.error("自动移除新作品标记失败", error));
        context.root.on("click" + context.namespace, "[data-jhs-copy-magnet]", (/** @type {MouseEvent} */ event) => {
            const magnet = $(event.currentTarget).attr("data-jhs-copy-magnet");
            void this.getRuntimeService("clipboard").copyText("磁力链接", magnet);
        });
        const summary = $('<div class="jhs-fc2-summary"><div class="jhs-fc2-preview" data-jhs-role="main-preview"></div><div class="jhs-fc2-summary__body"><div data-jhs-role="summary-content"></div></div></div>'), toolbar = $('<div class="jhs-fc2-toolbar" role="toolbar" aria-label="影片操作"></div>');
        toolbar.append(createStateActions());
        if (context.source === "fc2") {
            const accountActions = $('<div class="jhs-fc2-account-actions"></div>');
            toolbar.append(accountActions);
            const service = this.runtimeServices.account?.webReview;
            if (service && context.movieId) mountFc2WebReview({
                root: accountActions[0], movie: { movieId: context.movieId, carNum: context.carNum },
                service, scope: this.wantScopeFor(context), dialog: this.getRuntimeService("dialog"),
                ui: this.getRuntimeService("ui"), notifications: this.getRuntimeService("notifications"),
            });
        } else {
            toolbar.append('<button type="button" class="jhs-btn jhs-btn--secondary" data-jhs-action="javdb-want" aria-pressed="false" disabled>JavDB 想看（关联中）</button>');
        }
        toolbar.append('<button type="button" class="jhs-btn jhs-btn--secondary" data-jhs-action="subtitles">字幕</button>');
        summary.find(".jhs-fc2-summary__body").append(createFc2SourceLinks(context, this.getRuntimeService("movie")), toolbar);
        context.getSlot("summary").append(summary);
        const gallery = $('<div class="jhs-fc2-gallery-grid" data-jhs-role="gallery-grid"></div>'), screenshot = $('<div class="jhs-fc2-screenshot" data-jhs-role="screenshot"></div>');
        const openImage = async (/** @type {MouseEvent} */ event, /** @type {Element} */ galleryRoot) => {
            const trigger = event.currentTarget, image = $(trigger).find("img")[0];
            const scope = await this.getRuntimeService("scope")();
            if (!context.isAlive() || scope.disposed) return;
            const session = image && this.getRuntimeService("ui").openImageViewer(image, { imageKind:"photo", galleryRoot, owner: context.root[0], trigger, scope });
            if (session) context.addObserver({ disconnect: () => session.close(false) });
        };
        gallery.on(`click${context.namespace}`, ".jhs-fc2-gallery-item", (/** @type {MouseEvent} */ event) => void openImage(event, gallery[0]));
        const mainPreview = summary.find('[data-jhs-role="main-preview"]');
        mainPreview.on(`click${context.namespace}`, ".jhs-fc2-cover", (/** @type {MouseEvent} */ event) => void openImage(event, mainPreview[0]));
        context.getSlot("gallery").append(gallery, screenshot);
        if (context.initialMovie) {
            this.renderSummary(context, context.initialMovie);
            renderFc2Gallery(context, [], context.initialMovie.coverUrl);
        }
        const resources = $('<div class="jhs-fc2-resource-stack"></div>'), nativeGroup = this.createResourceGroup("站内磁力", "native-magnets"), sitesGroup = this.createResourceGroup("第三方站点", "other-sites"), hubGroup = this.createResourceGroup("更多磁力来源", "magnet-hub"), hubButton = $('<button type="button" class="jhs-btn jhs-btn--secondary" data-jhs-action="magnet-hub" aria-expanded="false">展开磁力搜索</button>');
        let magnetHubPromise = null;
        /** @type {any} */ let mountedMagnetHub = null;
        hubGroup.find('[data-jhs-role="magnet-hub"]').append(hubButton, '<div data-jhs-role="magnet-hub-content"></div>'), resources.append(nativeGroup, sitesGroup, hubGroup), context.getSlot("resources").append(resources);
        toolbar.on(`click${context.namespace}`, '[data-jhs-action="subtitles"]', ((/** @type {MouseEvent} */ event) => {
            const open = this.runtimeServices.openSubtitles;
            if (!open) return this.getRuntimeService("notifications").info("统一字幕面板已关闭，可在完整设置的功能管理中开启");
            void open({ carNum: context.carNum, owner: context.root[0], trigger: event.currentTarget }).then((/** @type {unknown} */ result) => {
                if (result === null && context.isAlive()) this.getRuntimeService("notifications").info("统一字幕面板已关闭，可在完整设置的功能管理中开启");
            }).catch((/** @type {unknown} */ error) => {
                if (context.isAlive()) this.getRuntimeService("notifications").error("字幕面板打开失败，请重试");
                this.logger.error("字幕打开失败", error);
            });
        }));
        context.syncMagnetHub = () => {
            if (this.readMagnetHub()) {
                if (!hubGroup[0].isConnected) resources.append(hubGroup);
            } else {
                hubGroup.detach().find('[data-jhs-role="magnet-hub-content"]').empty();
                hubButton.attr("aria-expanded", "false").text("展开磁力搜索");
                magnetHubPromise = null;
                mountedMagnetHub = null;
            }
        };
        context.syncMagnetHub();
        context.openMagnetHub = async (external = false) => {
            const magnetHub = this.readMagnetHub();
            if (!magnetHub) return;
            if (!context.isAlive()) return;
            if (!hubGroup[0].isConnected) resources.append(hubGroup);
            const box = hubGroup.find('[data-jhs-role="magnet-hub-content"]'), expanded = "true" === hubButton.attr("aria-expanded");
            if (expanded && !external) return hubGroup.addClass("is-collapsed"), void hubButton.attr("aria-expanded", "false").text("展开磁力搜索");
            if (mountedMagnetHub !== magnetHub) {
                mountedMagnetHub = magnetHub;
                magnetHubPromise = null;
                box.empty();
            }
            try {
                magnetHubPromise ||= magnetHub.createMagnetHub({ movieContext: context.movieContext, root: context.root }, {
                    initialEngineId: external ? "all" : undefined,
                    requireExternal: external,
                    scope: this.wantScopeFor(context),
                    isActive: () => context.isAlive() && this.readMagnetHub() === magnetHub,
                });
                const hub = await magnetHubPromise;
                if (!context.isAlive() || this.readMagnetHub() !== magnetHub) return;
                if (!box.children().length) box.append(hub);
                if (external) hub.data("jhsOpenExternalMagnets")?.();
                hubGroup.removeClass("is-collapsed"), hubButton.attr("aria-expanded", "true").text("收起磁力搜索"), box[0]?.scrollIntoView?.({ block: "nearest" });
            } catch (error) {
                if (!context.isAlive() || this.readMagnetHub() !== magnetHub) return;
                magnetHubPromise = null;
                renderFc2State(box, "磁力搜索初始化失败", () => void context.openMagnetHub?.(true));
                hubButton.attr("aria-expanded", "false");
                this.logger.error("FC2 磁力搜索初始化失败", error);
            }
        };
        hubButton.on(`click${context.namespace}`, () => void context.openMagnetHub?.());
        const getRecord = () => ({ carNum: context.carNum, url: context.url, fc2Source: context.source, names: context.root.find('[data-jhs-role="actress-data"]').text(), publishTime: context.root.find('[data-jhs-role="publish-time"]').text() });
        const stateController = this.getDetailStateController();
        stateController.bind({ root: context.root, layerIndex: context.layerIndex ?? null, carNum: context.carNum, activityType: "fc2-state", isActive: () => context.isAlive(), getRecord });
        if (this.runtimeServices.dialog) mountMovieRemark({
            host: toolbar[0], scope, getRecord, state: stateController.stateService,
            events: this.getRuntimeService("events"), dialog: this.getRuntimeService("dialog"), notifications: this.getRuntimeService("notifications"),
            report: (/** @type {unknown} */ error) => {
                this.logger.error("FC2 备注操作失败", error);
                this.getRuntimeService("notifications").error("备注操作失败，请重试");
            },
        });
        this.runtimeServices.mountShortcuts?.(context);
        "123av" === context.source ? void this.load123AvDetail(context) : void this.loadNativeDetail(context);
        this.mountFc2OtherSites(context, sitesGroup, this.readExternalSites());
        this.loadFc2Screenshot(context);
    }
    /** FC2 统一 live lifecycle：单一 settings listener，按 key 分发到各功能 mount/unmount/reconfigure。 */
    /** @param {Fc2DetailContext} context */
    bindFc2FeatureLifecycle(context) {
        const settings = this.getRuntimeService("settings"), handler = (/** @type {any} */ event) => {
            const names = /** @type {string[] | undefined} */ (event.detail?.names);
            if (!context.isAlive() || !names?.length) return;
            if (names.some(name => ["enableLoadScreenShot", "screenshotProviders", "screenshotMode"].includes(name))) {
                if (settings.snapshot().enableLoadScreenShot === "no") {
                    this.unmountFc2Screenshot(context);
                } else {
                    void this.loadFc2Screenshot(context);
                }
            }
            if (names.some(name => ["translateTitle","privacyTargets"].includes(name))) {
                if ((settings.snapshot().translateTitle ?? _) === _) void this.applyFc2Translation(context);
                else {
                    context.translationGeneration = (context.translationGeneration || 0) + 1;
                    this.revertFc2Translation(context);
                }
            }
            if (names.includes("enable123Offline") || names.includes("enable115Offline")) {
                const current = settings.snapshot();
                context.root.find('[data-jhs-offline-owner="fc2"]').prop("hidden", !parseBooleanSetting(current.enable123Offline, true) && !parseBooleanSetting(current.enable115Offline, false));
            }
            if (names.includes("enableMagnetsFilter")) {
                context.magnetFilterApply?.((settings.snapshot().enableMagnetsFilter ?? _) === _);
            }
            if (names.includes("enableLoadOtherSite")) {
                const sitesGroup = context.getSection("resources").find('[data-jhs-role="other-sites"]').closest(".jhs-fc2-resource-group");
                if (settings.snapshot().enableLoadOtherSite === "no") {
                    context.otherSiteGeneration = (context.otherSiteGeneration || 0) + 1;
                    this.unmountFc2OtherSites(context, sitesGroup);
                } else {
                    void this.mountFc2OtherSites(context, sitesGroup, this.readExternalSites());
                }
            }
        };
        settings.addEventListener("settings.changed", handler);
        context.addObserver({ disconnect: () => settings.removeEventListener("settings.changed", handler) });
        const document = context.root[0].ownerDocument;
        const onVisibility = () => {
            if (document.visibilityState === "hidden") this.cancelFc2Translation(context);
            else this.applyFc2Translation(context, { preserve: true });
        };
        document.addEventListener("visibilitychange", onVisibility);
        context.addObserver({ disconnect: () => document.removeEventListener("visibilitychange", onVisibility) });
        const refreshTranslation = () => this.applyFc2Translation(context);
        for (const [target,type] of [[this.runtimeServices.privacy,"privacy.changed"],[this.runtimeServices.translation,"translation.changed"]]) {
            if (typeof target?.addEventListener !== "function") continue;
            target.addEventListener(type,refreshTranslation);
            context.addObserver({disconnect:() => target.removeEventListener(type,refreshTranslation)});
        }
    }
    /** ON：渲染 FC2 截图面板；请求返回后再查一次开关，OFF 立即清空（防异步回流）。 */
    /** @param {Fc2DetailContext} context */
    loadFc2Screenshot(context) {
        const screenshotService = this.getRuntimeService("screenshot"), settings = this.getRuntimeService("settings"), screenshot = context.root.find('[data-jhs-role="screenshot"]');
        this.unmountFc2Screenshot(context);
        if (!context.isAlive() || !screenshotService.isEnabled(settings.snapshot())) return;
        const generation = context.screenshotGeneration, scope = new LifecycleScope(`fc2-screenshot:${generation}`);
        context.releaseScreenshotScope = () => scope.dispose();
        if (!context.screenshotCleanupRegistered) {
            context.screenshotCleanupRegistered = true;
            context.addObserver?.({ disconnect: () => context.releaseScreenshotScope?.() });
        }
        const isActive = () => !scope.disposed && context.isAlive() && settings.snapshot().enableLoadScreenShot !== "no" && generation === context.screenshotGeneration;
        void Promise.resolve().then(() => this.getRuntimeService("scope")()).then((/** @type {LifecycleScope} */ parentScope) => {
            if (!isActive()) return;
            context.releaseScreenshotScope = parentScope.addCleanup(() => scope.dispose());
            return renderScreenshotPanel({
                target: screenshot, carNum: context.carNum, screenshot: screenshotService,
                openImageViewer: this.getRuntimeService("ui").openImageViewer, logger: this.logger,
                title: context.summaryMovie?.originalTitle || context.summaryMovie?.title,
                settings: settings.snapshot(), scope, isActive,
                isDuplicate: url => Boolean(context.galleryUrls?.has(url)),
            });
        }).catch((error) => {
            if (!isActive()) return;
            screenshot.empty();
            context.releaseScreenshotScope?.();
            this.logger.error("FC2 剧照初始化失败", error);
        });
    }
    /** OFF：清空 FC2 截图槽（保留节点以便再次开启）。 */
    /** @param {Fc2DetailContext} context */
    unmountFc2Screenshot(context) {
        context.screenshotGeneration = (context.screenshotGeneration || 0) + 1;
        context.releaseScreenshotScope?.();
        context.releaseScreenshotScope = undefined;
        context.root.find('[data-jhs-role="screenshot"]').empty();
    }
    /** ON：按当前 DOM 标题重新翻译（原生/123AV 共用 .current-title）；所有翻译入口唯一实现。 */
    /** @param {Fc2DetailContext} context @param {{preserve?: boolean}} [options] */
    applyFc2Translation(context, { preserve = false } = {}) {
        if (preserve) {
            if (context.root.find('.translated-title:not([aria-busy="true"],.is-error)').length) return;
            this.cancelFc2Translation(context);
        } else this.revertFc2Translation(context);
        const settings = this.getRuntimeService("settings"), translation = this.getRuntimeService("translation"), privacy = this.runtimeServices.privacy;
        const root = context.root[0], document = root.ownerDocument, window = document.defaultView;
        const title = findTranslationTitle(root);
        if (!title) return;
        if (!context.translationCleanupRegistered) {
            context.translationCleanupRegistered = true;
            context.addObserver({disconnect:() => { context.releaseTranslationScope?.(); context.translationObserver?.disconnect(); }});
            if (window.IntersectionObserver) context.translationObserver = new window.IntersectionObserver((/** @type {IntersectionObserverEntry[]} */ entries) => {
                if (entries.some(entry => entry.isIntersecting) && !context.releaseTranslationScope) {
                    this.applyFc2Translation(context, { preserve: true });
                }
            });
        }
        if (context.translationVisibilityTarget !== title) {
            if (context.translationVisibilityTarget) context.translationObserver?.unobserve(context.translationVisibilityTarget);
            context.translationVisibilityTarget = title;
            context.translationObserver?.observe(title);
        }
        const isVisible = () => {
            const bounds = title.getBoundingClientRect(), style = window.getComputedStyle(title);
            return title.isConnected && bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.right > 0 && bounds.top < window.innerHeight && bounds.left < window.innerWidth && style.display !== "none" && style.visibility !== "hidden";
        };
        const allowed = () => context.isAlive() && translation.enabled !== false && (settings.snapshot().translateTitle ?? _) === _ && document.visibilityState !== "hidden" && !(privacy?.masked && privacy.targets().includes("title")) && isVisible();
        if (!allowed()) return;
        const generation = (context.translationGeneration || 0) + 1;
        context.translationGeneration = generation;
        const scope = new LifecycleScope(`fc2-translation:${generation}`);
        context.releaseTranslationScope = () => scope.dispose();
        const isActive = () => !scope.disposed && allowed() && generation === context.translationGeneration;
        Promise.resolve().then(() => this.getRuntimeService("scope")()).then((/** @type {LifecycleScope} */ parent) => {
            if (!isActive()) return;
            const release = parent.addCleanup(() => scope.dispose()); scope.addCleanup(release);
            return renderTranslatedTitle({root:context.root,carNum:context.carNum,translation,scope,isActive,logger:this.logger});
        }).catch(error => { if (isActive()) this.logger.error("FC2 标题翻译失败",error); });
    }
    /** @param {Fc2DetailContext} context */
    cancelFc2Translation(context) {
        context.translationGeneration = (context.translationGeneration || 0) + 1;
        context.releaseTranslationScope?.();
        context.releaseTranslationScope = undefined;
    }
    /** @param {Fc2DetailContext} context */
    revertFc2Translation(context) {
        this.cancelFc2Translation(context);
        context.root.find(".translated-title:not([data-jhs-manual-translation]),[data-jhs-fc2-translation-meta]").remove();
    }
    /** ON：挂载外部站点面板（方法内部按设置门禁）；只有整个 capability 缺失时才允许移除分组。 */
    /** @param {Fc2DetailContext} context @param {any} sitesGroup @param {any} [otherSite] */
    mountFc2OtherSites(context, sitesGroup, otherSite) {
        if (!otherSite) return void sitesGroup.remove();
        const settings = this.getRuntimeService("settings");
        const generation = (context.otherSiteGeneration || 0) + 1;
        context.otherSiteGeneration = generation;
        context.otherSitesScope?.dispose();
        const scope = context.otherSitesScope = new LifecycleScope("fc2-other-sites");
        const target = sitesGroup.find('[data-jhs-role="other-sites"]');
        target.children(".jhs-fc2-state").remove();
        sitesGroup.show();
        void Promise.resolve().then((() => otherSite.loadOtherSite(context.carNum.replace("FC2-", ""), context.carNum, { root: context.root, target, scope, autoDetect: !1, isActive: () => context.isAlive() && settings.snapshot().enableLoadOtherSite !== "no" && generation === context.otherSiteGeneration }))).then((/** @type {JQueryHandle | null} */ box) => {
            // 稳定插槽：OFF/无结果只隐藏分组，绝不 remove；OFF→ON 仍能重新挂载。
            if (!context.isAlive() || generation !== context.otherSiteGeneration) return;
            box ? sitesGroup.show() : sitesGroup.hide();
        }).catch((/** @type {unknown} */ error) => {
            if (!context.isAlive() || generation !== context.otherSiteGeneration) return;
            sitesGroup.show();
            renderFc2State(target, "第三方站点加载失败", () => this.mountFc2OtherSites(context, sitesGroup, otherSite));
            this.logger.error("FC2 外部站点加载失败", error);
        });
    }
    /** OFF：删除 FC2 内外部站点面板并隐藏分组。 */
    /** @param {Fc2DetailContext} context @param {any} sitesGroup */
    unmountFc2OtherSites(context, sitesGroup) {
        context.otherSiteGeneration = (context.otherSiteGeneration || 0) + 1;
        context.otherSitesScope?.dispose();
        sitesGroup.length && sitesGroup.hide();
    }
    /** @param {string} title @param {string} role */
    createResourceGroup(title, role) { return $('<section class="jhs-fc2-resource-group"><h3 class="jhs-fc2-resource-title"></h3><div></div></section>').find("h3").text(title).end().find("div").attr("data-jhs-role", role).end(); }
    /** @param {Fc2DetailContext} context */
    async loadNativeDetail(context) {
        const movieIdPromise = Promise.resolve(context.movieId);
        if (context.source !== "fc2") void this.configureJavDbWantButton(context, movieIdPromise);
        await Promise.allSettled([ this.fetchAndRenderNativeDetail(context), this.fetchAndRenderNativeMagnets(context), this.mountPanels(context, movieIdPromise) ]);
        // 初始详情翻译走统一入口（generation/isActive/单飞都在 applyFc2Translation 内）。
        if (context.isAlive()) void this.applyFc2Translation(context);
    }
    /** @param {Fc2DetailContext} context */
    async load123AvDetail(context) {
        let source = this.readCatalog();
        if (!source && typeof this.runtimeServices.ensureFc2Catalog === "function") {
            try { source = await this.runtimeServices.ensureFc2Catalog(); }
            catch {
                if (context.isAlive()) renderFc2SummaryState(context, "123AV 详情初始化失败", () => void this.load123AvDetail(context));
                return;
            }
        }
        if (!context.isAlive()) return;
        if (!source) return void renderFc2SummaryState(context, "123AV 详情功能已禁用");
        const movieIdPromise = /** @type {Promise<string | null>} */ (source.resolveMovieId(context.carNum));
        void this.configureJavDbWantButton(context, movieIdPromise), void this.mountPanels(context, movieIdPromise), void movieIdPromise.then((movieId => {
            if (context.isAlive()) return this.fetchAndRenderNativeMagnets(context, movieId);
        })).catch((error => {
            context.isAlive() && renderFc2State(context.root.find('[data-jhs-role="native-magnets"]'), "站内磁力关联失败", (() => void this.load123AvMagnets(context))), this.logger.error("123AV 磁力关联失败", error);
        }));
        await source.loadDetail(context, context.url);
        // 初始 123AV 摘要翻译走统一入口。
        if (context.isAlive()) void this.applyFc2Translation(context);
    }
    /** @param {Fc2DetailContext} context */
    async load123AvMagnets(context) {
        const source = this.readCatalog();
        if (!source) throw new Error("123AV 详情功能已禁用");
        const movieId = await source.resolveMovieId(context.carNum);
        return this.fetchAndRenderNativeMagnets(context, movieId);
    }
    /** @param {Fc2DetailContext} context */
    wantScopeFor(context) {
        if (context.wantScope) return context.wantScope;
        const scope = new LifecycleScope("fc2-want");
        context.wantScope = scope;
        this.wantContexts.add(context);
        context.addObserver?.({ disconnect: () => { scope.dispose(); this.wantContexts.delete(context); } });
        const parent = this.runtimeServices.scope;
        if (parent) void Promise.resolve(parent()).then(owner => {
            if (scope.disposed || !context.isAlive()) return;
            if (owner.disposed) return scope.dispose();
            const release = owner.addCleanup(() => scope.dispose());
            scope.addCleanup(release);
        }).catch(() => scope.dispose());
        return scope;
    }
    async wantSession() {
        if (this.runtimeServices.want) return this.runtimeServices.want.session();
        const credential = this.runtimeServices.credential;
        return credential?.readEntry ? credential.readEntry("jhs_appAuthorization") : { revision: null, value: await credential?.get?.("jhs_appAuthorization") };
    }
    refreshWantAccounts() {
        this.submittedWantMovieIds.clear();
        for (const context of this.wantContexts) {
            context.wantGeneration = (context.wantGeneration || 0) + 1;
            if (context.isAlive() && context.wantMovieId) void this.configureJavDbWantButton(context, Promise.resolve(context.wantMovieId));
        }
    }
    disposeWantContexts() { for (const context of this.wantContexts) context.wantScope?.dispose(); this.wantContexts.clear(); }
    /** @param {Fc2DetailContext} context @param {Promise<string | null | undefined>} movieIdPromise */
    async configureJavDbWantButton(context, movieIdPromise) {
        const button = context.root.find('[data-jhs-action="javdb-want"]'), scope = this.wantScopeFor(context);
        const generation = context.wantGeneration = (context.wantGeneration || 0) + 1;
        const alive = () => context.isAlive() && !scope.disposed && context.wantGeneration === generation;
        try {
            const movieId = await movieIdPromise;
            if (!alive()) return;
            if (!movieId) return void button.prop("disabled", true).text(`${PRODUCT_NAMES.javdb} 暂无对应影片`);
            context.wantMovieId = movieId;
            const session = await this.wantSession();
            if (!alive()) return;
            context.wantRevision = session.revision;
            // State lookup is advisory; a long index scan never blocks the manual action.
            button.prop("disabled", false).attr("aria-pressed", "false").text(`${PRODUCT_NAMES.javdb} 想看`).off(`click${context.namespace}`).on(`click${context.namespace}`, () => void this.submitJavDbWant(context, movieId, button));
            try {
                const wanted = this.runtimeServices.want ? await this.runtimeServices.want.get(movieId, { scope }) : await getJavDbWantWatchState(movieId, { scope });
                if (!alive() || (await this.wantSession()).revision !== session.revision) return;
                if (wanted) button.prop("disabled", true).attr("aria-pressed", "true").text(`已在 ${PRODUCT_NAMES.javdb} 想看`);
            } catch (error) {
                if (!alive()) return;
                this.logger.warn("读取 JavDB 想看状态失败，保留手动操作", error);
            }
        } catch (error) {
            if (!alive()) return;
            button.prop("disabled", false).text(`${PRODUCT_NAMES.javdb} 关联失败，重试`).off(`click${context.namespace}`).on(`click${context.namespace}`, () => void this.configureJavDbWantButton(context, this.resolveMovieId(context.carNum)));
            this.logger.error("FC2 JavDB 想看关联失败", error);
        }
    }
    /** @param {Fc2DetailContext} context @param {string} movieId @param {any} button @returns {Promise<unknown>} */
    async submitJavDbWant(context, movieId, button) {
        if (!context.isAlive() || button.data("jhsBusy")) return;
        const session = await this.wantSession(), scope = this.wantScopeFor(context);
        if (!context.isAlive() || scope.disposed || button.data("jhsBusy")) return;
        if (context.wantRevision !== session.revision) button.attr("aria-pressed", "false");
        context.wantRevision = session.revision;
        const key = `${session.revision || "unversioned"}:${movieId}`;
        if (session.revision && this.submittedWantMovieIds.has(key)) return void button.attr("aria-pressed", "true").text(`已加入 ${PRODUCT_NAMES.javdb} 想看`);
        if ("true" === button.attr("aria-pressed") || this.submittingWantMovieIds.has(key)) return;
        this.submittingWantMovieIds.add(key);
        button.data("jhsBusy", true).attr({ "aria-busy": "true", "aria-disabled": "true" }).text("正在加入想看…");
        try {
            let result;
            try { result = this.runtimeServices.want ? await this.runtimeServices.want.mark(movieId, { scope }) : await markJavDbWantWatch(movieId, { scope }); }
            catch (error) {
                if (!context.isAlive() || scope.disposed) return;
                const failure = /** @type {any} */ (error);
                button.attr("aria-disabled", "false").text(`${PRODUCT_NAMES.javdb} 想看`);
                if (failure?.code === "LOGIN_REQUIRED") return openJavDbLoginDialog({
                    dialog: this.getRuntimeService("dialog"), account: this.getRuntimeService("account"),
                    credential: this.getRuntimeService("credential"), getScope: () => Promise.resolve(scope),
                    ui: this.getRuntimeService("ui"), notifications: this.getRuntimeService("notifications"), logger: this.logger,
                    onSuccess: () => this.submitJavDbWant(context, movieId, button),
                });
                this.getRuntimeService("notifications").error(`加入 ${PRODUCT_NAMES.javdb} 想看失败`);
                this.logger.error("加入 JavDB 想看失败", error);
                return;
            }
            try { if ((await this.wantSession()).revision !== session.revision) return result; }
            catch { return result; /* The successful POST remains committed if local account readback fails. */ }
            if (session.revision) this.submittedWantMovieIds.add(key);
            if (!context.isAlive() || scope.disposed) return result;
            button.attr({ "aria-pressed": "true", "aria-disabled": "false" }).text(`已加入 ${PRODUCT_NAMES.javdb} 想看`);
            this.getRuntimeService("notifications").ok(`已加入 ${PRODUCT_NAMES.javdb} 想看`);
            return result;
        } finally {
            this.submittingWantMovieIds.delete(key);
            if (context.isAlive()) button.removeData("jhsBusy").removeAttr("aria-busy");
        }
    }
    /** @param {Fc2DetailContext} context @param {JQueryHandle} host @param {"detail" | "magnets"} panel @param {number} revision @param {string} message @param {() => Promise<void>} reload */
    async renderNativeLoginRequired(context, host, panel, revision, message, reload) {
        // An anonymous request may finish after another panel has completed login.
        if (revision !== (context.nativeLoginRevision ?? 0)) return reload();
        const retries = context.nativeAuthRetries ??= new Map();
        retries.set(panel, reload);
        renderFc2State(host, message, () => {
            if (!context.isAlive()) return;
            openJavDbLoginDialog({
                dialog: this.getRuntimeService("dialog"), account: this.getRuntimeService("account"),
                credential: this.getRuntimeService("credential"), getScope: () => Promise.resolve(this.wantScopeFor(context)),
                ui: this.getRuntimeService("ui"), notifications: this.getRuntimeService("notifications"), logger: this.logger,
                onSuccess: async () => {
                    if (!context.isAlive()) return;
                    context.nativeLoginRevision = (context.nativeLoginRevision ?? 0) + 1;
                    const reloads = [...retries.values()];
                    retries.clear();
                    await Promise.allSettled(reloads.map(retry => retry()));
                },
            });
        }, "登录 JavDB");
    }
    /** @param {Fc2DetailContext} context */
    async fetchAndRenderNativeDetail(context) {
        const scope = this.wantScopeFor(context), revision = context.nativeLoginRevision ?? 0;
        context.nativeAuthRetries?.delete("detail");
        const host = context.root.find('[data-jhs-role="summary-content"]');
        const status = renderFc2SummaryState(context, "加载中…");
        try {
            const movie = await this.getRuntimeService("movie").detail({ movieId: context.movieId, carNum: context.carNum, providerId: "javdb" }, { scope });
            if (!movie) throw new Error("JavDB 影片详情不存在");
            if (!context.isAlive() || scope.disposed) return;
            const resolved = {
                ...movie,
                title: movie.title || context.summaryMovie?.title,
                coverUrl: normalizeHttpUrl(movie.coverUrl) || context.summaryMovie?.coverUrl,
                releaseDate: movie.releaseDate || context.summaryMovie?.releaseDate,
                imageUrls: movie.imageUrls || context.summaryMovie?.imageUrls || [],
            };
            this.renderSummary(context, resolved);
            renderFc2Gallery(context, resolved.imageUrls, resolved.coverUrl);
        } catch (error) {
            if (!context.isAlive() || scope.disposed) return;
            if (/** @type {any} */ (error)?.code === "AUTH_REQUIRED") {
                if (/** @type {any} */ (error)?.source === "javdb-web") return renderFc2State(status, "请先登录 JavDB 网页，再重试加载详情", () => void this.fetchAndRenderNativeDetail(context));
                await this.renderNativeLoginRequired(context, status, "detail", revision, "影片信息需要登录，请在脚本中登录 JavDB 账号", async () => {
                    await this.fetchAndRenderNativeDetail(context);
                    if (context.isAlive() && !scope.disposed) void this.applyFc2Translation(context);
                });
            } else {
                renderFc2State(status, "影片信息加载失败，可重试补全详情", () => void this.fetchAndRenderNativeDetail(context));
                this.logger.error("FC2 详情加载失败", error);
            }
        } finally {
            if (context.isAlive() && !scope.disposed) {
                status.attr("aria-busy", "false");
                host.attr("aria-busy", "false");
            }
        }
    }
    /** @param {Fc2DetailContext} context @param {Fc2Movie} movie */
    renderSummary(context, movie) {
        context.summaryMovie = movie;
        const body = context.root.find('[data-jhs-role="summary-content"]').empty(), title = $('<h1 class="jhs-fc2-title"><strong class="current-title"></strong></h1>');
        title.find("strong").text(movie.title || "无标题"), body.append(title);
        if (movie.originalTitle && movie.originalTitle !== movie.title) body.append($('<div class="jhs-fc2-original-title"></div>').text(movie.originalTitle));
        const meta = $('<div class="jhs-fc2-meta"></div>');
        const duration = Number(movie.duration);
        [ `番号：${movie.carNum || context.carNum}`, `发行：${movie.releaseDate || "未知"}`, `评分：${Number.isFinite(Number(movie.score)) ? movie.score : "无"}`, `时长：${Number.isFinite(duration) && duration > 0 ? duration + " 分钟" : "未知"}` ].forEach((value => meta.append($("<span></span>").text(value)))), body.append(meta);
        /** @type {string[]} */
        const actressNames = [];
        const actors = $('<div class="jhs-fc2-actors"><strong>主演：</strong></div>');
        (movie.actors || []).forEach((actor => { actors.append($("<a></a>").addClass("jhs-fc2-actor").attr({ href: `/actors/${encodeURIComponent(actor.id)}`, target: "_blank", rel: "noopener noreferrer" }).text(actor.name || "未知演员")), 0 === actor.gender && actressNames.push(actor.name); }));
        movie.actors?.length || actors.append($("<span></span>").text("暂无演员信息")), body.append(actors, $('<span class="jhs-is-hidden" data-jhs-role="actress-data"></span>').text(actressNames.join(" ")), $('<span class="jhs-is-hidden" data-jhs-role="publish-time"></span>').text(movie.releaseDate || ""));
    }
    /** @param {Fc2DetailContext} context @param {string | null | undefined} [movieId] */
    async fetchAndRenderNativeMagnets(context, movieId = context.movieId) {
        const scope = this.wantScopeFor(context), revision = context.nativeLoginRevision ?? 0;
        const generation = context.nativeMagnetGeneration = (context.nativeMagnetGeneration ?? 0) + 1;
        const isCurrent = () => context.isAlive() && !scope.disposed && context.nativeMagnetGeneration === generation;
        context.nativeAuthRetries?.delete("magnets");
        const host = context.root.find('[data-jhs-role="native-magnets"]');
        host.removeData("jhsNativeEmptyMessage");
        renderFc2State(host, "加载中…");
        try {
            if (!movieId) return this.renderNativeMagnetEmpty(context, `${PRODUCT_NAMES.javdb} 暂无对应影片`);
            const magnets = /** @type {NativeMagnet[]} */ (await this.getRuntimeService("magnet").listNative({ movieId, carNum: context.carNum, providerId: "javdb" }, { scope }));
            if (!isCurrent()) return;
            host.empty();
            if (!magnets.length) return this.renderNativeMagnetEmpty(context, "暂无站内磁力");
            /** @type {MagnetAssessment[]} */
            const assessments = [];
            const magnetService = this.getRuntimeService("magnet");
            const settings = this.getRuntimeService("settings").snapshot(), offlineEnabled = parseBooleanSetting(settings.enable123Offline, true) || parseBooleanSetting(settings.enable115Offline, false);
            magnets.forEach((item => {
                const hash = normalizeBtihHash(item.hash);
                if (!hash) return;
                const magnet = `magnet:?xt=urn:btih:${hash}`, assessment = magnetService.assess({ title: item.title, hasHdTag: item.hasHdTag, hasSubtitleTag: item.hasSubtitleTag, date: item.createdAt, seeders: item.seeders }), row = $('<div class="jhs-fc2-magnet-item"></div>').attr("data-jhs-high-quality", String(assessment.highQuality)), info = $('<div class="jhs-fc2-magnet-name"></div>'), actions = $('<div class="jhs-toolbar"></div>'), tags = $('<div class="jhs-fc2-magnet-tags"></div>');
                assessments.push(assessment), tags.append($("<span></span>").addClass("jhs-badge").attr("title", `磁力质量评分 ${assessment.score.total}`).text(`${assessment.grade} ${assessment.score.total}`)), item.hasHdTag && tags.append('<span class="jhs-badge">高清</span>'), item.hasSubtitleTag && tags.append('<span class="jhs-badge">字幕</span>');
                info.append($("<a></a>").attr({ href: magnet, title: item.title || magnet }).text(item.title || magnet), $("<div></div>").addClass("jhs-fc2-meta").text(`${(Number(item.sizeMb || 0) / 1024).toFixed(2)} GB · ${Number(item.fileCount) || 0} 个文件${item.createdAt ? ` · ${item.createdAt}` : ""}`), tags), actions.append($('<button type="button" class="jhs-btn jhs-btn--secondary">复制</button>').attr("data-jhs-copy-magnet", magnet));
                actions.append($('<button type="button" class="jhs-btn jhs-btn--secondary jhs-offline-btn">离线</button>')
                    .attr({ "data-resource": magnet, "data-jhs-offline-owner": "fc2" }).prop("hidden", !offlineEnabled));
                host.append(row.append(info, actions));
            }));
            await this.bindNativeMagnetFilter(context, host, assessments.some((item => item.highQuality)));
        } catch (error) {
            if (!isCurrent()) return;
            const reload = () => this.fetchAndRenderNativeMagnets(context, movieId);
            if (/** @type {any} */ (error)?.code === "AUTH_REQUIRED") {
                if (/** @type {any} */ (error)?.source === "javdb-web") return renderFc2State(host, "请先登录 JavDB 网页，再重试加载磁力", () => void reload());
                await this.renderNativeLoginRequired(context, host, "magnets", revision, "站内磁力需要登录，请在脚本中登录 JavDB 账号", reload);
            } else {
                renderFc2State(host, "站内磁力加载失败", () => void reload());
                this.logger.error("FC2 磁力加载失败", error);
            }
        } finally {
            if (isCurrent()) host.attr("aria-busy", "false");
        }
    }
    /** Offer external search without making requests while rendering a native empty state. */
    /** @param {Fc2DetailContext} context @param {string} message */
    renderNativeMagnetEmpty(context, message) {
        if (!context.isAlive()) return;
        const host = context.root.find('[data-jhs-role="native-magnets"]');
        host.data("jhsNativeEmptyMessage", message);
        renderFc2State(host, message);
        if (!this.readMagnetHub()) {
            host.append($("<p></p>").text("第三方磁力搜索已关闭，请在设置中开启"));
            return;
        }
        host.append($("<p></p>").text("可继续搜索已启用的第三方磁力来源"),
            $('<button type="button" class="jhs-btn jhs-btn--secondary" data-jhs-action="search-external-magnets">搜索第三方磁力</button>').on(`click${context.namespace}`, () => void context.openMagnetHub?.(true)));
    }
    /** @param {Fc2DetailContext} context @param {JQueryHandle} host @param {boolean} hasMatch */
    async bindNativeMagnetFilter(context, host, hasMatch) {
        const section = context.getSection("resources"), actions = section.find(".jhs-fc2-section__actions"), old = actions.find('[data-jhs-action="filter-native-magnets"]');
        old.remove();
        const button = $('<button type="button" class="jhs-btn jhs-btn--ghost jhs-btn--sm" data-jhs-action="filter-native-magnets"></button>'), apply = (/** @type {boolean} */ enabled) => { host.find(".jhs-fc2-magnet-item").show(); enabled && hasMatch && host.find('.jhs-fc2-magnet-item[data-jhs-high-quality="false"]').hide(); button.attr("aria-pressed", String(enabled && hasMatch)).text(hasMatch ? enabled ? "显示全部磁力" : "过滤低质量" : "暂无可过滤项").prop("disabled", !hasMatch); };
        const settings = this.getRuntimeService("settings");
        const writeFilter = createLatestSettingWriter({ settings, key: "enableMagnetsFilter", fallback: "no", apply: (value) => apply(value === _), onError: (error) => {
            this.logger.error("磁力过滤设置保存失败，已恢复", error), this.getRuntimeService("notifications").error("磁力过滤设置保存失败，已恢复原设置");
        } });
        context.magnetFilterApply = apply, actions.append(button), apply((settings.snapshot().enableMagnetsFilter ?? _) === _), button.on(`click${context.namespace}`, (async () => {
            const enabled = button.attr("aria-pressed") !== "true";
            await writeFilter(enabled ? _ : "no");
        }));
    }
    /** @param {Fc2DetailContext} context @param {Promise<string | null | undefined>} movieIdPromise */
    async mountPanels(context, movieIdPromise) {
        try {
            const movieId = await movieIdPromise;
            if (!context.isAlive()) return;
            if (!movieId) return this.clearOwnedPanel(context, "reviews"), this.clearOwnedPanel(context, "related"), renderFc2State(context.getSlot("reviews"), `${PRODUCT_NAMES.javdb} 暂无对应影片`), renderFc2State(context.getSlot("related"), `${PRODUCT_NAMES.javdb} 暂无对应影片`);
            this.clearOwnedPanel(context, "reviews"), this.clearOwnedPanel(context, "related");
            const ui = this.getRuntimeService("ui");
            const dependencies = {
                settings: this.getRuntimeService("settings"), scope: () => this.getRuntimeService("scope")(),
                jquery: ui.jquery, notifications: this.getRuntimeService("notifications"), logger: this.logger,
            };
            const relatedPanel = new RelatedPanel({ ...dependencies, related: this.getRuntimeService("related"), formatDate: ui.formatDate });
            const reviewPanel = new ReviewPanel({ ...dependencies, review: this.getRuntimeService("review"), keywordRules: this.getRuntimeService("keywordRules"), ui, clipboard: this.getRuntimeService("clipboard") });
            await Promise.allSettled([ reviewPanel.show(movieId, context.getSlot("reviews"), { ownedSection: context.getSection("reviews"), isActive: context.isAlive, ownCleanup: cleanup => context.addObserver({ disconnect: cleanup }) }), relatedPanel.show(context.getSlot("related"), movieId, { ownedSection: context.getSection("related"), isActive: context.isAlive, ownCleanup: cleanup => context.addObserver({ disconnect: cleanup }) }) ]);
        } catch (error) {
            if (!context.isAlive()) return;
            this.clearOwnedPanel(context, "reviews"), this.clearOwnedPanel(context, "related");
            const retry = () => void this.mountPanels(context, this.resolveMovieId(context.carNum));
            renderFc2State(context.getSlot("reviews"), "评论关联失败", retry), renderFc2State(context.getSlot("related"), "相关清单关联失败", retry), this.logger.error("FC2 JavDB 关联失败", error);
        }
    }
    /** @param {Fc2DetailContext} context @param {string} name */
    clearOwnedPanel(context, name) { context.getSlot(name).empty(), context.getSection(name).find(".jhs-fc2-section__actions").empty(); }
    /** @param {Fc2SourceRecord} [record] */
    async resolveFc2Source(record = {}) {
        if (record.fc2Source && [ "fc2", "123av" ].includes(record.fc2Source)) return record.fc2Source;
        try {
            const url = new URL(/** @type {string} */ (record.url || ""), window.location.origin);
            if (this.getRuntimeService("movie").matchesProviderUrl("av123", url.href)) return "123av";
            return url.origin === window.location.origin ? "fc2" : "";
        } catch { return ""; }
    }
    /** Build an owned FC2 detail URL only after a movie identity has been resolved. @param {string} movieId @param {string} carNum @param {string} url @param {{source?: string, initialMovie?: Fc2Movie}} [options] */
    createFc2PageUrl(movieId, carNum, url, { source = "", initialMovie } = {}) {
        if (!String(movieId || "").trim()) throw new TypeError("FC2 owned detail requires movieId");
        const target = new URL("/users/collection_codes", window.location.origin);
        target.searchParams.set("movieId", String(movieId).trim()), target.searchParams.set("carNum", carNum), target.searchParams.set("url", url), target.searchParams.set("source", source);
        if (initialMovie?.title) target.searchParams.set("title", initialMovie.title);
        const coverUrl = normalizeHttpUrl(initialMovie?.coverUrl);
        if (coverUrl) target.searchParams.set("coverUrl", coverUrl);
        if (initialMovie?.releaseDate) target.searchParams.set("releaseDate", initialMovie.releaseDate);
        return target.href;
    }
    /** @param {string | null} movieId @param {string} carNum @param {string} url @param {{ newTab?: boolean }} [navigation] @param {{ source?: string, initialMovie?: Fc2Movie }} [options] */
    async openFc2Page(movieId, carNum, url, navigation = { newTab: !0 }, { source = "", initialMovie } = {}) {
        source = [ "fc2", "123av" ].includes(source) ? source : "";
        const resolvedMovieId = String(movieId || "").trim();
        if (!resolvedMovieId) return void this.getRuntimeService("ui").openPage(url, carNum, !0, navigation);
        this.getRuntimeService("ui").openPage(this.createFc2PageUrl(resolvedMovieId, carNum, url, { source, initialMovie }), carNum, !0, navigation);
    }
}
