// @ts-check

/** @typedef {{ left: number, right: number, top: number, bottom: number }} FabRect */

/**
 * Check whether two axis-aligned rectangles overlap when `slot` is expanded by `pad` pixels.
 * @param {FabRect} box
 * @param {FabRect} slot
 * @param {number} pad
 */
export function hitsFabBox(box, slot, pad = 0) {
    return !(box.right <= slot.left - pad || box.left >= slot.right + pad || box.bottom <= slot.top - pad || box.top >= slot.bottom + pad);
}

/**
 * Compute the maximum vertical dodge offset allowed while keeping menu space and viewport margin.
 * @param {{
 *   viewportHeight: number,
 *   restBottom: number,
 *   size: number,
 *   safeBottom: number,
 *   hasBatchProgress: boolean,
 *   menuBaseInset?: number,
 *   minMenuSpaceCap?: number,
 *   minMenuSpaceRatio?: number,
 *   topMargin?: number,
 * }} input
 */
export function computeFabMaxDodge({
    viewportHeight,
    restBottom,
    size,
    safeBottom,
    hasBatchProgress,
    menuBaseInset = 108,
    minMenuSpaceCap = 180,
    minMenuSpaceRatio = 0.35,
    topMargin = 12,
}) {
    if (hasBatchProgress) return 0;
    const minMenuSpace = Math.min(minMenuSpaceCap, Math.floor(viewportHeight * minMenuSpaceRatio));
    const maxMenuDodge = Math.max(0, Math.floor(viewportHeight - menuBaseInset - safeBottom - minMenuSpace));
    return Math.min(maxMenuDodge, Math.max(0, Math.floor(restBottom - size - topMargin)));
}

/**
 * Compute the upper viewport Y boundary of the obstacle scan band.
 * @param {{ restBottom: number, size: number, currentDodgeOffset: number, minBand?: number, dodgeMargin?: number }} input
 */
export function computeFabBandTop({ restBottom, size, currentDodgeOffset, minBand = 200, dodgeMargin = 60 }) {
    return restBottom - size - Math.max(minBand, currentDodgeOffset + dodgeMargin);
}

/**
 * Pure FAB placement algorithm.
 * Given left/right resting slots, visible obstacle rectangles, safe-area bounds,
 * previous dock/dodge state, and spacing constants, returns the next dock side
 * and vertical dodge offset without touching the DOM.
 *
 * @param {{
 *   rightRect: FabRect,
 *   leftRect: FabRect,
 *   obstacles: readonly FabRect[],
 *   restBottom: number,
 *   maxDodge: number,
 *   currentDock: "right" | "left",
 *   currentDodgeOffset: number,
 *   restingPad?: number,
 *   switchPad?: number,
 *   dodgePad?: number,
 *   dodgeGap?: number,
 *   maxDodgeSteps?: number,
 * }} input
 * @returns {{ dock: "right" | "left", dodgeOffset: number }}
 */
export function computeFabPlacement({
    rightRect,
    leftRect,
    obstacles,
    restBottom,
    maxDodge,
    currentDock,
    currentDodgeOffset,
    restingPad = 4,
    switchPad = 12,
    dodgePad = 4,
    dodgeGap = 12,
    maxDodgeSteps = 6,
}) {
    const overlaps = (/** @type {FabRect} */ slot, /** @type {number} */ pad) =>
        obstacles.some(box => hitsFabBox(box, slot, pad));

    const homePad = currentDock === "right" && currentDodgeOffset === 0 ? restingPad : switchPad;
    if (!overlaps(rightRect, homePad)) {
        return { dock: "right", dodgeOffset: 0 };
    }

    const leftPad = currentDock === "left" && currentDodgeOffset === 0 ? restingPad : switchPad;
    if (!overlaps(leftRect, leftPad)) {
        return { dock: "left", dodgeOffset: 0 };
    }

    if (maxDodge > 0) {
        const findVerticalDodge = (/** @type {FabRect} */ base) => {
            let dodge = 0;
            for (let step = 0; step < maxDodgeSteps; step++) {
                const candidate = { left: base.left, right: base.right, top: base.top - dodge, bottom: base.bottom - dodge };
                const hit = obstacles.filter(box => hitsFabBox(box, candidate, dodgePad));
                if (!hit.length) return dodge;
                const highestTop = Math.min(...hit.map(box => box.top));
                const nextDodge = Math.ceil(restBottom - highestTop + dodgeGap);
                if (nextDodge <= dodge || nextDodge > maxDodge) return null;
                dodge = nextDodge;
            }
            return null;
        };

        const rightDodge = findVerticalDodge(rightRect);
        if (rightDodge !== null) {
            return { dock: "right", dodgeOffset: rightDodge };
        }
        const leftDodge = findVerticalDodge(leftRect);
        if (leftDodge !== null) {
            return { dock: "left", dodgeOffset: leftDodge };
        }
    }

    return { dock: currentDock === "left" ? "left" : "right", dodgeOffset: 0 };
}
