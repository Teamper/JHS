// @ts-check

// 页面底色只作用于已由宿主适配器识别的浏览工作区，登录和账户等页面保留站点主题。
const pageBackground = `
    html:root[data-jhs-theme],
    html:root[data-jhs-theme] body {
        background-color: var(--jhs-bg);
    }
`;

// 详情控制器只负责区域标记和插槽，站点列布局与磁链行样式跟随 JavDB 详情路由。
const DETAIL_LAYOUT_CSS = `
    [data-jhs-workspace-site="javdb"] [data-jhs-magnets] { container:jhs-magnets / inline-size; min-width:0; }
    [data-jhs-workspace-site="javdb"] [data-jhs-host-region="resources"] { margin:0; min-width:0; }
    [data-jhs-workspace-site="javdb"] [data-jhs-host-region="summary"] > .columns { margin-inline:0; min-width:0; }
    @media (min-width:768px) and (hover:hover) {
        [data-jhs-workspace-site="javdb"][data-jhs-detail-cover-ratio] .columns:has(> .column-video-cover) { display:grid; grid-template-columns:minmax(0,var(--jhs-detail-cover-ratio)) minmax(0,1fr); }
        [data-jhs-workspace-site="javdb"][data-jhs-detail-cover-ratio] .columns:has(> .column-video-cover) > :is(.column-video-cover,.column-video-info) { width:auto; min-width:0; max-width:none; }
    }
    [data-jhs-workspace-site="javdb"] [data-jhs-host-region="resources"] > .column { padding:0; min-width:0; }
    [data-jhs-workspace-site="javdb"] [data-jhs-resource-surface] { margin:0; padding:var(--jhs-space-4); box-sizing:border-box; min-width:0; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); color:var(--jhs-text); }
    [data-jhs-workspace-site="javdb"] [data-jhs-resource-body] { padding:0; border:0; background:transparent; color:inherit; }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnets] > .magnet-sort { margin-bottom:var(--jhs-space-3); }
    [data-jhs-workspace-site="javdb"] #magnets-content [data-jhs-magnet-row] { display:grid; grid-template-columns:minmax(0,1fr); grid-template-areas:"info" "date" "actions"; gap:var(--jhs-space-2); align-items:center; margin:0; padding:var(--jhs-space-3); box-sizing:border-box; border-bottom:1px solid var(--jhs-border); background:var(--jhs-surface)!important; }
    [data-jhs-workspace-site="javdb"] #magnets-content [data-jhs-magnet-row]:last-child { border-bottom:0; }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="info"] .name { color:var(--jhs-text); font-size:var(--jhs-font-size-md); font-weight:var(--jhs-font-weight-semibold); }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="date"] { color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part] { width:auto!important; min-width:0; max-width:100%; margin:0!important; padding:0; }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="info"] { grid-area:info; overflow-wrap:anywhere; }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="date"] { grid-area:date; white-space:nowrap; }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="actions"] { grid-area:actions; display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); }
    [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="actions"] > :is(a,button) { display:inline-flex; flex:0 0 auto; align-items:center; justify-content:center; box-sizing:border-box; height:var(--jhs-control-height)!important; min-height:var(--jhs-control-height)!important; margin:0!important; padding:0 var(--jhs-space-3)!important; border:1px solid var(--jhs-border)!important; border-radius:var(--jhs-radius-sm)!important; background:var(--jhs-surface)!important; color:var(--jhs-text)!important; font-size:var(--jhs-font-size-control, var(--jhs-font-size-sm)); line-height:var(--jhs-line-height-tight)!important; }
    @container jhs-magnets (min-width:768px) {
        [data-jhs-workspace-site="javdb"] #magnets-content [data-jhs-magnet-row] { grid-template-columns:minmax(0,1fr) max-content max-content; grid-template-areas:"info date actions"; gap:var(--jhs-space-4); }
    }
    @container jhs-magnets (max-width:767px) {
        [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="actions"] > :is(a,button) { height:var(--jhs-touch-target)!important; min-height:var(--jhs-touch-target)!important; }
    }
    @media (pointer:coarse) {
        [data-jhs-workspace-site="javdb"] [data-jhs-magnet-part="actions"] > :is(a,button) { height:var(--jhs-touch-target)!important; min-height:var(--jhs-touch-target)!important; }
    }
`;

