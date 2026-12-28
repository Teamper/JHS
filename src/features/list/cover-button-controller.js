// @ts-check
import { MagnetDialog } from "../../ui/detail/magnet-dialog.js";
import { OwnedPopover } from "../../core/owned-popover.js";
import { MediaPreviewSession } from "../../core/media-preview-session.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { bindPreviewShortcuts, mountPreviewShortcutHint } from "../../core/preview-shortcuts.js";
import { CANDIDATE_SCREENSHOT_LABEL, loadScreenshotImage } from "../../ui/detail/screenshot-panel.js";
import { invalidateDmmPreview, isDmmEnabled } from "../../services/preview-service.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";

import { _, d, g, h, k, m, p, v, y, escapeHtml } from "../../core/constants.js";
import { safePlay } from "../../core/feature-helpers.js";
import { FEATURE_ICONS } from "../../core/feature-icons.js";
import { legacyActionToFlag } from "../../core/state-model.js";
import { assertMovieStateEligible, getMovieStateEligibility } from "../../core/movie-identity.js";
import { Z, fetchDmmPreviewIfEnabled, isPreviewEnabled } from "../../services/preview-service.js";

/** @typedef {any} JQueryHandle */
/** @typedef {MouseEvent & { ctrlKey?: boolean, metaKey?: boolean }} CardActionEvent */

const COVER_BUTTON_STYLES = `
                .box .tags { justify-content:flex-start; align-items:center; gap:var(--jhs-space-1); }
                .jhs-cover-tools { display:flex; flex:0 1 auto; flex-wrap:wrap; max-width:100%; align-items:center; justify-content:flex-end; gap:var(--jhs-space-1); margin-left:auto; }
                .jhs-cover-tools :is(.card-btn, .jhs-icon-btn) { width:var(--jhs-control-height-sm); min-width:var(--jhs-control-height-sm); min-height:var(--jhs-control-height-sm); height:var(--jhs-control-height-sm); }
                .jhs-cover-tools :is(.card-btn, .jhs-icon-btn) :is(.jhs-icon, .icon) { width:var(--jhs-icon-md); height:var(--jhs-icon-md); }
                .jhs-card-preview { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; background:var(--jhs-media-bg); z-index:var(--jhs-z-content); }
                @media (max-width:767px), (pointer:coarse) {
                    .jhs-cover-tools :is(.card-btn, .jhs-icon-btn) { width:var(--jhs-touch-target); height:var(--jhs-touch-target); min-width:var(--jhs-touch-target); min-height:var(--jhs-touch-target); }
                }
                .jhs-cover-tools .screenSvg, .jhs-cover-tools .videoSvg { opacity:.65; }
                .jhs-cover-tools .screenSvg:hover, .jhs-cover-tools .videoSvg:hover { opacity:1; }
                `;
const COVER_MENU_STYLES = `
                .more-tools-container { position:relative; }
                .jhs-card-menu .jhs-btn, .jhs-card-menu .site-btn { width:100%; min-height:var(--jhs-control-height); justify-content:flex-start; margin:0; }
                .jhs-card-menu__dot { width:var(--jhs-space-2); height:var(--jhs-space-2); flex:none; border-radius:50%; background:var(--jhs-border-strong); }
                .jhs-card-menu__dot--watch { background:var(--jhs-status-watch); }
                .jhs-card-menu__dot--down { background:var(--jhs-status-down); }
                .jhs-card-menu__dot--fav { background:var(--jhs-status-fav); }
                .jhs-card-menu__dot--filter { background:var(--jhs-status-filter); }
                .jhs-card-status-item[aria-pressed="true"] { background:var(--jhs-surface-2); font-weight:var(--jhs-font-weight-semibold); }
                .jhs-card-status-item[aria-pressed="true"]::after { content:"\\2713"; margin-left:auto; color:var(--jhs-accent); font-weight:var(--jhs-font-weight-semibold); }
                .loading { opacity:.7; filter:blur(1px); }
                .loading-spinner { position:absolute; top:50%; left:50%; width:64px; height:12px; transform:translate(-50%,-50%); z-index:var(--jhs-z-elevated); }
                .loading-spinner .loading-animation { display:block; }
            `;

