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

/** @param {string} [message] @param {(value: any) => any} [jquery] */
export function createPanelLoading(message = "加载中…", jquery) {
    return createPanelState(message, { jquery });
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
