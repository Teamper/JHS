// @ts-check
import { createMovieContext } from "../../core/movie-context.js";
import { renderStateView } from "../../core/ui-primitives.js";
import { escapeHtml } from "../../core/constants.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";

/** A single, cancellable resource dialog per owning feature. */
export class MagnetDialog {
    /** @param {{document:Document, scope:LifecycleScope, dialog:any, jquery:any, notifications:any, diagnostics:any, readMagnetHub:()=>any}} options */
    constructor(options) {
        this.document = options.document;
        this.scope = options.scope;
        this.dialog = options.dialog;
        this.jquery = options.jquery;
        this.notifications = options.notifications;
        this.diagnostics = options.diagnostics;
        this.readMagnetHub = options.readMagnetHub;
        this.magnetDialog = null;
    }

    close() {
        const active = this.magnetDialog;
        if (!active) return;
        active.open = false;
        this.magnetDialog = null;
        active.scope.dispose();
        if (active.index !== null) this.dialog.close(active.index);
    }

    /** Await the source surface inside its own dialog and discard late results after closing. */
    /** @param {string} carNum @param {string|undefined} keyword @param {any} record @param {"list-item"|"native-detail"} [surface] */
    open(carNum, keyword, record, surface = "native-detail") {
        if (this.scope.disposed) return;
        const magnetHub = this.readMagnetHub();
        if (!magnetHub) return void this.notifications.info("磁力搜索功能已关闭");
        if (this.magnetDialog?.open) {
            if (surface !== "list-item") return;
            this.close();
        }
        /** @type {{open: boolean, index: number|null, content: any, scope: LifecycleScope}} */
        const active = { open: true, index: null, content: null, scope: new LifecycleScope("detail-magnet-dialog") };
        const release = this.scope.addCleanup(() => { if (this.magnetDialog === active) this.close(); });
        active.scope.addCleanup(() => {
            if (this.magnetDialog === active) this.magnetDialog = null;
            active.content?.attr("aria-busy", "false");
            release();
        });
        this.magnetDialog = active;
        const caller = this.document.activeElement;
        const end = () => {
            if (!active.open) return;
            const current = this.magnetDialog === active;
            active.open = false;
            active.scope.dispose();
            if (current && !this.scope.disposed && surface === "list-item" && caller?.isConnected && "focus" in caller) {
                /** @type {HTMLElement} */ (caller).focus({ preventScroll: true });
            }
        };
        const load = async () => {
            const content = active.content;
            if (!content?.length) return;
            content.attr("aria-busy", "true").empty().text("加载中…");
            try {
                const movieContext = createMovieContext({ ...record, carNum, names: record.names ?? record.actress, detailUrl: record.url }, surface);
                const hub = await magnetHub.createMagnetHub({ movieContext, keyword, root: this.document }, { scope: active.scope, isActive: () => active.open && !active.scope.disposed });
                if (!active.open || this.scope.disposed || this.readMagnetHub() !== magnetHub || !content[0]?.isConnected) return;
                content.removeAttr("role").empty().append(hub);
            } catch (error) {
                if (!active.open || this.scope.disposed || !content[0]?.isConnected) return;
                this.diagnostics.recordError({ source: "detail-page-actions", message: "磁力来源初始化失败", error });
                renderStateView(content, { type: "error", title: "磁力来源加载失败", actionLabel: "重试", onAction: () => void load(), jquery: this.jquery });
            } finally {
                if (active.open) content.attr("aria-busy", "false");
            }
        };
        try {
            active.index = this.dialog.open({
                type: 1, title: `磁力搜索 ${escapeHtml(keyword ?? carNum)}`, content: '<div class="jhs-magnet-dialog"></div>',
                ui: { size: "lg", body: "scroll", onDetach: end }, scrollbar: false,
                success: (/** @type {any} */ element) => {
                    active.content = this.jquery(element).find(".jhs-magnet-dialog");
                    renderStateView(active.content, { type: "loading", title: "正在加载磁力来源…", jquery: this.jquery });
                    void load();
                },
                end,
            });
        } catch (error) {
            active.open = false;
            active.scope.dispose();
            this.magnetDialog = null;
            this.diagnostics.recordError({ source: "detail-page-actions", message: "磁力搜索打开失败", error });
            this.notifications.error("磁力搜索打开失败");
        }
    }
}
