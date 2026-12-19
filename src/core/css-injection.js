// @ts-check

import { getJavBusHiddenNavCss, getJavDbHiddenNavCss, l, r } from "./constants.js";
import { buildThemeCss } from "./theme.js";
import { buildJavDbHostPolishCss } from "./host-polish-styles.js";
import { buildUiPrimitivesCss } from "./ui-primitives.js";

/** CSS injection for site-specific layouts, global UI, and responsive behavior. */

function buildJavBusCss() { return `
<style>
    .top-bar { z-index:var(--jhs-z-host-topbar)!important; }
    ${getJavBusHiddenNavCss()}
    .masonry { display:grid; box-sizing:border-box; width:100%!important; height:100%!important; padding:0 var(--jhs-space-4)!important; column-gap:var(--jhs-space-3); row-gap:var(--jhs-space-3); grid-template-columns:repeat(4,minmax(0,1fr)); align-items:stretch; }
    .masonry .item { width:100%!important; min-width:0; top:initial!important; left:initial!important; float:none!important; position:relative!important; background-color:var(--jhs-surface); color:var(--jhs-text); }
    .masonry > .item:not(.avatar-box):not(:has(.avatar-box)) { display:flex; flex-direction:column; align-self:stretch; height:auto; box-sizing:border-box; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); overflow:hidden; transition:border-color var(--jhs-motion-fast) var(--jhs-ease), box-shadow var(--jhs-motion-fast) var(--jhs-ease); }
    .masonry > .item:not(.avatar-box):not(:has(.avatar-box)):hover { border-color:var(--jhs-border-strong); box-shadow:var(--jhs-shadow-md); }
    .masonry .movie-box { display:flex; flex-direction:column; flex:1 1 auto; width:100%!important; height:auto!important; margin:0!important; }
    .masonry > .item:not(.avatar-box):not(:has(.avatar-box)) > a, .masonry a.movie-box { display:flex; flex-direction:column; flex:1 1 auto; height:auto; min-width:0; padding:0; border:0; border-radius:0; background:transparent; box-shadow:none; color:inherit; text-decoration:none; }
    .masonry > .item:not(.avatar-box):not(:has(.avatar-box)) > a:focus-visible, .masonry a.movie-box:focus-visible { outline:2px solid var(--jhs-focus); outline-offset:-2px; }
    .masonry .movie-box .photo-frame { flex:0 0 auto; height:auto!important; margin:0!important; position:relative; overflow:hidden; }
    .masonry .movie-box img { width:100%; max-height:500px; height:auto; object-fit:contain; object-position:top; transform:none!important; transition:none!important; }
    .masonry .movie-box .photo-frame img { height:100%!important; }
    .masonry .photo-info span { display:inline-block; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .photo-info { display:flex; flex-direction:column; flex:1 1 auto; gap:var(--jhs-space-2); min-width:0; padding:var(--jhs-space-2) var(--jhs-space-3); background:transparent; color:var(--jhs-text); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .photo-info > span { display:block; max-width:100%; min-width:0; overflow:visible; white-space:normal; }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .video-title { box-sizing:content-box; margin-bottom:var(--jhs-space-1); color:var(--jhs-text); line-height:var(--jhs-line-height-ui); min-block-size:4.5em; min-block-size:3lh; }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .item-tag { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-1); margin:0 0 var(--jhs-space-1); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .item-tag .btn { border-radius:var(--jhs-radius-sm); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) date { color:var(--jhs-text-muted); line-height:var(--jhs-line-height-ui); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) > a > date { padding:0 var(--jhs-space-3); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) > a > date:first-of-type { margin-top:auto; padding-top:var(--jhs-space-2); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) > a > date:last-of-type { padding-bottom:var(--jhs-space-2); }
    .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .photo-info .jhs-cover-tools { margin-top:auto; margin-left:auto; }
    .masonry > .item > :is(.jhs-media-badge, .jhs-card-reason) { flex:0 0 auto; }
    .masonry > .item > .jhs-media-badge { box-sizing:border-box; max-width:100%; padding:var(--jhs-space-1) var(--jhs-space-3) var(--jhs-space-2); }
    .photo-frame .mheyzo, .photo-frame .mcaribbeancom2 { margin-left:0!important; }
    .avatar-box { display:flex!important; width:100%!important; margin:0!important; }
    .avatar-box .photo-info { display:flex; align-items:center; justify-content:center; gap:var(--jhs-space-6); flex-direction:row; background-color:var(--jhs-surface)!important; color:var(--jhs-text); }
    footer:not(:where(.jhs-ui, .jhs-ui *)) { display:none!important; }
    .video-title { display:-webkit-box!important; height:auto; white-space:normal!important; -webkit-box-orient:vertical; -webkit-line-clamp:3; }
    @media(max-width:767px) { .masonry .item:not(.avatar-box):not(:has(.avatar-box)) .video-title { min-block-size:3em; min-block-size:2lh; -webkit-line-clamp:2; } }
</style>`; }

