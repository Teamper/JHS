// @ts-check

import { getDetailResourceAdapter } from "../../ui/detail/detail-resource-adapter.js";
import { NativeDetailMediaController, NATIVE_DETAIL_MEDIA_CSS } from "./native-detail-media-controller.js";

/** @typedef {any} JQueryHandle Legacy jQuery runtime handle. */

/** 非破坏性详情工作区：仅标记宿主稳定块，并为 JHS 自有内容提供固定插槽。 */
export class DetailWorkspaceController {
    /** @param {{hostAdapter: any, scope: import("../../core/lifecycle-scope.js").LifecycleScope, styles: any, eventBus: any, ui: {jquery: (value: any) => any, enhanceSelect: (controller: any) => any, refreshSelect: (select: any) => any, openImageViewer: (source: any, options?: any) => any}}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.lifecycleScope = options.scope;
        this.styles = options.styles;
        this.eventBus = options.eventBus;
        this.ui = options.ui;
        this.styleRelease = null;
        /** @type {NativeDetailMediaController|null} */ this.nativeMedia = null;
        /** @type {JQueryHandle | null} */ this.hostRoot = null;
        /** @type {Map<Element, string>} */ this.regionMarks = new Map();
        /** @type {Set<Element>} */ this.actionMarks = new Set();
        /** @type {any} */ this.resourceObserver = null;
        /** @type {number | null} */ this.scheduledResourceFrame = null;
        /** @type {(() => void) | null} */ this.cancelScheduledResourceFrame = null;
    }
    getCss() {
        const hostActions = [".jhs-detail-host-action", this.hostAdapter.getDetailReviewActionSelector?.()].filter(Boolean);
        const neutralHostActions = hostActions.map(selector => selector + ":not(.is-danger)");
        return `<style>
            .jhs-detail-workspace { display:grid; width:min(100%,1440px); min-width:0; margin:0 auto; padding:var(--jhs-space-6); gap:var(--jhs-space-5); box-sizing:border-box; background:var(--jhs-bg); color:var(--jhs-text); }
            .jhs-detail-workspace__section { display:none; min-width:0; overflow:hidden; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); }
            .jhs-detail-workspace__section.has-content { display:block; }
            .jhs-detail-workspace__header { padding:var(--jhs-space-4) var(--jhs-space-5); border-bottom:1px solid var(--jhs-border); background:var(--jhs-surface-2); }
            .jhs-detail-workspace__header h2 { margin:0; color:var(--jhs-text); font-size:var(--jhs-font-size-lg); }
            .jhs-detail-workspace__content { min-width:0; padding:var(--jhs-space-5); }
            .jhs-detail-workspace__content:empty { display:none; }
            .jhs-detail-workspace .jhs-detail-btn-row { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); margin-top:var(--jhs-space-4); }
            .jhs-detail-workspace [data-jhs-section="gallery"] .jhs-detail-workspace__content { overflow-x:auto; }
            .jhs-detail-owned-slot { min-width:0; box-sizing:border-box; padding:var(--jhs-space-4); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); }
            .jhs-detail-owned-slot:empty { display:none; }
            .jhs-detail-owned-slot--summary-actions { margin-block:var(--jhs-space-5); }
            .jhs-detail-post-resource { display:grid; min-width:0; gap:var(--jhs-space-5); margin-block:var(--jhs-space-5); }
            .jhs-detail-host-workspace .jhs-detail-btn-row { margin:0!important; }
            ${hostActions.join(", ")} { display:inline-flex!important; box-sizing:border-box!important; height:auto!important; min-height:var(--jhs-control-height)!important; align-items:center!important; justify-content:center!important; padding:0 var(--jhs-space-3)!important; border-width:1px!important; border-style:solid!important; border-radius:var(--jhs-radius-sm)!important; box-shadow:none!important; font:inherit!important; font-size:var(--jhs-font-size-control, var(--jhs-font-size-sm))!important; font-weight:var(--jhs-font-weight-semibold)!important; line-height:var(--jhs-line-height-tight)!important; text-decoration:none!important; }
            ${neutralHostActions.join(", ")} { border-color:var(--jhs-border)!important; background:var(--jhs-surface)!important; color:var(--jhs-text)!important; }
            ${neutralHostActions.map(selector => selector + ":hover").join(", ")} { border-color:var(--jhs-accent)!important; background:var(--jhs-surface-2)!important; color:var(--jhs-accent)!important; }
            @media (max-width:767px), (pointer:coarse) {
                ${hostActions.join(", ")} { min-height:var(--jhs-touch-target)!important; }
            }
            .jhs-offline-actions { display:inline-flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); margin-left:var(--jhs-space-2); vertical-align:middle; }
            ${NATIVE_DETAIL_MEDIA_CSS}
        </style>`;
    }
    start() {
        this.lifecycleScope.assertActive();
        const css = this.getCss().replace(/^\s*<style>|<\/style>\s*$/g, "");
        this.styleRelease = this.styles.register("jhs-detail-workspace-feature", css);
        this.lifecycleScope.addCleanup(() => this.dispose());
        if (!this.getHostAdapter()) {
            const documentRoot = this.hostAdapter.document?.documentElement ?? globalThis.document?.documentElement;
            if (documentRoot) {
                /** @type {any} */ let observer = null;
                observer = this.lifecycleScope.observe(documentRoot, () => {
                    if (!this.getHostAdapter()) return;
                    this.ensureWorkspace();
                    observer && this.lifecycleScope.releaseObserver(observer);
                }, { childList: true, subtree: true });
            }
        } else this.ensureWorkspace();
        return this;
    }
    getHostAdapter() {
        const host = this.hostAdapter, root = host?.locateDetailRoot?.();
        if (!root) return null;
        return { site: host.site || "unknown", root: this.ui.jquery(root) };
    }
    ensureWorkspace() {
        const $ = this.ui.jquery;
        const adapter = this.getHostAdapter();
        if (!adapter) return $([]);
        const root = adapter.root;
        if (this.hostRoot?.[0] !== root[0]) {
            this.clearWorkspaceMarks();
            this.hostRoot = root;
            root.attr({ "data-jhs-workspace-ready": "true", "data-jhs-workspace-site": adapter.site }).addClass("jhs-detail-host-workspace");
            this.ensureOwnedSlots(root);
            this.adoptExistingOwnedPanels(root);
        }
        this.placeOwnedSlots();
        this.bindResourceLifecycle();
        if (!this.nativeMedia && this.lifecycleScope) {
            this.nativeMedia = new NativeDetailMediaController({hostAdapter:this.hostAdapter,scope:this.lifecycleScope,ui:this.ui});
            this.nativeMedia.start();
        }
        return root;
    }
    /** @param {string} name */
    getSlot(name) {
        const selector = `[data-jhs-slot="${name}"]`;
        const mounted = this.hostRoot?.find(selector).first();
        return mounted?.[0]?.isConnected ? mounted : this.ensureWorkspace().find(selector).first();
    }
    ensureOwnedSlots(root = this.hostRoot) {
        const $ = this.ui.jquery;
        if (!root?.length) return;
        root.children('[data-jhs-slot="summary-actions"]').length || root.append('<div class="jhs-ui jhs-detail-owned-slot jhs-detail-owned-slot--summary-actions" data-jhs-slot="summary-actions"></div>');
        let group = root.children('[data-jhs-slot-group="post-resource"]').first();
        group.length || (group = $('<div class="jhs-detail-post-resource" data-jhs-slot-group="post-resource"></div>').appendTo(root));
        group.children('[data-jhs-slot="reviews"]').length || group.append('<section class="jhs-ui jhs-detail-owned-slot jhs-detail-owned-slot--reviews" data-jhs-slot="reviews"></section>');
        group.children('[data-jhs-slot="related"]').length || group.append('<section class="jhs-ui jhs-detail-owned-slot jhs-detail-owned-slot--related" data-jhs-slot="related"></section>');
    }
    /** 只移动 JHS 自有插槽，将其固定在稳定宿主锚点旁。 */
    placeOwnedSlots() {
        const root = this.hostRoot;
        if (!root?.length) return;
        this.ensureOwnedSlots(root);
        const summaryActions = root.children('[data-jhs-slot="summary-actions"]').first(), postResource = root.children('[data-jhs-slot-group="post-resource"]').first();
        /** @type {import("../../contracts/ports.js").DetailWorkspaceRegions | undefined} */
        const regions = this.hostAdapter.locateDetailRegions?.(root[0]);
        const summary = regions?.summary;
        const resourceRegion = this.hostAdapter.getDetailResourceBoundary?.()?.resourceRegion;
        /** @type {Map<Element, string>} */
        const next = new Map();
        for (const heading of regions?.headings ?? []) next.set(heading, "summary");
        for (const gallery of regions?.galleries ?? []) next.set(gallery, "gallery");
        if (summary && summary.parentElement === root[0]) {
            next.set(summary, "summary");
            if (summary.nextElementSibling !== summaryActions[0]) summaryActions.insertAfter(summary);
        }
        if (resourceRegion?.parentElement === root[0]) {
            next.set(resourceRegion, "resources");
            if (resourceRegion.nextElementSibling !== postResource[0]) postResource.insertAfter(resourceRegion);
        }
        this.updateWorkspaceMarks(next, new Set(regions?.actions));
    }
    /** @param {Map<Element, string>} regions @param {Set<Element>} actions */
    updateWorkspaceMarks(regions, actions) {
        for (const [node, name] of this.regionMarks) {
            if (!regions.has(node) && node.getAttribute("data-jhs-host-region") === name) node.removeAttribute("data-jhs-host-region");
        }
        for (const [node, name] of regions) {
            if (node.getAttribute("data-jhs-host-region") !== name) node.setAttribute("data-jhs-host-region", name);
        }
        for (const node of this.actionMarks) if (!actions.has(node)) node.classList.remove("jhs-detail-host-action");
        for (const node of actions) if (!node.classList.contains("jhs-detail-host-action")) node.classList.add("jhs-detail-host-action");
        this.regionMarks = regions;
        this.actionMarks = actions;
    }
    clearWorkspaceMarks() {
        this.updateWorkspaceMarks(new Map(), new Set());
        this.hostRoot?.removeAttr("data-jhs-workspace-site data-jhs-workspace-ready").removeClass("jhs-detail-host-workspace");
    }
    /** @param {JQueryHandle} root */
    adoptExistingOwnedPanels(root) {
        const $ = this.ui.jquery;
        [ [ ".jhs-detail-btn-row", "summary-actions" ], [ ".jhs-related-panel", "related" ], [ ".jhs-review-panel", "reviews" ] ].forEach((([ selector, slot ]) => {
            const target = root.find(`[data-jhs-slot="${slot}"]`).first();
            root.find(selector).filter(((/** @type {number} */ _, /** @type {Element} */ element) => !$(element).closest("[data-jhs-slot]").length)).each(((/** @type {number} */ _, /** @type {Element} */ element) => target.append(element)));
        }));
    }
    /** @param {MutationRecord} record */
    isJhsOnlyMutation(record) {
        const $ = this.ui.jquery;
        if ($(record.target).closest("[data-jhs-slot],.jhs-offline-actions,.jhs-select-control,.jhs-magnet-score").length) return !0;
        const nodes = [ ...record.addedNodes, ...record.removedNodes ].filter((node => node.nodeType === Node.ELEMENT_NODE));
        return nodes.length > 0 && nodes.every((node => {
            const element = /** @type {Element} */ (node);
            return element.matches?.("[data-jhs-slot],[data-jhs-slot-group],.jhs-offline-btn,.jhs-offline-actions,.jhs-magnet-score,.jhs-select-control") || element.closest?.(".jhs-offline-actions,.jhs-select-control");
        }));
    }
    bindResourceLifecycle() {
        const adapter = getDetailResourceAdapter(this.hostAdapter, { jquery: this.ui.jquery, isDetailPage: true });
        const observeRoot = this.hostRoot?.[0];
        if (!observeRoot) return;
        if (this.resourceObserver && this.resourceObserver.root === observeRoot) { if (adapter) this.scheduleResourceUpdate(); return; }
        this.resourceObserver && this.lifecycleScope?.releaseObserver(this.resourceObserver);
        if (!this.lifecycleScope) return;
        const observer = /** @type {any} */ (this.lifecycleScope.observe(observeRoot, records => {
            const changes = records.filter(record => !this.isJhsOnlyMutation(record));
            if (changes.some(record => record.target === observeRoot)) this.placeOwnedSlots();
            if (changes.some(record => this.hostAdapter.isResourceMutation?.(record))) this.scheduleResourceUpdate();
        }, { childList: true, subtree: true }));
        observer.root = observeRoot, this.resourceObserver = observer,
        adapter?.sortSelect.length && adapter.sortSelect.addClass("jhs-select-source") && this.ui.enhanceSelect(adapter.controller), this.scheduleResourceUpdate();
    }
    scheduleResourceUpdate() {
        if (null !== this.scheduledResourceFrame) return;
        const usesAnimationFrame = "function" == typeof window.requestAnimationFrame;
        const schedule = /** @type {(callback: FrameRequestCallback) => number} */ (usesAnimationFrame ? window.requestAnimationFrame.bind(window) : (callback => Number(setTimeout(callback))));
        this.scheduledResourceFrame = schedule((() => {
            this.scheduledResourceFrame = null, this.cancelScheduledResourceFrame = null;
            const adapter = getDetailResourceAdapter(this.hostAdapter, { jquery: this.ui.jquery, isDetailPage: true });
            if (!adapter) return;
            adapter.prepareLayout?.();
            if (!this.regionMarks.has(adapter.resourceRegion[0])) this.placeOwnedSlots();
            adapter.sortSelect.length && (adapter.sortSelect.addClass("jhs-select-source"), this.ui.enhanceSelect(adapter.controller), this.ui.refreshSelect(adapter.sortSelect));
            if (!this.eventBus) return;
            void this.eventBus.emit("magnet-items-updated", { site: adapter.site, resourceRoot: adapter.resourceRoot[0], rows: adapter.rows() }, { broadcast: !1 });
        }));
        this.cancelScheduledResourceFrame = () => {
            null !== this.scheduledResourceFrame && (usesAnimationFrame ? window.cancelAnimationFrame?.(this.scheduledResourceFrame) : clearTimeout(this.scheduledResourceFrame));
        };
    }
    dispose() {
        this.nativeMedia?.dispose();
        this.nativeMedia = null;
        this.cancelScheduledResourceFrame?.();
        this.cancelScheduledResourceFrame = null;
        this.scheduledResourceFrame = null;
        this.resourceObserver && this.lifecycleScope.releaseObserver(this.resourceObserver);
        this.resourceObserver = null;
        this.styleRelease?.();
        this.styleRelease = null;
        this.clearWorkspaceMarks();
        this.hostRoot = null;
    }
}

/** 创建 FC2 自有详情壳，所有异步模块只写入固定插槽。 */
/** @param {{ carNum?: string, source?: string, mode?: string }} [options] */
