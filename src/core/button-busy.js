// @ts-check

/** Claim one asynchronous action until its caller releases the control. @param {HTMLElement | undefined | null} button */
export function acquireButtonBusy(button) {
    if (!button || button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true" || button.getAttribute("aria-busy") === "true") return null;
    const doc = button.ownerDocument, restoreFocus = doc.activeElement === button;
    const previousAriaDisabled = button.getAttribute("aria-disabled");
    button.setAttribute("disabled", "");
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("aria-busy", "true");
    let released = false;
    return () => {
        if (released) return;
        released = true;
        button.removeAttribute("disabled");
        button.removeAttribute("aria-busy");
        if (previousAriaDisabled === null) button.removeAttribute("aria-disabled");
        else button.setAttribute("aria-disabled", previousAriaDisabled);
        if (restoreFocus && button.isConnected && doc.activeElement === doc.body) button.focus({ preventScroll: true });
    };
}