function buildJavDbCss() { return `
<style>
    ${getJavDbHiddenNavCss()}
    .navbar { z-index:var(--jhs-z-host-nav)!important; padding:0; }
    .navbar-link:not(.is-arrowless) { padding-right:var(--jhs-space-6); }
    .sub-header, #footer, .app-desktop-banner,
    div[data-controller="movie-tab"] .tabs, h3.main-title,
    div.video-detail > div:nth-child(4) > div > div.tabs.no-bottom > ul > li:nth-child(3),
    div.video-detail > div:nth-child(4) > div > div.tabs.no-bottom > ul > li:nth-child(2),
    div.video-detail > div:nth-child(4) > div > div.tabs.no-bottom > ul > li:nth-child(1),
    .top-meta, .float-buttons { display:none!important; }
    div.tabs.no-bottom, .tabs ul { border-bottom:none!important; }
    [data-jhs-card-list], [data-jhs-primary-list] { display:grid; gap:var(--jhs-space-3); min-width:0; align-items:stretch; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item { position:relative!important; display:flex; flex-direction:column; align-self:stretch; min-width:0; width:100%; height:auto; box-sizing:border-box; margin:0; padding:0 0 var(--jhs-space-2); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); color:var(--jhs-text); overflow:hidden; transition:border-color var(--jhs-motion-fast) var(--jhs-ease), box-shadow var(--jhs-motion-fast) var(--jhs-ease); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item:hover { border-color:var(--jhs-border-strong); box-shadow:var(--jhs-shadow-md); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a, :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a.box { display:flex; flex-direction:column; flex:1 1 auto; height:auto; min-width:0; width:100%; box-sizing:border-box; margin:0; padding:0; border:0; border-radius:0; background:transparent; box-shadow:none; color:var(--jhs-text); text-decoration:none; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a.box:hover, :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a.box:focus, :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a.box:active { background:transparent; box-shadow:none; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a:focus-visible { outline:2px solid var(--jhs-focus); outline-offset:-2px; }
    @media(max-width:767px) { [data-jhs-native-recommendations] { grid-template-columns:repeat(2,minmax(0,1fr))!important; } }
    @media (min-width:768px) and (pointer:fine) {
        :root :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) > .item .video-title { font-size:var(--jhs-font-size-md); }
        :root :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) > .item :is(.score,.meta,.tags .tag) { font-size:var(--jhs-font-size-sm); }
    }
    [data-jhs-native-recommendations] .item { position:relative!important; }
    .item > a[data-jhs-fc2-primary="true"] { display:flex!important; flex-direction:column; width:100%!important; }
    .item > a[data-jhs-fc2-primary="true"] .cover, .item > a[data-jhs-fc2-primary="true"] .cover img { display:block!important; width:100%!important; }
    :root[data-jhs-theme] :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) > .item .cover { background:var(--jhs-surface-2); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item .cover { flex:0 0 auto; width:100%; overflow:hidden; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > a > img { flex:0 0 auto; display:block; width:100%; object-fit:cover; }
    :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) .item .cover img { transform:none!important; transition:none!important; }
    :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) .video-title { min-width:0; overflow:hidden; overflow-wrap:anywhere; display:-webkit-box; height:auto; white-space:normal!important; -webkit-box-orient:vertical; -webkit-line-clamp:3; }
    :root :is([data-jhs-card-list],[data-jhs-primary-list]) > .item .video-title { box-sizing:content-box; flex:0 0 auto; margin:0; padding:var(--jhs-space-2) var(--jhs-space-2) 0; color:var(--jhs-text); line-height:var(--jhs-line-height-ui); min-block-size:4.5em; min-block-size:3lh; -webkit-line-clamp:3; }
    @media(max-width:767px) { :root :is([data-jhs-card-list],[data-jhs-primary-list]) > .item .video-title { min-block-size:3em; min-block-size:2lh; -webkit-line-clamp:2; } }
    :is([data-jhs-card-list],[data-jhs-primary-list]) .video-title strong { color:var(--jhs-text); font-weight:var(--jhs-font-weight-semibold); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item a:visited .video-title, :is([data-jhs-card-list],[data-jhs-primary-list]) .item a:visited .video-title strong { color:var(--jhs-text-muted); }
    :root :is([data-jhs-card-list],[data-jhs-primary-list]) > .item :is(.score, .meta) { margin:0; padding:var(--jhs-space-1) var(--jhs-space-2) 0; color:var(--jhs-text-muted); line-height:var(--jhs-line-height-ui); }
    :root :is([data-jhs-card-list],[data-jhs-primary-list],[data-jhs-native-recommendations]) .item .score { display:flex; flex-wrap:wrap; align-items:baseline; column-gap:var(--jhs-space-2); row-gap:var(--jhs-space-half); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item:not(:has(> .tags)) > a:not(:has(.tags)) > :is(.meta, .score):last-child { margin-top:auto; }
    :root :is([data-jhs-card-list],[data-jhs-primary-list]) > .item .tags { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-start; gap:var(--jhs-space-1); margin:auto 0 0; padding:var(--jhs-space-2) var(--jhs-space-2) 0; min-height:var(--jhs-control-height-sm); box-sizing:border-box; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > .tags { flex:0 0 auto; margin-top:auto; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item .tags .tag,
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item .tags.has-addons .tag:not(:first-child),
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item .tags.has-addons .tag:not(:last-child) { margin:0; height:auto; min-height:22px; padding:var(--jhs-space-half) var(--jhs-space-2); border-radius:var(--jhs-radius-sm); line-height:var(--jhs-line-height-tight); font-weight:var(--jhs-font-weight-semibold); }
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item .tags > a:not(.jhs-btn) { color:var(--jhs-text-muted); line-height:var(--jhs-line-height-tight); text-decoration:none; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) .item .tags > a:not(.jhs-btn):hover { color:var(--jhs-text); text-decoration:underline; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > :is(.jhs-media-badge, .jhs-card-reason) { flex:0 0 auto; }
    :is([data-jhs-card-list],[data-jhs-primary-list]) > .item > .jhs-media-badge { box-sizing:border-box; max-width:100%; padding:var(--jhs-space-1) var(--jhs-space-2) 0; }
    .main-tabs, .tabs { overflow-x:hidden; flex-wrap:wrap; justify-content:flex-start; }
    .main-tabs ul, .tabs ul { flex-wrap:wrap; flex-grow:0; }
    .toolbar { display:flex; }
</style>`; }