// 宿主拥有 DOM。只给详情工作区已经标识的区域配色，不改动宿主的 data-theme。
export function buildDetailSurfaceCss() {
    const detail = ':root[data-jhs-theme] [data-jhs-workspace-site="javdb"]';
    return `
    @media (min-width:768px) and (pointer:fine) {
        ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) {
            font-size: var(--jhs-font-size-md);
        }
        ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) > .has-text-grey {
            font-size: var(--jhs-font-size-sm) !important;
        }
    }
    ${detail} {
        color: var(--jhs-text);
        font-family: var(--jhs-font);
    }
    ${detail} > :is(.title, .video-title),
    ${detail} > :is(.title, .video-title) strong,
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *),
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) strong {
        color: var(--jhs-text);
    }
    /* JavDB 深色模式会强制指定外层信息区、内层 panel 及字段文字颜色。 */
    ${detail} :is(.video-meta-panel, .movie-panel-info) {
        background: var(--jhs-surface) !important;
        color: var(--jhs-text);
        border-radius: var(--jhs-radius-md);
        box-shadow: none;
    }
    ${detail} .video-meta-panel {
        box-shadow: inset 0 0 0 1px var(--jhs-border);
    }
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) {
        border-color: var(--jhs-border);
    }
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) > .value {
        color: var(--jhs-text) !important;
    }
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) > .has-text-grey {
        color: var(--jhs-text-muted) !important;
    }
    ${detail} .movie-panel-info .panel-block:not(:where(.modal, [role="dialog"]) *) > .value a:not(.button, .jhs-btn, .actor-female, .actor-male) {
        color: var(--jhs-accent-text);
    }
    ${detail} .movie-panel-info .review-buttons .review-title a:has(> .tag):not(:where(.modal, [role="dialog"]) *) {
        text-decoration: none;
    }
    ${detail} .movie-panel-info .review-buttons .review-title .tag:not(:where(.modal, [role="dialog"]) *) {
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
        height: auto;
        min-height: 24px;
        margin: 0;
        padding: 0 var(--jhs-space-2);
        border: 1px solid color-mix(in srgb, var(--jhs-accent) 28%, transparent);
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent-text);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight);
    }
    ${detail} .movie-panel-info .first-block > .copy-to-clipboard.is-white {
        background: transparent;
        color: var(--jhs-text);
        border-color: transparent;
    }
    ${detail} .movie-panel-info .first-block > .copy-to-clipboard.is-white:hover {
        background: var(--jhs-surface-hover);
    }
    /* 只有独占一行的预览图才接管外层间距，保留多栏布局的列间距。 */
    ${detail} > [data-jhs-host-region="gallery"]:has(> .column:only-child [data-jhs-native-gallery]) {
        margin: var(--jhs-space-5) 0;
    }
    ${detail} > [data-jhs-host-region="gallery"] > .column:only-child:has([data-jhs-native-gallery]) {
        padding: 0;
    }
    ${detail} .message.video-panel > .message-body > [data-jhs-native-gallery] {
        margin: 0;
    }
    /* 预览图网格本身已有卡片背景，去掉外层 message 额外的灰底和内边距。 */
    ${detail} .message.video-panel:has([data-jhs-native-gallery]),
    ${detail} .message.video-panel > .message-body:has([data-jhs-native-gallery]) {
        background: transparent;
        border: 0;
        box-shadow: none;
        padding: 0;
    }
`;
}

const COMMON_CSS = `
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
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md));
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
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md)) !important;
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

    /* 3. 演员栏标题不拆行，姓名颜色保留宿主的性别标识。 */
    :is(.movie-panel-info, .video-meta-panel) .panel-block:has(a[href^="/actors/"]) > strong {
        flex-shrink: 0;
        white-space: nowrap;
    }
`;

// #34 按工具栏实际宽度排版。长筛选组不依赖链接参数或图标，双按钮组保持原样。
export function buildMobileFilterCss() {
    const toolbar = ':root .toolbar:not(:where(.jhs-ui, .jhs-ui *))';
    const sequence = '.button ~ .button ~ .button ~ .button';
    const group = `${toolbar}.video-toolbar > .toolbar-filters`;
    const filters = `:is(${group} > .buttons.has-addons, ${toolbar}:not(.video-toolbar) .buttons:has(> ${sequence}))`;
    return `
    ${toolbar}.video-toolbar, ${toolbar}:not(.video-toolbar):has(.buttons > ${sequence}) {
        container: jhs-list-filters / inline-size;
    }
    @container jhs-list-filters (max-width: 768px) {
        ${group}, ${toolbar}:not(.video-toolbar) .button-group:has(.buttons > ${sequence}),
        ${filters} {
            box-sizing: border-box;
            flex: 1 0 100%;
            width: 100% !important;
            min-width: 0;
            max-width: 100% !important;
        }
        ${filters} {
            display: grid !important;
            grid-template-columns: repeat(auto-fit, minmax(min(calc(50% - var(--jhs-space-1)), 10rem), 1fr));
            gap: var(--jhs-space-1);
        }
        ${filters} > .button:not(.jhs-btn) {
            margin: 0 !important;
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0;
            height: auto !important;
            min-height: var(--jhs-touch-target) !important;
            white-space: normal;
            overflow-wrap: anywhere;
            border-radius: var(--jhs-radius-sm) !important;
        }
    }`;
}

