// @ts-check
import { translationErrorLabel } from "../../core/translation-model.js";

export const TITLE_TRANSLATION_STYLES = `
    .translated-title { margin-top:var(--jhs-space-2); color:inherit; font-size:var(--jhs-font-size-lg); font-weight:var(--jhs-font-weight-normal); line-height:var(--jhs-line-height-ui); }
    .translated-title.is-error { display:flex; align-items:center; flex-wrap:wrap; gap:var(--jhs-space-2); padding:var(--jhs-space-2); border-radius:var(--jhs-radius-sm); color:var(--jhs-danger-text); background:var(--jhs-danger-tint); }
`;

/** @param {Document | Element} root */
export function findTranslationTitle(root) {
    for (const selector of [".origin-title", ".jhs-fc2-original-title", ".current-title", "h1", ".title.is-4", "h3"]) {
        const title = [...root.querySelectorAll(selector)].find(node => {
            if (node.closest("[hidden],[aria-hidden='true']")) return false;
            for (let current = /** @type {Element | null} */ (node); current; current = current.parentElement) {
                const style = current.ownerDocument.defaultView?.getComputedStyle(current);
                if (style?.display === "none" || style?.visibility === "hidden") return false;
            }
            return true;
        });
        if (title) return title;
    }
    return null;
}

/** @param {Element} title @param {HTMLDivElement} [reuse] */
export function titleTranslationNode(title, reuse) {
    const heading = title.closest("h1,h2,h3");
    const afterHeading = heading?.nextElementSibling;
    const node = title.parentElement?.querySelector(":scope > .translated-title")
        || heading?.querySelector(":scope > .translated-title")
        || (afterHeading?.matches(".translated-title") ? afterHeading : null)
        || reuse || title.ownerDocument.createElement("div");
    node.classList.add("translated-title");
    if (title.nextElementSibling !== node) title.after(node);
    return /** @type {HTMLDivElement} */ (node);
}

/** @param {HTMLElement} node @param {unknown} error @param {() => void} retry */
export function showTitleTranslationError(node, error, retry) {
    const label = node.ownerDocument.createElement("span"), button = node.ownerDocument.createElement("button");
    label.className = "jhs-translation-error-message";
    label.textContent = translationErrorLabel(error);
    button.type = "button";
    button.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
    button.textContent = "重试";
    button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); retry(); }, { once: true });
    node.classList.add("is-error");
    node.replaceChildren(label, button);
}

/**
 * @param {{root?: any, carNum?: string, logger?: Pick<Console, "error">, translation: import("../../services/translation-service.js").TranslationService, scope?: import("../../core/lifecycle-scope.js").LifecycleScope, isActive?: () => boolean}} options
 */
export async function renderTranslatedTitle(options) {
    // Double gate: never create DOM or start a network request when the feature
    // is already disabled at call time.
    if (options.isActive && options.isActive() === false) return;
    const jq = /** @type {any} */ (globalThis).$;
    const root = options.root ? jq(options.root) : jq(document);
    const title = findTranslationTitle(root[0]);
    if (!title) return;
    const sourceText = title.textContent?.trim();
    if (!sourceText) throw new TypeError("获取标题失败, 无法进行翻译");
    const node = titleTranslationNode(title), translatedNode = jq(node);
    if (node.hasAttribute("data-jhs-manual-translation")) return;
    translatedNode.removeClass("is-error").attr("aria-busy", "true").text("翻译中…");
    try {
        const request = {cacheAlias:options.carNum,scope:options.scope,automatic:true,canDispatch:options.isActive};
        const result = typeof options.translation.translateDetailed === "function" ? await options.translation.translateDetailed(sourceText,request) : {text:await options.translation.translate(sourceText,request),source:{name:"Google"},usage:{},cacheHit:false};
        if (options.isActive && !options.isActive()) return;
        if (!title.isConnected || !node.isConnected || node.hasAttribute("data-jhs-manual-translation")) return;
        translatedNode.removeAttr("aria-busy").text(result.text);
        translatedNode.next("[data-jhs-fc2-translation-meta]").remove();
    } catch (error) {
        if (options.isActive && !options.isActive()) return;
        if (!title.isConnected || !node.isConnected || node.hasAttribute("data-jhs-manual-translation")) return;
        translatedNode.removeAttr("aria-busy");
        options.logger?.error("翻译失败:", error);
        showTitleTranslationError(translatedNode[0], error, () => {
            void renderTranslatedTitle(options).catch(cause => options.logger?.error("重试翻译失败", cause));
        });
    }
}
