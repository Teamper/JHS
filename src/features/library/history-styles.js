// @ts-check

/** History dialog styles registered with its Library Feature. */
export const HISTORY_BASE_STYLES = `                .jhs-history-layout { display:flex; flex-direction:column; flex:1; height:100%; min-height:0; min-width:0; box-sizing:border-box; padding:var(--jhs-space-3) var(--jhs-space-4); overflow-y:auto; overflow-x:hidden; gap:var(--jhs-space-3); }
.jhs-history-record-search .jhs-select-control, .jhs-history-record-search select, .jhs-history-record-search .jhs-history-conditions { display:none; }
.jhs-history-conditions[open] { flex-basis:100%; min-width:0; }
.jhs-history-conditions .jhs-toolbar { margin-top:var(--jhs-space-2); flex-wrap:wrap; }
.jhs-history-conditions .jhs-field { flex:1 1 10em; min-width:0; }
.sub-btns-menu [aria-pressed="true"] { color:var(--jhs-accent-text); background:var(--jhs-accent-tint); }
                .jhs-history-layout > :not(#table-container) { flex-shrink:0; }
                .jhs-history-dialog #filterBox, .jhs-history-dialog #allSelectBox { display:flex; align-items:center; flex-wrap:wrap; gap:var(--jhs-space-2); }
                .jhs-history-selection-summary { color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); }
                .jhs-history-dialog #table-container { flex:1 1 0; min-height:240px; overflow-x:hidden; }
                .sub-btns { position:relative; display:inline-block; }
                .table-link-param { cursor:pointer; }
                .action-btns { display:flex; justify-content:center; gap:var(--jhs-space-2); }
                .jhs-history-edit-field { width:100%; padding:var(--jhs-space-2); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); }
                .jhs-history-edit-field[readonly] { background:var(--jhs-input-bg); }
                textarea.jhs-history-edit-field { min-height:60px; overflow-y:auto; }
            `;

export const HISTORY_DETAIL_STYLES = `.jhs-history-car-number { display:inline-flex; align-items:center; white-space:nowrap; font-variant-numeric:tabular-nums; }
.jhs-table .tabulator-responsive-collapse { background:inherit!important; border-top:1px solid var(--jhs-border); border-bottom:1px solid var(--jhs-border); color:var(--jhs-text); }
.jhs-history-more-icon { display:none; }
.jhs-history-dialog .jhs-table .jhs-history-choice-cell { padding:0; justify-content:center; }
.jhs-history-dialog .jhs-table .tabulator-col:has(.jhs-history-choice-label) .tabulator-col-content { padding:0; display:flex; justify-content:center; }
.jhs-history-choice-label { width:var(--jhs-touch-target); min-height:var(--jhs-touch-target); margin:0; padding:0; border:0; background:transparent; justify-content:center; }
.jhs-details-toggle[aria-expanded="true"] svg { transform:rotate(180deg); }
@media(max-width:767px),(pointer:coarse) { .jhs-history-more-label { display:none; } .jhs-history-more-icon { display:inline-flex; } .jhs-history-dialog .jhs-table .tabulator-cell .jhs-btn { min-width:var(--jhs-touch-target); } }
.jhs-history-details { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr)); gap:var(--jhs-space-2); margin:0; padding:var(--jhs-space-3); text-align:left; }
.jhs-history-details > div { display:grid; grid-template-columns:5em minmax(0,1fr); gap:var(--jhs-space-2); }
.jhs-history-details :is(dt,dd) { margin:0; white-space:normal; overflow-wrap:anywhere; font-size:var(--jhs-font-size-sm); color:var(--jhs-text); }
.jhs-history-details dt { color:var(--jhs-text-muted); font-weight:var(--jhs-font-weight-normal); }`;

export const HISTORY_STYLES = HISTORY_BASE_STYLES + HISTORY_DETAIL_STYLES + `
@media(max-width:767px) {
    .jhs-history-dialog .tabulator-paginator label { display:none; }
    .jhs-history-dialog.jhs-history-layout {
        padding-inline:var(--jhs-space-2);
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer {
        padding-inline:var(--jhs-space-1);
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-footer-contents {
        display:grid;
        grid-template-columns:minmax(0,1fr);
        gap:var(--jhs-space-2);
        align-items:center;
        padding-inline:0;
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-page-counter {
        text-align:center;
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-paginator {
        display:grid;
        grid-template-columns:auto auto minmax(0,1fr) auto auto;
        grid-template-rows:auto auto;
        align-items:center;
        width:100%;
        min-width:0;
        margin-left:0;
        gap:var(--jhs-space-1);
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-paginator .jhs-select-control {
        grid-column:1 / -1;
        justify-self:center;
        min-width:0;
        margin-bottom:var(--jhs-space-half);
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-paginator .jhs-select-control > .jhs-select-trigger {
        width:auto;
        min-width:96px;
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-paginator .tabulator-page {
        min-width:var(--jhs-touch-target);
        min-height:var(--jhs-touch-target);
        padding-inline:2px;
        font-size:var(--jhs-font-size-xs);
        white-space:nowrap;
    }
    .jhs-history-dialog .jhs-table.tabulator .tabulator-footer .tabulator-pages {
        display:flex;
        flex-wrap:nowrap;
        justify-content:safe center;
        min-width:0;
        max-width:100%;
        overflow-x:auto;
        gap:var(--jhs-space-1);
        padding:0;
        margin:0;
        scrollbar-width:thin;
    }
}
`;
