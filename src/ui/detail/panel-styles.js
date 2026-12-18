// @ts-check

/** Shared styles for detail panels that may be mounted by more than one feature. */
export const SCREENSHOT_PANEL_STYLES = `
    .jhs-fc2-gallery-item { display:block; width:100%; min-width:0; padding:0; overflow:hidden; border:1px solid transparent; border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); aspect-ratio:3/2; cursor:zoom-in; }
    .jhs-fc2-gallery-item:focus-visible { border-color:var(--jhs-accent); outline:2px solid var(--jhs-accent); outline-offset:2px; }
    .jhs-fc2-gallery__image { display:block; width:100%; height:100%; object-fit:cover; }
    .jhs-screenshot-thumbnail { display:block; width:112px; max-width:100%; cursor:zoom-in; }
    .jhs-screenshot-thumbnail img { display:block; width:100%; object-fit:contain; }
    .jhs-screenshot-providers { display:flex; flex-wrap:wrap; justify-content:center; gap:var(--jhs-space-half); }
    .screen-container[data-jhs-screenshot-mode="manual"] { grid-column:1 / -1; width:100%; max-width:none; }
    .jhs-screenshot-result { display:grid; justify-items:center; }
    .jhs-screenshot-retry { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:var(--jhs-space-2); }
`;

export function buildDetailPanelCss() {
    return `
        .jhs-review-panel { min-width:0; }
        .jhs-panel-header { display:flex; min-height:var(--jhs-control-height); align-items:center; justify-content:space-between; flex-wrap:wrap; gap:var(--jhs-space-3); margin-bottom:var(--jhs-space-3); }
        .jhs-panel-header h3 { margin:0; color:var(--jhs-text); font-size:var(--jhs-font-size-lg); font-weight:var(--jhs-font-weight-semibold); line-height:var(--jhs-line-height-ui); }
        .jhs-panel-header__actions { display:inline-flex; align-items:center; flex-wrap:wrap; gap:var(--jhs-space-2); margin-left:auto; }
        .jhs-panel-source-status { display:inline-flex; align-items:center; flex-wrap:wrap; gap:var(--jhs-space-1); }
        .jhs-panel-toggle { flex:none; }
        .jhs-review-list { display:grid; }
        .jhs-review-item { min-width:0; padding:var(--jhs-space-4) 0; border-bottom:1px solid color-mix(in srgb,var(--jhs-border) 55%,transparent); }
        .jhs-review-item:last-child { border-bottom:0; }
        .jhs-review-meta { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-1) var(--jhs-space-3); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-md); }
        .jhs-review-author { color:var(--jhs-text); font-size:var(--jhs-font-size-md); font-weight:var(--jhs-font-weight-semibold); }
        .jhs-review-floor { margin-left:auto; color:var(--jhs-text-faint); }
        .jhs-review-content { margin:var(--jhs-space-3) 0 0; color:var(--jhs-text); font-size:var(--jhs-font-size-md); line-height:var(--jhs-line-height-read); overflow-wrap:anywhere; white-space:pre-wrap; }
        .jhs-review-link { display:inline-flex; align-items:center; gap:var(--jhs-space-1); margin:0 var(--jhs-space-1); padding:var(--jhs-space-1) var(--jhs-space-2); border:0; border-radius:var(--jhs-radius-pill); background:var(--jhs-accent-tint); color:var(--jhs-accent-text); font:inherit; font-size:var(--jhs-font-size-sm); line-height:var(--jhs-line-height-ui); text-decoration:none; vertical-align:baseline; cursor:pointer; }
        .jhs-review-link-copy { color:var(--jhs-text-muted); }
        .jhs-review-link-wrap { display:flex; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); width:100%; margin:var(--jhs-space-1) 0; }
        .jhs-review-inline-controls { display:inline-flex; align-items:center; gap:var(--jhs-space-1); margin:0 var(--jhs-space-1); }
        .jhs-review-link-main { display:inline-flex; align-items:center; flex-wrap:wrap; gap:var(--jhs-space-1); }
        .jhs-review-link-actions { display:inline-flex; align-items:center; gap:var(--jhs-space-1); margin-left:auto; flex-shrink:0; }
        .jhs-review-offline-btn { background:var(--jhs-accent-tint); color:var(--jhs-accent-text); }
        .jhs-panel-state { padding:var(--jhs-space-4) 0; color:var(--jhs-text-muted); text-align:center; }
        .jhs-panel-footer { display:flex; justify-content:center; padding-top:var(--jhs-space-3); }
        .jhs-panel-end { color:var(--jhs-text-faint); font-size:var(--jhs-font-size-sm); }
        @media (max-width:767px),(pointer:coarse) { a.jhs-review-link { min-height:var(--jhs-touch-target); min-width:var(--jhs-touch-target); } }
        @media (max-width:767px) { .jhs-review-floor { width:100%; margin-left:0; } }
        .jhs-related-panel { min-width:0; }
        .jhs-related-list { display:grid; }
        .jhs-related-item { display:grid; gap:var(--jhs-space-2); padding:var(--jhs-space-3) 0; border-bottom:1px solid color-mix(in srgb,var(--jhs-border) 55%,transparent); }
        .jhs-related-item:last-child { border-bottom:0; }
        .jhs-related-heading { display:flex; min-width:0; align-items:baseline; gap:var(--jhs-space-2); }
        .jhs-related-index { flex:none; color:var(--jhs-text-faint); font-size:var(--jhs-font-size-md); }
        .jhs-related-title { min-width:0; overflow:hidden; color:var(--jhs-accent); font-size:var(--jhs-font-size-lg); font-weight:var(--jhs-font-weight-semibold); text-overflow:ellipsis; text-decoration:none; white-space:nowrap; }
        .jhs-related-meta { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2) var(--jhs-space-4); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-md); }
        .jhs-related-time { color:var(--jhs-text-faint); font-size:var(--jhs-font-size-md); white-space:nowrap; }
        .jhs-detail-owned-slot :is(.jhs-review-item,.jhs-related-item) { padding:var(--jhs-space-3); border-bottom-color:var(--jhs-border); }
        .jhs-detail-owned-slot .jhs-panel-header { padding-bottom:var(--jhs-space-3); margin-bottom:0; border-bottom:1px solid var(--jhs-border); }
        .jhs-detail-owned-slot .jhs-panel-header:has(.jhs-panel-toggle[aria-expanded="false"]) { padding-bottom:0; border-bottom:0; }
        .jhs-detail-owned-slot .jhs-panel-footer { padding:var(--jhs-space-3); }
        .jhs-detail-owned-slot :is(.jhs-review-meta,.jhs-related-meta,.jhs-related-time) { font-size:var(--jhs-font-size-sm); }
        .jhs-detail-owned-slot .jhs-related-title { white-space:normal; overflow-wrap:anywhere; }
        .jhs-detail-owned-slot .jhs-related-time { white-space:normal; overflow-wrap:anywhere; }
    `;
}