export function buildMagnetCss() {
    // 新版磁链区由宿主管理类型和排序，保留原生开合、选择及计数更新。
    const magnetMenu = ':root :is(#magnets, [data-controller~="magnet-sort"], [data-jhs-resource-surface], .magnet-links) .dropdown-content:not(:where(.item *, .jhs-ui *))';
    const magnetOption = magnetMenu + ' .dropdown-item:where(a, button, [role="menuitem"], [data-action]):not(:where([hidden]))';
    return `
    /* 4. JavDB 详情页磁力区上方按钮统一 */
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
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md));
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
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md)) !important;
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
    :root :is(#magnets, [data-controller~="magnet-sort"], [data-jhs-resource-surface], .magnet-links) .dropdown[hidden] {
        display: none;
    }
    ${magnetMenu} {
        box-sizing: border-box;
        padding: var(--jhs-space-1);
        min-width: min(210px, 100vw - 2 * var(--jhs-space-4));
        max-height: min(420px, 70dvh);
        overflow-y: auto;
        overscroll-behavior: contain;
        border: 1px solid var(--jhs-border);
        border-radius: var(--jhs-radius-md);
        background: var(--jhs-surface);
        box-shadow: var(--jhs-shadow-md);
        color: var(--jhs-text);
        font-family: var(--jhs-font);
    }
    ${magnetMenu} .dropdown-divider {
        margin: var(--jhs-space-1);
        background: var(--jhs-border);
    }
    ${magnetMenu} .dropdown-item {
        padding: var(--jhs-space-1) var(--jhs-space-3);
        color: var(--jhs-text-muted);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
    }
    ${magnetOption} {
        display: flex;
        background: transparent;
        font-family: inherit;
        text-align: left;
        align-items: center;
        justify-content: space-between;
        gap: var(--jhs-space-2);
        min-height: var(--jhs-control-height);
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-sm);
        color: var(--jhs-text);
        font-size: var(--jhs-font-size-control, var(--jhs-font-size-md));
        line-height: var(--jhs-line-height-tight);
        text-decoration: none;
    }
    ${magnetOption}:hover {
        background: var(--jhs-surface-hover);
    }
    ${magnetMenu} .dropdown-item:is(.is-active, [aria-selected="true"], [aria-checked="true"]) {
        background: var(--jhs-accent-tint);
        color: var(--jhs-accent-text);
        border-color: var(--jhs-accent);
    }
    ${magnetMenu} .dropdown-item:focus-visible {
        outline: 2px solid var(--jhs-focus);
        outline-offset: -2px;
    }

    /* 5. 仅覆盖宿主资源标签，不影响列表、类别和 JHS 自有徽标。 */
    #magnets-content .magnet-name .name {
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-md);
        font-weight: var(--jhs-font-weight-semibold);
    }
    #magnets-content .magnet-name .meta,
    #magnets-content .item .date,
    #magnets-content .item .date .time {
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-sm);
        color: var(--jhs-text-muted) !important;
    }
    #magnets-content .magnet-name .tags {
        gap: var(--jhs-space-1);
        padding-top: var(--jhs-space-1);
        margin: 0;
    }
    #magnets-content .magnet-name .tag {
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
        height: auto;
        min-height: 24px;
        margin: 0;
        padding: 0 var(--jhs-space-2);
        border: 1px solid transparent;
        border-radius: var(--jhs-radius-pill);
        background: var(--jhs-surface-2);
        color: var(--jhs-text-muted);
        font-family: var(--jhs-font);
        font-size: var(--jhs-font-size-xs);
        font-weight: var(--jhs-font-weight-semibold);
        line-height: var(--jhs-line-height-tight);
    }
    #magnets-content .magnet-name .tag:is(.is-primary, .is-success) {
        background: var(--jhs-success-tint);
        color: var(--jhs-success-text);
    }
    #magnets-content .magnet-name .tag.is-warning {
        background: var(--jhs-warning-tint);
        color: var(--jhs-warning-text);
    }
    #magnets-content .magnet-name .tag.is-danger {
        background: var(--jhs-danger-tint);
        color: var(--jhs-danger-text);
    }
    @media (max-width:767px), (pointer:coarse) {
        ${magnetOption} {
            min-height: var(--jhs-touch-target);
        }
        :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) .jhs-select-trigger:not(:where(.jhs-popover *)),
        :root :is([data-controller~="magnet-sort"], [data-jhs-resource-surface], [data-jhs-host-region="resources"], .magnet-links) :is(a.button, button.button):not(:where(.item *, [data-jhs-magnet-row] *, .jhs-btn, .jhs-popover *, .jhs-ui *)) {
            height: var(--jhs-touch-target) !important;
            min-height: var(--jhs-touch-target) !important;
        }
    }
`;
}

/**
 * 独立低耦合的 JavDB 宿主视觉统一层（Host Polish Layer）。
 * 纯 CSS 浅层修饰，零 DOM 结构入侵；站方改版时仅影响局部美化，绝不破坏功能。
 */
export function buildJavDbHostPolishCss(route = "other") {
    const isDetail = route === "detail" || route === "owned-detail";
    return `<style>
    ${isDetail || route === "list" ? pageBackground : ""}
    ${route === "detail" ? DETAIL_LAYOUT_CSS + buildDetailSurfaceCss() : ""}
    ${COMMON_CSS}
    ${route === "list" ? buildMobileFilterCss() : ""}
    ${isDetail ? buildMagnetCss() : ""}
</style>`;
}
