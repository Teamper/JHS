// @ts-check
import { LifecycleScope } from "./lifecycle-scope.js";
import { acquirePageScrollLock } from "./page-scroll-lock.js";
import { dismissActiveTooltip } from "./tooltip-controller.js";
import { ownedPopoverRoots } from "./owned-popover.js";
import { JHS_Z_INDEX } from "./theme.js";

/** @type {WeakMap<Document, Set<{root: HTMLElement, previous: HTMLElement | null}>>} */
const focusOwners = new WeakMap();

/** @typedef {{layerIndex?: number | null, root?: Element | {jquery: string, 0?: Element} | null}} LayerOwner */

/** @param {LayerOwner} [options] @param {Window} [view] */
export function getOwningLayerIndex(options = {}, view = window) {
    /** @param {Element | null | undefined} element */
    const read = element => {
        const match = /^layui-layer(\d+)$/.exec(element?.id ?? "");
        return match ? Number(match[1]) : null;
    };
    if (Number.isInteger(options.layerIndex)) return options.layerIndex ?? null;
    try {
        const index = read(view.frameElement?.closest(".layui-layer"));
        if (index !== null) return index;
    } catch { /* An embedded document may not own the parent layer. */ }
    const root = options.root && "jquery" in options.root ? options.root[0] : options.root;
    return read(root?.closest(".layui-layer"));
}

const sizePresets = { compact: [480, 0], sm: [480, 640], md: [720, 700], lg: [1040, 760], xl: [1320, 860], workspace: [1440, 960] };

/** @param {string} [size] @param {Pick<Window, "innerWidth" | "innerHeight">} [view] @returns {[string, string]} */
export function getDialogArea(size = "md", view = window) {
    const [width, height] = sizePresets[/** @type {keyof typeof sizePresets} */ (size)] ?? sizePresets.md;
    const margin = view.innerWidth <= 768 ? 16 : size === "workspace" ? 32 : 64;
    return [
        `${Math.min(width, Math.max(280, view.innerWidth - margin))}px`,
        size === "form" || size === "compact" ? "auto" : `${Math.max(320, Math.min(height, view.innerHeight - margin))}px`,
    ];
}

/** @param {Document | undefined} [doc] */
export function nextDialogZIndex(doc = globalThis.document) {
    let next = JHS_Z_INDEX.layer;
    for (const layer of doc?.querySelectorAll(".layui-layer") ?? []) {
        const z = Number(/** @type {HTMLElement} */ (layer).style.zIndex || doc?.defaultView?.getComputedStyle(layer).zIndex);
        if (z >= next && z < JHS_Z_INDEX.dialogHoverPreview) next = z + 2;
    }
    return Math.min(next, JHS_Z_INDEX.dialogHoverPreview - 2);
}