export class CoverButtonController {
    /** @param {{document: Document, window: Window & typeof globalThis, list: any, settings: any, state: any, http: any, screenshot: any, storage: any, movie: any, scope: import("../../core/lifecycle-scope.js").LifecycleScope, ui: any, clipboard: any, notifications: any, diagnostics: any, logger?: Pick<Console, "debug" | "warn" | "error">, navigation: any, screenshotAvailable: boolean, isJavBus: boolean, dialog?: any, readMagnetHub?: () => any, canUndo?: () => boolean}} options */
    constructor(options) {
        this.document = options.document;
        this.window = options.window;
        this.list = options.list;
        this.settings = options.settings;
        this.state = options.state;
        this.http = options.http;
        this.screenshot = options.screenshot;
        this.storage = options.storage;
        this.movie = options.movie;
        this.scope = options.scope;
        this.ui = options.ui;
        this.clipboard = options.clipboard;
        this.notifications = options.notifications;
        this.diagnostics = options.diagnostics;
        this.logger = options.logger;
        this.navigation = options.navigation;
        this.screenshotAvailable = options.screenshotAvailable;
        this.isJavBus = options.isJavBus;
        this.canUndo = options.canUndo;
        this.readMagnetHub = options.readMagnetHub;
        this.magnets = options.readMagnetHub && new MagnetDialog({
            ...options, dialog: options.dialog, jquery: options.ui.jquery, readMagnetHub: options.readMagnetHub,
        });
        /** @type {typeof FEATURE_ICONS} */ this.icons = FEATURE_ICONS;
        /** @type {number} */ this.previewGeneration = 0;
        /** @type {any} */ this.activePreview = null;
        /** @type {OwnedPopover | null} */ this.activeCardPopover = null;
        /** @type {(() => void) | null} */ this.releaseScreenshot = null;
        this.started = false;
    }
    getStyles() { return `<style>${COVER_BUTTON_STYLES}${this.isJavBus ? ".jhs-cover-tools .icon, .setting-label .icon{height:var(--jhs-icon-lg);width:var(--jhs-icon-lg)}" : ""}${COVER_MENU_STYLES}</style>`; }
    async start() {
        this.scope.assertActive();
        if (this.started) return;
        this.started = true;
        const $ = this.ui.jquery;
        const scope = this.scope;
        const settingsService = this.settings;
        const onSettingsChanged = (/** @type {any} */ event) => {
            const names = /** @type {string[] | undefined} */ (event.detail?.names) || [];
            if (names.some(name => ["enableScreenSvg", "enableLoadScreenShot", "screenshotProviders", "screenshotMode"].includes(name))) this.releaseScreenshot?.();
            if (names.some((name) => name === "enablePreviewVideo" || name === "enableLoadPreviewVideo")) {
                this.previewGeneration++;
                if (isPreviewEnabled(settingsService.snapshot())) void this.addSvgBtn().catch((error => this.recordError("卡片预览重新挂载失败", error)));
                else {
                    this.stopAllPreviews(), this.closeCardMenus();
                    void this.enableSvgBtn();
                }
            }
            // 长缩略图与卡片按钮开关即时重建工具箱，不保留死按钮。
            if (names.some((name) => [ "enableScreenSvg", "enableVideoSvg", "enableHandleSvg", "enableSiteSvg", "enableCopySvg" ].includes(name))) {
                if (names.includes("enableVideoSvg") && !isPreviewEnabled(settingsService.snapshot())) { this.previewGeneration++; this.stopAllPreviews(); }
                void this.enableSvgBtn();
            }
        };
        // 6.5：listener 只注册一次，避免 ON→OFF→ON 循环累积；重新开启只重建按钮，不再递归 handle()。
        settingsService.addEventListener("settings.changed", onSettingsChanged);
        scope.addCleanup(() => {
            settingsService.removeEventListener("settings.changed", onSettingsChanged);
            this.started = false;
            this.previewGeneration += 1;
            this.stopAllPreviews(), this.closeCardMenus();
        });
        await this.addSvgBtn();
        await this.bindClick(scope);
    }
    /** 构建卡片工具和三个卡片内 popover。 */
    buildToolBox() {
        return `
            <div class="tool-box jhs-cover-tools">
                <button type="button" class="jhs-btn jhs-icon-btn screenSvg" title="长缩略图" aria-label="长缩略图">${this.icons.screenSvg}</button>
                <button type="button" class="jhs-btn jhs-icon-btn videoSvg" title="播放视频" aria-label="播放视频">${this.icons.videoSvg}</button>
                <div class="more-tools-container handleSvg">
                    <button type="button" title="鉴定处理" aria-label="鉴定处理" aria-haspopup="menu" aria-expanded="false" class="jhs-btn jhs-icon-btn jhs-card-menu-trigger">${this.icons.handleSvg}</button>
                    <div class="jhs-popover jhs-card-menu" role="menu">
                        <button type="button" role="menuitem" aria-pressed="false" class="jhs-btn jhs-btn--ghost jhs-card-status-item filterBtn"><span class="jhs-card-menu__dot jhs-card-menu__dot--filter"></span><span>${m}</span></button>
                        <button type="button" role="menuitem" aria-pressed="false" class="jhs-btn jhs-btn--ghost jhs-card-status-item favoriteBtn"><span class="jhs-card-menu__dot jhs-card-menu__dot--fav"></span><span>${v}</span></button>
                        <button type="button" role="menuitem" aria-pressed="false" class="jhs-btn jhs-btn--ghost jhs-card-status-item hasDownBtn"><span class="jhs-card-menu__dot jhs-card-menu__dot--down"></span><span>${y}</span></button>
                        <button type="button" role="menuitem" aria-pressed="false" class="jhs-btn jhs-btn--ghost jhs-card-status-item hasWatchBtn"><span class="jhs-card-menu__dot jhs-card-menu__dot--watch"></span><span>${k}</span></button>
                        ${this.magnets ? '<button type="button" role="menuitem" class="jhs-btn jhs-btn--ghost jhs-card-magnets">查资源</button>' : ""}
                    </div>
                </div>
                <div class="more-tools-container siteSvg">
                    <button type="button" title="第三方网站" aria-label="第三方网站" aria-haspopup="menu" aria-expanded="false" class="jhs-btn jhs-icon-btn jhs-card-menu-trigger">${this.icons.siteSvg}</button>
                    <div class="jhs-popover jhs-card-menu" role="menu">
                        <a role="menuitem" class="site-btn site-jable"><span>${PRODUCT_NAMES.jable}</span></a>
                        <a role="menuitem" class="site-btn site-avgle"><span>${PRODUCT_NAMES.avgle}</span></a>
                        <a role="menuitem" class="site-btn site-miss-av"><span>${PRODUCT_NAMES.missav}</span></a>
                        <a role="menuitem" class="site-btn site-123-av"><span>${PRODUCT_NAMES.av123}</span></a>
                    </div>
                </div>
                <div class="more-tools-container copySvg">
                    <button type="button" title="复制" aria-label="复制" aria-haspopup="menu" aria-expanded="false" class="jhs-btn jhs-icon-btn jhs-card-menu-trigger">${this.icons.copySvg}</button>
                    <div class="jhs-popover jhs-card-menu" role="menu">
                        <button type="button" role="menuitem" class="jhs-btn jhs-btn--ghost carNumSvg">${this.icons.carNumSvg}<span>复制番号</span></button>
                        <button type="button" role="menuitem" class="jhs-btn jhs-btn--ghost titleSvg">${this.icons.titleSvg}<span>复制标题</span></button>
                        <button type="button" role="menuitem" class="jhs-btn jhs-btn--ghost downSvg">${this.icons.downSvg}<span>下载封面</span></button>
                    </div>
                </div>
            </div>`;
    }
    /** @param {JQueryHandle | Element | null} [items] */
    updateSiteLinks(items = null) {
        if (!this.list) return;
        const $ = this.ui.jquery, list = this.list, settings = this.settings.snapshot(), movie = this.movie;
        const missAv = movie.externalSiteOrigin("missAvBtn", settings), jable = movie.externalSiteOrigin("jableBtn", settings), avgle = movie.externalSiteOrigin("avgleBtn", settings), av123 = movie.providerOrigin("av123") || "";
        (items ? $(items) : $(list.getSelector().itemSelector)).each(((/** @type {number} */ _index, /** @type {HTMLElement} */ element) => {
            const card = $(element);
            if (list.isMovieListItem?.(element) === false) return;
            let carNum;
            try { ({ carNum } = list.findCarNumAndHref(card)); } catch { return; }
            card.find(".site-jable").attr({ href: `${jable}/search/${carNum}/`, target: "_blank", rel: "noopener noreferrer" });
            card.find(".site-avgle").attr({ href: `${avgle}/vod/search.html?wd=${carNum}`, target: "_blank", rel: "noopener noreferrer" });
            card.find(".site-miss-av").attr({ href: `${missAv}/search/${carNum}`, target: "_blank", rel: "noopener noreferrer" });
            card.find(".site-123-av").attr({ href: `${av123}/cn/search?keyword=${encodeURIComponent(carNum)}`, target: "_blank", rel: "noopener noreferrer" });
        }));
    }
    /** @param {JQueryHandle | Element | null} [items] */
    async addSvgBtn(items = null) {
        const $ = this.ui.jquery;
        if (!this.list) return;
        (items ? $(items).toArray() : $(this.list.getSelector().itemSelector).toArray()).forEach(((/** @type {Element} */ element) => {
            const item = $(element);
            if (item.find(".tool-box").length || this.list.isMovieListItem?.(element) === false) return;
            const host = !this.isJavBus ? item.find(".tags").first() : item.find(".photo-info").first();
            host.length && host.append(this.buildToolBox());
        })), this.updateSiteLinks(items), this.enableSvgBtn(items);
    }
    /** @param {JQueryHandle | Element | null} [items] */
    async enableSvgBtn(items = null) {
        const $ = this.ui.jquery;
        const e = this.settings.snapshot(), {enableScreenSvg: t = _, enableVideoSvg: n = _, enablePreviewVideo: q = _, enableHandleSvg: a = _, enableSiteSvg: i = _, enableCopySvg: s = _} = e;
        const scope = items ? $(items) : $(this.document);
        const screenshotAvailable = this.screenshotAvailable === true;
        // 卡片入口跟随预览总开关，DMM 关闭时转到详情原生预览。
        [ { selector: ".screenSvg", enabled: t === _ && screenshotAvailable ? _ : "no" }, { selector: ".videoSvg", enabled: n === _ && isPreviewEnabled(e) ? _ : "no" }, { selector: ".handleSvg", enabled: a }, { selector: ".siteSvg", enabled: i }, { selector: ".copySvg", enabled: s } ].forEach((({selector: e, enabled: t}) => {
            scope.find(e).toggle(t === _);
        }));
        const cards = items ? $(items) : $(this.list.getSelector().itemSelector);
        cards.each((/** @type {number} */ _index, /** @type {Element} */ element) => {
            const card = $(element);
            let eligible = false;
            try { eligible = getMovieStateEligibility(this.list.findCarNumAndHref(card)).eligible; } catch { /* Resource and browsing actions remain available when identity is missing. */ }
            card.find(".jhs-card-status-item").prop("disabled", !eligible).attr("aria-disabled", String(!eligible));
        });
    }
    /** @param {JQueryHandle} card @param {string} [expectedCarNum] */
    readEligibleCard(card, expectedCarNum) {
        let record;
        try { record = this.list.findCarNumAndHref(card); } catch (error) { assertMovieStateEligible(null); throw error; }
        const stateEligibility = expectedCarNum && record.carNum !== expectedCarNum
            ? { eligible: false, reason: "conflicting" } : getMovieStateEligibility(record);
        assertMovieStateEligible({ ...record, stateEligibility });
        return { ...record, stateEligibility };
    }
    /** @param {JQueryHandle} button */
    cardForButton(button) {
        const direct = button.closest(".item");
        return direct.length ? direct : this.ui.jquery(button.closest(".jhs-card-menu").data("jhsCardOwner"));
    }
    closeCardMenus(focus = !1) {
        const popover = this.activeCardPopover;
        popover?.close(focus); this.activeCardPopover = null;
        if (focus && popover && this.document.activeElement === this.document.body) this.focusCard(popover.anchor, this.ui.jquery(popover.menu).data("jhsCardOwner"));
    }
    /** @param {HTMLElement | undefined} anchor @param {HTMLElement | undefined} card */
    focusCard(anchor, card) {
        if (this.scope.disposed) return;
        const cards = [...this.document.querySelectorAll(this.list.getSelector().itemSelector)], index = cards.indexOf(card);
        const candidates = [anchor, card?.querySelector("a[href]"), ...cards.slice(index + 1), ...cards.slice(0, index).reverse()].map(node => node?.matches(".item") ? node.querySelector("a[href]") : node);
        candidates.push(this.document.querySelector("#jhs-fab, #jhs-page-commandbar button"));
        const target = candidates.find(node => node?.isConnected && !node.matches(":disabled") && !node.closest("[hidden],[inert]") && node.getClientRects().length && this.window.getComputedStyle(node).visibility !== "hidden");
        /** @type {HTMLElement | undefined} */ (target)?.focus({ preventScroll: true });
    }
    /** @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope */
    async bindClick(scope) {
        const $ = this.ui.jquery;
        const list = this.list;
        if (!list) return;
        const documentRoot = $(this.document);
        documentRoot.off(".jhsCoverButton");
        scope.addCleanup(() => documentRoot.off(".jhsCoverButton"));
        documentRoot.on("click.jhsCoverButton", ".jhs-card-menu-trigger", ((/** @type {CardActionEvent} */ event) => {
            event.preventDefault(), event.stopPropagation();
            const trigger = $(event.currentTarget);
            if (this.activeCardPopover?.opened && this.activeCardPopover.anchor === trigger[0]) return this.closeCardMenus(true);
            this.closeCardMenus();
            const menu = trigger.siblings(".jhs-card-menu");
            if (!menu.length) return;
            const owner = trigger.closest(this.list.getSelector().itemSelector)[0];
            const available = !!this.readMagnetHub?.();
            menu.find(".jhs-card-magnets").toggle(available).prop("disabled", !available || !!menu.find(".favoriteBtn").prop("disabled"));
            menu.data("jhsCardOwner", owner);
            /** @type {Record<string, boolean>} */ let flags = {};
            try { flags = JSON.parse(owner?.getAttribute?.("data-jhs-flags") || "{}"); } catch { /* Malformed card data leaves the action flags unset. */ }
            menu.find(".filterBtn").attr("aria-pressed", String(!!flags.blocked));
            menu.find(".favoriteBtn").attr("aria-pressed", String(!!flags.favorite));
            menu.find(".hasDownBtn").attr("aria-pressed", String(!!flags.downloaded));
            menu.find(".hasWatchBtn").attr("aria-pressed", String(!!flags.watched));
            this.activeCardPopover = new OwnedPopover(trigger[0], menu[0]);
            this.activeCardPopover.open();
        })).on("keydown.jhsCoverButton", ".jhs-card-menu [role='menuitem']", ((/** @type {KeyboardEvent} */ event) => {
            const menu = $(event.currentTarget).closest(".jhs-card-menu"), items = menu.find("[role='menuitem']:not(:disabled)"), index = items.index(event.currentTarget);
            if ("Escape" === event.key) return event.preventDefault(), this.closeCardMenus(!0);
            if (![ "ArrowDown", "ArrowUp", "Home", "End" ].includes(event.key)) return;
            event.preventDefault();
            const next = "Home" === event.key ? 0 : "End" === event.key ? items.length - 1 : "ArrowDown" === event.key ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
            items.eq(next).trigger("focus");
        })).on("click.jhsCoverButton", ((/** @type {CardActionEvent} */ event) => {
            $(event.target).closest(".more-tools-container,.jhs-owned-popover").length || this.closeCardMenus();
        }));
        documentRoot.on("click.jhsCoverButton", ".videoSvg", ((/** @type {CardActionEvent} */ event) => {
            event.preventDefault();
            const card = $(event.currentTarget).closest(".item"), button = card.find(".videoSvg"), image = card.find("img").first();
            const {carNum} = list.findCarNumAndHref(card);
            if (this.activePreview?.card === card[0]) return void this.showImg(button, image, carNum);
            this.stopAllPreviews(), this.closeCardMenus();
            button.html(this.icons.recoveryVideoSvg).attr({title:"切回封面", "aria-label":"切回封面"});
            if (!image.length) return void this.notifications.error("没有找到封面");
            void this.showVideo(button, image, carNum).catch(error => this.recordError("卡片预览视频打开失败", error));
        }));
        documentRoot.on("click.jhsCoverButton", ".screenSvg", (async (/** @type {CardActionEvent} */ event) => {
            event.preventDefault();
            const trigger = /** @type {HTMLElement} */ (event.currentTarget);
            this.releaseScreenshot?.();
            const request = new LifecycleScope("list-screenshot");
            const release = scope.addCleanup(() => request.dispose());
            this.releaseScreenshot = release;
            const loading = this.ui.loading();
            request.addCleanup(() => loading.close?.());
            request.listen(this.window, "pagehide", () => request.dispose());
            request.observe(this.document.body, () => { if (!trigger.isConnected) request.dispose(); }, { childList: true, subtree: true });
            try {
                const card = $(event.currentTarget).closest(".item");
                const { carNum, title } = list.findCarNumAndHref(card), settings = this.settings.snapshot();
                const preview = await this.screenshot.resolvePreview({ carNum, title }, {
                    allowWhenDisabled: true, scope: request, settings,
                    loadImage: (/** @type {string} */ url) => loadScreenshotImage(this.document, url, request.signal, settings.httpTimeout),
                });
                if (request.disposed || !trigger.isConnected) return;
                if (preview) {
                    const candidate = preview.match === "candidate";
                    this.ui.openImageViewer(preview.url, {
                        imageKind: "contact-sheet", owner: card[0], trigger, scope,
                        ...(candidate ? { caption: CANDIDATE_SCREENSHOT_LABEL } : {}),
                    });
                } else this.notifications.info("暂无长缩略图");
            } catch (error) {
                if (request.disposed) return;
                this.recordError("图片预览出错", error);
                this.notifications.error("图片预览失败，请重试");
            } finally {
                release();
                if (this.releaseScreenshot === release) this.releaseScreenshot = null;
            }
        }));
        documentRoot.on("click.jhsCoverButton", ".jhs-card-magnets", (/** @type {CardActionEvent} */ event) => {
            event.preventDefault(); event.stopPropagation();
            const card = this.cardForButton($(event.currentTarget));
            this.closeCardMenus(true);
            if (!card[0]?.isConnected || scope.disposed) return;
            try {
                const record = this.readEligibleCard(card);
                this.magnets?.open(record.carNum, undefined, record, "list-item");
            } catch { this.notifications.error("无法确认当前作品，请重新打开卡片"); }
        });
        documentRoot.on("click.jhsCoverButton", ".filterBtn, .favoriteBtn, .hasDownBtn, .hasWatchBtn", (async (/** @type {CardActionEvent} */ event) => {
            event.preventDefault(); event.stopPropagation();
            try {
                const button = $(event.currentTarget), card = this.cardForButton(button);
                const { carNum } = this.readEligibleCard(card);
                const anchor = this.activeCardPopover?.anchor;
                this.closeCardMenus(!0);
                const action = button.hasClass("filterBtn") ? d : button.hasClass("favoriteBtn") ? h : button.hasClass("hasDownBtn") ? g : p;
                const flag = legacyActionToFlag(action);
                if (!flag) throw new TypeError("不支持的状态操作");
                const current = await this.state.getState(carNum);
                if (scope.disposed) return;
                const next = !current?.stateFlags[flag];
                const label = { blocked: "屏蔽", favorite: "收藏", downloaded: "已下载", watched: "已观看" }[flag];
                const applyState = async () => {
                    if (scope.disposed) return;
                    let ownsFocus = !!anchor;
                    const moved = (/** @type {Event} */ event) => { if (event.target !== anchor) ownsFocus = false; };
                    const releaseFocus = scope.listen(this.document, "focusin", moved, true), releasePointer = scope.listen(this.document, "pointerdown", moved, true);
                    try {
                        const source = this.readEligibleCard(card, carNum);
                        const names = next ? await list.parseActressName(source.url, scope) : undefined;
                        if (scope.disposed) return;
                        const { url, publishTime, fc2Source, stateEligibility } = this.readEligibleCard(card, carNum);
                        const record = next ? { carNum, url, names, publishTime, fc2Source, stateEligibility } : { carNum, stateEligibility };
                        const result = await this.state.patch(carNum, { [flag]: next }, { type: "list-card-state", record });
                        if (!scope.disposed && (!result?.transactionId || !this.canUndo?.())) this.notifications.ok((next ? "已标记" : "已取消") + label);
                    } catch (error) {
                        if (!scope.disposed) { this.recordError("保存操作失败", error); this.notifications.error(error instanceof Error ? error.message : "状态更新失败，请重试"); }
                    } finally {
                        releaseFocus(); releasePointer();
                        if (ownsFocus && (this.document.activeElement === anchor || this.document.activeElement === this.document.body)) this.focusCard(anchor, card[0]);
                    }
                };
                if (flag === "blocked" && next) this.ui.confirm(event, `屏蔽「${escapeHtml(carNum)}」？`, applyState, { confirmText: "屏蔽", tone: "danger" });
                else void applyState();
            } catch (error) {
                this.recordError("按钮点击处理失败", error);
                if (!scope.disposed && /** @type {any} */ (error)?.code === "UNRELIABLE_MOVIE_IDENTITY") this.notifications.error(`已跳过 1 项：${/** @type {Error} */ (error).message}`);
            }
        }));
        this.updateSiteLinks();
        documentRoot.on("click.jhsCoverButton", ".site-jable, .site-avgle, .site-miss-av, .site-123-av", ((/** @type {CardActionEvent} */ event) => {
            try {
                event.preventDefault(); event.stopPropagation();
                const button = $(event.currentTarget), { carNum } = list.findCarNumAndHref(this.cardForButton(button));
                const liveSettings = this.settings.snapshot(), liveMovie = this.movie;
                const missAv = liveMovie.externalSiteOrigin("missAvBtn", liveSettings), jable = liveMovie.externalSiteOrigin("jableBtn", liveSettings), avgle = liveMovie.externalSiteOrigin("avgleBtn", liveSettings), av123 = liveMovie.providerOrigin("av123") || "";
                const url = button.hasClass("site-jable") ? `${jable}/search/${carNum}/`
                    : button.hasClass("site-avgle") ? `${avgle}/vod/search.html?wd=${carNum}`
                        : button.hasClass("site-miss-av") ? `${missAv}/search/${carNum}`
                            : `${av123}/cn/search?keyword=${encodeURIComponent(carNum)}`;
                this.closeCardMenus(!0);
                this.navigation.open(url, { newTab: true, background: event.ctrlKey || event.metaKey });
            } catch (error) { this.recordError("站点按钮处理失败", error); }
        }));
        documentRoot.on("click.jhsCoverButton", ".titleSvg, .carNumSvg, .downSvg", ((/** @type {CardActionEvent} */ event) => {
            event.preventDefault(); event.stopPropagation();
            const button = $(event.currentTarget), card = this.cardForButton(button), { carNum, title } = list.findCarNumAndHref(card);
            const cover = card.find(this.isJavBus ? ".photo-frame img" : ".cover img");
            this.closeCardMenus(!0);
            if (button.hasClass("titleSvg")) void this.clipboard.copyText("标题", title);
            else if (button.hasClass("carNumSvg")) void this.clipboard.copyText("番号", carNum);
            else if (button.hasClass("downSvg")) void this.downloadCover(cover.attr("src"), `${carNum} ${title}.jpg`);
        }));
    }
    /** @param {JQueryHandle} e @param {JQueryHandle} t @param {string} n */
    showImg(e, t, n) {
        const session = this.activePreview;
        if (session && session.card === e.closest(".item")[0]) { this.activePreview = null; session.dispose(); session.wrapper?.remove(); session.release?.(); }
        e.html(this.icons.videoSvg).attr({title:"播放视频", "aria-label":"播放视频"});
        t.show().removeClass("loading"); t.next(".loading-spinner").remove();
    }
    /** @param {any} button @param {any} image @param {string} carNum */
    async showVideo(button, image, carNum) {
        const settings = this.settings.snapshot();
        if (!isPreviewEnabled(settings)) return;
        const session = /** @type {any} */ (new MediaPreviewSession());
        session.card = this.cardForButton(button)[0]; this.activePreview = session;
        session.release = this.scope.addCleanup(() => session.dispose());
        const alive = () => this.activePreview === session && !session.scope.disposed && session.card.isConnected && isPreviewEnabled(this.settings.snapshot());
        bindPreviewShortcuts({
            scope: session.scope,
            document: this.document,
            settings: this.settings,
            getVideo: () => /** @type {HTMLVideoElement | null} */ (session.video?.isConnected ? session.video : null),
            getContainer: () => /** @type {HTMLElement | null} */ (session.wrapper?.isConnected ? session.wrapper : null),
            isActive: alive,
        });
        const fallback = () => {
            if (!alive()) return;
            const reference = this.list.findCarNumAndHref(this.ui.jquery(session.card));
            this.showImg(button,image,carNum);
            if (reference.url && this.ui.openPage) this.ui.openPage(reference.url, carNum, true, {preview:true});
            else this.notifications.info("暂无可用预览视频");
        };
        if (!isDmmEnabled(settings)) return fallback();
        image.addClass("loading"); image.after('<div class="loading-spinner" role="status" aria-label="加载预览视频"><span class="loading-animation"></span></div>');
        let refreshed = false;
        const attempt = async () => {
            const result = await fetchDmmPreviewIfEnabled(carNum,this.storage,this.movie,session.scope,this.settings.snapshot(), this.logger);
            if (!alive()) return;
            if (!result.sources) return fallback();
            const quality = Z(Object.keys(result.sources),this.settings.snapshot().videoQuality);
            if (!quality || !result.sources[quality]) return fallback();
            const wrapper = this.document.createElement("div"), video = this.document.createElement("video");
            wrapper.className = "jhs-card-preview";
            video.src = result.sources[quality]; video.poster = image.attr("data-full") || image.attr("src") || "";
            video.controls = true; video.tabIndex = 0; video.loop = true; video.muted = this.settings.snapshot().videoMuted !== false; video.playsInline = true;
            wrapper.append(video);
            mountPreviewShortcutHint({ scope: session.scope, container: wrapper, document: this.document });
            image.parent().append(wrapper); session.wrapper = wrapper; session.video = video;
            session.scope.listen(video,"error",()=>{
                if (!alive() || !session.mediaReady || session.video !== video || session.recovering) return;
                session.recovering=true; session.mediaReady=false; video.pause(); wrapper.remove(); image.show();
                this.recordError(`预览媒体错误 provider=dmm quality=${quality} code=${video.error?.code || 0} ready=${video.readyState} network=${video.networkState}`,"media-error");
                if (!refreshed) { refreshed=true; invalidateDmmPreview(carNum,this.storage); void attempt().catch(error=>{if(alive()){this.recordError("预览恢复失败",error);fallback();}}); }
                else fallback();
            });
            session.scope.addCleanup(() => { video.pause(); video.removeAttribute("src"); video.load(); wrapper.remove(); });
            video.load();
            const ready = await session.waitReady(video);
            if (!alive()) return;
            if (!ready) {
                this.recordError(`预览媒体加载失败 provider=dmm quality=${quality} code=${video.error?.code || 0} ready=${video.readyState} network=${video.networkState}`, "load-error");
                wrapper.remove();
                if (video.error && !refreshed) { refreshed = true; invalidateDmmPreview(carNum,this.storage); return attempt(); }
                return fallback();
            }
            session.mediaReady=true; session.recovering=false;
            image.hide().removeClass("loading"); image.next(".loading-spinner").remove();
            try {
                let rejection;
                const played = await safePlay(video, {notify:false, warn:(_message,error)=>{ rejection=error; }});
                if (!played) throw rejection || new Error("媒体元素不可用");
            }
            catch (error) {
                if (!alive()) return;
                this.recordError(`预览播放拒绝 provider=dmm quality=${quality} code=${video.error?.code || 0} ready=${video.readyState} network=${video.networkState}`,error);
                if (/** @type {any} */ (error)?.name === "NotAllowedError") { video.focus(); return; }
                if (/** @type {any} */ (error)?.name === "AbortError") return;
                wrapper.remove();
                if (!refreshed) { refreshed = true; invalidateDmmPreview(carNum,this.storage); return attempt(); }
                return fallback();
            }
            if (!alive()) video.pause(); else video.focus();
        };
        try { await attempt(); }
        catch (error) { if (alive()) { this.recordError("预览解析失败",error); fallback(); } }
    }

