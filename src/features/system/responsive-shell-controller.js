// @ts-check
import { mountEnhancementAction } from "../../ui/detail/enhancement-actions.js";

import { OwnedPopover, closeOwnedPopover } from "../../core/owned-popover.js";
import { k, m, v, y } from "../../core/constants.js";
import { normalizeStateFlags } from "../../core/state-model.js";
import { getIcon } from "../../core/icons.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { acquirePageScrollLock } from "../../core/page-scroll-lock.js";
import { hasHigherOverlay } from "../../core/dialog-shell.js";
import { dismissActiveTooltip } from "../../core/tooltip-controller.js";

const SORT_LABELS = { default: "默认", rateCount: "评价人数", date: "时间" };

const RESPONSIVE_SHELL_STYLES = `
            /* FAB 浮动操作按钮 */
            #jhs-fab {
                position: fixed;
                bottom: calc(var(--jhs-fab-offset) + env(safe-area-inset-bottom, 0px) + var(--jhs-fab-dodge-offset, 0px));
                right: var(--jhs-space-5);
                width: var(--jhs-fab-size);
                height: var(--jhs-fab-size);
                border: 0;
                border-radius: 50%;
                background: var(--jhs-accent);
                color: var(--jhs-accent-text-on);
                font-size:var(--jhs-font-size-xl);
                font-family: inherit;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                z-index: var(--jhs-z-fab);
                box-shadow: var(--jhs-shadow-md);
                transition: transform var(--jhs-motion-base) var(--jhs-ease), box-shadow var(--jhs-motion-base);
                -webkit-tap-highlight-color: transparent;
                user-select: none;
                -webkit-user-select: none;
            }
            #jhs-fab[data-jhs-fab-dock="left"] {
                right: auto;
                left: var(--jhs-space-5);
            }
            html.jhs-fab-mounted {
                scroll-padding-bottom:calc(104px + env(safe-area-inset-bottom, 0px) + var(--jhs-batch-clearance, 0px));
            }
            #jhs-fab-safe-area {
                display: block;
                width: 100%;
                height: calc(104px + env(safe-area-inset-bottom, 0px) + var(--jhs-batch-clearance, 0px));
                clear: both;
                visibility: hidden;
                pointer-events: none;
            }
            #jhs-fab:active {
                box-shadow:inset 0 0 0 1px currentColor;
            }
            #jhs-fab .jhs-icon { width:var(--jhs-icon-lg); height:var(--jhs-icon-lg); }
            #jhs-fab.jhs-fab-open {
                transform: rotate(135deg);
                background: var(--jhs-accent-hover);
                color: var(--jhs-accent-text-on);
                box-shadow: var(--jhs-shadow-md);
            }

            /* FAB 遮罩 */
            .jhs-fab-backdrop {
                position: fixed;
                inset: 0;
                background:var(--jhs-overlay);
                backdrop-filter: blur(2px);
                -webkit-backdrop-filter: blur(2px);
                z-index: var(--jhs-z-fab-backdrop);
                opacity: 0;
                pointer-events: none;
                transition: opacity var(--jhs-motion-base);
            }
            .jhs-fab-backdrop.jhs-fab-backdrop-visible {
                opacity: 1;
                pointer-events: auto;
            }

            /* FAB 菜单 */
            .jhs-fab-menu {
                position: fixed;
                bottom: calc(92px + env(safe-area-inset-bottom, 0px) + var(--jhs-batch-clearance, 0px) + var(--jhs-fab-dodge-offset, 0px));
                right: var(--jhs-space-4);
                max-height: calc(100vh - 108px - var(--jhs-batch-clearance, 0px) - var(--jhs-fab-dodge-offset, 0px) - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
                max-height: calc(100dvh - 108px - var(--jhs-batch-clearance, 0px) - var(--jhs-fab-dodge-offset, 0px) - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
                max-width: calc(100vw - 32px);
                overflow-y: auto;
                overflow-x: hidden;
                overscroll-behavior: contain;
                z-index: var(--jhs-z-fab-menu);
                display: flex;
                flex-direction: column;
                gap:var(--jhs-space-3);
                align-items: flex-end;
                opacity: 0;
                transform: translateY(16px) scale(0.92);
                pointer-events: none;
                transition: opacity var(--jhs-motion-base), transform var(--jhs-motion-base) var(--jhs-ease);
            }
            .jhs-fab-menu[data-jhs-fab-dock="left"] {
                right: auto;
                left: var(--jhs-space-4);
                align-items: flex-start;
            }
            .jhs-fab-menu[data-jhs-fab-dock="left"] .jhs-fab-group,
            .jhs-fab-menu[data-jhs-fab-dock="left"] .jhs-fab-divider {
                align-items: flex-start;
                align-self: flex-start;
            }
            .jhs-fab-menu[data-jhs-fab-dock="left"] .jhs-fab-privacy {
                justify-items: start;
            }
            .jhs-fab-menu.jhs-fab-menu-open {
                opacity: 1;
                transform: translateY(0) scale(1);
                pointer-events: auto;
            }

            .jhs-fab-group.jhs-fab-privacy { display:grid; grid-template-columns:repeat(2,max-content); justify-items:end; gap:var(--jhs-space-2); }
            .jhs-fab-privacy [data-action="privacy"] { grid-column:1/-1; }
            .jhs-fab-privacy .jhs-fab-menu-item { padding-inline:var(--jhs-space-3); }
            html[data-jhs-privacy-revealing] :is(.jhs-fab-backdrop,.jhs-fab-menu,#jhs-fab) { opacity:0; transition:none; }
            [data-action="privacyReveal"], [data-jhs-keep-menu-open] { touch-action:none; -webkit-touch-callout:none; user-select:none; }
            .jhs-commandbar__menu .jhs-enhancement-menu-group { display:grid; width:100%; }
            .historyBtnBox:empty { display:none!important; }

            /* FAB 菜单分组 */
            .jhs-fab-group {
                display: flex;
                flex-direction: column;
                gap:var(--jhs-space-3);
                align-items: flex-end;
                flex-shrink: 0;
            }
            .jhs-fab-divider {
                flex-shrink: 0;
                width: 32px;
                height: 2px;
                background: var(--jhs-border);
                border-radius: 1px;
                align-self: flex-end;
                margin:var(--jhs-space-1) 0;
            }

            /* FAB 菜单项 */
            .jhs-fab-menu-item {
                display: flex;
                align-items: center;
                gap:var(--jhs-space-3);
                padding:var(--jhs-space-3) var(--jhs-space-4);
                background: var(--jhs-surface);
                border: 1px solid var(--jhs-border);
                border-radius: var(--jhs-radius-pill);
                box-shadow: var(--jhs-shadow-md);
                cursor: pointer;
                white-space: nowrap;
                min-height: var(--jhs-touch-target);
                font-size:var(--jhs-font-size-md);
                font-family: inherit;
                font-weight:var(--jhs-font-weight-semibold);
                color: var(--jhs-text);
                opacity: 0;
                transform: translateY(8px) scale(0.92);
                transition: opacity var(--jhs-motion-base), transform var(--jhs-motion-base) var(--jhs-ease), background var(--jhs-motion-base);
                -webkit-tap-highlight-color: transparent;
                user-select: none;
                -webkit-user-select: none;
            }
            .jhs-fab-menu-item.jhs-fab-item-visible {
                opacity: 1;
                transform: translateY(0) scale(1);
                transition: opacity var(--jhs-motion-base) ease, transform var(--jhs-motion-base) var(--jhs-ease), background var(--jhs-motion-base);
            }
            .jhs-fab-menu-item:active {
                box-shadow:inset 0 0 0 1px currentColor;
                background: var(--jhs-surface-2);
            }

            /* FAB 状态色块 */
            .jhs-fab-status-dot {
                width: var(--jhs-space-2);
                height: var(--jhs-space-2);
                border-radius: 50%;
                flex-shrink: 0;
                background: var(--jhs-border-strong);
            }
            .jhs-fab-status-dot--filter.is-active { background: var(--jhs-status-filter); }
            .jhs-fab-status-dot--fav.is-active { background: var(--jhs-status-fav); }
            .jhs-fab-status-dot--down.is-active { background: var(--jhs-status-down); }
            .jhs-fab-status-dot--watch.is-active { background: var(--jhs-status-watch); }
            .jhs-fab-menu-item.jhs-state-action[aria-checked="true"] {
                border-color: currentColor;
                box-shadow: var(--jhs-shadow-md), inset 0 0 0 1px currentColor;
            }

            .jhs-page-commandbar {
                display: flex;
                align-items: center;
                justify-content: space-between;
                flex-wrap:wrap;
                overflow: visible;
                gap:var(--jhs-space-2) var(--jhs-space-3);
                width: 100%;
                margin:var(--jhs-space-3) 0;
            }
            .jhs-commandbar__left, .jhs-commandbar__right,
            .jhs-commandbar__primary, .jhs-commandbar__filters,
            .jhs-commandbar__context, .jhs-commandbar__view {
                display: flex;
                align-items: center;
                flex-wrap:wrap;
                gap:var(--jhs-space-2) var(--jhs-space-1);
                min-width: 0;
                white-space: nowrap;
            }
            .jhs-commandbar__left { flex: 1 1 auto; overflow:visible; }
            .jhs-commandbar__right { flex: 0 0 auto; overflow:visible; }
            .jhs-commandbar__filters { overflow:visible; }
            .jhs-commandbar__batch, .jhs-commandbar__more, .jhs-sort-control { position:relative; }
            .jhs-commandbar__menu { min-width:220px; }
            .jhs-commandbar__menu .jhs-btn, .jhs-sort-menu .jhs-btn { width:100%; justify-content:flex-start; }
            .jhs-commandbar__sort-label { color:var(--jhs-text-muted); font-size:var(--jhs-font-size-md); }
            .jhs-mobile-filter-menu, .jhs-mobile-sort-menu { display:none; min-width:220px; padding:var(--jhs-space-2); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); box-shadow:var(--jhs-shadow-md); }
            .jhs-fab-menu:is(.jhs-fab-filter-open,.jhs-fab-sort-open) > .jhs-fab-group, .jhs-fab-menu:is(.jhs-fab-filter-open,.jhs-fab-sort-open) > .jhs-fab-divider { display:none; }
            .jhs-fab-menu.jhs-fab-filter-open > .jhs-mobile-filter-menu, .jhs-fab-menu.jhs-fab-sort-open > .jhs-mobile-sort-menu { display:grid; gap:var(--jhs-space-1); }
            .jhs-mobile-filter-menu .jhs-btn, .jhs-mobile-sort-menu .jhs-btn { width:100%; justify-content:flex-start; }
            @media (max-width: 1023px) {
                .jhs-page-commandbar { flex-wrap:wrap; overflow:visible; }
                .jhs-commandbar__left, .jhs-commandbar__right { flex-wrap:wrap; overflow:visible; }
                .jhs-commandbar__left { flex-basis:100%; }
                .jhs-commandbar__right { margin-left:auto; }
            }
            html.jhs-fab-mounted .jhs-page-commandbar { display: none; }
            @media (max-width: 767px) {
                html.jhs-fab-mounted .jhs-page-commandbar { display: none; }
                .jhs-page-commandbar { flex-wrap: wrap; gap: var(--jhs-space-2); }
                .jhs-commandbar__left, .jhs-commandbar__right { flex-basis: 100%; margin-left: 0; }
            }
            .jhs-mobile-batch-menu { display:none; min-width:220px; padding:var(--jhs-space-2); background:var(--jhs-surface); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); box-shadow:var(--jhs-shadow-md); }
            .jhs-mobile-batch-menu .jhs-btn { width:100%; justify-content:flex-start; }
            .jhs-fab-menu.jhs-fab-batch-open > .jhs-fab-group, .jhs-fab-menu.jhs-fab-batch-open > .jhs-fab-divider { display:none; }
            .jhs-fab-menu.jhs-fab-batch-open > .jhs-mobile-batch-menu { display:grid; gap:var(--jhs-space-1); }
            .jhs-fab-group:not(:has(button:not([hidden]))) { display:none; }
            .jhs-sort-control .jhs-btn:disabled,.jhs-fab-menu-item[data-action="sort"][aria-disabled="true"] { --jhs-disabled-text:var(--jhs-text-muted); }
            html.jhs-fab-mounted .console-logger-container { display:none!important; }
        `;

