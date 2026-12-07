// @ts-check
import { getDialogArea, getOwningLayerIndex } from "../../core/dialog-shell.js";
import { createDetailUrl } from "../../core/detail-url.js";
import { getGrantedPageWindow } from "../../core/dom-actions.js";

/** @typedef {import("../../contracts/ports.js").DialogPort} DialogPort */
/** @typedef {import("../../contracts/ports.js").NavigationPort} NavigationPort */
/** @typedef {import("../../core/dialog-shell.js").LayerOwner} LayerOwner */
/** @typedef {Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">} OpenEvent */
/** @typedef {{event?: OpenEvent | null, newTab?: boolean, preview?: boolean, onClose?: () => unknown}} OpenOptions */
/** @typedef {{confirmText?: string, cancelText?: string, tone?: string, skin?: string}} ConfirmOptions */

/** @param {{dialog: DialogPort, navigation: NavigationPort, esc: Pick<import("../../core/dialog-esc-controller.js").DialogEscController, "setupEscClose" | "releaseEscClose">, settings: {snapshot: () => Record<string, unknown>}, isMobileMode: () => boolean, logger: {error?: (...parts: unknown[]) => void}, window?: Window}} options */
export function createPageDialogs({ dialog, navigation, esc, settings, isMobileMode, logger, window: view = window }) {
    return {
        dialogService: dialog,
        /** @param {string | URL} href @param {string} title @param {boolean} [shadeClose] @param {OpenOptions | OpenEvent | null} [options] */
        openPage(href, title, shadeClose = true, options = null) {
            const navigationOptions = options && ("event" in options || "newTab" in options || "preview" in options || "onClose" in options)
                ? /** @type {OpenOptions} */ (options) : { event: /** @type {OpenEvent | null} */ (options) };
            const event = navigationOptions.event;
            const destination = createDetailUrl(href, view.location.origin, title, navigationOptions.preview);
            if (navigationOptions.newTab || event && (event.ctrlKey || event.metaKey || event.button === 1)) {
                navigation.open(destination, { background: true, newTab: true });
                return;
            }
            if (!/\/(actors|star)\//.test(destination.pathname)) destination.searchParams.set("hideNav", "1");
            const caller = view.document.activeElement;
            /** @type {number | undefined} */ let index;
            let ended = false;
            dialog.open({
                type: 2, ui: { size: "workspace", body: "media" },
                title, content: destination.href, scrollbar: false, shadeClose, area: getDialogArea("workspace", view), isOutAnim: false, anim: -1,
                success(/** @type {unknown} */ _element, /** @type {number} */ id) { index = id; esc.setupEscClose(id); },
                end() {
                    if (ended) return;
                    ended = true;
                    if (index !== undefined) esc.releaseEscClose(index);
                    if (caller?.isConnected && "focus" in caller && typeof caller.focus === "function") caller.focus({ preventScroll: true });
                    if (navigationOptions.onClose) void Promise.resolve().then(navigationOptions.onClose).catch(error => logger.error?.("详情关闭后列表刷新失败", error));
                },
            });
        },

        /** @param {LayerOwner} [options] */
        async closePage(options = {}) {
            const snapshot = settings.snapshot();
            const setting = Object.hasOwn(snapshot, "needClosePage") ? snapshot.needClosePage : "yes";
            if (setting !== "yes" && setting !== true) return false;
            const index = getOwningLayerIndex(options, view);
            if (index !== null) {
                if (view.parent && view.parent !== view) {
                    try {
                        const sandbox = getGrantedPageWindow();
                        const parent = /** @type {Window & {utils?: {closePage: (options: LayerOwner) => Promise<boolean>}, layer?: Pick<DialogPort, "close">}} */ (sandbox?.parent ?? view.parent);
                        if (parent.utils?.closePage) return Boolean(await parent.utils.closePage({ layerIndex: index }));
                        if (parent.layer) { parent.layer.close(index); return true; }
                    } catch { /* The parent may belong to another origin. */ }
                }
                dialog.close(index);
            } else view.close();
            return true;
        },

        /** @param {{clientX: number, clientY: number} | null | undefined} position @param {string} message @param {() => unknown} accept @param {(() => unknown) | null} [cancel] @param {ConfirmOptions} [options] */
        q(position, message, accept, cancel, options = {}) {
            /** @type {number | undefined} */ let index;
            let decided = false;
            const onCancel = () => {
                if (decided) return;
                decided = true;
                cancel?.();
            };
            const placed = position && Number.isFinite(position.clientX) && Number.isFinite(position.clientY) && (position.clientX !== 0 || position.clientY !== 0);
            const dialogOptions = {
                title: "提示",
                ui: { initialFocus: ".layui-layer-btn0" }, skin: options.skin, tone: options.tone,
                cancelText: options.cancelText, confirmText: options.confirmText,
                ...(placed && !isMobileMode() ? { offset: [position.clientY - 120, position.clientX - 130] } : {}),
                end: onCancel,
            };
            index = dialog.confirm(message, dialogOptions, id => {
                if (decided) return;
                decided = true;
                try { accept(); } finally { dialog.close(id ?? index); }
            }, onCancel);
        },
    };
}
