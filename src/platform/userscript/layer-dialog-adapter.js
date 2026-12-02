// @ts-check

import { closeOwnedPopover } from "../../core/owned-popover.js";
import { getDialogArea, mountPendingDialogShell, nextDialogZIndex, prepareDialogOptions } from "../../core/dialog-shell.js";

/** Run the shared shell and Escape binding for raw Layer callers, including vendor confirmations.
 * @param {any} layer @param {import("../../core/dialog-esc-controller.js").DialogEscController} esc @param {Document} doc */
export function patchLayerRuntime(layer, esc, doc) {
    const originalClose = layer.close;
    layer.close = function(/** @type {number} */ id) {
        const result = originalClose.call(this, id);
        esc.releaseEscClose(id);
        return result;
    };
    const originalOpen = layer.open;
    layer.open = function(options = {}) {
        const prepared = prepareDialogOptions(options, { getDialogArea });
        const success = prepared.success;
        const id = originalOpen.call(this, { ...prepared, success(/** @type {unknown} */ element, /** @type {number} */ id) {
            if (typeof success === "function") success.call(this, element, id);
            if (doc.getElementById(`layui-layer${id}`)) esc.setupEscClose(id);
        } });
        if (Number(prepared.type) === 2 && mountPendingDialogShell(prepared, id, doc)) esc.setupEscClose(id);
        return id;
    };
}

/** @typedef {import("../../contracts/ports.js").DialogPort} DialogPort */
/** @implements {DialogPort} */
export class LayerDialogAdapter {
    /** @param {{open: (options: Record<string, unknown>) => number, close: (id: number) => void, confirm: (message: string, options: Record<string, unknown>, yes: (id: number) => void, no?: (id: number) => void) => number, alert: (message: string, options?: Record<string, unknown>) => number}} layerRuntime @param {any} [utilities] */
    constructor(layerRuntime, utilities) { this.layer = layerRuntime; this.utilities = utilities; }
    /** @param {Record<string, unknown>} options */
    open(options) { return this.layer.open(this.withDefaultLayer(options)); }
    /** @param {number} id */
    close(id) { this.layer.close(id); }
    /** @param {string} message @param {Record<string, unknown>} options @param {(id: number) => void} yes @param {(id: number) => void} [onCancel] */
    confirm(message, options = {}, yes, onCancel) {
        const { confirmText, cancelText, tone, ...dialogOptions } = options;
        const classes = String(dialogOptions.skin || "").split(/\s+/).filter(Boolean);
        for (const cls of ["jhs-confirm-actions", tone === "danger" ? "jhs-confirm-actions--danger" : ""]) {
            if (cls && !classes.includes(cls)) classes.push(cls);
        }
        return this.layer.confirm(message, this.withDefaultLayer({ ...dialogOptions, skin: classes.join(" "), btn: [ cancelText || "取消", confirmText || "确定" ] }), (id) => { try { onCancel?.(id); } finally { this.layer.close(id); } }, yes);
    }
    /** @param {string} message @param {Record<string, unknown>} [options] */
    alert(message, options) { return this.layer.alert(message, this.withDefaultLayer(options)); }
    /** @param {Record<string, unknown> | undefined} options */
    withDefaultLayer(options = {}) {
        if (typeof document !== "undefined") closeOwnedPopover(document);
        if (options.ui === false) {
            const { ui: _ignored, ...plain } = options;
            plain.zIndex ??= nextDialogZIndex();
            return plain;
        }
        return prepareDialogOptions(options, this.utilities);
    }
}
