// @ts-check

import { readDetailShortcuts, shortcutFromEvent, shortcutMatches } from "./detail-shortcuts.js";
import { safePlay } from "./feature-helpers.js";

const OVERLAYS = '.layui-layer,[role="dialog"],[aria-modal="true"],.viewer-container,.fancybox-container,.bus-preview-modal.is-open,.jhs-quick-setting-sheet,.jhs-owned-popover.is-open,.simple-setting.is-open,.mini-simple-setting.is-open,.jhs-popover.is-open,[role="menu"]:not(.jhs-popover),.loading-container';
const BLOCKING_TOP_SURFACES = ".viewer-container,.loading-container";
const EDITABLE_SELECTOR = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="listbox"],[role="slider"],[role="spinbutton"]';
const INTERACTIVE_SPACE_SELECTOR = 'button,a,[role="button"],[role="link"]';

/** @type {Record<string, string>} */
const KEY_FALLBACK_CODES = {
    " ": "Space",
    m: "KeyM",
    M: "KeyM",
    a: "KeyA",
    A: "KeyA",
    d: "KeyD",
    D: "KeyD",
    w: "KeyW",
    W: "KeyW",
    s: "KeyS",
    S: "KeyS",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
};

/** @param {Element} element */
function isElementVisible(element) {
    if (!element.isConnected || element.closest('[hidden],[inert],[aria-hidden="true"],.layer-anim-close,.viewer-hide')) return false;
    const view = element.ownerDocument.defaultView;
    for (let current = /** @type {Element | null} */ (element); current; current = current.parentElement) {
        const style = view?.getComputedStyle(current);
        if (style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") return false;
    }
    return true;
}

/** @param {Element} element */
function stackingLevel(element) {
    let level = 0;
    const view = element.ownerDocument.defaultView;
    for (let current = /** @type {Element | null} */ (element); current; current = current.parentElement) {
        const style = view?.getComputedStyle(current);
        const z = Number(style?.zIndex || (/** @type {HTMLElement} */ (current).style?.zIndex));
        if (Number.isFinite(z)) level = Math.max(level, z);
    }
    return level;
}

/** @param {HTMLVideoElement} video */
function isVideoObscured(video) {
    const doc = video.ownerDocument;
    if (!isElementVisible(video)) return true;
    const owner = video.closest('.layui-layer,[role="dialog"],[aria-modal="true"],.fancybox-container');
    return [...doc.querySelectorAll(OVERLAYS)].some((overlay) => {
        if (overlay === owner || overlay.contains(video) || !isElementVisible(overlay)) return false;
        if (overlay.matches(BLOCKING_TOP_SURFACES)) return true;
        if (!owner || owner.contains(overlay)) return true;
        const difference = stackingLevel(overlay) - stackingLevel(owner);
        return difference > 0 || (difference === 0 && Boolean(owner.compareDocumentPosition(overlay) & 4));
    });
}

/** @param {KeyboardEvent} event */
function resolveKeyCode(event) {
    if (event.code) return event.code;
    return KEY_FALLBACK_CODES[event.key] || "";
}

/** @param {KeyboardEvent} event @param {Document} doc */
function isEditableFocused(event, doc) {
    const nodes = [...(typeof event.composedPath === "function" ? event.composedPath() : [event.target]), doc.activeElement];
    return nodes.some((node) => {
        if (!node || typeof node !== "object" || !("nodeType" in node) || node.nodeType !== 1) return false;
        const element = /** @type {HTMLElement} */ (node);
        return Boolean(element.isContentEditable) || Boolean(element.closest(EDITABLE_SELECTOR));
    });
}

/** @param {KeyboardEvent} event @param {Document} doc */
function isInteractiveSpaceTarget(event, doc) {
    const nodes = [...(typeof event.composedPath === "function" ? event.composedPath() : [event.target]), doc.activeElement];
    return nodes.some((node) => {
        if (!node || typeof node !== "object" || !("nodeType" in node) || node.nodeType !== 1) return false;
        return Boolean(/** @type {Element} */ (node).closest(INTERACTIVE_SPACE_SELECTOR));
    });
}

/** @param {HTMLVideoElement} video @param {number} delta */
function seekRelative(video, delta) {
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const max = Number.isFinite(video.duration) ? video.duration : Infinity;
    const next = Math.max(0, Math.min(max, current + delta));
    try {
        video.currentTime = next;
    } catch { /* Media metadata may not be ready for seeking yet. */ }
}

/** @param {HTMLVideoElement} video @param {number} delta */
function adjustVolume(video, delta) {
    const current = Number.isFinite(video.volume) ? video.volume : 1;
    video.volume = Math.max(0, Math.min(1, Math.round((current + delta) * 10) / 10));
}

const PREVIEW_SHORTCUT_HINT_TEXT = "Space 播放 · M 静音 · ←/→ 5s · ↑/↓ 音量";

/**
 * Mount a lightweight keyboard shortcut hint badge on a preview container.
 * @param {{
 *   scope: import("./lifecycle-scope.js").LifecycleScope,
 *   container: HTMLElement | null | undefined,
 *   document?: Document,
 * }} options
 */
export function mountPreviewShortcutHint({ scope, container, document = globalThis.document }) {
    if (!scope || scope.disposed || !container || !document) return () => {};
    if (container.querySelector(".jhs-preview-hint")) return () => {};
    if (container !== document.body && container !== document.documentElement) container.classList.add("jhs-preview-stage");
    const hint = document.createElement("div");
    hint.className = "jhs-preview-hint";
    hint.tabIndex = 0;
    hint.setAttribute("role", "note");
    hint.setAttribute("aria-label", `快捷键：${PREVIEW_SHORTCUT_HINT_TEXT}`);
    const badge = document.createElement("span");
    badge.className = "jhs-preview-hint__badge";
    badge.textContent = "快捷键";
    const detail = document.createElement("span");
    detail.className = "jhs-preview-hint__detail";
    detail.textContent = PREVIEW_SHORTCUT_HINT_TEXT;
    hint.append(badge, detail);
    container.append(hint);
    return scope.addCleanup(() => hint.remove());
}

/**
 * Bind playback keyboard shortcuts for an active preview video session.
 * @param {{
 *   scope: import("./lifecycle-scope.js").LifecycleScope,
 *   document?: Document,
 *   settings?: { snapshot?: () => Record<string, any> } | null,
 *   getVideo: () => HTMLVideoElement | null | undefined,
 *   getContainer?: (() => HTMLElement | null | undefined) | null,
 *   isActive?: () => boolean,
 * }} options
 */
export function bindPreviewShortcuts({ scope, document = globalThis.document, settings = null, getVideo, getContainer = null, isActive = () => true }) {
    if (!scope || scope.disposed || !document) return () => {};
    /** @type {HTMLElement | null} */
    let osd = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let osdTimer;
    const clearOsd = () => {
        clearTimeout(osdTimer);
        osdTimer = undefined;
        osd?.remove();
        osd = null;
    };
    scope.addCleanup(clearOsd);
    /** @param {HTMLVideoElement} video @param {string} text */
    const showOsd = (video, text) => {
        const host = getContainer?.() ?? video.parentElement;
        if (!host || !host.isConnected) return;
        if (host !== document.body && host !== document.documentElement) host.classList.add("jhs-preview-stage");
        if (!osd || osd.parentElement !== host) {
            osd?.remove();
            osd = document.createElement("div");
            osd.className = "jhs-preview-osd";
            osd.setAttribute("role", "status");
            osd.setAttribute("aria-live", "polite");
            host.append(osd);
        }
        osd.textContent = text;
        osd.classList.add("is-visible");
        clearTimeout(osdTimer);
        osdTimer = setTimeout(() => {
            osd?.classList.remove("is-visible");
        }, 900);
    };
    return scope.listen(document, "keydown", (/** @type {Event} */ rawEvent) => {
        const event = /** @type {KeyboardEvent} */ (rawEvent);
        if (scope.disposed || !isActive()) return;
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
        if (event.ctrlKey || event.altKey || event.metaKey) return;

        const code = resolveKeyCode(event);
        if (!code) return;
        if (event.repeat && (code === "Space" || code === "KeyM")) return;
        if (isEditableFocused(event, document)) return;
        if (code === "Space" && isInteractiveSpaceTarget(event, document)) return;

        const video = getVideo();
        if (!video || !video.isConnected || isVideoObscured(video)) return;

        const detailShortcuts = readDetailShortcuts(settings?.snapshot?.()?.detailShortcuts);
        const pressed = shortcutFromEvent(event) ?? (event.repeat ? { code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey } : null);
        const conflictsWithDetail = Boolean(pressed && Object.values(detailShortcuts).some((shortcut) => shortcutMatches(shortcut, pressed)));
        if (conflictsWithDetail && document.activeElement !== video) return;

        switch (code) {
            case "Space":
                if (video.paused) {
                    void safePlay(video, { context: "预览视频快捷键", notify: false });
                    showOsd(video, "播放");
                } else {
                    video.pause();
                    showOsd(video, "暂停");
                }
                event.preventDefault();
                return;
            case "KeyM":
                video.muted = !video.muted;
                showOsd(video, video.muted ? "已静音" : "取消静音");
                event.preventDefault();
                return;
            case "ArrowLeft":
            case "KeyA":
                seekRelative(video, -5);
                showOsd(video, "快退 5s");
                event.preventDefault();
                return;
            case "ArrowRight":
            case "KeyD":
                seekRelative(video, 5);
                showOsd(video, "快进 5s");
                event.preventDefault();
                return;
            case "ArrowUp":
            case "KeyW":
                adjustVolume(video, 0.1);
                showOsd(video, `音量 ${Math.round(video.volume * 100)}%`);
                event.preventDefault();
                return;
            case "ArrowDown":
            case "KeyS":
                adjustVolume(video, -0.1);
                showOsd(video, `音量 ${Math.round(video.volume * 100)}%`);
                event.preventDefault();
                return;
            default:
                return;
        }
    }, true);
}
