import { describe, expect, it, vi } from "vitest";
import { LayerDialogAdapter } from "../src/platform/userscript/layer-dialog-adapter.js";
import { JHS_Z_INDEX } from "../src/core/theme.js";
import { JSDOM } from "jsdom";

describe("dialog service", () => {
    it("keeps the image viewer above ordinary Layer dialogs", () => {
        expect(JHS_Z_INDEX.viewer).toBeGreaterThan(JHS_Z_INDEX.layer);
        expect(JHS_Z_INDEX.loading).toBeGreaterThan(JHS_Z_INDEX.viewer);
        expect(JHS_Z_INDEX.debug).toBeGreaterThan(JHS_Z_INDEX.loading);
        expect(JHS_Z_INDEX.toast).toBeGreaterThan(JHS_Z_INDEX.loading);
        expect(JHS_Z_INDEX.tooltip).toBeGreaterThan(JHS_Z_INDEX.toast);
    });

    it("keeps six successive Layer dialogs below the feedback tiers", () => {
        const dom = new JSDOM("");
        const document = dom.window.document;
        vi.stubGlobal("document", document);
        try {
            const zIndices = [];
            const service = new LayerDialogAdapter({ open: ({ zIndex }) => {
                const dialog = document.createElement("div");
                dialog.className = "layui-layer";
                dialog.style.zIndex = String(zIndex);
                document.body.append(dialog);
                zIndices.push(zIndex);
                return zIndices.length;
            } });
            for (let layer = 0; layer < 6; layer++) service.open({});
            expect(zIndices[0]).toBe(JHS_Z_INDEX.layer);
            expect(zIndices.every((value, index) => !index || value > zIndices[index - 1])).toBe(true);
            expect(zIndices.at(-1)).toBeLessThan(JHS_Z_INDEX.viewer);
        } finally { vi.unstubAllGlobals(); dom.window.close(); }
    });

    it("keeps the hover preview below modal dialogs but above host chrome", () => {
        expect(JHS_Z_INDEX.hoverPreview).toBeGreaterThan(JHS_Z_INDEX.hostTopbar);
        expect(JHS_Z_INDEX.modal).toBeGreaterThan(JHS_Z_INDEX.hoverPreview);
    });

    it("forwards open, close, confirm and alert through the DialogPort", () => {
        const layer = {
            open: vi.fn(() => 1), close: vi.fn(), confirm: vi.fn(() => 2), alert: vi.fn(() => 3),
        };
        const service = new LayerDialogAdapter(layer), yes = vi.fn();
        expect(service.open({ title: "dialog" })).toBe(1);
        service.close(1);
        expect(service.confirm("confirm", { icon: 3 }, yes)).toBe(2);
        expect(service.alert("done")).toBe(3);
        expect(layer.close).toHaveBeenCalledWith(1);
        expect(layer.open).toHaveBeenCalledWith(expect.objectContaining({ title: "dialog", zIndex: JHS_Z_INDEX.layer, success: expect.any(Function), end: expect.any(Function) }));
        const [, confirmOptions, onCancel, onConfirm] = layer.confirm.mock.calls[0];
        expect(confirmOptions).toMatchObject({ icon: 3, zIndex: JHS_Z_INDEX.layer, skin: "jhs-confirm-actions", btn: ["取消", "确定"] });
        expect(onConfirm).toBe(yes);
        expect(typeof onCancel).toBe("function");
        expect(layer.alert).toHaveBeenCalledWith("done", expect.objectContaining({ zIndex: JHS_Z_INDEX.layer, success: expect.any(Function), end: expect.any(Function) }));
    });

    it("supports an explicit ui: false opt-out and preserves caller z-index", () => {
        const layer = { open: vi.fn(() => 1), close: vi.fn(), confirm: vi.fn(), alert: vi.fn() };
        const service = new LayerDialogAdapter(layer);
        service.open({ zIndex: 42, ui: false });
        expect(layer.open).toHaveBeenCalledWith({ zIndex: 42 });
    });
});
