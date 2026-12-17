// @ts-check

/**
 * 独立低耦合的 JavDB 宿主视觉统一层（Host Polish Layer）。
 * 纯 CSS 浅层修饰，零 DOM 结构入侵；站方改版时仅影响局部美化，绝不破坏功能。
 */
export function buildJavDbHostPolishCss() {
    return `
<style>
    /* 1. JavDB 黑底顶栏中的 JHS 导航按钮融合 */
    :root :is(.navbar, #navbar-menu-user) :is(.jhs-setting-nav-item, .jhs-mini-setting-box, .historyBtnBox:not([hidden]):not(.jhs-is-hidden):not(:empty)) {
        display: inline-flex;
        align-items: center;
        gap: var(--jhs-space-1);
        padding: 0 var(--jhs-space-1);
    }
    :root :is(.navbar, #navbar-menu-user) :is(.jhs-nav-btn, .jhs-setting-nav-item > #setting-btn, .jhs-mini-setting-box > #mini-setting-btn, .historyBtnBox > .jhs-btn, .navbar-end > .jhs-btn):not(:where(.simple-setting *, .mini-simple-setting *, .jhs-popover *)) {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        height: var(--jhs-control-height-sm);
        min-height: var(--jhs-control-height-sm);
        padding: 0 var(--jhs-space-3) !important;
        border: 1px solid color-mix(in srgb, var(--jhs-overlay-text) 16%, transparent) !important;
        border-radius: var(--jhs-radius-sm);
        background: color-mix(in srgb, var(--jhs-overlay-text) 8%, transparent) !important;
        color: color-mix(in srgb, var(--jhs-overlay-text) 88%, var(--jhs-accent)) !important;
        box-shadow: none;
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-md);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight);
        text-decoration: none;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease);
    }
    :root :is(.navbar, #navbar-menu-user) .jhs-mini-setting-box > #mini-setting-btn {
        padding: 0 var(--jhs-space-2) !important;
    }
    :root :is(.navbar, #navbar-menu-user) :is(.jhs-nav-btn, .jhs-setting-nav-item > #setting-btn, .jhs-mini-setting-box > #mini-setting-btn, .historyBtnBox > .jhs-btn, .navbar-end > .jhs-btn):not(:where(.simple-setting *, .mini-simple-setting *, .jhs-popover *)):hover,
    :root :is(.navbar, #navbar-menu-user) .navbar-item.has-dropdown:is(:hover, :focus-within, .is-active) > :is(#setting-btn, .jhs-nav-btn) {
        border-color: color-mix(in srgb, var(--jhs-overlay-text) 30%, transparent) !important;
        background: color-mix(in srgb, var(--jhs-overlay-text) 16%, transparent) !important;
        color: var(--jhs-overlay-text) !important;
    }
    :root :is(.navbar, #navbar-menu-user) :is(.jhs-nav-btn, .jhs-setting-nav-item > #setting-btn, .jhs-mini-setting-box > #mini-setting-btn, .historyBtnBox > .jhs-btn, .navbar-end > .jhs-btn):not(:where(.simple-setting *, .mini-simple-setting *, .jhs-popover *)):focus-visible {
        outline: 2px solid color-mix(in srgb, var(--jhs-overlay-text) 65%, var(--jhs-accent));
        outline-offset: 2px;
    }

    /* 2. JavDB 分类 Tab 与下方筛选按钮条统一 */
    :root .main-tabs-wrap {
        border-bottom: 1px solid var(--jhs-border);
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(.no-bottom):not(:where(.jhs-ui, .jhs-ui *)) {
        border-bottom: 1px solid var(--jhs-border);
        gap: var(--jhs-space-1);
        font-family: var(--jhs-font);
    }
    :root .main-tabs-wrap .main-tabs {
        border-bottom: 0;
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) ul {
        gap: var(--jhs-space-1);
        border-bottom: 0;
        padding-bottom: var(--jhs-space-1);
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) :is(li > a, > a) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        min-height: var(--jhs-control-height-sm);
        margin: 0;
        padding: var(--jhs-space-1) var(--jhs-space-3);
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-sm);
        background: transparent;
        color: var(--jhs-text-muted);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-ui);
        text-decoration: none;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease);
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) :is(li > a, > a):hover {
        border-color: var(--jhs-border);
        background: var(--jhs-surface-2);
        color: var(--jhs-text);
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) :is(li.is-active > a, > a.is-active, li > a.is-active, li > a[aria-current="page"], > a[aria-current="page"]) {
        border-color: color-mix(in srgb, var(--jhs-accent) 28%, transparent);
        background: var(--jhs-accent-tint) !important;
        color: var(--jhs-accent) !important;
        box-shadow: inset 0 -2px 0 var(--jhs-accent);
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) :is(li.is-active > a, > a.is-active, li > a.is-active, li > a[aria-current="page"], > a[aria-current="page"]):hover {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent-tint) !important;
        color: var(--jhs-accent) !important;
    }
    :root :is(.main-tabs, .sub-tabs, .tabs):not(:where(.jhs-ui, .jhs-ui *)) :is(li > a, > a):focus-visible {
        outline: 2px solid var(--jhs-focus);
        outline-offset: 2px;
    }
    :root .main-tabs-more {
        border-radius: var(--jhs-radius-sm);
        color: var(--jhs-text-muted);
    }
    :root .main-tabs-more.is-active {
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent);
    }
    :root .main-tabs-panel {
        border-color: var(--jhs-border);
        border-radius: 0 0 var(--jhs-radius-md) var(--jhs-radius-md);
        background: var(--jhs-surface);
        box-shadow: var(--jhs-shadow-md);
    }
    :root .main-tabs-panel-item {
        border-color: var(--jhs-border);
        border-radius: var(--jhs-radius-sm);
        color: var(--jhs-text);
    }
    :root .main-tabs-panel-item.is-active {
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
        color: var(--jhs-accent-text-on);
    }

    :root :is(.toolbar, .actor-filter-toolbar):not(:where(.jhs-ui, .jhs-ui *)) {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--jhs-space-2);
        padding: var(--jhs-space-2) 0 var(--jhs-space-3);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .button-group {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        margin: 0;
        line-height: normal;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        margin: 0;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons:not(.has-addons) {
        gap: var(--jhs-space-1);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons .button:not(.jhs-btn) {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: var(--jhs-space-1);
        height: var(--jhs-control-height-sm) !important;
        min-height: var(--jhs-control-height-sm) !important;
        margin: 0;
        padding: 0 var(--jhs-space-3) !important;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-sm) !important;
        background: var(--jhs-surface);
        color: var(--jhs-text);
        box-shadow: none;
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-md) !important;
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight) !important;
        text-decoration: none;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons.has-addons .button:not(.jhs-btn) {
        border-radius: 0 !important;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons.has-addons .button:not(.jhs-btn):not(:last-child) {
        margin-right: -1px;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons.has-addons .button:not(.jhs-btn):first-child {
        border-top-left-radius: var(--jhs-radius-sm) !important;
        border-bottom-left-radius: var(--jhs-radius-sm) !important;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons.has-addons .button:not(.jhs-btn):last-child {
        border-top-right-radius: var(--jhs-radius-sm) !important;
        border-bottom-right-radius: var(--jhs-radius-sm) !important;
        margin-right: 0;
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons .button:not(.jhs-btn):hover {
        position: relative;
        z-index: var(--jhs-z-content);
        border-color: var(--jhs-border-strong);
        background: var(--jhs-surface-hover);
        color: var(--jhs-text);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons .button:not(.jhs-btn):is(.is-info, .is-primary, .is-link, .is-active, .is-selected, [aria-pressed="true"], [aria-current="true"]) {
        position: relative;
        z-index: var(--jhs-z-content);
        border-color: var(--jhs-accent);
        background: var(--jhs-accent);
        color: var(--jhs-accent-text-on);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons .button:not(.jhs-btn):is(.is-info, .is-primary, .is-link, .is-active, .is-selected, [aria-pressed="true"], [aria-current="true"]):hover {
        z-index: var(--jhs-z-elevated);
        border-color: var(--jhs-accent-hover);
        background: var(--jhs-accent-hover);
        color: var(--jhs-accent-text-on);
    }
    :root :is(.toolbar, .actor-filter-toolbar) .buttons .button:not(.jhs-btn):focus-visible {
        position: relative;
        z-index: var(--jhs-z-elevated);
        outline: 2px solid var(--jhs-focus);
        outline-offset: 2px;
    }

    /* 3. JavDB 详情页磁力区上方按钮统一 */
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(.magnet-sort, .level):not(:where(.item *, [data-jhs-magnet-row] *)) {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--jhs-space-2);
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .buttons:not(:where(.item *, [data-jhs-magnet-row] *, .jhs-popover *, .jhs-ui *)) {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--jhs-space-2);
        margin: 0;
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .select:has(> .jhs-select-control) {
        height: auto;
        min-height: var(--jhs-control-height-sm);
        font-size: var(--jhs-font-size-md);
        vertical-align: middle;
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .jhs-select-trigger:not(:where(.jhs-popover *)),
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)) {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        height: var(--jhs-control-height-sm) !important;
        min-height: var(--jhs-control-height-sm) !important;
        margin: 0 !important;
        padding: 0 var(--jhs-space-3) !important;
        border: 1px solid var(--jhs-border) !important;
        border-radius: var(--jhs-radius-sm) !important;
        background: var(--jhs-surface) !important;
        color: var(--jhs-text) !important;
        box-shadow: none !important;
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-md) !important;
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight) !important;
        text-decoration: none;
        vertical-align: middle;
        transition: background-color var(--jhs-motion-fast) var(--jhs-ease),
                    border-color var(--jhs-motion-fast) var(--jhs-ease),
                    color var(--jhs-motion-fast) var(--jhs-ease);
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)) {
        justify-content: center;
        gap: var(--jhs-space-1);
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .jhs-select-trigger:not(:where(.jhs-popover *)):hover,
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .jhs-select-control.is-open > .jhs-select-trigger:not(:where(.jhs-popover *)),
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)):hover {
        border-color: var(--jhs-border-strong) !important;
        background: var(--jhs-surface-hover) !important;
        color: var(--jhs-text) !important;
    }
    :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)):focus-visible {
        outline: 2px solid var(--jhs-focus);
        outline-offset: 2px;
    }
    @media (max-width:767px), (pointer:coarse) {
        :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .jhs-select-trigger:not(:where(.jhs-popover *)),
        :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)) {
            height: var(--jhs-touch-target) !important;
            min-height: var(--jhs-touch-target) !important;
        }
    }
</style>`;
}
