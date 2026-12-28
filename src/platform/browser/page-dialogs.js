// @ts-check
import { getDialogArea, getOwningLayerIndex } from "../../core/dialog-shell.js";
import { createDetailUrl } from "../../core/detail-url.js";
import { getGrantedPageWindow } from "../../core/dom-actions.js";

/** @typedef {import("../../contracts/ports.js").DialogPort} DialogPort */
/** @typedef {import("../../contracts/ports.js").NavigationPort} NavigationPort */
/** @typedef {import("../../core/dialog-shell.js").LayerOwner} LayerOwner */
/** @typedef {Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">} OpenEvent */
/** @typedef {"previous" | "next" | "skip" | "finish"} StepAction */
/** @typedef {{position: number, total: number, signal: AbortSignal, onEnd: (action: StepAction) => unknown}} DialogStep */
/** @typedef {{event?: OpenEvent | null, newTab?: boolean, preview?: boolean, onClose?: () => unknown, step?: DialogStep}} OpenOptions */
/** @typedef {{confirmText?: string, cancelText?: string, tone?: string, skin?: string}} ConfirmOptions */

/** @param {{dialog: DialogPort, navigation: NavigationPort, esc: Pick<import("../../core/dialog-esc-controller.js").DialogEscController, "setupEscClose" | "releaseEscClose">, settings: {snapshot: () => Record<string, unknown>}, isMobileMode: () => boolean, logger: {error?: (...parts: unknown[]) => void}, window?: Window}} options */
export function createPageDialogs({ dialog, navigation, esc, settings, isMobileMode, logger, window: view = window }) {
    // Only the detail's committed action goes through closePage. Escape, × and shade close via Layer.
    /** @type {Map<number, () => void>} */
    const advanceOnCommit = new Map();
    return {
        dialogService: dialog,
        /** @param {string | URL} href @param {string} title @param {boolean} [shadeClose] @param {OpenOptions | OpenEvent | null} [options] */
        openPage(href, title, shadeClose = true, options = null) {
            const navigationOptions = options && ("event" in options || "newTab" in options || "preview" in options || "onClose" in options || "step" in options)
                ? /** @type {OpenOptions} */ (options) : { event: /** @type {OpenEvent | null} */ (options) };
            const event = navigationOptions.event;
            const destination = createDetailUrl(href, view.location.origin, title, navigationOptions.preview);
            if (navigationOptions.newTab || event && (event.ctrlKey || event.metaKey || event.button === 1)) {
                navigation.open(destination, { background: true, newTab: true });
                return;
            }
            if (!/\/(actors|star)\//.test(destination.pathname)) destination.searchParams.set("hideNav", "1");
            const step = navigationOptions.step, caller = view.document.activeElement;
            if (step?.signal.aborted) return false;
            /** @type {number | undefined} */ let index;
            /** @type {StepAction} */ let action = "finish";
            let ended = false, closing = false;
            /** @param {StepAction} next */
            const move = next => {
                if (ended || closing || index === undefined || (next === "previous" && step?.position === 1)) return false;
                closing = true;
                action = next;
                dialog.close(index);
                return false;
            };
            const stop = () => move("finish");
            const end = () => {
                if (ended) return;
                ended = true;
                step?.signal.removeEventListener("abort", stop);
                if (index !== undefined) {
                    advanceOnCommit.delete(index);
                    esc.releaseEscClose(index);
                }
                if (!step && caller?.isConnected && "focus" in caller && typeof caller.focus === "function") caller.focus({ preventScroll: true });
                if (step?.signal.aborted) return;
                if (navigationOptions.onClose) void Promise.resolve().then(navigationOptions.onClose).catch(error => logger.error?.("详情关闭后列表刷新失败", error));
                if (step) void Promise.resolve().then(() => step.onEnd(action)).catch(error => logger.error?.("切换详情失败", error));
            };
            const opened = dialog.open({
                type: 2, ui: { size: "workspace", body: "media", ...(step ? { onDetach: end, initialFocus: "iframe" } : {}) },
                title: step ? `${step.position} / ${step.total}　${title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}` : title,
                ...(step ? {
                    skin: "jhs-confirm-actions", btn: ["上一部", "下一部", "跳过", "结束"],
                    yes: () => move("previous"), btn2: () => move("next"), btn3: () => move("skip"), btn4: stop,
                } : {}),
                content: destination.href, scrollbar: false, shadeClose, area: getDialogArea("workspace", view), isOutAnim: false, anim: -1,
                success(/** @type {unknown} */ _element, /** @type {number} */ id) { if (!ended) { index = id; esc.setupEscClose(id); } },
                end,
            });
            if (step && !ended) {
                index = opened;
                advanceOnCommit.set(opened, () => move("next"));
                step.signal.addEventListener("abort", stop, { once: true });
                const root = view.document.getElementById(`layui-layer${opened}`);
                const previous = root?.querySelector(".layui-layer-btn0");
                if (step.position === 1) {
                    previous?.setAttribute("aria-disabled", "true");
                    previous?.setAttribute("tabindex", "-1");
                }
                root?.querySelector(".layui-layer-btn2")?.setAttribute("title", "从本轮跳过，不修改影片状态");
                root?.querySelector("iframe")?.focus({ preventScroll: true });
            }
        },

        /** @param {LayerOwner} [options] */
        async closePage(options = {}) {
            const snapshot = settings.snapshot();
            const setting = Object.hasOwn(snapshot, "needClosePage") ? snapshot.needClosePage : "yes";
            if (setting !== "yes" && setting !== true) return false;
            const index = getOwningLayerIndex(options, view);
            if (index !== null) {
                const advance = advanceOnCommit.get(index);
                if (advance) { advance(); return true; }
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