export class ResponsiveShellController {
    /** @param {{jquery: (value: any) => any, window: Window & typeof globalThis, document: Document, profile: any, settings: any, host: any, state: any, logger: any, notifications: any, capabilities?: Record<string, any>, openNewVideo?: () => Promise<unknown>, openCommandPalette?: () => Promise<unknown>, newVideoAvailable?: () => boolean, magnetActions?: {filterAvailable: () => boolean, hubAvailable: () => boolean}, blacklist?: {available: () => boolean, open: () => Promise<unknown>}, history?: {available: () => boolean, open: () => Promise<unknown>}, getPageActions?: () => Promise<any>, executePageAction?: (action: string) => Promise<any>, privacyActions?: any, mediaActions?: any}} dependencies */
    constructor(dependencies) {
        if (typeof dependencies.jquery !== "function") throw new TypeError("Responsive shell requires the injected jQuery UI boundary");
        this.jquery = dependencies.jquery;
        this.window = dependencies.window;
        this.document = dependencies.document;
        this.services = Object.freeze({
            profile: dependencies.profile,
            settings: dependencies.settings,
            host: dependencies.host,
            state: dependencies.state,
            logger: dependencies.logger,
            notifications: dependencies.notifications,
        });
        this.capabilities = dependencies.capabilities ?? {};
        this.openNewVideo = dependencies.openNewVideo ?? null;
        this.openCommandPalette = dependencies.openCommandPalette ?? null;
        this.newVideoAvailable = dependencies.newVideoAvailable ?? (() => Boolean(this.openNewVideo));
        this.history = dependencies.history;
        this.blacklist = dependencies.blacklist;
        this.magnetActions = dependencies.magnetActions;
        this.privacyActions = /** @type {any} */ (dependencies).privacyActions ?? null;
        this.mediaActions = /** @type {any} */ (dependencies).mediaActions ?? null;
        this.utilityScope = /** @type {LifecycleScope | null} */ (null);
        this.getPageActions = dependencies.getPageActions ?? null;
        this.executePageAction = dependencies.executePageAction ?? null;
        this._fabGeneration = 0;
        /** @type {LifecycleScope | null} */ this._fabPlacementScope = null;
        /** @type {(() => void) | null} */ this._scheduleFabPlacement = null;
        this._fabDock = "right";
        this._fabDodgeOffset = 0;
        /** @type {(() => void) | null} */ this._releaseFabScroll = null;
        this._animationTimers = new Set();
        this._commandBarPopovers = new Set();
        this._commandBarOrigins = new Map();
        /** @type {Array<{ element: Element, parent: Node | null, next: Node | null, attributes: Record<string, string | null> }>} */
        this._commandBarSources = [];
        this._started = false;
        this._disposed = false;
    }
    async initCss() { return RESPONSIVE_SHELL_STYLES; }
    /** @param {{listen: (target: any, event: string, listener: (...args: any[]) => void) => void}} scope */
    start(scope) {
        if (this._started || this._disposed) return;
        this._started = true;
        scope.listen(this.services.profile, "profile.changed", () => this.syncSurfaces());
        scope.listen(this.document, "jhs-feature-availability-changed", () => { this.unmountBottomBar(); this.syncSurfaces(); });
        scope.listen(this.document, "jhs-selection-mode-changed", () => this.mountUtilityTools(this.services.profile.current() === "compact"));
        this.syncSurfaces();
    }
    dispose() {
        if (this._disposed) return;
        this.utilityScope?.dispose();
        this.jquery("#top-right-box > #statsBtn").remove();
        this.jquery("#jhs-private-tools").remove();
        this._disposed = true;
        this._fabGeneration++;
        for (const timer of this._animationTimers) this.window.clearTimeout(timer);
        this._animationTimers.clear();
        this.unmountBottomBar();
        this.unmountDesktopCommandBar();
        for (const { element, parent, next, attributes } of [...this._commandBarOrigins.values()].reverse()) {
            if (!parent?.isConnected || !element.isConnected) continue;
            parent.insertBefore(element, next?.parentNode === parent ? next : null);
            for (const [name, value] of Object.entries(attributes)) {
                if (value === null) element.removeAttribute(name);
                else element.setAttribute(name, value);
            }
        }
        this._commandBarOrigins.clear();
        this.jquery("#jhs-commandbar-parking").remove();
        this.jquery(this.document).off("click.jhsCommandbar");
    }
    mountBottomBar() {
        if (this.jquery("#jhs-fab").length) return;
        this.document.documentElement.classList.add("jhs-fab-mounted");
        // 添加遮罩
        const backdrop = this.jquery('<div class="jhs-fab-backdrop"></div>').appendTo("body");
        // 添加菜单
        const menu = this.createMenu();
        this.jquery("body").append(menu);
        // 添加 FAB 按钮
        const fab = this.jquery('<button type="button" id="jhs-fab" class="jhs-btn jhs-ui" aria-label="打开 JHS 工具" aria-controls="jhs-fab-menu" aria-haspopup="menu" aria-expanded="false"></button>').append(getIcon("plus")).appendTo("body");
        this.jquery('<div id="jhs-fab-safe-area" aria-hidden="true"></div>').appendTo("body");
        this.bindEvents(fab, backdrop);
        this.startFabPlacement(fab[0], menu[0]);
    }
    /** @param {HTMLElement} fab @param {HTMLElement} menu */
    startFabPlacement(fab, menu) {
        this.stopFabPlacement();
        const scope = new LifecycleScope("shell:fab-placement");
        this._fabPlacementScope = scope;
        const doc = this.document, win = this.window;
        // Only JHS-owned boundaries/markers; never reference host selectors here.
        const obstacleContainerSelector = ".jhs-panel-toggle, .jhs-panel-header__actions, .jhs-cover-tools, .jhs-card-reason, .jhs-scroll__retry";
        const ignoredZoneSelector = "#jhs-fab, #jhs-fab-menu, .jhs-fab-backdrop, .jhs-card-menu, .jhs-popover, .toastify";
        const hiddenAncestorSelector = "#jhs-fab, #jhs-fab-menu, .jhs-batch-progress, [hidden], .jhs-is-hidden";
        const directControlSelector = ":scope > button, :scope > a, :scope > .more-tools-container > button, :scope > .more-tools-container > a";
        const panelControlSelector = "button, a";
        /** @type {Set<Element>} */ const candidates = new Set();
        /** @type {Set<Element>} */ const visibleCandidates = new Set();
        /** @type {IntersectionObserver | null} */ let intersectionObserver = null;
        /** @type {number | null} */ let frameId = null;
        const usesRaf = typeof win.requestAnimationFrame === "function";
        const cancelFrame = () => {
            if (frameId === null) return;
            if (usesRaf) win.cancelAnimationFrame?.(frameId);
            else win.clearTimeout(frameId);
            frameId = null;
        };
        const applyPlacement = (/** @type {"right" | "left"} */ dock, /** @type {number} */ dodge) => {
            const wantLeft = dock === "left";
            const wantDodge = dodge > 0 ? `${dodge}px` : "";
            if (this._fabDock === dock && this._fabDodgeOffset === dodge) {
                const hasLeft = fab.getAttribute("data-jhs-fab-dock") === "left";
                const hasMenuLeft = menu.getAttribute("data-jhs-fab-dock") === "left";
                const curDodge = doc.documentElement.style.getPropertyValue("--jhs-fab-dodge-offset");
                if (hasLeft === wantLeft && hasMenuLeft === wantLeft && curDodge === wantDodge) return;
            }
            this._fabDock = dock;
            this._fabDodgeOffset = dodge;
            if (wantLeft) {
                if (fab.getAttribute("data-jhs-fab-dock") !== "left") fab.setAttribute("data-jhs-fab-dock", "left");
                if (menu.getAttribute("data-jhs-fab-dock") !== "left") menu.setAttribute("data-jhs-fab-dock", "left");
            } else {
                if (fab.hasAttribute("data-jhs-fab-dock")) fab.removeAttribute("data-jhs-fab-dock");
                if (menu.hasAttribute("data-jhs-fab-dock")) menu.removeAttribute("data-jhs-fab-dock");
            }
            const curDodge = doc.documentElement.style.getPropertyValue("--jhs-fab-dodge-offset");
            if (curDodge !== wantDodge) {
                if (wantDodge) doc.documentElement.style.setProperty("--jhs-fab-dodge-offset", wantDodge);
                else doc.documentElement.style.removeProperty("--jhs-fab-dodge-offset");
            }
        };
        const readPx = (/** @type {CSSStyleDeclaration} */ style, /** @type {string} */ name, /** @type {number} */ fallback) => {
            const parsed = Number.parseFloat(style.getPropertyValue(name));
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
        };
        const parseComputedPx = (/** @type {string} */ raw) => {
            const trimmed = raw.trim();
            return /^-?\d+(?:\.\d+)?px$/.test(trimmed) ? Number.parseFloat(trimmed) : NaN;
        };
        const readRestSlots = (/** @type {number} */ vw, /** @type {number} */ vh) => {
            const rootStyle = win.getComputedStyle(doc.documentElement);
            const fallbackSize = readPx(rootStyle, "--jhs-fab-size", 56);
            const fallbackBottom = readPx(rootStyle, "--jhs-fab-offset", 24);
            const fallbackEdge = readPx(rootStyle, "--jhs-space-5", 20);
            const fabStyle = win.getComputedStyle(fab);
            const width = fab.offsetWidth > 0 ? fab.offsetWidth : (Number.isFinite(parseComputedPx(fabStyle.width)) && parseComputedPx(fabStyle.width) > 0 ? parseComputedPx(fabStyle.width) : fallbackSize);
            const height = fab.offsetHeight > 0 ? fab.offsetHeight : (Number.isFinite(parseComputedPx(fabStyle.height)) && parseComputedPx(fabStyle.height) > 0 ? parseComputedPx(fabStyle.height) : fallbackSize);
            // Resolve env(safe-area-inset-bottom) from actual computed layout without rotation transform skew.
            const appliedDodge = readPx(doc.documentElement.style, "--jhs-fab-dodge-offset", 0);
            const computedBottom = parseComputedPx(fabStyle.getPropertyValue("bottom"));
            let bottomOffset = fallbackBottom;
            if (Number.isFinite(computedBottom)) {
                bottomOffset = Math.max(0, computedBottom - appliedDodge);
            } else {
                const rect = fab.getBoundingClientRect();
                if (rect.height > 0) bottomOffset = Math.max(0, vh - rect.bottom - appliedDodge);
            }
            const edgeProp = this._fabDock === "left" ? "left" : "right";
            const computedEdge = parseComputedPx(fabStyle.getPropertyValue(edgeProp));
            let edgeOffset = fallbackEdge;
            if (Number.isFinite(computedEdge) && computedEdge >= 0) {
                edgeOffset = computedEdge;
            } else {
                const rect = fab.getBoundingClientRect();
                if (rect.width > 0) edgeOffset = Math.max(0, this._fabDock === "left" ? rect.left : vw - rect.right);
            }
            const restBottom = vh - bottomOffset;
            const top = restBottom - height;
            const rightRect = { left: vw - edgeOffset - width, right: vw - edgeOffset, top, bottom: restBottom };
            const leftRect = { left: edgeOffset, right: edgeOffset + width, top, bottom: restBottom };
            return { size: height, bottomOffset, fallbackBottom, restBottom, rightRect, leftRect };
        };
        const isEligibleCandidate = (/** @type {Element} */ element) => {
            if (element.closest(ignoredZoneSelector)) return false;
            if (element.matches(".jhs-panel-toggle") && element.parentElement?.closest(".jhs-panel-header__actions")) return false;
            return true;
        };
        const registerCandidate = (/** @type {Element} */ element) => {
            if (candidates.has(element) || !isEligibleCandidate(element)) return false;
            candidates.add(element);
            if (intersectionObserver) intersectionObserver.observe(element);
            else visibleCandidates.add(element);
            return true;
        };
        const unregisterCandidate = (/** @type {Element} */ element) => {
            if (!candidates.delete(element)) return false;
            visibleCandidates.delete(element);
            intersectionObserver?.unobserve(element);
            return true;
        };
        const registerSubtree = (/** @type {Element} */ node) => {
            if (node.closest(ignoredZoneSelector)) return false;
            let changed = false;
            if (node.matches(obstacleContainerSelector)) changed = registerCandidate(node) || changed;
            if (node.firstElementChild) {
                for (const match of node.querySelectorAll(obstacleContainerSelector)) {
                    changed = registerCandidate(match) || changed;
                }
            }
            return changed;
        };
        const unregisterSubtree = (/** @type {Element} */ node) => {
            let changed = unregisterCandidate(node);
            if (candidates.size && node.firstElementChild) {
                for (const match of node.querySelectorAll(obstacleContainerSelector)) {
                    changed = unregisterCandidate(match) || changed;
                }
            }
            return changed;
        };
        const hitsBox = (/** @type {{left: number, right: number, top: number, bottom: number}} */ box, /** @type {{left: number, right: number, top: number, bottom: number}} */ slot, /** @type {number} */ pad) =>
            !(box.right <= slot.left - pad || box.left >= slot.right + pad || box.bottom <= slot.top - pad || box.top >= slot.bottom + pad);
        const update = () => {
            frameId = null;
            if (scope.disposed || this._disposed || !fab.isConnected || fab.classList.contains("jhs-fab-open")) return;
            const vw = win.innerWidth, vh = win.innerHeight;
            if (!vw || !vh) return;
            const { size, bottomOffset, fallbackBottom, restBottom, rightRect, leftRect } = readRestSlots(vw, vh);
            const hasBatchProgress = Boolean(doc.getElementById("jhs-batch-progress")?.isConnected);
            const safeBottom = Math.max(0, bottomOffset - fallbackBottom);
            const minMenuSpace = Math.min(180, Math.floor(vh * 0.35));
            const maxMenuDodge = Math.max(0, Math.floor(vh - 108 - safeBottom - minMenuSpace));
            const maxDodge = hasBatchProgress ? 0 : Math.min(maxMenuDodge, Math.max(0, Math.floor(restBottom - size - 12)));
            const bandTop = restBottom - size - Math.max(200, this._fabDodgeOffset + 60);
            const rightZone = { left: rightRect.left - 12, right: rightRect.right + 12, top: bandTop, bottom: vh + 12 };
            const leftZone = { left: leftRect.left - 12, right: leftRect.right + 12, top: bandTop, bottom: vh + 12 };
            /** @type {Array<{left: number, right: number, top: number, bottom: number}>} */
            const obstacles = [];
            const pushVisibleRect = (/** @type {Element} */ el, /** @type {DOMRect} */ rect) => {
                if (rect.width <= 0 || rect.height <= 0 || rect.height > 120) return;
                if (rect.bottom < -12 || rect.top > vh + 12 || rect.right < 0 || rect.left > vw) return;
                if (rect.bottom < bandTop) return;
                const cs = win.getComputedStyle(el);
                if (cs.visibility === "hidden" || cs.pointerEvents === "none") return;
                obstacles.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
                // A side swap can hide the heading opposite the toggle. Keep controls first when vertical movement is locked.
                if (maxDodge > 0 && el.matches(".jhs-panel-toggle")) {
                    const heading = el.closest(".jhs-panel-header, .jhs-detail-section__header, .jhs-fc2-section__header")?.querySelector(":scope > :is(h2, h3)");
                    const titleRect = heading?.getBoundingClientRect();
                    if (titleRect?.width && titleRect.height) obstacles.push(titleRect);
                }
            };
            for (const element of visibleCandidates) {
                if (!element.isConnected) {
                    unregisterCandidate(element);
                    continue;
                }
                if (element.closest(hiddenAncestorSelector)) continue;
                const rect = element.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) continue;
                if (rect.bottom < -12 || rect.top > vh + 12 || rect.right < 0 || rect.left > vw) continue;
                if (rect.bottom < bandTop) continue;
                const box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
                if (!hitsBox(box, rightZone, 0) && !hitsBox(box, leftZone, 0)) continue;
                const isCoverTools = element.matches(".jhs-cover-tools");
                const isPanelActions = element.matches(".jhs-panel-header__actions");
                if (isCoverTools || isPanelActions) {
                    const selector = isCoverTools ? directControlSelector : panelControlSelector;
                    for (const control of element.querySelectorAll(selector)) {
                        if (control.closest(".jhs-card-menu, .jhs-popover, [hidden], .jhs-is-hidden")) continue;
                        pushVisibleRect(control, control.getBoundingClientRect());
                    }
                    continue;
                }
                pushVisibleRect(element, rect);
            }
            const overlaps = (/** @type {{left: number, right: number, top: number, bottom: number}} */ slot, /** @type {number} */ pad) =>
                obstacles.some(box => hitsBox(box, slot, pad));
            const homePad = this._fabDock === "right" && this._fabDodgeOffset === 0 ? 4 : 12;
            if (!overlaps(rightRect, homePad)) {
                applyPlacement("right", 0);
                return;
            }
            const leftPad = this._fabDock === "left" && this._fabDodgeOffset === 0 ? 4 : 12;
            if (!overlaps(leftRect, leftPad)) {
                applyPlacement("left", 0);
                return;
            }
            if (maxDodge > 0) {
                const findVerticalDodge = (/** @type {{left: number, right: number, top: number, bottom: number}} */ base) => {
                    let dodge = 0;
                    for (let step = 0; step < 6; step++) {
                        const candidate = { left: base.left, right: base.right, top: base.top - dodge, bottom: base.bottom - dodge };
                        const hit = obstacles.filter(box => hitsBox(box, candidate, 4));
                        if (!hit.length) return dodge;
                        const highestTop = Math.min(...hit.map(box => box.top));
                        const nextDodge = Math.ceil(restBottom - highestTop + 12);
                        if (nextDodge <= dodge || nextDodge > maxDodge) return null;
                        dodge = nextDodge;
                    }
                    return null;
                };
                const rightDodge = findVerticalDodge(rightRect);
                if (rightDodge !== null) {
                    applyPlacement("right", rightDodge);
                    return;
                }
                const leftDodge = findVerticalDodge(leftRect);
                if (leftDodge !== null) {
                    applyPlacement("left", leftDodge);
                    return;
                }
            }
            applyPlacement(this._fabDock === "left" ? "left" : "right", 0);
        };
        const schedule = () => {
            if (scope.disposed || this._disposed || frameId !== null) return;
            frameId = usesRaf ? win.requestAnimationFrame(update) : Number(win.setTimeout(update, 16));
        };
        this._scheduleFabPlacement = schedule;
        const IntersectionObs = typeof win.IntersectionObserver === "function" ? win.IntersectionObserver : typeof globalThis.IntersectionObserver === "function" ? globalThis.IntersectionObserver : null;
        if (IntersectionObs) {
            intersectionObserver = new IntersectionObs((entries) => {
                if (scope.disposed || this._disposed) return;
                let changed = false;
                for (const entry of entries) {
                    const target = entry.target;
                    if (!candidates.has(target)) continue;
                    if (entry.isIntersecting) {
                        if (!visibleCandidates.has(target)) {
                            visibleCandidates.add(target);
                            changed = true;
                        }
                    } else if (visibleCandidates.delete(target)) {
                        changed = true;
                    }
                }
                if (changed) schedule();
            }, { rootMargin: "200px 0px 200px 0px" });
            scope.ownObserver(intersectionObserver);
        }
        for (const element of doc.querySelectorAll(obstacleContainerSelector)) registerCandidate(element);
        scope.addCleanup(() => {
            cancelFrame();
            candidates.clear();
            visibleCandidates.clear();
            intersectionObserver = null;
            this._scheduleFabPlacement = null;
            doc.documentElement.style.removeProperty("--jhs-fab-dodge-offset");
        });
        scope.listen(win, "scroll", schedule, { passive: true });
        scope.listen(win, "resize", schedule, { passive: true });
        if (win.visualViewport) scope.listen(win.visualViewport, "resize", schedule, { passive: true });
        const Observer = typeof win.MutationObserver === "function" ? win.MutationObserver : typeof globalThis.MutationObserver === "function" ? globalThis.MutationObserver : null;
        if (doc.body && Observer) {
            const observer = new Observer((/** @type {MutationRecord[]} */ records) => {
                let mutatedCandidates = false;
                let changedBatch = false;
                let relevantLayoutShift = false;
                for (const record of records) {
                    const target = record.target.nodeType === 1 ? /** @type {Element} */ (record.target) : record.target.parentElement;
                    if (target?.closest(ignoredZoneSelector)) continue;
                    for (const node of record.removedNodes) {
                        if (node.nodeType !== 1) continue;
                        const el = /** @type {Element} */ (node);
                        if (el.id === "jhs-batch-progress" || (el.firstElementChild && el.querySelector("#jhs-batch-progress"))) changedBatch = true;
                        if (unregisterSubtree(el)) mutatedCandidates = true;
                        else relevantLayoutShift = true;
                    }
                    for (const node of record.addedNodes) {
                        if (node.nodeType !== 1) continue;
                        const el = /** @type {Element} */ (node);
                        if (el.id === "jhs-batch-progress" || (el.firstElementChild && el.querySelector("#jhs-batch-progress"))) changedBatch = true;
                        if (el.closest(ignoredZoneSelector)) continue;
                        if (registerSubtree(el)) mutatedCandidates = true;
                        else relevantLayoutShift = true;
                    }
                }
                if (changedBatch || mutatedCandidates || (relevantLayoutShift && visibleCandidates.size > 0)) schedule();
            });
            observer.observe(doc.body, { childList: true, subtree: true });
            scope.ownObserver(observer);
        }
        update();
    }
    stopFabPlacement() {
        this._fabPlacementScope?.dispose();
        this._fabPlacementScope = null;
        this._scheduleFabPlacement = null;
        this._fabDock = "right";
        this._fabDodgeOffset = 0;
        this.document.documentElement.style.removeProperty("--jhs-fab-dodge-offset");
    }
    unmountBottomBar() {
        this._fabGeneration++;
        this.stopFabPlacement();
        this._releaseFabScroll?.();
        this._releaseFabScroll = null;
        this.jquery(this.document).off("keydown.jhsFab");
        this.jquery("#jhs-fab, #jhs-fab-menu, #jhs-fab-safe-area, .jhs-fab-backdrop").remove();
        this.document.documentElement.classList.remove("jhs-fab-mounted");
    }
    /** 统一桌面/移动两套 UI Surface：compact 只保留 FAB，regular/wide 只保留桌面工具栏与设置入口。 */
    syncSurfaces() {
        const compact = this.services.profile.current() === "compact";
        const setting = this.capabilities.settings;
        if (compact) {
            this.unmountDesktopCommandBar();
            setting?.unmountDesktopSettingNav?.();
            this.mountBottomBar();
        } else {
            this.unmountBottomBar();
            this.mountDesktopCommandBar();
            setting?.mountDesktopSettingNav?.();
            this.mountJavBusStats();
        }
        this.mountUtilityTools(compact);
    }
    mountJavBusStats() {
        const anchor = this.jquery("#top-right-box");
        if (!this.capabilities.openStats || !anchor.length || anchor.children("#statsBtn").length) return;
        anchor.prepend(this.jquery('<button type="button" id="statsBtn" class="jhs-btn jhs-btn--secondary">统计</button>').on("click", () => {
            void this.handleAction("stats").catch(error => {
                this.services.logger.error("打开统计失败", error);
                this.services.notifications.error("统计面板加载失败");
            });
        }));
    }
    /** @param {boolean} compact */
    mountUtilityTools(compact) {
        this.utilityScope?.dispose();
        this.jquery("#jhs-private-tools").remove();
        const scope = new LifecycleScope("shell:utility-tools");
        this.utilityScope = scope;
        const bindReveal = (/** @type {Element} */ button) => {
            void Promise.resolve(this.privacyActions?.bindReveal(button, scope)).catch(error => {
                if (!scope.disposed) this.services.logger.error("临时查看入口初始化失败", error);
            });
        };
        if (compact) {
            const reveal = this.document.querySelector('[data-action="privacyReveal"]');
            if (reveal) bindReveal(reveal);
            return;
        }
        const fc2Toolbar = this.services.host.detectRoute?.() === "owned-detail" ? this.document.querySelector(".jhs-fc2-workspace .jhs-fc2-toolbar") : null;
        const toolbar = ["#jhs-page-commandbar .jhs-commandbar__right", "#top-right-box", "[data-jhs-detail-actions]", "#navbar-menu-user .navbar-end"]
            .map(selector => this.document.querySelector(selector)).find(element => element && element.getClientRects().length);
        const host = fc2Toolbar ?? toolbar ?? this.services.host.locateDetailRoot?.() ?? this.document.body;
        const root = this.document.createElement("div");
        root.id = "jhs-private-tools";
        root.className = "jhs-privacy-tools jhs-ui";
        const add = (/** @type {string} */ text, /** @type {() => any} */ action, keepOpen = false) => {
            const button = this.document.createElement("button");
            button.type = "button";
            button.className = "jhs-btn jhs-btn--secondary";
            button.textContent = text;
            button.toggleAttribute("data-jhs-keep-menu-open", keepOpen);
            scope.listen(button, "click", () => { if (!keepOpen) for (const popover of this._commandBarPopovers) if (popover.menu.contains(button)) popover.close(true); void Promise.resolve(action()).catch(error => this.services.logger.error("工具操作失败", error)); });
            root.append(button);
            return button;
        };
        if (this.privacyActions && this.privacyActions.available?.() !== false) {
            const toggle = add(this.privacyActions.enabled() ? "关闭隐私遮罩" : "隐私遮罩", () => this.privacyActions.toggle());
            toggle.setAttribute("data-jhs-privacy-toggle", "");
            toggle.setAttribute("aria-pressed", String(this.privacyActions.enabled()));
            const reveal = add("按住临时查看", () => {}, true);
            bindReveal(reveal);
            add("遮罩偏好", () => this.privacyActions.configure());
        }
        if (this.mediaActions && this.mediaActions.available?.() !== false) add("媒体库", () => this.mediaActions.configure());
        root.classList.add("jhs-enhancement-menu-group");
        const findMenu = (/** @type {string} */ selector) => {
            const container = this.document.querySelector(selector);
            return [...this._commandBarPopovers].find(popover => container?.contains(popover.anchor))?.menu || container?.querySelector(".jhs-commandbar__menu");
        };
        const moreMenu = findMenu(".jhs-commandbar__more");
        if (moreMenu && root.children.length) {
            root.querySelectorAll("button").forEach(button => {
                button.classList.replace("jhs-btn--secondary", "jhs-btn--ghost");
                button.setAttribute("role", "menuitem");
                button.tabIndex = -1;
            });
            moreMenu.append(root);
        }
        else if (host && root.children.length) {
            mountEnhancementAction(host, root, scope);
        }
        this.document.querySelectorAll("[data-jhs-enhancement-action]").forEach(node => node.remove());
        if (this.getPageActions) void this.getPageActions().then((/** @type {any[]} */ actions) => {
            if (scope.disposed) return;
            const menu = findMenu(".jhs-commandbar__batch");
            if (!menu) return;
            for (const action of actions.filter((/** @type {any} */ item) => item.id.startsWith("enhancement-"))) {
                const button = this.document.createElement("button");
                button.type = "button";
                button.className = "jhs-btn jhs-btn--ghost";
                button.setAttribute("role", "menuitem");
                button.setAttribute("data-jhs-enhancement-action", "");
                button.textContent = action.label;
                button.disabled = !action.enabled;
                menu.append(button);
                scope.listen(button, "click", () => { void this.executePageAction?.(action.id).catch(error => this.services.logger.error("增强操作失败", error)); });
                scope.addCleanup(() => button.remove());
            }
        }).catch((/** @type {unknown} */ error) => this.services.logger.warn("增强菜单加载失败", error));
        scope.addCleanup(() => root.remove());
    }
    mountDesktopCommandBar() {
        if (!this.window.isListPage) return;
        this._commandBarSources = this._commandBarSources.filter(source => source.element.isConnected);
        for (const element of this._commandBarOrigins.keys()) if (!element.isConnected) this._commandBarOrigins.delete(element);
        const existing = this.jquery("#jhs-page-commandbar");
        // 插件并发启动时，部分按钮可能晚于命令栏创建：已存在时补收后到的控件，而不是直接返回
        existing.length ? this.collectCommandControls(existing) : this.buildCommandBar();
    }
    /** 将当前页面中尚未收拢的来源控件按类别放入命令栏（可重复调用）。 */
    collectCommandControls(/** @type {any} */ commandbar) {
        const isCollected = (/** @type {string} */ selector) => {
            const item = this.jquery(selector).first();
            return !item.length || !!item.closest("#jhs-page-commandbar, #top-right-box").length || [...this._commandBarPopovers].some(popover => popover.menu.contains(item[0]));
        };
        const remember = (/** @type {Element} */ element) => {
            let origin = this._commandBarOrigins.get(element);
            if (!origin) {
                origin = {
                    element, parent: element.parentNode, next: element.nextSibling,
                    attributes: Object.fromEntries(["class", "role", "tabindex"].map((name) => [name, element.getAttribute(name)])),
                };
                this._commandBarOrigins.set(element, origin);
            }
            if (!this._commandBarSources.some((source) => source.element === element)) this._commandBarSources.push(origin);
        };
        const left = commandbar.find(".jhs-commandbar__left"), right = commandbar.find(".jhs-commandbar__right");
        if (!left.length || !right.length) return;
        const primaryControls = ["#waitCheckBtn", "#newVideoBtn", "#historyBtn"];
        const settingAnchor = this.jquery("#top-right-box").first();
        const moveSettings = settingAnchor.length && !settingAnchor.closest("#jhs-page-commandbar").length;
        if (!left.children(".jhs-commandbar__primary").length && (moveSettings || !primaryControls.every(isCollected))) {
            left.append('<div class="jhs-commandbar__primary"></div>');
        }
        const primary = commandbar.find(".jhs-commandbar__primary");
        primaryControls.forEach((selector => {
            if (isCollected(selector)) return;
            const item = this.jquery(selector).first();
            item.length && (remember(item[0]), item.attr("class", "jhs-btn jhs-btn--secondary").removeAttr("role tabindex").detach().appendTo(primary));
        }));
        if (moveSettings) { remember(settingAnchor[0]); settingAnchor.detach().appendTo(primary); }
        primary.children().length && left.append(primary);
        if (!commandbar.find(".jhs-commandbar__more").length && (![ "#statsBtn", "#blacklistBtn" ].every(isCollected) || this.openCommandPalette)) {
            commandbar.find(".jhs-commandbar__left").append(`<div class="jhs-commandbar__more"><button type="button" class="jhs-btn jhs-btn--secondary jhs-commandbar__menu-toggle" aria-haspopup="menu" aria-controls="jhs-commandbar-more-menu" aria-expanded="false">更多${getIcon("chevron-down")}</button><div id="jhs-commandbar-more-menu" class="jhs-popover jhs-commandbar__menu" role="menu"></div></div>`);
        }
        const menuFor = (/** @type {any} */ container) => this.jquery([...this._commandBarPopovers].find(popover => container[0]?.contains(popover.anchor))?.menu ?? container.find(".jhs-commandbar__menu")[0]);
        const more = commandbar.find(".jhs-commandbar__more"), moreMenu = menuFor(more);
        [ "#statsBtn", "#blacklistBtn" ].forEach((selector => {
            if (isCollected(selector)) return;
            const item = this.jquery(selector).first();
            item.length && (remember(item[0]), item.attr({ class: "jhs-btn jhs-btn--ghost", role: "menuitem", tabindex: "-1" }).detach().appendTo(moreMenu));
        }));
        if (this.openCommandPalette && moreMenu.length && !moreMenu.find("[data-jhs-command-palette-entry]").length) {
            const paletteItem = this.jquery('<button type="button" class="jhs-btn jhs-btn--ghost" role="menuitem" tabindex="-1" data-jhs-command-palette-entry>快捷命令 (Ctrl/Cmd+K)</button>');
            paletteItem.on("click", () => {
                void Promise.resolve(this.openCommandPalette?.()).catch(error => this.services.logger.error("打开命令面板失败", error));
            });
            moreMenu.append(paletteItem);
        }
        moreMenu.children().length && more.appendTo(left);
        const quickFilter = this.jquery("#jhs-quick-filter").first();
        quickFilter.length && !quickFilter.closest("#jhs-page-commandbar").length && (remember(quickFilter[0]), left.append(this.jquery('<div class="jhs-commandbar__filters"></div>').append(quickFilter.detach())));
        const contextItem = this.jquery("#addBlacklistBtn").first();
        contextItem.length && !contextItem.closest("#jhs-page-commandbar").length && (remember(contextItem[0]), contextItem.attr("class", "jhs-btn jhs-btn--secondary").removeAttr("role tabindex").detach().appendTo(this.jquery('<div class="jhs-commandbar__context"></div>').appendTo(right)));
        const sort = this.jquery(".jhs-sort-control").first();
        if (sort.length && !sort.closest("#jhs-page-commandbar").length) {
            const view = this.jquery('<label class="jhs-commandbar__view"><span class="jhs-commandbar__sort-label">排序</span></label>');
            remember(sort[0]), sort.detach().appendTo(view), right.append(view);
        }
        if (!commandbar.find(".jhs-commandbar__batch").length && Boolean(this.capabilities.listActions || this.getPageActions)) {
            right.append(`<div class="jhs-commandbar__batch"><button type="button" class="jhs-btn jhs-btn--secondary jhs-commandbar__menu-toggle" aria-haspopup="menu" aria-controls="jhs-commandbar-batch-menu" aria-expanded="false">批量操作${getIcon("chevron-down")}</button><div id="jhs-commandbar-batch-menu" class="jhs-popover jhs-commandbar__menu" role="menu"></div></div>`);
        }
        const batch = commandbar.find(".jhs-commandbar__batch"), batchMenu = menuFor(batch);
        [ "#filterAllVideo", "#favoriteAllVideo", "#hasDownAllVideo", "#hasWatchAllVideo" ].forEach((selector => {
            if (isCollected(selector)) return;
            const item = this.jquery(selector).first();
            item.length && (remember(item[0]), item.attr({ class: "jhs-btn jhs-btn--ghost", role: "menuitem", tabindex: "-1" }).detach().appendTo(batchMenu));
        }));
        batchMenu.children().length && batch.appendTo(right);
        // 控件从隐藏 parking 或原始位置进入 commandbar；unmount 时统一移入隐藏 parking。
        commandbar.find(".jhs-commandbar__more, .jhs-commandbar__batch").each(((/** @type {number} */ index, /** @type {Element} */ element) => {
            const container = this.jquery(element);
            if (container.data("jhsCommandbarBound")) return;
            container.data("jhsCommandbarBound", !0);
            const toggle = container.find(".jhs-commandbar__menu-toggle"), menu = container.find(".jhs-commandbar__menu");
            const popover = new OwnedPopover(toggle[0], menu[0]);
            this._commandBarPopovers.add(popover);
            toggle.on("click.jhsCommandbarMenu", ((/** @type {any} */ event) => {
                event.preventDefault(); event.stopPropagation();
                if (popover.opened) popover.close(); else popover.open();
            }));
            menu.on("click.jhsCommandbarMenu", "[role='menuitem']", (/** @type {any} */ event) => {
                if (!event.currentTarget.hasAttribute("data-jhs-keep-menu-open")) popover.close(true);
            });
        }));
        this.capabilities.listPage?.syncQuickFilterUi?.();
    }
    /** 收集当前页面中所有桌面工具栏来源控件（无论是否曾被 buildCommandBar 收拢）。 */
    collectDesktopCommandSources() {
        const selectors = [
            "#waitCheckBtn", "#newVideoBtn", "#historyBtn",
            "#statsBtn", "#blacklistBtn", "#jhs-quick-filter", "#addBlacklistBtn",
            ".jhs-sort-control", "#filterAllVideo", "#favoriteAllVideo", "#hasDownAllVideo", "#hasWatchAllVideo",
        ];
        const collected = [];
        for (const selector of selectors) {
            const item = this.jquery(selector).first();
            if (!item.length) continue;
            if (item.closest("#jhs-page-commandbar, #jhs-commandbar-parking, #top-right-box").length) continue;
            const element = item[0];
            let origin = this._commandBarOrigins.get(element);
            if (!origin) {
                origin = {
                    element, parent: element.parentNode, next: element.nextSibling,
                    attributes: Object.fromEntries(["class", "role", "tabindex"].map((name) => [name, element.getAttribute(name)])),
                };
                this._commandBarOrigins.set(element, origin);
            }
            collected.push(origin);
        }
        return collected;
    }

    /** 卸载桌面命令栏并把被收拢的控件移入隐藏 parking，避免 compact 下与 FAB 双 Surface 共存。 */
    unmountDesktopCommandBar() {
        closeOwnedPopover(this.document);
        for (const popover of this._commandBarPopovers) {
            popover.close();
            this.jquery(popover.anchor).off(".jhsCommandbarMenu");
            this.jquery(popover.menu).off(".jhsCommandbarMenu");
        }
        this._commandBarPopovers.clear();
        let parking = this.jquery("#jhs-commandbar-parking");
        if (!parking.length) {
            parking = this.jquery('<div id="jhs-commandbar-parking" hidden></div>').appendTo("body");
        }
        const existing = new Set((this._commandBarSources || []).map((source) => source.element));
        for (const source of this.collectDesktopCommandSources()) {
            if (!existing.has(source.element)) this._commandBarSources.push(source);
        }
        const sources = [ ...(this._commandBarSources || []) ];
        for (const source of sources) {
            const element = source.element;
            if (element?.isConnected) parking.append(element);
        }
        this._commandBarSources = [];
        this.jquery("#jhs-page-commandbar").remove();
        this.jquery(this.document).off("click.jhsCommandbar");
    }
    /** 将列表页分散的 JHS 控件收敛为单一命令栏。 */
    buildCommandBar() {
        if (!this.window.isListPage || this.jquery("#jhs-page-commandbar").length) return;
        this._commandBarSources = [];
        const commandbar = this.jquery(`
            <div id="jhs-page-commandbar" class="jhs-page-commandbar jhs-ui" role="toolbar" aria-label="JHS 页面工具">
                <div class="jhs-commandbar__left"></div>
                <div class="jhs-commandbar__right"></div>
            </div>`);
        const listRoot = this.services.host.locateListRoot?.();
        if (!listRoot) return void this.services.logger.warn("JHS 页面工具栏未创建：列表容器尚未就绪");
        this.jquery(listRoot).before(commandbar);
        this.collectCommandControls(commandbar);
    }
    /** 获取详情页番号 */
    getCarNum() {
        try {
            return this.services.host.readMovieRef?.()?.carNum || null;
        } catch (e) { this.services.logger.debug("移动端详情番号解析失败，已回退", e); }
        return null;
    }
    createMenu() {
        const item = (/** @type {string} */ action, /** @type {string} */ label, /** @type {string} */ attributes = "", /** @type {boolean | undefined} */ checked = undefined) =>
            `<button type="button" role="${checked === undefined ? "menuitem" : "menuitemcheckbox"}" ${checked === undefined ? "" : `aria-checked="${checked}"`} tabindex="-1" class="jhs-btn jhs-fab-menu-item" data-action="${action}" ${attributes}>${label}</button>`;
        const group = (/** @type {string} */ content, className = "") => content ? `<div class="jhs-fab-group ${className}">${content}</div>` : "", divider = '<div class="jhs-fab-divider" role="separator"></div>';
        const listPage = this.capabilities.listPage, quickFilters = listPage?.getQuickFilterCatalog?.();
        const hasListPageButton = !!this.capabilities.listActions, hasListPage = !!listPage && !!quickFilters, hasNewVideo = this.newVideoAvailable(), hasBlacklist = this.blacklist?.available(), hasSetting = !!this.capabilities.settings, hasDetailPageButton = !!this.capabilities.detailActions, hasHighlightMagnet = this.magnetActions?.filterAvailable(), hasMagnetHub = this.magnetActions?.hubAvailable(), hasHistory = this.history?.available();
        const back = '<button type="button" class="jhs-btn jhs-btn--ghost" role="menuitem" tabindex="-1" data-jhs-menu-back>← 返回</button>';
        let items;
        if (this.window.isListPage) {
            const sortMethod = this.currentSort(), sortLabel = SORT_LABELS[sortMethod], activeFilter = quickFilters?.normalize(listPage.activeQuickFilter) ?? "waitCheck",
                filterOptions = quickFilters ? [ ...quickFilters.primary, ...quickFilters.secondary ].map(((filter, index) => `${index === quickFilters.primary.length ? '<div class="jhs-filter-menu__separator" role="separator"></div>' : ""}<button type="button" role="menuitemradio" class="jhs-btn jhs-btn--ghost jhs-mobile-filter-option" aria-checked="${filter === activeFilter}" tabindex="-1" data-jhs-filter="${filter}">${quickFilters.labels[filter]}</button>`)).join("") : "",
                sortOptions = Object.entries(SORT_LABELS).filter(([value]) => value !== "rateCount" || this.services.host.site !== "javbus").map((([value, label]) => `<button type="button" role="menuitemradio" class="jhs-btn jhs-btn--ghost jhs-mobile-sort-option" aria-checked="${value === sortMethod}" tabindex="-1" data-jhs-sort="${value}">${label}</button>`)).join("");
            items = group((hasListPageButton ? item("check", "开始鉴定") : "") + (hasNewVideo ? item("newVideo", "新作品") : "") + (hasBlacklist ? item("blacklist", "黑名单") : "") + (hasHistory ? item("history", "鉴定记录") : "") + (hasListPageButton ? item("sort", `排序：${sortLabel}`, 'aria-haspopup="menu" aria-expanded="false"') : "") + (hasListPage ? item("quickFilter", `<span class="jhs-mobile-filter-label">筛选：${quickFilters.labels[activeFilter]}</span>`, 'aria-haspopup="menu" aria-expanded="false"') : "")) + divider + group(item("logger", "运行日志") + (hasSetting ? item("setting", "设置") : "")) + (hasListPage ? `<div class="jhs-mobile-filter-menu" role="menu" aria-label="列表筛选">${back}${filterOptions}</div>` : "") + (hasListPageButton ? `<div class="jhs-mobile-sort-menu" role="menu" aria-label="列表排序">${back}${sortOptions}</div>` : "");
            if (this.getPageActions && hasListPageButton) items += group(item("batch", "批量操作", 'hidden aria-haspopup="menu" aria-expanded="false"')) + '<div class="jhs-fab-group jhs-fab-context"></div><div class="jhs-mobile-batch-menu" role="menu" aria-label="批量操作"></div>';
        } else if (this.window.isDetailPage) {
            const statusDefs = [ { action: "filter", icon: m, label: "屏蔽", key: "filter" }, { action: "fav", icon: v, label: "收藏", key: "fav" }, { action: "down", icon: y, label: "已下载", key: "down" }, { action: "watch", icon: k, label: "已观看", key: "watch" } ];
            items = group(hasDetailPageButton ? statusDefs.map(definition => item(definition.action, `<span class="jhs-fab-status-dot" data-status-key="${definition.key}"></span>${definition.icon}`, `aria-label="${definition.label}" data-label="${definition.label}"`, false)).join("") : "") + divider + group((hasHighlightMagnet ? item("magnetFilter", "磁力过滤") : "") + (hasMagnetHub ? item("magnet", "磁力搜索") : "") + (hasDetailPageButton ? item("subtitle", "字幕") : "")) + divider + group(item("logger", "运行日志") + (hasSetting ? item("setting", "设置") : ""));
        } else items = group(item("logger", "运行日志") + (hasSetting ? item("setting", "设置") : ""));
        if (this.privacyActions && this.privacyActions.available?.() !== false) items += divider + group(item("privacy", this.privacyActions.enabled() ? "关闭隐私遮罩" : "隐私遮罩", "data-jhs-privacy-toggle", this.privacyActions.enabled()) + item("privacyReveal", "按住临时查看") + item("privacyConfigure", "遮罩偏好"), "jhs-fab-privacy");
        if (this.capabilities.openStats) items += group(item("stats", "统计"));
        if (this.mediaActions && this.mediaActions.available?.() !== false) items += group(item("mediaConfigure", "媒体库"));
        const menu = this.jquery(`<div id="jhs-fab-menu" class="jhs-fab-menu jhs-ui" role="menu" aria-hidden="true" inert>${items}</div>`);
        menu.find(".jhs-fab-divider").each((/** @type {number} */ _index, /** @type {Element} */ node) => {
            if (!node.previousElementSibling || !node.nextElementSibling || node.previousElementSibling.matches(".jhs-fab-divider")) node.remove();
        });
        menu.find(".jhs-fab-status-dot").each((/** @type {number} */ _, /** @type {HTMLElement} */ element) => {
            this.jquery(element).closest(".jhs-fab-menu-item").addClass(`jhs-state-action jhs-btn--${element.dataset.statusKey}`);
        });
        return menu;
    }
    currentSort() {
        const value = this.capabilities.listActions?.activeSortMethod?.() ?? this.services.settings.snapshot().sortMethod;
        return /** @type {keyof typeof SORT_LABELS} */ (Object.hasOwn(SORT_LABELS, value) ? value : "default");
    }
    /** 刷新详情页菜单的状态指示 */
    async refreshDetailStatus(menu = this.jquery(".jhs-fab-menu"), generation = this._fabGeneration) {
        try {
            const carNum = this.getCarNum();
            if (!carNum) return;
            const car = await this.services.state.getState(carNum);
            if (this._disposed || generation !== this._fabGeneration || !menu[0]?.isConnected) return;
            const flags = normalizeStateFlags(car?.stateFlags), activeKeys = new Set();
            flags.blocked && activeKeys.add("filter"), flags.favorite && activeKeys.add("fav"), flags.downloaded && activeKeys.add("down"), flags.watched && activeKeys.add("watch");
            menu.find(".jhs-fab-status-dot").each(((/** @type {number} */ index, /** @type {HTMLElement} */ element) => {
                const key = String(this.jquery(element).data("status-key") || ""), dot = this.jquery(element), item = dot.closest(".jhs-fab-menu-item");
                item.addClass(`jhs-state-action jhs-btn--${key}`);
                if (key) dot.addClass(`jhs-fab-status-dot--${key}`);
                const active = activeKeys.has(key);
                dot.toggleClass("is-active", active);
                item.attr("aria-checked", String(active));
            }));
        } catch (e) { this.services.logger.warn("移动端详情状态刷新失败", e); }
    }
    /** Query only the current open menu; late results never rebuild a closed surface. */
    /** @param {any} menu @param {number} generation */
    async refreshPageActions(menu, generation) {
        if (!this.getPageActions) return;
        menu.find(".jhs-mobile-batch-menu,.jhs-fab-context").empty();
        menu.find('[data-action="batch"]').prop("hidden", true);
        try {
            const actions = await this.getPageActions();
            if (this._disposed || generation !== this._fabGeneration || !menu[0]?.isConnected) return;
            const batch = menu.find(".jhs-mobile-batch-menu").empty(), context = menu.find(".jhs-fab-context").empty();
            for (const action of actions || []) {
                const button = this.jquery('<button type="button" class="jhs-btn" role="menuitem" tabindex="-1"></button>')
                    .attr("data-page-action", action.id).text(action.label).prop("disabled", !action.enabled);
                if (action.group === "batch" && action.id !== "enhancement-selection.toggle") batch.append(button.addClass("jhs-btn--ghost").attr("data-jhs-batch-action", ""));
                else context.append(button.addClass("jhs-fab-menu-item jhs-fab-item-visible"));
            }
            const hasBatch = batch.children().length > 0;
            if (hasBatch) batch.prepend('<button type="button" class="jhs-btn jhs-btn--ghost" role="menuitem" tabindex="-1" data-jhs-menu-back>← 返回</button>');
            menu.find('[data-action="batch"]').prop("hidden", !hasBatch);
        } catch (error) { this.services.logger.warn("移动端列表操作加载失败", error); }
    }
    /** @param {any} fab @param {any} backdrop */
    bindEvents(fab, backdrop) {
        const menu = this.jquery(".jhs-fab-menu"), filterMenu = menu.find(".jhs-mobile-filter-menu"), sortMenu = menu.find(".jhs-mobile-sort-menu"), filterTrigger = menu.find('[data-action="quickFilter"]'), sortTrigger = menu.find('[data-action="sort"]'), closeFilterMenu = (returnFocus = !1) => {
            menu.removeClass("jhs-fab-filter-open"), filterTrigger.attr("aria-expanded", "false"), returnFocus && filterTrigger.trigger("focus");
        }, closeSortMenu = (returnFocus = !1) => {
            menu.removeClass("jhs-fab-sort-open"), sortTrigger.attr("aria-expanded", "false"), returnFocus && sortTrigger.trigger("focus");
        };
        let sortRevision = 0;
        const syncSort = () => {
            const value = this.currentSort();
            const reason = this.capabilities.listActions?.sortUnavailableReason?.() || "";
            const hint = reason || this.capabilities.listActions?.sortHint?.() || "";
            sortTrigger.text(`排序：${SORT_LABELS[value]}`)
                .attr({ "aria-disabled": String(Boolean(reason)), title: hint, "data-tip": hint });
            if (hint && !reason) sortMenu.attr("aria-label", hint);
            if (reason) closeSortMenu();
            sortMenu.find(".jhs-mobile-sort-option").each((/** @type {number} */ _index, /** @type {HTMLElement} */ item) => item.setAttribute("aria-checked", String(item.dataset.jhsSort === value)));
        };
        const batchMenu = menu.find(".jhs-mobile-batch-menu"), batchTrigger = menu.find('[data-action="batch"]');
        const closeBatchMenu = (focus = false) => {
            menu.removeClass("jhs-fab-batch-open"); batchTrigger.attr("aria-expanded", "false");
            if (focus) batchTrigger.trigger("focus");
        };
        const closeSubMenu = () => {
            if (menu.hasClass("jhs-fab-filter-open")) closeFilterMenu(true);
            else if (menu.hasClass("jhs-fab-sort-open")) closeSortMenu(true);
            else if (menu.hasClass("jhs-fab-batch-open")) closeBatchMenu(true);
            else return false;
            return true;
        };
        const closeMenu = (returnFocus = !1) => {
            this._fabGeneration++;
            if (returnFocus || menu[0].contains(this.document.activeElement)) fab.trigger("focus");
            closeFilterMenu(), closeSortMenu(), closeBatchMenu();
            fab.removeClass("jhs-fab-open").attr("aria-expanded", "false");
            menu.removeClass("jhs-fab-menu-open").attr({ "aria-hidden": "true", inert: "" });
            backdrop.removeClass("jhs-fab-backdrop-visible");
            this._releaseFabScroll?.();
            this._releaseFabScroll = null;
            menu.find(".jhs-fab-menu-item").removeClass("jhs-fab-item-visible");
            this._scheduleFabPlacement?.();
        };
        const toggleMenu = () => {
            const isOpen = fab.hasClass("jhs-fab-open");
            if (isOpen) {
                closeMenu();
            } else {
                fab.addClass("jhs-fab-open").attr("aria-expanded", "true");
                menu.removeAttr("inert").addClass("jhs-fab-menu-open").attr("aria-hidden", "false");
                backdrop.addClass("jhs-fab-backdrop-visible");
                this._releaseFabScroll = acquirePageScrollLock(menu[0]);
                // 刷新排序标签
                if (this.window.isListPage) {
                    syncSort();
                    this.capabilities.listPage?.syncQuickFilterUi?.();
                }
                const gen = ++this._fabGeneration;
                if (this.window.isListPage) void this.refreshPageActions(menu, gen);
                // 刷新详情页状态
                if (this.window.isDetailPage) void this.refreshDetailStatus(menu, gen).catch((error => this.services.logger.warn("移动端详情状态刷新失败", error)));
                // stagger 动画：依次显示菜单项（generation counter 防竞态）
                const self = this;
                const items = menu.find(".jhs-fab-menu-item");
                items.first().trigger("focus")[0]?.scrollIntoView?.({ block: "nearest" });
                items.each(((/** @type {number} */ i, /** @type {Element} */ element) => {
                    const el = this.jquery(element);
                    const timer = this.window.setTimeout(() => {
                        this._animationTimers.delete(timer);
                        if (gen === self._fabGeneration) el.addClass("jhs-fab-item-visible");
                    }, 30 + i * 35);
                    this._animationTimers.add(timer);
                }));
            }
        };
        // FAB 点击切换
        fab.on("click", toggleMenu);
        this.jquery(this.document).off("keydown.jhsFab").on("keydown.jhsFab", (/** @type {any} */ event) => {
            if (!fab.hasClass("jhs-fab-open") || event.isDefaultPrevented() || hasHigherOverlay(menu[0])) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (!dismissActiveTooltip(this.document) && !closeSubMenu()) closeMenu(true);
            } else if (event.key === "Tab" && menu[0].contains(event.target)) {
                event.preventDefault();
                closeMenu(true);
            }
        });
        // 遮罩点击关闭
        backdrop.on("click", (() => closeMenu(!0)));
        const bindKeys = (/** @type {any} */ root, /** @type {string} */ selector) => root.on("keydown", selector, (/** @type {any} */ event) => {
            const items = root.find(selector).filter(":not([hidden]):not(:disabled)"), index = items.index(event.currentTarget);
            if (![ "ArrowDown", "ArrowUp", "Home", "End" ].includes(event.key)) return;
            event.preventDefault();
            const next = "Home" === event.key ? 0 : "End" === event.key ? items.length - 1 : "ArrowDown" === event.key ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
            items.eq(next).trigger("focus")[0]?.scrollIntoView?.({ block: "nearest" });
        });
        bindKeys(menu, ".jhs-fab-menu-item");
        bindKeys(batchMenu, "button");
        menu.on("click", "[data-jhs-menu-back]", (/** @type {MouseEvent} */ event) => {
            event.stopPropagation();
            closeSubMenu();
        });
        menu.on("click", "[data-page-action]", (/** @type {any} */ event) => {
            event.preventDefault(); event.stopImmediatePropagation();
            const action = this.jquery(event.currentTarget).attr("data-page-action");
            if (event.currentTarget.disabled) return;
            closeMenu(true);
            void this.executePageAction?.(action).catch(error => this.services.logger.error("移动端列表操作失败", error));
        });
        bindKeys(filterMenu, "button").on("click", ".jhs-mobile-filter-option", ((/** @type {any} */ event) => {
            event.stopPropagation(), this.capabilities.listPage?.setQuickFilter?.(this.jquery(event.currentTarget).data("jhs-filter")), closeMenu(!0);
        }));
        bindKeys(sortMenu, "button").on("click", ".jhs-mobile-sort-option", (async (/** @type {any} */ event) => {
            event.stopPropagation();
            const value = this.jquery(event.currentTarget).data("jhs-sort"), revision = ++sortRevision;
            const active = () => !this._disposed && menu[0].isConnected && revision === sortRevision;
            closeMenu(!0);
            try {
                // 自有榜单页走页内覆盖（不写全局设置），普通列表页写全局 sortMethod
                await this.capabilities.listActions?.selectSortMethod?.(value);
            } catch (error) {
                if (!active()) return;
                syncSort();
                this.services.logger.error("排序设置保存失败，已恢复", error), this.services.notifications.error("排序设置保存失败，已恢复原设置");
                return;
            }
            if (active()) syncSort();
        }));
        // 菜单项点击
        menu.on("click", ".jhs-fab-menu-item", (/** @type {any} */ e) => {
            const action = this.jquery(e.currentTarget).data("action");
            if ("privacyReveal" === action) return;
            if ("batch" === action) {
                e.stopPropagation(); menu.addClass("jhs-fab-batch-open"); batchTrigger.attr("aria-expanded", "true");
                batchMenu.find("button:not(:disabled)").first().trigger("focus"); return;
            }
            if ("quickFilter" === action) {
                e.stopPropagation(), menu.addClass("jhs-fab-filter-open"), filterTrigger.attr("aria-expanded", "true");
                const selected = filterMenu.find('[aria-checked="true"]');
                return void (selected.length ? selected.first() : filterMenu.find(".jhs-mobile-filter-option").first()).trigger("focus");
            }
            if ("sort" === action) {
                e.stopPropagation();
                if (sortTrigger.attr("aria-disabled") === "true") return;
                 menu.addClass("jhs-fab-sort-open"), sortTrigger.attr("aria-expanded", "true");
                const selected = sortMenu.find('[aria-checked="true"]');
                return void (selected.length ? selected.first() : sortMenu.find(".jhs-mobile-sort-option").first()).trigger("focus");
            }
            closeMenu(!0);
            void this.handleAction(action).catch((error => this.services.logger.error(`移动端操作 ${action || "unknown"} 失败`, error)));
        });
    }
    /** @param {unknown} action */
    async handleAction(action) {
        switch (action) {
            case "privacy": await this.privacyActions?.toggle(); break;
            case "privacyConfigure": await this.privacyActions?.configure(); break;
            case "mediaConfigure": await this.mediaActions?.configure(); break;
            // 列表页操作
            case "check":
                await this.capabilities.listActions?.openWaitCheck?.();
                break;
            case "newVideo":
                await this.openNewVideo?.();
                break;
            case "blacklist":
                await this.blacklist?.open();
                break;
            case "history":
                await this.history?.open();
                break;
            case "sort":
                break;
            // 详情页操作
            case "filter":
                this.jquery("#filterBtn").length && this.jquery("#filterBtn").click();
                break;
            case "fav":
                this.jquery("#favoriteBtn").length && this.jquery("#favoriteBtn").click();
                break;
            case "down":
                this.jquery("#hasDownBtn").length && this.jquery("#hasDownBtn").click();
                break;
            case "watch":
                this.jquery("#hasWatchBtn").length && this.jquery("#hasWatchBtn").click();
                break;
            case "magnetFilter":
                this.jquery("#enable-magnets-filter").length && this.jquery("#enable-magnets-filter").click();
                break;
            case "magnet":
                this.jquery("#magnetSearchBtn").length && this.jquery("#magnetSearchBtn").click();
                break;
            case "subtitle":
                this.jquery("#xunLeiSubtitleBtn").length && this.jquery("#xunLeiSubtitleBtn").click();
                break;
            // 通用
            case "setting":
                await this.capabilities.settings?.openQuickSetting();
                break;
            case "stats":
                await this.capabilities.openStats?.();
                break;
            case "logger":
                this.services.logger.openDialog?.();
                break;
        }
    }
}
