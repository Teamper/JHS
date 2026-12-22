// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import jquery from "jquery";
import { computeFabBandTop, computeFabMaxDodge, computeFabPlacement, hitsFabBox } from "../src/features/system/fab-placement.js";
import { ResponsiveShellController } from "../src/features/system/responsive-shell-controller.js";

const RIGHT_RECT = { left: 314, right: 370, top: 764, bottom: 820 };
const LEFT_RECT = { left: 20, right: 76, top: 764, bottom: 820 };

describe("pure FAB placement algorithm", () => {
    it("computes box overlap with padding accurately", () => {
        const slot = { left: 100, right: 150, top: 200, bottom: 250 };
        expect(hitsFabBox({ left: 150, right: 200, top: 200, bottom: 250 }, slot, 0)).toBe(false);
        expect(hitsFabBox({ left: 150, right: 200, top: 200, bottom: 250 }, slot, 1)).toBe(true);
        expect(hitsFabBox({ left: 162, right: 200, top: 200, bottom: 250 }, slot, 12)).toBe(false);
    });

    it("keeps right dock at 0 dodge when clear", () => {
        expect(computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles: [],
            restBottom: 820,
            maxDodge: 400,
            currentDock: "right",
            currentDodgeOffset: 0,
        })).toEqual({ dock: "right", dodgeOffset: 0 });
    });

    it("switches to left when right is blocked and left is free", () => {
        expect(computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles: [{ left: 300, right: 360, top: 770, bottom: 810 }],
            restBottom: 820,
            maxDodge: 400,
            currentDock: "right",
            currentDodgeOffset: 0,
        })).toEqual({ dock: "left", dodgeOffset: 0 });
    });

    it("applies hysteresis padding between resting side and returning side", () => {
        // Obstacle sits 8px left of right slot: inside switchPad (12) but outside restingPad (4)
        const obstacle = { left: 260, right: 306, top: 770, bottom: 810 };
        expect(computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles: [obstacle],
            restBottom: 820,
            maxDodge: 400,
            currentDock: "right",
            currentDodgeOffset: 0,
        })).toEqual({ dock: "right", dodgeOffset: 0 });

        expect(computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles: [obstacle],
            restBottom: 820,
            maxDodge: 400,
            currentDock: "left",
            currentDodgeOffset: 0,
        })).toEqual({ dock: "left", dodgeOffset: 0 });
    });

    it("dodges vertically on right when both sides are blocked", () => {
        const result = computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles: [
                { left: 300, right: 375, top: 780, bottom: 815 },
                { left: 10, right: 80, top: 780, bottom: 815 },
            ],
            restBottom: 820,
            maxDodge: 400,
            currentDock: "right",
            currentDodgeOffset: 0,
        });
        expect(result).toEqual({ dock: "right", dodgeOffset: 52 });
    });

    it("falls back to left vertical dodge when right column is blocked past maxDodge", () => {
        const obstacles = [
            { left: 300, right: 375, top: 780, bottom: 815 },
            { left: 300, right: 375, top: 700, bottom: 750 },
            { left: 300, right: 375, top: 610, bottom: 670 },
            { left: 10, right: 80, top: 780, bottom: 815 },
        ];
        const result = computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles,
            restBottom: 820,
            maxDodge: 180,
            currentDock: "right",
            currentDodgeOffset: 0,
        });
        expect(result).toEqual({ dock: "left", dodgeOffset: 52 });
    });

    it("preserves current dock at 0 dodge when both columns are unresolvable or dodge is locked", () => {
        const obstacles = [
            { left: 300, right: 375, top: 780, bottom: 815 },
            { left: 10, right: 80, top: 780, bottom: 815 },
        ];
        expect(computeFabPlacement({
            rightRect: RIGHT_RECT,
            leftRect: LEFT_RECT,
            obstacles,
            restBottom: 820,
            maxDodge: 0,
            currentDock: "left",
            currentDodgeOffset: 0,
        })).toEqual({ dock: "left", dodgeOffset: 0 });
    });

    it("respects safeBottom, landscape viewport height, batch progress lock, and bandTop scaling", () => {
        expect(computeFabMaxDodge({ viewportHeight: 844, restBottom: 820, size: 56, safeBottom: 0, hasBatchProgress: true })).toBe(0);
        const portraitMax = computeFabMaxDodge({ viewportHeight: 844, restBottom: 820, size: 56, safeBottom: 0, hasBatchProgress: false });
        const safeAreaMax = computeFabMaxDodge({ viewportHeight: 844, restBottom: 786, size: 56, safeBottom: 34, hasBatchProgress: false });
        const landscapeMax = computeFabMaxDodge({ viewportHeight: 390, restBottom: 366, size: 56, safeBottom: 0, hasBatchProgress: false });
        expect(safeAreaMax).toBeLessThan(portraitMax);
        expect(landscapeMax).toBeLessThan(portraitMax);
        expect(landscapeMax).toBe(390 - 108 - Math.floor(390 * 0.35));

        expect(computeFabBandTop({ restBottom: 820, size: 56, currentDodgeOffset: 0 })).toBe(564);
        expect(computeFabBandTop({ restBottom: 820, size: 56, currentDodgeOffset: 220 })).toBe(484);
    });
});

describe("ResponsiveShellController placement fallback and disposal", () => {
    it("falls back cleanly without IntersectionObserver or MutationObserver and ignores callbacks after stop", () => {
        const prevIO = window.IntersectionObserver;
        const prevMO = window.MutationObserver;
        const prevRaf = window.requestAnimationFrame;
        const prevCancelRaf = window.cancelAnimationFrame;
        const prevInnerWidth = window.innerWidth;
        const prevInnerHeight = window.innerHeight;
        Object.defineProperty(window, "IntersectionObserver", { value: undefined, configurable: true });
        Object.defineProperty(window, "MutationObserver", { value: undefined, configurable: true });
        Object.defineProperty(window, "requestAnimationFrame", { value: undefined, configurable: true });
        Object.defineProperty(window, "cancelAnimationFrame", { value: undefined, configurable: true });
        Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
        Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
        const timerSpy = vi.spyOn(window, "setTimeout");
        const clearSpy = vi.spyOn(window, "clearTimeout");

        const controller = new ResponsiveShellController({
            jquery,
            window,
            document,
            profile: { current: () => "compact" },
            settings: { snapshot: () => ({ sortMethod: "default" }) },
            host: {},
            state: {},
            logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
            notifications: { error: vi.fn() },
            capabilities: {},
        });

        try {
            controller.mountBottomBar();
            const fab = document.getElementById("jhs-fab");
            expect(fab).toBeTruthy();
            window.dispatchEvent(new Event("scroll"));
            expect(timerSpy).toHaveBeenCalled();
            controller.stopFabPlacement();
            expect(clearSpy).toHaveBeenCalled();
            expect(controller._scheduleFabPlacement).toBeNull();
        } finally {
            controller.dispose();
            document.body.innerHTML = "";
            timerSpy.mockRestore();
            clearSpy.mockRestore();
            Object.defineProperty(window, "IntersectionObserver", { value: prevIO, configurable: true });
            Object.defineProperty(window, "MutationObserver", { value: prevMO, configurable: true });
            Object.defineProperty(window, "requestAnimationFrame", { value: prevRaf, configurable: true });
            Object.defineProperty(window, "cancelAnimationFrame", { value: prevCancelRaf, configurable: true });
            Object.defineProperty(window, "innerWidth", { value: prevInnerWidth, configurable: true });
            Object.defineProperty(window, "innerHeight", { value: prevInnerHeight, configurable: true });
        }
    });
});
