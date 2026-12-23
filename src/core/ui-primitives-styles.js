// @ts-check
import { buildUiGeometryCss } from "./ui-geometry.js";
import { buildFeedbackCss } from "./feedback-styles.js";
import { buildControlStatesCss } from "./control-states.js";

const fieldSelector = `:is(.jhs-field, .jhs-input, .jhs-select, .jhs-textarea, .jhs-select-trigger,
    :where(.jhs-ui, .jhs-dialog .layui-layer-content) input:not([type="checkbox"], [type="radio"], [type="range"], [type="hidden"], [type="button"], [type="submit"], [type="reset"], [type="image"], [type="color"], [type="file"]),
    :where(.jhs-ui, .jhs-dialog .layui-layer-content) select,
    :where(.jhs-ui, .jhs-dialog .layui-layer-content) textarea)`;

/** JHS 原生 UI 组件基座：现代桌面工具风格，不依赖宿主站点或第三方框架。 */
export function buildUiPrimitivesCss() {
    return `
<style id="jhs-ui-primitives">
    :where(.jhs-ui, .jhs-dialog) [hidden] { display: none !important; }

    :where(.jhs-ui, .jhs-dialog .layui-layer-content, .menu-box, .jhs-fab-menu) {
        color: var(--jhs-text);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-md);
        font-weight: var(--jhs-font-weight-normal);
        line-height:var(--jhs-line-height-ui);
    }

    :is(.jhs-btn, .jhs-filter-btn, .site-btn, .magnet-hub-btn, .pagination-btn) {
        box-sizing: border-box;
        display: inline-flex;
        min-height: var(--jhs-control-height);
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-2);
        padding: 0 var(--jhs-space-3);
        margin: 0;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-sm);
        background: var(--jhs-surface);
        color: var(--jhs-text);
        box-shadow: none;
        font: inherit;
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md));
        font-weight:var(--jhs-font-weight-semibold);
        line-height:var(--jhs-line-height-tight);
        text-align: center;
        text-decoration: none;
        text-shadow: none;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease),
                    transform var(--jhs-motion-fast) var(--jhs-ease);
    }

    :is(.jhs-btn, .jhs-filter-btn, .site-btn, .magnet-hub-btn, .pagination-btn):hover {
        border-color: var(--jhs-accent);
        background: var(--jhs-surface-2);
        color: var(--jhs-accent);
        box-shadow: none;
        filter: none;
        transform: none;
    }

    :is(.jhs-btn, .jhs-filter-btn, .site-btn, .magnet-hub-btn, .pagination-btn):active {
        box-shadow:inset 0 0 0 1px currentColor;
    }

    :is(.jhs-btn--primary, .jhs-btn--accent) {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
        color: var(--jhs-accent-text-on);
    }
    :is(.jhs-btn--primary, .jhs-btn--accent):hover {
        border-color: var(--jhs-accent-hover);
        background: var(--jhs-accent-hover);
        color: var(--jhs-accent-text-on);
    }

    :is(.jhs-btn--secondary, .site-btn) {
        border-color: var(--jhs-border);
        background: var(--jhs-surface);
        color: var(--jhs-text);
    }
    .jhs-btn--muted {
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
    }
    .jhs-btn--ghost {
        border-color: transparent;
        background: transparent;
        color: var(--jhs-text-muted);
    }
    .jhs-btn--danger {
        border-color: var(--jhs-danger);
        background: var(--jhs-danger);
        color: var(--jhs-danger-text-on);
    }
    .jhs-btn--danger:hover {
        border-color: var(--jhs-danger-hover);
        background: var(--jhs-danger-hover);
        color: var(--jhs-danger-text-on);
    }
    .jhs-btn--danger-soft {
        border-color: var(--jhs-danger);
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
    }
    .jhs-btn--danger-soft:hover {
        border-color: var(--jhs-danger);
        background: color-mix(in srgb, var(--jhs-danger-tint) 96%, var(--jhs-danger));
        color: var(--jhs-danger-text);
    }
    .jhs-btn--ghost.jhs-btn--danger {
        border-color: transparent;
        background: transparent;
        color: var(--jhs-danger-text);
    }
    .jhs-btn--ghost.jhs-btn--danger:hover {
        border-color: var(--jhs-danger);
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
        filter: none;
    }
    .jhs-btn--dark {
        border-color: var(--jhs-border-strong);
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
    }
    .jhs-btn--dark:hover {
        background: var(--jhs-surface-hover);
    }
    /* 图片查看器的离屏临时容器（showImageViewer 字符串入口） */
    .temporary-container {
        position: absolute;
        left: -9999px;
        top: 0;
        width: 1px;
        height: 1px;
        overflow: hidden;
        opacity: 0;
        pointer-events: none;
    }
    .jhs-btn--ghost:hover {
        border-color: transparent;
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
    }

    .jhs-video-player {
        display: block;
        width: 100%;
        height: 100%;
        background: var(--jhs-media-bg);
    }
    .jhs-video-toolbar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--jhs-space-2);
        padding-block: var(--jhs-space-2);
    }
    .jhs-video-toolbar > .jhs-toolbar {
        margin-left: auto;
    }
    body:has(.fancybox-content #video-bottom-toolbar) #jhs-fab { visibility:hidden; }
    .jhs-video-quality-list {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--jhs-space-2);
    }
    .jhs-video-quality-btn {
        min-width: 80px;
    }
    .jhs-video-quality-btn.active,
    .jhs-video-quality-btn[aria-pressed="true"] {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
        color: var(--jhs-accent-text-on);
    }
    .jhs-btn--soft {
        border-color: transparent;
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent);
    }
    .jhs-btn--soft:hover { border-color:var(--jhs-accent); background:var(--jhs-accent-tint); color:var(--jhs-accent-hover); }
    .jhs-btn--filter {
        border-color: transparent;
        background: var(--jhs-status-filter-tint);
        color: var(--jhs-status-filter-text);
    }
    .jhs-btn--fav {
        border-color: transparent;
        background: var(--jhs-status-fav-tint);
        color: var(--jhs-status-fav-text);
    }
    .jhs-btn--down {
        border-color: transparent;
        background: var(--jhs-status-down-tint);
        color: var(--jhs-status-down-text);
    }
    .jhs-btn--watch {
        border-color: transparent;
        background: var(--jhs-status-watch-tint);
        color: var(--jhs-status-watch-text);
    }
    :is(.jhs-btn--filter, .jhs-btn--fav, .jhs-btn--down, .jhs-btn--watch):hover {
        border-color: currentColor;
    }
    .jhs-btn--filter:hover { background:var(--jhs-status-filter-tint); color:var(--jhs-status-filter-text); }
    .jhs-btn--fav:hover { background:var(--jhs-status-fav-tint); color:var(--jhs-status-fav-text); }
    .jhs-btn--down:hover { background:var(--jhs-status-down-tint); color:var(--jhs-status-down-text); }
    .jhs-btn--watch:hover { background:var(--jhs-status-watch-tint); color:var(--jhs-status-watch-text); }
    .jhs-btn--sm {
        min-height: var(--jhs-control-height-sm);
        padding-inline: var(--jhs-space-2);
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-xs));
    }
    .jhs-icon-btn, .card-btn {
        width: var(--jhs-control-height);
        min-width: var(--jhs-control-height);
        height: var(--jhs-control-height);
        min-height: var(--jhs-control-height);
        padding: 0;
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-sm);
        background: transparent;
        color: var(--jhs-icon-color);
        box-shadow: none;
    }
    :where(.jhs-icon-btn, .card-btn):hover {
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
        box-shadow: none;
        transform: none;
    }
    :where(.jhs-icon-btn, .card-btn) svg {
        width: var(--jhs-icon-md);
        height: var(--jhs-icon-md);
    }

    ${fieldSelector} {
        box-sizing: border-box;
        min-height: var(--jhs-control-height);
        padding: var(--jhs-space-2) var(--jhs-space-3);
        border: 1px solid var(--jhs-border-strong);
        border-radius: var(--jhs-radius-sm);
        background: var(--jhs-input-bg);
        color: var(--jhs-text);
        font: inherit;
        font-size: var(--jhs-font-size-md);
        line-height: var(--jhs-line-height-ui);
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    box-shadow var(--jhs-motion-fast) var(--jhs-ease);
    }
    ${fieldSelector}:hover:not(:disabled):not([aria-disabled="true"]):not(:focus-visible):not([aria-invalid="true"]) {
        border-color: var(--jhs-text-muted);
        background: var(--jhs-input-bg);
        color: var(--jhs-text);
    }
    ${fieldSelector}:focus-visible:not(:disabled):not([aria-disabled="true"]) {
        border-color: var(--jhs-accent);
        outline: 2px solid var(--jhs-accent);
        outline-offset: 2px;
        box-shadow: none;
    }
    ${fieldSelector}[aria-invalid="true"] { border-color:var(--jhs-danger); }
    ${fieldSelector}:is(:disabled, [aria-disabled="true"]) {
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-disabled);
        cursor: not-allowed;
        opacity: 1;
        outline: none;
        box-shadow: none;
    }
    :where(.jhs-textarea, .jhs-ui textarea, .jhs-dialog .layui-layer-content textarea) {
        min-height: 76px;
        resize: vertical;
    }

    .jhs-switch, .mini-switch {
        appearance: none;
        box-sizing: border-box;
        width: 40px;
        min-width: 40px;
        height: 22px;
        min-height: 22px;
        padding: 2px;
        border: 1px solid var(--jhs-border-strong);
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-surface-2);
        cursor: pointer;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease), border-color var(--jhs-motion-fast) var(--jhs-ease);
    }
    :where(.jhs-switch, .mini-switch)::before {
        display: block;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--jhs-border-strong);
        box-shadow: var(--jhs-shadow-xs);
        content: "";
        transition: transform var(--jhs-motion-fast) var(--jhs-ease);
    }
    :where(.jhs-switch, .mini-switch):checked {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
    }
    :where(.jhs-switch, .mini-switch):checked::before {
        background: var(--jhs-accent-text-on);
        transform: translateX(18px);
    }
    :is(.jhs-switch, .mini-switch):hover:not(:checked):not(:disabled):not([aria-disabled="true"]):not(:focus-visible) {
        border-color: var(--jhs-text-muted);
    }
    :is(.jhs-switch, .mini-switch):hover:checked:not(:disabled):not([aria-disabled="true"]) {
        border-color: var(--jhs-accent-hover);
        background: var(--jhs-accent-hover);
    }
    :is(.jhs-switch, .mini-switch):focus-visible:not(:disabled):not([aria-disabled="true"]) {
        border-color: var(--jhs-accent);
        outline: 2px solid var(--jhs-accent);
        outline-offset: 2px;
        box-shadow: none;
    }
    :is(.jhs-switch, .mini-switch):is(:disabled, [aria-disabled="true"]) {
        border-color: var(--jhs-border);
        background: var(--jhs-disabled-bg);
        cursor: not-allowed;
        outline: none;
        box-shadow: none;
    }
    :is(.jhs-switch, .mini-switch):is(:disabled, [aria-disabled="true"])::before {
        background: var(--jhs-disabled-text);
    }

    :where(.jhs-range, .jhs-ui input[type="range"], .jhs-dialog .layui-layer-content input[type="range"]) {
        appearance: none;
        width: 100%;
        height: 22px;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        cursor: pointer;
    }
    :where(.jhs-range, .jhs-ui input[type="range"], .jhs-dialog .layui-layer-content input[type="range"])::-webkit-slider-runnable-track {
        height: 4px;
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-border-strong);
    }
    :where(.jhs-range, .jhs-ui input[type="range"], .jhs-dialog .layui-layer-content input[type="range"])::-webkit-slider-thumb {
        box-sizing: border-box;
        appearance: none;
        width: 18px;
        height: 18px;
        margin-top: -7px;
        border: 2px solid var(--jhs-surface);
        border-radius: 50%;
        background: var(--jhs-accent);
        box-shadow: 0 0 0 1px var(--jhs-accent), var(--jhs-shadow-xs);
    }
    :where(.jhs-range, .jhs-ui input[type="range"], .jhs-dialog .layui-layer-content input[type="range"]):disabled {
        cursor: not-allowed;
        opacity: .55;
    }

    .jhs-toolbar {
        display: flex;
        align-items: center;
        gap: var(--jhs-space-2);
        flex-wrap: wrap;
        min-width: 0;
    }
    .jhs-toolbar--between {
        justify-content: space-between;
    }
    .jhs-toolbar__group {
        display: flex;
        align-items: center;
        gap: var(--jhs-space-2);
        flex-wrap: wrap;
        min-width: 0;
    }
    .jhs-section {
        display: grid;
        gap: var(--jhs-space-3);
        margin-block: 0 var(--jhs-space-4);
    }
    .jhs-section__heading {
        margin: 0;
        color: var(--jhs-text);
        font-size: var(--jhs-font-size-lg);
        font-weight:var(--jhs-font-weight-semibold);
        line-height:var(--jhs-line-height-tight);
    }
    .jhs-section__description, .jhs-helper-text {
        margin: 0;
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-sm);
        line-height:var(--jhs-line-height-ui);
    }
    .jhs-card, .jhs-setting-group {
        box-sizing: border-box;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface);
        box-shadow: var(--jhs-shadow-xs), var(--jhs-surface-highlight);
    }
    .jhs-card {
        padding: var(--jhs-space-4);
    }
    .jhs-setting-group {
        overflow: hidden;
    }
    .jhs-setting-row {
        box-sizing: border-box;
        display: grid;
        grid-template-columns: minmax(180px, 1fr) minmax(180px, 280px);
        gap: var(--jhs-space-4);
        align-items: center;
        min-height: 52px;
        margin: 0;
        padding: var(--jhs-space-3) var(--jhs-space-4);
        border-bottom: 1px solid var(--jhs-border);
    }
    :where(.jhs-setting-group, .content-panel) > .jhs-setting-row:last-child {
        border-bottom: 0;
    }
    .jhs-setting-row__label, .setting-label {
        min-width: 0;
        margin: 0;
        color: var(--jhs-text);
        font-size: var(--jhs-font-size-md);
        font-weight:var(--jhs-font-weight-normal);
        line-height:var(--jhs-line-height-ui);
    }
    .jhs-setting-row__description {
        display: block;
        margin-top: var(--jhs-space-1);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-sm);
        font-weight:var(--jhs-font-weight-normal);
    }
    .jhs-setting-row__control, .form-content {
        display: flex;
        min-width: 0;
        max-width: none;
        align-items: center;
        justify-content: flex-end;
        gap: var(--jhs-space-2);
    }
    :where(.jhs-setting-row__control, .form-content) > :where(input, select, textarea) {
        width: min(100%, 280px);
        margin: 0;
    }

    .jhs-segmented {
        display: inline-flex;
        align-items: center;
        gap: var(--jhs-space-1);
        padding: var(--jhs-space-1);
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface-2);
    }
    .jhs-segmented__item {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: var(--jhs-control-height-sm);
        padding: 0 var(--jhs-space-3);
        border: 0;
        border-radius: var(--jhs-radius-xs);
        background: transparent;
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-sm));
        font-weight:var(--jhs-font-weight-semibold);
        line-height:var(--jhs-line-height-tight);
        cursor: pointer;
    }
    .jhs-segmented__item:hover {
        background: var(--jhs-surface);
        color: var(--jhs-text);
    }
    .jhs-segmented__item:is(.active,[aria-selected="true"]) {
        background:var(--jhs-accent-tint);
        color:var(--jhs-accent);
        box-shadow:inset 0 -2px 0 var(--jhs-accent);
    }

    .jhs-popover {
        position: absolute;
        top: calc(100% + var(--jhs-space-2));
        right: 0;
        z-index: var(--jhs-z-local-popover);
        display: none;
        min-width: 152px;
        padding: var(--jhs-space-2);
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface);
        box-shadow: var(--jhs-shadow-md);
    }
    .jhs-popover.is-open { display: grid; gap: var(--jhs-space-1); }
    .jhs-popover [role="menuitem"], .jhs-popover [role="menuitemradio"] { width: 100%; justify-content: flex-start; }

    .jhs-select-control { position:relative; display:inline-flex; min-width:140px; max-width:100%; }
    .jhs-select-source-native { display:none!important; }
    .jhs-select-trigger { width:100%; justify-content:space-between; font-size:var(--jhs-font-size-control, var(--jhs-font-size-md)); }
    .jhs-select-trigger > .jhs-icon { width:var(--jhs-icon-sm); height:var(--jhs-icon-sm); color:var(--jhs-text-muted); transition:transform var(--jhs-motion-fast) var(--jhs-ease); }
    .jhs-select-control.is-open .jhs-select-trigger > .jhs-icon { transform:rotate(180deg); }
    .jhs-select-menu { left:0; right:auto; min-width:100%; max-height:320px; overflow-y:auto; }
    .jhs-select-group { display:grid; gap:var(--jhs-space-1); }
    .jhs-select-group__label { padding:var(--jhs-space-1) var(--jhs-space-2); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); font-weight:var(--jhs-font-weight-semibold); }
    .jhs-select-option[aria-selected="true"] { border-color:var(--jhs-accent); background:var(--jhs-accent-tint); color:var(--jhs-accent); }
    .jhs-select-option.is-active { outline:2px solid var(--jhs-focus); outline-offset:-2px; }

    .jhs-task-emphasis { color:var(--jhs-accent); }
    .jhs-code-viewer { height:100%; overflow:auto; padding:var(--jhs-space-4) var(--jhs-space-1); background:var(--jhs-code-bg); color:var(--jhs-code-text); font-family:var(--jhs-font-mono); white-space:pre-wrap; }
    .jhs-code-line-number { color:var(--jhs-code-line); }
    .jhs-count-table__cell { padding:var(--jhs-space-1); border:1px solid var(--jhs-border); }
    .jhs-count-table__head { padding:var(--jhs-space-1); border:1px solid var(--jhs-border); font-weight:var(--jhs-font-weight-semibold); }
    .jhs-play-overlay { position:absolute; inset:50% auto auto 50%; transform:translate(-50%,-50%); color:var(--jhs-overlay-icon); font-size:var(--jhs-icon-hero); text-shadow:var(--jhs-media-shadow); }
    .jhs-image-preview { max-width:100%; max-height:300px; border-radius:var(--jhs-radius-xs); box-shadow:var(--jhs-shadow-xs); }

    :is(.jhs-badge, .jhs-chip, .card-tag, .card-new-count-tag, .magnet-score):not(:where([hidden])) {
        box-sizing: border-box;
        display: inline-flex;
        min-height: 24px;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        padding: 2px var(--jhs-space-2);
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
        font-weight:var(--jhs-font-weight-semibold);
        line-height:var(--jhs-line-height-tight);
        white-space: nowrap;
    }
    .jhs-badge--accent, .card-new-count-tag {
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent);
    }
    .jhs-badge--danger {
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
    }
    .jhs-badge--success {
        background: var(--jhs-success-tint);
        color: var(--jhs-success-text);
    }
    .card-tag {
        background: var(--jhs-status-filter-tint);
        color: var(--jhs-status-filter-text);
    }
    .jhs-badge--neutral { border-color: var(--jhs-border); background: var(--jhs-surface-2); color: var(--jhs-text-muted); }
    .jhs-remark-badge:not(:where([hidden])) {
        display:inline-block; min-width:0; max-width:min(220px,100%); min-height:var(--jhs-control-height);
        overflow:hidden; text-overflow:ellipsis; text-align:start; font-family:inherit; cursor:pointer;
    }
    .jhs-remark-badge:hover { border-color:var(--jhs-border-strong); background:var(--jhs-surface-hover); }
    .jhs-badge--filter { background: var(--jhs-status-filter-tint); color: var(--jhs-status-filter-text); }
    .jhs-badge--fav { background: var(--jhs-status-fav-tint); color: var(--jhs-status-fav-text); }
    .jhs-badge--down { background: var(--jhs-status-down-tint); color: var(--jhs-status-down-text); }
    .jhs-badge--watch { background: var(--jhs-status-watch-tint); color: var(--jhs-status-watch-text); }

    .jhs-pagination, #actress-pagination, #nv-pagination-bar {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        flex-wrap: wrap;
        padding-top: var(--jhs-space-3);
        border-top: 1px solid var(--jhs-border);
    }
    :where(.jhs-pagination, #actress-pagination, #nv-pagination-bar) .pagination-btn {
        min-width: var(--jhs-control-height-sm);
        min-height: var(--jhs-control-height-sm);
        padding-inline: var(--jhs-space-2);
    }
    :where(.jhs-pagination, #actress-pagination, #nv-pagination-bar) .pagination-btn.active,
    :where(.jhs-pagination, #actress-pagination, #nv-pagination-bar) .pagination-btn.is-current,
    :where(.jhs-pagination, #actress-pagination, #nv-pagination-bar) .pagination-btn[aria-current="page"] {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
        color: var(--jhs-accent-text-on);
    }

    .jhs-state, .magnet-loading, .magnet-error {
        box-sizing: border-box;
        display: grid;
        min-height: 120px;
        place-items: center;
        gap: var(--jhs-space-2);
        padding: var(--jhs-space-5);
        border: 1px dashed var(--jhs-border-strong);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
        text-align: center;
    }
    .jhs-state--error, .magnet-error {
        border-color: var(--jhs-danger);
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
    }
    .jhs-state__content { display:grid; gap:var(--jhs-space-1); justify-items:center; }
    .jhs-state__title { margin:0; color:inherit; font-size:var(--jhs-font-size-md); font-weight:var(--jhs-font-weight-semibold); }
    .jhs-state__description { margin:0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); }
    .jhs-panel-state { padding:var(--jhs-space-4) 0; color:var(--jhs-text-muted); text-align:center; }
    .jhs-panel-state.is-error { color:var(--jhs-danger-text); }
    .jhs-dialog-content { padding:var(--jhs-space-4); }
    .jhs-form-dialog { display:grid; gap:var(--jhs-space-3); padding:var(--jhs-space-4); min-width:0; }
    .jhs-form-dialog__body, .jhs-form-field { display:grid; gap:var(--jhs-space-1); min-width:0; }
    .jhs-form-label, .jhs-form-dialog__title { color:var(--jhs-text); font-size:var(--jhs-font-size-sm); font-weight:var(--jhs-font-weight-semibold); }
    .jhs-form-dialog :where(.jhs-field,.jhs-select,.jhs-textarea) { width:100%; }
    .jhs-option-row { display:flex; align-items:center; gap:var(--jhs-space-2); min-height:var(--jhs-control-height); cursor:pointer; }
    .jhs-list-btn-row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); margin:var(--jhs-space-2) 0; }
    .jhs-translation-meta { display:block; margin-top:var(--jhs-space-1); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); }
    .jhs-task-status { padding:var(--jhs-space-2) var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); }
    .jhs-task-status__name { color:var(--jhs-text); font-weight:var(--jhs-font-weight-semibold); }
    .jhs-task-status__meta { display:block; margin-top:var(--jhs-space-1); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); }
    .jhs-is-hidden { display: none !important; }
    .jhs-enhancement-menu-group { display:grid; gap:var(--jhs-space-1); }
    .jhs-enhancement-menu-group .jhs-btn { justify-content:flex-start; }
    .jhs-dialog-title { padding: 0 var(--jhs-space-2); }
    .jhs-pagination__summary { margin-left: var(--jhs-space-3); color: var(--jhs-text-muted); font-size: var(--jhs-font-size-sm); }
    .jhs-skeleton {
        overflow: hidden;
        border-radius: var(--jhs-radius-xs);
        background: var(--jhs-surface-2);
    }
    .jhs-skeleton-group {
        display: grid;
        gap: var(--jhs-space-2);
        width: 100%;
    }
    .jhs-skeleton-line {
        height: 12px;
        width: 100%;
        border-radius: var(--jhs-radius-pill);
    }
    .jhs-skeleton-line--long { width: 92%; }
    .jhs-skeleton-line--medium { width: 68%; }
    .jhs-skeleton-line--short { width: 42%; }
    .jhs-panel-loading {
        display: grid;
        gap: var(--jhs-space-3);
        text-align: left;
    }
    .jhs-panel-loading__label {
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
    }
    .jhs-pill {
        box-sizing: border-box;
        display: inline-flex;
        min-height: 22px;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        padding: 2px var(--jhs-space-2);
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight);
        white-space: nowrap;
        text-decoration: none;
    }
    .jhs-pill--info {
        border-color: color-mix(in srgb, var(--jhs-accent) 28%, transparent);
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent-text);
    }
    .jhs-pill--success {
        border-color: color-mix(in srgb, var(--jhs-success) 28%, transparent);
        background: var(--jhs-success-tint);
        color: var(--jhs-success-text);
    }
    .jhs-pill--warn {
        border-color: color-mix(in srgb, var(--jhs-warning) 32%, transparent);
        background: var(--jhs-warning-tint);
        color: var(--jhs-warning-text);
    }
    .jhs-pill--danger {
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
    }
    .jhs-pill--wrap {
        white-space: normal;
        overflow-wrap: anywhere;
        text-align: left;
        max-width: 100%;
    }
    .jhs-pill--action {
        cursor: pointer;
        border-color: var(--jhs-border-strong);
        background: var(--jhs-surface);
        color: var(--jhs-accent-text);
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease);
    }
    .jhs-pill--action:hover:not(:disabled) {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent);
    }
    .jhs-pill--action:disabled {
        cursor: not-allowed;
        opacity: .6;
    }
    .jhs-preview-stage { position: relative; }
    .jhs-preview-osd {
        position: absolute;
        top: var(--jhs-space-4);
        left: 50%;
        transform: translate(-50%, -4px);
        z-index: var(--jhs-z-elevated);
        pointer-events: none;
        padding: var(--jhs-space-1) var(--jhs-space-3);
        border: 1px solid color-mix(in srgb, var(--jhs-overlay-icon) 18%, transparent);
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-overlay);
        color: var(--jhs-overlay-text);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight);
        white-space: nowrap;
        opacity: 0;
        transition: opacity var(--jhs-motion-fast) var(--jhs-ease), transform var(--jhs-motion-fast) var(--jhs-ease);
    }
    .jhs-preview-osd.is-visible {
        opacity: 1;
        transform: translate(-50%, 0);
    }
    .jhs-preview-hint {
        position: absolute;
        right: var(--jhs-space-2);
        bottom: 44px;
        z-index: var(--jhs-z-elevated);
        display: inline-flex;
        align-items: center;
        gap: var(--jhs-space-1);
        padding: 3px var(--jhs-space-2);
        border: 1px solid color-mix(in srgb, var(--jhs-overlay-icon) 18%, transparent);
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-overlay);
        color: var(--jhs-overlay-text);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-xs);
        line-height: var(--jhs-line-height-tight);
        opacity: .72;
        cursor: default;
        transition: opacity var(--jhs-motion-fast) var(--jhs-ease), background-color var(--jhs-motion-fast) var(--jhs-ease);
    }
    .jhs-preview-hint:is(:hover, :focus-visible, :focus-within) {
        opacity: 1;
        background: var(--jhs-overlay-hover);
    }
    .jhs-preview-hint__detail {
        display: none;
        white-space: nowrap;
    }
    .jhs-preview-hint:is(:hover, :focus-visible, :focus-within) .jhs-preview-hint__detail {
        display: inline;
    }
    .jhs-preview-hint:is(:hover, :focus-visible, :focus-within) .jhs-preview-hint__badge {
        display: none;
    }
    dialog.jhs-command-palette:not([open]) { display: none; }
    dialog.jhs-command-palette[open] {
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        width: min(560px, calc(100vw - 24px));
        max-width: calc(100vw - 24px);
        max-height: min(520px, calc(100dvh - 32px));
        margin: auto;
        padding: 0;
        overflow: hidden;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-lg);
        background: var(--jhs-surface);
        color: var(--jhs-text);
        box-shadow: var(--jhs-shadow-lg), var(--jhs-surface-highlight);
        font-family: var(--jhs-font);
    }
    dialog.jhs-command-palette::backdrop {
        background: var(--jhs-overlay);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
    }
    dialog.jhs-command-palette.jhs-command-palette--fallback {
        position: fixed;
        inset: 12vh auto auto 50%;
        transform: translateX(-50%);
        z-index: var(--jhs-z-modal);
    }
    .jhs-command-palette__header {
        display: flex;
        align-items: center;
        gap: var(--jhs-space-2);
        padding: var(--jhs-space-3) var(--jhs-space-4);
        border-bottom: 1px solid var(--jhs-border);
        background: var(--jhs-surface);
    }
    .jhs-command-palette__header .jhs-icon {
        flex: none;
        width: var(--jhs-icon-md);
        height: var(--jhs-icon-md);
        color: var(--jhs-text-muted);
    }
    .jhs-command-palette__input {
        flex: 1 1 auto;
        min-width: 0;
        border: 0 !important;
        background: transparent !important;
        color: var(--jhs-text);
        font: inherit;
        font-size: var(--jhs-font-size-md);
        line-height: var(--jhs-line-height-ui);
        outline: none !important;
        box-shadow: none !important;
        padding: var(--jhs-space-1) 0 !important;
        min-height: var(--jhs-control-height-sm) !important;
    }
    .jhs-command-palette__list {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: var(--jhs-space-2);
        display: grid;
        gap: var(--jhs-space-2);
    }
    .jhs-command-palette__group {
        display: grid;
        gap: var(--jhs-space-1);
    }
    .jhs-command-palette__group-title {
        padding: var(--jhs-space-1) var(--jhs-space-2);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
    }
    .jhs-command-palette__item {
        box-sizing: border-box;
        display: flex;
        width: 100%;
        min-height: var(--jhs-control-height);
        align-items: center;
        justify-content: space-between;
        gap: var(--jhs-space-3);
        padding: var(--jhs-space-2) var(--jhs-space-3);
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-sm);
        background: transparent;
        color: var(--jhs-text);
        font: inherit;
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md));
        text-align: left;
        cursor: pointer;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease), border-color var(--jhs-motion-fast) var(--jhs-ease);
    }
    .jhs-command-palette__item:hover,
    .jhs-command-palette__item.is-active {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent-text);
    }
    .jhs-command-palette__item-hint {
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
        white-space: nowrap;
    }
    .jhs-command-palette__item.is-active .jhs-command-palette__item-hint {
        color: var(--jhs-accent-text);
    }
    .jhs-command-palette__empty {
        padding: var(--jhs-space-5) var(--jhs-space-3);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-sm);
        text-align: center;
    }
    .jhs-command-palette__footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--jhs-space-2);
        padding: var(--jhs-space-2) var(--jhs-space-4);
        border-top: 1px solid var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
    }
    @media (max-width: 767px), (pointer: coarse) {
        .jhs-command-palette__item {
            min-height: var(--jhs-touch-target);
        }
    }
    @media (prefers-reduced-motion: no-preference) {
        .jhs-skeleton {
            background: linear-gradient(90deg, var(--jhs-surface-2) 25%, var(--jhs-border) 50%, var(--jhs-surface-2) 75%);
            background-size: 200% 100%;
            animation: jhs-skeleton-shimmer 1.4s ease-in-out infinite;
        }
        @keyframes jhs-skeleton-shimmer {
            to { background-position-x: -200%; }
        }
    }

    .jhs-dialog.layui-layer {
        display:flex; flex-direction:column; box-sizing:border-box; overflow:hidden;
        border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-lg);
        background:var(--jhs-surface); color:var(--jhs-text); box-shadow:var(--jhs-shadow-lg), var(--jhs-surface-highlight);
    }
    .jhs-dialog > .layui-layer-content { box-sizing:border-box; flex:1 1 auto; min-width:0; min-height:0; overflow:auto; }
    .jhs-dialog:is([data-jhs-dialog-body="table"],[data-jhs-dialog-body="media"]) > .layui-layer-content { display:flex; flex-direction:column; overflow:hidden; }
    .jhs-dialog > .layui-layer-content > iframe { min-height:0; width:100%; max-width:100%; }
    .jhs-table-dialog { display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden; padding:var(--jhs-space-3) var(--jhs-space-4); }
    .jhs-table-dialog :is(.jhs-table-dialog__content,#table-container) { flex:1; min-height:0; }
    .jhs-dialog > .layui-layer-title {
        display:flex; flex:0 0 auto; align-items:center; min-height:var(--jhs-touch-target);
        box-sizing:border-box; padding:0 var(--jhs-touch-target) 0 var(--jhs-space-4);
        border-bottom:1px solid var(--jhs-border); background:var(--jhs-surface); color:var(--jhs-text);
        font-size:var(--jhs-font-size-lg); font-weight:var(--jhs-font-weight-semibold); line-height:var(--jhs-line-height-tight);
    }
    .jhs-dialog > .layui-layer-btn {
        display:flex; flex:0 0 auto; flex-wrap:wrap; justify-content:flex-end; gap:var(--jhs-space-2);
        padding:var(--jhs-space-3) var(--jhs-space-4); border-top:1px solid var(--jhs-border); background:var(--jhs-surface-2);
    }
    @media (max-width: 767px) {
        .jhs-dialog.layui-layer {
            border-radius: var(--jhs-radius-lg) var(--jhs-radius-lg) 0 0;
            border-bottom: 0;
        }
        .jhs-dialog.layui-layer::before {
            content: "";
            position: absolute;
            top: 6px;
            left: 50%;
            transform: translateX(-50%);
            width: 36px;
            height: 4px;
            border-radius: var(--jhs-radius-pill);
            background: var(--jhs-border-strong);
            pointer-events: none;
            z-index: var(--jhs-z-content);
        }
        .jhs-dialog > .layui-layer-title {
            padding-top: var(--jhs-space-3);
        }
    }
    .jhs-dialog > .layui-layer-btn > a {
        display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box;
        min-height:var(--jhs-control-height); margin:0; padding:0 var(--jhs-space-3);
        border:1px solid var(--jhs-border-strong); border-radius:var(--jhs-radius-sm);
        background:var(--jhs-surface); color:var(--jhs-text); font-size:var(--jhs-font-size-control, var(--jhs-font-size-md));
        line-height:var(--jhs-line-height-tight);
    }
    .jhs-dialog > .layui-layer-btn > a:hover { border-color:var(--jhs-accent); background:var(--jhs-surface-hover); }
    .jhs-dialog:not(.jhs-confirm-actions) .layui-layer-btn > .layui-layer-btn0,
    .jhs-dialog.jhs-confirm-actions .layui-layer-btn > .layui-layer-btn1 {
        border-color:var(--jhs-accent); background:var(--jhs-accent); color:var(--jhs-accent-text-on);
    }
    .jhs-dialog:not(.jhs-confirm-actions) .layui-layer-btn > .layui-layer-btn0:hover,
    .jhs-dialog.jhs-confirm-actions .layui-layer-btn > .layui-layer-btn1:hover {
        border-color:var(--jhs-accent-hover); background:var(--jhs-accent-hover);
    }
    .jhs-dialog.jhs-confirm-actions--danger .layui-layer-btn > .layui-layer-btn1 {
        border-color:var(--jhs-danger); background:var(--jhs-danger); color:var(--jhs-danger-text-on);
    }
    .jhs-dialog.jhs-confirm-actions--danger .layui-layer-btn > .layui-layer-btn1:hover {
        border-color:var(--jhs-danger-hover); background:var(--jhs-danger-hover); color:var(--jhs-danger-text-on);
    }
    .jhs-dialog .layui-layer-setwin { top:0; right:0; }
    .jhs-dialog .layui-layer-setwin .layui-layer-close { display:block; margin:0; background-position:center; }

    .jhs-table.tabulator {
        overflow: hidden;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface);
        color: var(--jhs-text);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-sm);
    }
    .jhs-table.tabulator .tabulator-header,
    .jhs-table.tabulator .tabulator-header .tabulator-col {
        min-height: 40px;
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
    }
    .jhs-table.tabulator .tabulator-row {
        min-height: var(--jhs-touch-target);
        border-bottom:1px solid var(--jhs-border);
        background: var(--jhs-surface);
        color: var(--jhs-text);
    }
    .jhs-table.tabulator .tabulator-row.tabulator-row-even { background:var(--jhs-surface-2); }
    .jhs-table.tabulator .tabulator-row:hover { background:var(--jhs-surface-hover); }
    .jhs-table.tabulator .tabulator-row.tabulator-selected { background:var(--jhs-accent-tint)!important; outline:2px solid var(--jhs-accent); outline-offset:-2px; }
    .jhs-table.tabulator .tabulator-row.tabulator-selected:hover { background:var(--jhs-surface-hover)!important; }
    .jhs-table.tabulator .tabulator-row:focus-visible { outline:2px solid var(--jhs-focus); outline-offset:-2px; }
    .jhs-table.tabulator .tabulator-responsive-collapse { background:var(--jhs-surface); color:var(--jhs-text); }
    @media (min-width:768px) and (pointer:fine) {
        .jhs-table.tabulator .tabulator-cell { font-size: var(--jhs-font-size-md); }
    }
    .jhs-table.tabulator .tabulator-cell {
        display: inline-flex;
        min-height: var(--jhs-touch-target);
        align-items: center;
        border-right: 0;
        color: var(--jhs-text);
    }
    .jhs-table.tabulator .tabulator-header .tabulator-col { border-right-color: color-mix(in srgb, var(--jhs-border) 55%, transparent); }
    .jhs-table.tabulator .tabulator-footer {
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
    }
    .jhs-table.tabulator .tabulator-tableholder .tabulator-placeholder .tabulator-placeholder-contents {
        color:var(--jhs-text-muted);
        font-size:var(--jhs-font-size-md);
        font-weight:var(--jhs-font-weight-normal);
        line-height:var(--jhs-line-height-ui);
    }
    .jhs-table.tabulator .tabulator-footer .tabulator-footer-contents,
    .jhs-table.tabulator .tabulator-footer .tabulator-paginator {
        display:flex;
        flex-wrap:wrap;
        align-items:center;
        gap:var(--jhs-space-1);
        min-width:0;
        white-space:normal;
    }
    .jhs-table.tabulator .tabulator-footer .tabulator-paginator { justify-content:flex-end; margin-left:auto; }
    .jhs-table.tabulator .tabulator-footer .tabulator-paginator label { color:var(--jhs-text-muted); font-weight:var(--jhs-font-weight-normal); }
    .jhs-table.tabulator .tabulator-footer .tabulator-pages { display:inline-flex; flex-wrap:wrap; gap:var(--jhs-space-1); margin:0; }
    .jhs-table.tabulator .tabulator-footer .tabulator-page { min-height:var(--jhs-control-height); min-width:var(--jhs-control-height); margin:0; padding:0 var(--jhs-space-1); border:1px solid var(--jhs-border-strong); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface); color:var(--jhs-text); font:inherit; font-size:var(--jhs-font-size-control, inherit); cursor:pointer; }
    .jhs-table.tabulator .tabulator-footer .tabulator-page:disabled { color:var(--jhs-text-disabled); border-color:var(--jhs-border); background:var(--jhs-disabled-bg); cursor:not-allowed; }
    .jhs-table.tabulator .tabulator-footer .tabulator-page.active { color:var(--jhs-accent); border-color:var(--jhs-accent); background:var(--jhs-accent-tint); }
    @media (max-width:767px),(pointer:coarse) { .jhs-table.tabulator .tabulator-footer .tabulator-page, .tabulator .tabulator-footer .tabulator-page { min-width:var(--jhs-touch-target); min-height:var(--jhs-touch-target); } }

    ${buildUiGeometryCss()}
    @media (max-width: 767px), (max-height: 480px) and (pointer: coarse) {
        .jhs-setting-row {
            grid-template-columns: 1fr;
            gap: var(--jhs-space-2);
            padding: var(--jhs-space-3);
        }
        .jhs-setting-row__control, .form-content {
            justify-content: stretch;
        }
        :where(.jhs-setting-row__control, .form-content) > :where(input, select, textarea, button, a) {
            width: 100%;
            max-width: none;
        }
        .jhs-toolbar--between {
            align-items: stretch;
            flex-direction: column;
        }
        .jhs-segmented {
            max-width: 100%;
            overflow-x: auto;
        }
    }

    .page-box .pagination { flex-wrap:wrap; gap:var(--jhs-space-2); max-width:100%; }
    .page-box .pagination-list { flex-wrap:wrap; gap:var(--jhs-space-1); }

    @media (prefers-reduced-motion: reduce) {
        :where(.jhs-ui,.jhs-dialog .layui-layer-content,.tabulator,.toastify,#jhs-fab,.jhs-fab,.menu-box,.jhs-fab-menu,.jhs-fc2-workspace), :where(.jhs-ui,.jhs-dialog .layui-layer-content,.tabulator,.toastify,#jhs-fab,.jhs-fab,.menu-box,.jhs-fab-menu,.jhs-fc2-workspace) *,
        :where(.jhs-ui,.jhs-dialog .layui-layer-content,.tabulator,.toastify,#jhs-fab,.jhs-fab,.menu-box,.jhs-fab-menu,.jhs-fc2-workspace) *::before, :where(.jhs-ui,.jhs-dialog .layui-layer-content,.tabulator,.toastify,#jhs-fab,.jhs-fab,.menu-box,.jhs-fab-menu,.jhs-fc2-workspace) *::after, :is(.jhs-switch,.mini-switch)::before {
            scroll-behavior:auto!important;
            transition:none!important;
            animation:none!important;
        }
    }
    .jhs-state-actions { container:jhs-state-actions / inline-size; width:100%; min-width:0; flex:1 1 344px; }
    .jhs-state-actions__buttons { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); }
    .jhs-state-actions .jhs-state-action { min-width:80px; width:auto; padding:0 var(--jhs-space-3); }
    .jhs-state-action[aria-pressed="true"] { border-color:currentColor; box-shadow:inset 0 0 0 1px currentColor; }
    .jhs-state-actions[data-jhs-state-count="2"] { width:auto; flex:0 1 auto; container-type:normal; }
    .jhs-fc2-toolbar > .jhs-state-actions { grid-column:1 / -1; flex-basis:100%; }
    @container jhs-state-actions (max-width:479px) {
        .jhs-state-actions[data-jhs-state-count="4"] .jhs-state-actions__buttons { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
    }
    .jhs-detail-btn-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; margin:var(--jhs-space-2) auto; gap:var(--jhs-space-4); }
    .jhs-detail-extra-tools { display:flex; flex-wrap:wrap; min-width:0; gap:var(--jhs-space-2); }
    @media (min-width:768px) and (pointer:fine) {
        .jhs-detail-btn-row[data-jhs-detail-actions="javbus"] { gap:var(--jhs-space-2); }
        [data-jhs-detail-actions="javbus"] .jhs-state-actions { container-name:none; flex-basis:312px; }
        [data-jhs-detail-actions="javbus"] .jhs-state-action { min-width:72px; padding-inline:var(--jhs-space-2); }
    }
    .jhs-preview-cover { width:150px; height:auto; }
    .jhs-123av-list { margin-top:var(--jhs-space-2); }
    .jhs-123av-search { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); width:min(100%,440px); margin:var(--jhs-space-3) 0; }
    .jhs-123av-search .jhs-field { flex:1 1 200px; min-width:0; }
    :is(.jhs-navigation-controls,.jhs-fold-category-toolbar) { display:flex; align-items:center; gap:var(--jhs-space-1); }
    .jhs-fold-category-toolbar { flex-grow:1; justify-content:flex-end; }
    .jhs-fold-category-btn--section { margin-inline-start:var(--jhs-space-5); }
    .jhs-actress-info-link { margin-inline-start:var(--jhs-space-1); }
    .countTable { width:100%; }
    .jhs-card-preview video { max-height:100%; max-width:100%; object-fit:contain; }
    :is(.jhs-detail-owned-slot,.jhs-review-panel,.jhs-related-panel) { background:var(--jhs-surface); color:var(--jhs-text); }
    .jhs-detail-btn-row > :not(.jhs-state-actions) { gap:var(--jhs-space-2); }
    .jhs-table .tabulator-cell .jhs-btn { min-height:var(--jhs-control-height-sm); font-size:var(--jhs-font-size-control, var(--jhs-font-size-xs)); padding:0 var(--jhs-space-2); }
    :is(.jhs-ui,.jhs-dialog) label:not(.jhs-setting-row):has(> :is(input[type="checkbox"],.jhs-switch,.mini-switch)) { display:inline-flex; align-items:center; min-height:var(--jhs-control-height); gap:var(--jhs-space-2); }
    @media (max-width:767px), (pointer:coarse) {
        ${fieldSelector}:not(textarea),
        :is(.jhs-btn,.jhs-filter-btn,.site-btn,.magnet-hub-btn,.pagination-btn,.jhs-select-trigger,.jhs-icon-btn,.card-btn,.jhs-option-row,.jhs-remark-badge):not(:where(.jhs-metric)), .jhs-table .tabulator-cell .jhs-btn,
        .jhs-dialog > .layui-layer-btn > a { min-height:var(--jhs-touch-target); }
        :is(.jhs-ui,.jhs-dialog) label:not(.jhs-setting-row):has(> :is(input[type="checkbox"],.jhs-switch,.mini-switch)) { min-height:var(--jhs-touch-target); }
        :where(.jhs-icon-btn, .card-btn) { width:var(--jhs-touch-target); min-width:var(--jhs-touch-target); height:var(--jhs-touch-target); }
    }
    ${buildFeedbackCss()}
    ${buildControlStatesCss(fieldSelector)}
</style>`;
}