const F = `
<style>
    .fr-btn { float:right; margin-left:var(--jhs-space-1)!important; }
    .menu-box { position:fixed; right:var(--jhs-space-3); top:50%; display:flex; flex-direction:column; gap:var(--jhs-space-2); z-index:var(--jhs-z-dropdown); transform:translateY(-50%); }
    .do-hide { display:none!important; }
    .jhs-icon { width:var(--jhs-icon-sm); height:var(--jhs-icon-sm); }
    .tool-box .jhs-icon { width:var(--jhs-icon-lg); height:var(--jhs-icon-lg); }
    .jhs-nav-btn { font-weight:var(--jhs-font-weight-semibold); }
    .tabulator .tabulator-row .action-cell-dropdown { overflow:visible!important; }
    .tabulator .tabulator-row.tabulator-selectable:hover { cursor:default!important; }
    .tabulator .tabulator-col.tabulator-sortable[aria-sort="ascending"] .tabulator-arrow { border-bottom-color:var(--jhs-accent)!important; }
    .tabulator .tabulator-col.tabulator-sortable[aria-sort="descending"] .tabulator-arrow { border-top-color:var(--jhs-accent)!important; }
    .tabulator-responsive-collapse { border-top:none!important; }
    .tabulator-responsive-collapse table { margin-left:var(--jhs-space-6)!important; }
    .tabulator-cell { height:auto!important; }
    .tabulator .tabulator-cell { white-space:normal!important; text-overflow:clip!important; }
    .tabulator-tableholder { overflow-x:hidden!important; }
</style>`;

/**
 * Register core and host styles through the owning document's style port.
 * @param {import("../contracts/ports.js").StylePort} styles
 * @param {string} [route] Route already classified by the host adapter.
 */
export function injectCoreCss(styles, route = "other") {
    const register = (/** @type {string} */ id, /** @type {string} */ css) => styles.register(id, css.replace(/^\s*<style\b[^>]*>|<\/style>\s*$/g, ""));
    register("jhs-core-theme", buildThemeCss());
    if (l) register("jhs-host-javbus", buildJavBusCss());
    if (r) register("jhs-host-javdb", buildJavDbCss());
    register("jhs-core-layout", F);
    register("jhs-ui-primitives", buildUiPrimitivesCss());
    if (r) register("jhs-host-javdb-polish", buildJavDbHostPolishCss(route));
}
