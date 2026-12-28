// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { LifecycleScope, createChildScope } from "../../core/lifecycle-scope.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { subtitleFilename } from "../../core/subtitle-asset.js";
import { createSubtitleWorkspace } from "../../ui/detail/subtitle-workspace.js";

export class SubtitleWorkspaceController {
    /** @type {{close: () => void, root: HTMLElement} | null} */ current = null;
    /** @param {{document: Document, scope: LifecycleScope, subtitle: any, dialog: any, ui: any, upload?: any, uploadRecords?: any, uploadEnabled?:()=>boolean, matchEnabled?:()=>boolean, download?: (bytes: ArrayBuffer, name: string) => Promise<void>}} options */
    constructor(options) { this.options = options; }

    /** @param {{carNum: string, keyword?: string, scope?: LifecycleScope, trigger?: HTMLElement, owner?: Element}} movie */
    open(movie) {
        if (this.current) return this.current;
        const { document, subtitle, dialog, ui, upload } = this.options;
        const scope = new LifecycleScope("subtitle-workspace");
        const releaseParent = this.options.scope.addCleanup(() => scope.dispose());
        scope.addCleanup(releaseParent);
        if (movie.scope) { const release = movie.scope.addCleanup(() => scope.dispose()); scope.addCleanup(release); }
        if (movie.owner) scope.observe(document.body, () => { if (!movie.owner?.isConnected) scope.dispose(); }, { childList: true, subtree: true });
        const focus = movie.trigger || /** @type {HTMLElement} */ (document.activeElement);
        let generation = 0, previewRevision = 0;
        /** @type {LifecycleScope | null} */ let searchScope = null;
        /** @type {LifecycleScope | null} */ let actionScope = null;
        /** @type {Set<any>} */ let currentRecords = new Set();
        const search = async (refreshCache = false, keyword = movie.keyword ?? "") => {
            searchScope?.dispose();
            actionScope?.dispose();
            const current = ++generation;
            const records = new Set();
            currentRecords = records;
            const genScope = createChildScope(scope, "subtitle-search-generation");
            actionScope = genScope;
            const requestScope = createChildScope(genScope, "subtitle-search");
            searchScope = requestScope;
            view.reset();
            try {
                await subtitle.searchAll(
                    { carNum: movie.carNum, ...(keyword && { keyword }) },
                    {
                        scope: requestScope,
                        refreshCache,
                        onSource: (/** @type {any} */ result) => {
                            if (scope.disposed || generation !== current) return;
                            for (const item of result?.records ?? []) records.add(item);
                            view.update(result);
                        },
                    },
                );
            } catch (error) {
                if (!scope.disposed && !requestScope.disposed && generation === current) {
                    view.message(error instanceof Error ? error.message : String(error));
                }
            } finally {
                requestScope.dispose();
                if (searchScope === requestScope) searchScope = null;
            }
        };
        const view = createSubtitleWorkspace({ document, scope, keyword: movie.keyword ?? movie.carNum, onDismissPreview: () => { previewRevision++; }, onSearch: keyword => void search(true, keyword), onRecords: this.options.uploadRecords ? trigger => {
            void this.options.uploadRecords({ movie, scope, trigger }).catch((/** @type {unknown} */ error) => { if (!scope.disposed) view.message(error instanceof Error ? error.message : String(error)); });
        } : undefined, onAction: async (record, action, trigger) => {
            const release = acquireButtonBusy(trigger);
            if (!release) return;
            const current = generation, revision = action === "preview" ? ++previewRevision : null;
            const records = currentRecords;
            const parentActionScope = actionScope;
            const assetScope = parentActionScope && !parentActionScope.disposed
                ? createChildScope(parentActionScope, `subtitle-${action}-asset`)
                : createChildScope(scope, `subtitle-${action}-asset`);
            const isCurrentAction = () => !scope.disposed
                && !assetScope.disposed
                && current === generation
                && trigger.isConnected
                && currentRecords === records
                && records.has(record);
            let enteredConfirm = false;
            try {
                if (action === "upload") {
                    if (!isCurrentAction()) return;
                    if (this.options.matchEnabled?.() === false) throw new TypeError("请先在设置中启用「115 文件匹配」并登录账号");
                    if (this.options.uploadEnabled?.() === false) throw new TypeError("115 字幕直传已关闭");
                    if (!upload) throw new TypeError("115 字幕上传尚不可用");
                }
                const asset = await subtitle.fetchAsset(record.providerId, record, { scope: assetScope });
                scope.assertActive();
                if (action === "preview") {
                    if (current !== generation || revision !== previewRevision || !trigger.isConnected || !records.has(record)) return;
                } else if (!isCurrentAction()) {
                    return;
                }
                const filename = subtitleFilename(`${movie.carNum}.${record.language || "sub"}`, asset.extension);
                if (action === "preview") {
                    view.showPreview(asset.text, trigger);
                }
                else if (action === "upload") {
                    if (this.options.uploadEnabled?.() === false) throw new TypeError("115 字幕直传已关闭");
                    if (!upload) throw new TypeError("115 字幕上传尚不可用");
                    if (!isCurrentAction()) return;
                    enteredConfirm = true;
                    await upload({ movie, record, asset, filename, scope, owner: view.root, trigger });
                } else {
                    if (this.options.download) {
                        await this.options.download(asset.bytes, filename);
                        if (!scope.disposed) view.message(`已下载 ${filename}`);
                        return;
                    }
                    const url = URL.createObjectURL(new Blob([asset.bytes], { type: "application/octet-stream" }));
                    const anchor = document.createElement("a");
                    anchor.href = url;
                    anchor.download = filename;
                    document.body.append(anchor);
                    anchor.click();
                    anchor.remove();
                    const cleanup = scope.addCleanup(() => URL.revokeObjectURL(url));
                    scope.ownTimeout(window.setTimeout(cleanup, 10_000));
                    view.message(`已下载 ${filename}`);
                }
            } catch (error) {
                if (!scope.disposed && current === generation && (enteredConfirm || !assetScope.disposed) && (revision === null || revision === previewRevision)) view.message(error instanceof Error ? error.message : String(error));
            }
            finally { assetScope.dispose(); release(); }
        } });
        scope.addCleanup(() => {
            searchScope?.dispose();
            actionScope?.dispose();
            if (focus?.isConnected) focus.focus({ preventScroll: true });
        });
        const syncUpload = () => view.root.querySelectorAll('[data-subtitle-action="upload"]').forEach(button => { /** @type {HTMLElement} */ (button).hidden = this.options.uploadEnabled?.() === false; });
        scope.observe(view.root, syncUpload, {childList:true,subtree:true});
        scope.listen(document, "jhs-feature-availability-changed", syncUpload);
        const workspace = { close: () => scope.dispose(), root: view.root };
        this.current = workspace;
        scope.addCleanup(() => { if (this.current === workspace) this.current = null; });
        view.root.style.display = "none";
        document.body.append(view.root);
        openOwnedDialog(dialog, scope, { root: view.root, type: 1, title: `字幕 ${movie.carNum}`, content: ui.jquery(view.root), area: ui.getResponsiveArea(["76%", "82%"]), scrollbar: false, anim: -1, ui: { body: "table" },
            success: (/** @type {any} */ layer) => {
                scope.listen(ui.jquery(layer)[0] ?? view.root, "keydown", event => {
                    if ((/** @type {KeyboardEvent} */ (event)).key !== "Escape" || scope.disposed || !view.root.isConnected || !view.hidePreview()) return;
                    event.preventDefault();
                    event.stopPropagation();
                }, true);
                void search();
            },
        });
        return workspace;
    }
}