/** @param {Element} node */
function visible(node) {
    if (!node.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"],.layer-anim-close,.viewer-hide')) return false;
    const view = node.ownerDocument.defaultView;
    for (let element = /** @type {Element | null} */ (node); element; element = element.parentElement) {
        const style = view?.getComputedStyle(element);
        if (style?.display === "none" || style?.visibility === "hidden") return false;
    }
    return true;
}

const blockingSurfaces = ".viewer-container,.fancybox-container.fancybox-is-open,.loading-container";

/** @param {HTMLElement} root */
export function hasHigherOverlay(root) {
    const doc = root.ownerDocument, view = doc.defaultView;
    const z = Number(view?.getComputedStyle(root).zIndex || root.style.zIndex) || 0;
    return [...doc.querySelectorAll(`.layui-layer,.jhs-quick-setting-sheet,${blockingSurfaces}`)].some(element => {
        if (element === root || element.contains(root) || !visible(element)) return false;
        if (element.matches(blockingSurfaces)) return true;
        const layerZ = Number(view?.getComputedStyle(element).zIndex) || 0;
        return layerZ > z || layerZ === z && Boolean(root.compareDocumentPosition(element) & 4);
    });
}

/** The settings surface can supply a caller-owned initial control. @param {HTMLElement} container @param {HTMLElement | string | null} [initialFocus] */
export function trapDialogFocus(container, initialFocus = null) {
    return bindDialogFocus(container, initialFocus);
}

/** Limit focus to the top owned dialog and its portal children. @param {HTMLElement} root @param {HTMLElement | string | null | undefined} initialFocus */
function bindDialogFocus(root, initialFocus) {
    const doc = root.ownerDocument;
    const owners = focusOwners.get(doc) || new Set();
    focusOwners.set(doc, owners);
    const owner = { root, previous: /** @type {HTMLElement | null} */ (doc.activeElement) };
    owners.add(owner);
    let disposed = false;
    const blocked = () => hasHigherOverlay(root);
    const contains = (/** @type {Node | null} */ node) => Boolean(node && (root.contains(node) || ownedPopoverRoots(root).some(portal => portal.contains(node))));
    const items = () => [root, ...ownedPopoverRoots(root)].flatMap(node => [...node.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),iframe,[tabindex]:not([tabindex="-1"])')]).map(node => /** @type {HTMLElement} */ (node)).filter(node => visible(node) && node.getAttribute('aria-disabled') !== 'true');
    const focusFirst = () => {
        const list = items(), requested = typeof initialFocus === "string" ? root.querySelector(initialFocus) : initialFocus;
        const target = requested && list.includes(/** @type {HTMLElement} */ (requested))
            ? requested : list.find(item => item.offsetParent !== null || item.getClientRects().length) || list[0] || root;
        /** @type {HTMLElement} */ (target).focus({ preventScroll: true });
    };
    const keydown = (/** @type {KeyboardEvent} */ event) => {
        if (disposed || event.key !== "Tab" || event.defaultPrevented || !visible(root) || blocked()) return;
        const list = items(), current = /** @type {HTMLElement | null} */ (doc.activeElement);
        if (!list.length) { event.preventDefault(); root.focus({ preventScroll: true }); return; }
        if (!contains(current) || event.shiftKey && current === list[0] || !event.shiftKey && current === list[list.length - 1]) {
            event.preventDefault();
            (event.shiftKey ? list[list.length - 1] : list[0]).focus({ preventScroll: true });
        }
    };
    const focusin = (/** @type {FocusEvent} */ event) => {
        if (!disposed && visible(root) && !blocked() && !contains(/** @type {Node | null} */ (event.target))) focusFirst();
    };
    root.setAttribute('tabindex', '-1');
    doc.addEventListener('keydown', keydown, true);
    doc.addEventListener('focusin', focusin, true);
    queueMicrotask(() => { if (!disposed && visible(root) && !blocked()) focusFirst(); });
    return () => {
        if (disposed) return;
        disposed = true;
        doc.removeEventListener('keydown', keydown, true);
        doc.removeEventListener('focusin', focusin, true);
        owners.delete(owner);
        for (const nested of owners) if (nested.previous && root.contains(nested.previous)) nested.previous = owner.previous;
        const active = doc.activeElement;
        if ((!active || active === doc.body || root.contains(active)) && owner.previous && visible(owner.previous) && !blocked()) owner.previous.focus({ preventScroll: true });
    };
}

/** @type {WeakMap<HTMLElement, () => void>} */
const buttonBindings = new WeakMap();

/** Enhance vendor anchors once, including bootstrap-free confirmation callers. @param {HTMLElement} root */
export function enhanceDialogButtons(root) {
    const existing = buttonBindings.get(root);
    if (existing) return existing;
    const selector = ".layui-layer-btn > a, .layui-layer-setwin .layui-layer-close";
    for (const button of root.querySelectorAll(selector)) {
        button.setAttribute("role", "button");
        button.setAttribute("tabindex", "0");
        if (button.matches(".layui-layer-close")) button.setAttribute("aria-label", "关闭弹窗");
    }
    const keydown = (/** @type {KeyboardEvent} */ event) => {
        const button = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (event.target)?.closest?.(selector));
        if (!button || !root.contains(button) || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        if (button.getAttribute("aria-disabled") !== "true" && !button.hasAttribute("disabled")) button.click();
    };
    root.addEventListener("keydown", keydown);
    let disposed = false;
    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        root.removeEventListener("keydown", keydown);
        buttonBindings.delete(root);
    };
    buttonBindings.set(root, cleanup);
    return cleanup;
}

const prepared = new WeakSet();
/** @type {WeakMap<Function, (element: HTMLElement, id: number) => boolean>} */
const shellMounts = new WeakMap();

/** Mount the iframe shell before its remote document finishes loading. @param {Record<string, any>} options @param {number} id @param {Document} doc */
export function mountPendingDialogShell(options, id, doc) {
    const root = doc.getElementById(`layui-layer${id}`);
    return Boolean(root && shellMounts.get(options.success)?.(root, id));
}

/** 消费内部 UI 配置，保留 vendor 回调、返回值和关闭策略。 */
/** @param {Record<string, any>} options @param {{getDialogArea?: (size: string) => string[]}} [utils] */
export function prepareDialogOptions(options = {}, utils = {}) {
    if (prepared.has(options) || prepared.has(options.success)) return options;
    const { ui, ...vendor } = options;
    vendor.zIndex ??= nextDialogZIndex();
    const lockScroll = vendor.scrollbar === false;
    if (lockScroll) vendor.scrollbar = true;
    const body = ["scroll", "table", "media"].includes(ui?.body) ? ui.body : "scroll";
    if (ui?.size && utils.getDialogArea) vendor.area = utils.getDialogArea(ui.size);
    /** @type {LifecycleScope | undefined} */
    let scope;
    /** @type {HTMLElement | undefined} */
    let ownedRoot;
    let ended = false;
    const success = vendor.success, end = vendor.end;
    const mount = function(/** @type {any} */ element, /** @type {number} */ id) {
        const root = element?.nodeType === 1 ? element : element?.[0] || globalThis.document?.getElementById(`layui-layer${id}`);
        if (ended || root && !root.isConnected) return false;
        // Layer can call success on every iframe load; one root owns one lock/listener scope.
        if (root?.classList && root !== ownedRoot) {
            scope?.dispose();
            ownedRoot = root;
            dismissActiveTooltip(root.ownerDocument);
            root.classList.add("jhs-dialog", "jhs-ui");
            root.dataset.jhsDialogBody = body;
            root.setAttribute("role", "dialog");
            root.setAttribute("aria-modal", "true");
            const title = root.querySelector(".layui-layer-title");
            if (title?.textContent?.trim()) {
                title.id ||= `jhs-dialog-title-${id}`;
                root.setAttribute("aria-labelledby", title.id);
            } else if (!root.hasAttribute("aria-label")) root.setAttribute("aria-label", typeof vendor.title === "string" ? vendor.title : "弹窗");
            scope = new LifecycleScope(`dialog-shell-${id}`);
            const ownerScope = scope, view = root.ownerDocument.defaultView;
            if (root.parentElement && view?.MutationObserver) {
                const observer = new view.MutationObserver(() => {
                    if (root.isConnected) return;
                    try { ui?.onDetach?.(); }
                    finally { ownerScope.dispose(); }
                });
                observer.observe(root.parentElement, {childList:true});
                ownerScope.ownObserver(observer);
            }
            scope.addCleanup(() => dismissActiveTooltip(root.ownerDocument, root));
            if (lockScroll) scope.addCleanup(acquirePageScrollLock(root));
            scope.addCleanup(enhanceDialogButtons(root));
            if (ui?.focus !== "caller" && (Number(vendor.type) !== 2 || ui?.initialFocus)) {
                if (Number(vendor.type) === 2) {
                    // Key events inside an iframe do not bubble. Keep a parent control before it for reverse Tab.
                    const closeBar = root.querySelector(".layui-layer-setwin");
                    if (closeBar) root.querySelector(".layui-layer-content")?.before(closeBar);
                }
                scope.addCleanup(bindDialogFocus(root, ui?.initialFocus));
            }
            const resize = () => {
                const viewportWidth = root.ownerDocument.documentElement.clientWidth || view?.innerWidth || 0;
                const viewportHeight = root.ownerDocument.documentElement.clientHeight || view?.innerHeight || 0;
                if (ui?.size && utils.getDialogArea) {
                    const [width, height] = utils.getDialogArea(ui.size);
                    Object.assign(root.style, { width, height });
                    const content = root.querySelector(".layui-layer-content"), frame = root.querySelector("iframe");
                    if (content && height === "auto") content.style.height = "";
                    else if (frame && content && height !== "auto") {
                        const titleHeight = root.querySelector(".layui-layer-title")?.getBoundingClientRect().height || 0;
                        const footerHeight = root.querySelector(".layui-layer-btn")?.getBoundingClientRect().height || 0;
                        content.style.height = `${Math.max(0, parseFloat(height) - titleHeight - footerHeight)}px`;
                        frame.style.height = content.style.height;
                    }
                }
                root.style.maxWidth = `${Math.max(0, viewportWidth - 16)}px`;
                root.style.maxHeight = `${Math.max(0, viewportHeight - 16)}px`;
                const rect = root.getBoundingClientRect();
                root.classList.toggle("jhs-dialog--sheet", viewportWidth <= 768);
                // 使用当前位置的偏移量，兼容宿主通过 transform 居中的外壳。
                if (ui?.size || rect.right > viewportWidth - 8 || rect.left < 8) root.style.left = `${root.offsetLeft + Math.max(8, (viewportWidth - rect.width) / 2) - rect.left}px`;
                if (ui?.size || rect.bottom > viewportHeight - 8 || rect.top < 8) root.style.top = `${root.offsetTop + Math.max(8, (viewportHeight - rect.height) / 2) - rect.top}px`;
            };
            if (view) scope.listen(view, "resize", resize);
            if ((ui?.size === "form" || ui?.size === "compact") && view?.ResizeObserver) {
                const observer = new view.ResizeObserver(resize);
                observer.observe(root);
                scope.ownObserver(observer);
            }
            resize();
        }
        return true;
    };
    vendor.success = function(/** @type {any} */ element, /** @type {number} */ id) {
        if (!mount(element, id)) return;
        try { return success?.call(this, element, id); }
        catch (error) { scope?.dispose(); throw error; }
    };
    shellMounts.set(vendor.success, mount);
    for (const key of ["btn2", "btn3", "btn4"]) {
        const handler = vendor[key];
        if (typeof handler !== "function") continue;
        vendor[key] = function(/** @type {any[]} */ ...args) {
            const result = handler.apply(this, args);
            if (result && typeof result.then === "function") { void result.catch((/** @type {unknown} */ error) => queueMicrotask(() => { throw error; })); return false; }
            return result;
        };
    }
    vendor.end = function(/** @type {any[]} */ ...args) {
        ended = true;
        scope?.dispose();
        return end?.apply(this, args);
    };
    prepared.add(vendor);
    prepared.add(vendor.success);
    return vendor;
}

/** @param {import("../contracts/ports.js").DialogPort} dialog @param {LifecycleScope} scope @param {HTMLButtonElement} trigger @param {string} message @param {() => void} remove */
export function confirmRemoval(dialog, scope, trigger, message, remove) {
    if (scope.disposed || trigger.disabled) return;
    trigger.disabled = true;
    trigger.setAttribute("aria-busy", "true");
    let id = /** @type {number | null} */ (null), closed = false;
    const release = scope.addCleanup(() => {
        closed = true;
        trigger.disabled = false;
        trigger.removeAttribute("aria-busy");
        if (id !== null) dialog.close(id);
    });
    const end = () => { id = null; release(); };
    try {
        id = dialog.confirm(message, {
            confirmText: "删除", cancelText: "取消", tone: "danger", end,
        }, index => {
            if (closed || scope.disposed) return;
            end();
            dialog.close(index);
            if (!scope.disposed) remove();
        });
    } catch (error) {
        end();
        throw error;
    }
}

/** Attach the workspace lifetime to one dialog. The Layer adapter owns Escape and the shell observer.
 * @param {Pick<import("../contracts/ports.js").DialogPort, "open" | "close">} dialog @param {LifecycleScope} scope
 * @param {Record<string, any> & {root?: {remove: () => unknown}}} options */
export function openOwnedDialog(dialog, scope, options) {
    scope.assertActive();
    const { root, success, end, ui, ...layerOptions } = options;
    let ownedRoot = root;
    /** @type {number | undefined} */ let id;
    /** @type {ReturnType<typeof setTimeout> | undefined} */ let closeTimer;
    let closed = false;
    const removeRoot = () => {
        clearTimeout(closeTimer);
        const content = ownedRoot;
        ownedRoot = undefined;
        content?.remove();
    };
    const dispose = () => {
        try { scope.dispose(); } finally { removeRoot(); }
    };
    /** @this {unknown} @param {unknown[]} args */
    function finish(...args) {
        if (closed) return;
        closed = true;
        try { return end?.apply(this, args); }
        finally { dispose(); }
    }
    scope.addCleanup(() => {
        if (closed) return;
        try { if (id !== undefined) dialog.close(id); }
        catch (error) { try { removeRoot(); } finally { throw error; } }
        const content = layerOptions.content;
        const layer = ownedRoot && id !== undefined && content?.jquery && content[0]?.closest(`#layui-layer${id}`);
        if (!layer) return removeRoot();
        // Layer 1.0.9 unwraps object content on its close timer, up to 200ms after close().
        closeTimer = setTimeout(() => { try { removeRoot(); } finally { layer.remove(); } }, 200);
    });
    try {
        id = dialog.open({
            ...layerOptions,
            ui: { ...ui, onDetach(/** @type {unknown[]} */ ...args) {
                if (closed) return;
                try { return ui?.onDetach?.apply(this, args); }
                finally { finish.apply(this, args); }
            } },
            end: finish,
            success(/** @type {unknown} */ element, /** @type {number} */ layerId) { id = layerId; if (!closed && !scope.disposed) return success?.call(this, element, layerId); },
        });
        return id;
    } catch (error) {
        closed = true;
        try { dispose(); } finally { throw error; }
    }
}
