// @ts-check

const actionLabels = new Set(["想看", "看过", "看過", "存入清单", "存入清單", "下载", "下載", "订正", "訂正"]);

/** @param {Element | null} info */
export function locateNativeDetailActions(info) {
    if (!info) return [];
    return [...info.querySelectorAll("a, button")].filter(element =>
        !element.matches(".jhs-btn, [id^='jhs-']") && actionLabels.has(element.textContent.replace(/\s+/g, " ").trim())
    );
}
