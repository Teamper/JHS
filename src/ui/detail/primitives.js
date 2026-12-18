// @ts-check
import { formatUiDateTime } from "../../core/ui-date-time.js";

/** @param {unknown} value @param {(value:Date|string)=>string} [format] */
export function formatPanelDate(value, format = formatUiDateTime) {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? format(value) : "";
    if (typeof value !== "string" && typeof value !== "number") return "";
    const text = String(value).trim();
    if (/^\d+$/.test(text)) {
        if (text.length !== 10 && text.length !== 13) return "";
        return format(new Date(Number(text) * (text.length === 10 ? 1000 : 1)));
    }
    return Number.isFinite(Date.parse(text)) ? format(text) : "";
}

/**
 * 详情面板统一组件基元：FC2 与 hosted 详情共用同一套 loading/empty/error/retry 与 section 结构。
 * 数据 adapter 可以不同，视觉与交互组件不允许各写一套。
 */

/** @param {string} message @param {{ retry?: (() => void) | null, tone?: "neutral" | "error", extraClass?: string, jquery?: (value: any) => any }} [options] */
export function createPanelState(message, { retry = null, tone = "neutral", extraClass = "", jquery } = {}) {
    const jq = jquery ?? /** @type {any} */ (globalThis).$;
    const state = jq('<div class="jhs-panel-state"></div>').attr("role", tone === "error" ? "alert" : "status").text(message);
    if (extraClass) state.addClass(extraClass);
    if ("error" === tone) state.addClass("is-error");
    if (retry) state.append(" ", jq('<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm">重试</button>').on("click", retry));
    return state;
}

/** @param {string} [message] @param {(value: any) => any} [jquery] @param {{ compact?: boolean }} [options] */
export function createPanelLoading(message = "加载中…", jquery, { compact = false } = {}) {
    const jq = jquery ?? /** @type {any} */ (globalThis).$;
    const state = jq('<div class="jhs-panel-state jhs-panel-loading"></div>').attr("role", "status");
    const label = jq('<span class="jhs-panel-loading__label"></span>').text(message);
    const skeleton = jq('<div class="jhs-skeleton-group" aria-hidden="true"></div>');
    const lines = compact ? ["medium"] : ["long", "medium", "short"];
    for (const width of lines) skeleton.append(jq(`<div class="jhs-skeleton jhs-skeleton-line jhs-skeleton-line--${width}"></div>`));
    return state.append(label, skeleton);
}

/** @param {any} result @param {Record<string, any> | null | undefined} settingsSnapshot */
export function isFallbackSource(result, settingsSnapshot) {
    return Boolean(result?.fallbackUsed) || (settingsSnapshot?.enableJavDbApp === "yes" && result?.source === "web");
}

/** @param {{ jquery?: (value: any) => any, onRetryApp: () => void }} options */
export function createPanelSourceStatus({ jquery, onRetryApp }) {
    const jq = jquery ?? /** @type {any} */ (globalThis).$;
    const container = jq('<div class="jhs-panel-source-status" hidden></div>');
    const pill = jq('<span class="jhs-pill jhs-pill--warn">当前：网页源</span>');
    const retryButton = jq('<button type="button" class="jhs-pill jhs-pill--action jhs-panel-retry-app">重试 App</button>');
    retryButton.on("click", (/** @type {Event} */ event) => {
        event.preventDefault();
        event.stopPropagation();
        onRetryApp();
    });
    container.append(pill, retryButton);
    return { container, pill, retryButton };
}

/** @param {string} [message] */
export function createPanelEmpty(message = "暂无内容") {
    return createPanelState(message);
}

/** @param {string} message @param {(() => void) | null} [retry] */
export function createPanelError(message, retry = null) {
    return createPanelState(message, { retry, tone: "error" });
}

/** 统一的详情分区：header（标题 + 动作区）+ content 插槽。 */
/** @param {string} name @param {string} title @param {{ className?: string }} [options] */
export function createDetailSection(name, title, { className = "jhs-detail-section" } = {}) {
    const jq = /** @type {any} */ (globalThis).$;
    const section = jq(`<section class="${className}" data-jhs-section="${name}"></section>`);
    const header = jq('<header class="jhs-detail-section__header"></header>');
    header.append(jq("<h2></h2>").text(title), jq(`<div class="jhs-detail-section__actions" data-jhs-section-actions="${name}"></div>`));
    section.append(header, jq(`<div class="jhs-detail-section__content" data-jhs-slot="${name}"></div>`));
    return section;
}

const DETAIL_PROVIDER_LABELS = Object.freeze({
    javdb: "JavDB",
    "javdb-app": "JavDB App",
    javbus: "JavBus",
    fc2ppvdb: "FC2CMADB",
    fc2content: "FC2 市场",
    av123: "123AV",
    dmm: "DMM",
});

/** @param {unknown} providerId @returns {string} */
export function formatDetailProviderLabel(providerId) {
    if (providerId === null || providerId === undefined) return "";
    const text = String(providerId).trim();
    if (!text) return "";
    const normalized = text.toLowerCase();
    return Object.hasOwn(DETAIL_PROVIDER_LABELS, normalized)
        ? DETAIL_PROVIDER_LABELS[/** @type {keyof typeof DETAIL_PROVIDER_LABELS} */ (normalized)]
        : text;
}

/** @param {unknown} reason @returns {string} */
function formatSourceFallbackReason(reason) {
    if (reason === "VIP_REQUIRED") return "JavDB 需会员权限，已自动回退";
    if (reason === "CF_BLOCKED") return "JavDB 触发验证，已自动回退";
    return "JavDB 暂不可用，已自动回退";
}

/**
 * 构建来源回退状态提示横幅（纯 DOM 文本节点，无 innerHTML）。
 * @param {{
 *   doc?: Document,
 *   sourceId?: string | null,
 *   reason?: string | null,
 *   onRetry?: (() => void) | null,
 *   retryLabel?: string
 * }} [options]
 * @returns {HTMLElement}
 */
export function createSourceFallbackBanner({
    doc = globalThis.document,
    sourceId = "",
    reason = "",
    onRetry = null,
    retryLabel = "重试 JavDB",
} = {}) {
    const targetDoc = doc ?? globalThis.document;
    const banner = targetDoc.createElement("div");
    banner.className = "jhs-source-fallback-banner";
    banner.setAttribute("role", "status");

    const sourceLabel = formatDetailProviderLabel(sourceId);
    const reasonText = formatSourceFallbackReason(reason);
    const pill = targetDoc.createElement("span");
    pill.className = "jhs-pill jhs-pill--info";
    pill.textContent = sourceLabel
        ? `当前来源：${sourceLabel}（${reasonText}）`
        : `当前来源（${reasonText}）`;
    banner.appendChild(pill);

    if (typeof onRetry === "function") {
        const button = targetDoc.createElement("button");
        button.type = "button";
        button.className = "jhs-pill jhs-pill--action";
        button.textContent = retryLabel || "重试 JavDB";
        button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onRetry();
        });
        banner.appendChild(button);
    }

    return banner;
}