    /** @param {string} message @param {unknown} error */
    recordError(message, error) {
        this.diagnostics.recordError({ source: "cover-button-feature", featureId: "list", contributionId: "detail.cover-state-actions", message: `${message}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}` });
    }

    /** @param {string | undefined} source @param {string} filename */
    async downloadCover(source, filename) {
        if (!source) return;
        try {
            const url = new URL(source, this.window.location.href);
            const response = await this.http.request({ url: url.href, responseType: "blob", urlPolicy: { trustClass: "custom-public", expectedOrigin: url.origin } }, this.scope);
            if (this.scope.disposed) return;
            const objectUrl = this.window.URL.createObjectURL(response.data);
            const anchor = this.document.createElement("a");
            anchor.href = objectUrl; anchor.download = filename; this.document.body.appendChild(anchor); anchor.click(); anchor.remove();
            this.window.setTimeout(() => this.window.URL.revokeObjectURL(objectUrl), 100);
        } catch (error) { this.recordError("封面下载失败", error); this.notifications.error("封面下载失败"); }
    }

    stopAllPreviews() {
        const session = this.activePreview;
        if (session) this.showImg(this.ui.jquery(session.card).find(".videoSvg"), this.ui.jquery(session.card).find("img").first(), "");
        this.closeCardMenus();

    }
}
