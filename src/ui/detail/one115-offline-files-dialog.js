// @ts-check

import { openOwnedDialog } from "../../core/dialog-shell.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { renderStateView } from "../../core/ui-primitives.js";
import { formatInspectionSize } from "./magnet-inspection-dialog.js";

export const OFFLINE_FILES_CSS = `
.jhs-115-offline-files { display:flex; flex-direction:column; gap:var(--jhs-space-3); padding:var(--jhs-space-4); color:var(--jhs-text); box-sizing:border-box; min-width:0; height:100%; min-height:0; overflow:hidden; }
.jhs-115-offline-files__sources { display:grid; gap:var(--jhs-space-2); flex:0 0 auto; padding:var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface-2); }
.jhs-115-offline-files__source-row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); min-width:0; }
.jhs-115-offline-files__notice { margin:0; flex:1 1 220px; min-width:0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); line-height:var(--jhs-line-height-ui); overflow-wrap:anywhere; }
.jhs-115-offline-files__notice--warn { color:var(--jhs-warning-text); }
.jhs-115-offline-files__file-input { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; border:0; }
.jhs-115-offline-files [hidden] { display:none !important; }
.jhs-115-offline-files__toolbar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); flex:0 0 auto; min-width:0; }
.jhs-115-offline-files__summary { margin:0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); }
.jhs-115-offline-files__quick-actions { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); }
.jhs-115-offline-files__body { flex:1 1 0; min-height:120px; max-height:none; min-width:0; overflow:auto; overscroll-behavior:contain; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); }
.jhs-115-offline-files__list { display:grid; margin:0; padding:0; list-style:none; }
.jhs-115-offline-files__row { display:flex; align-items:flex-start; gap:var(--jhs-space-2); padding:var(--jhs-space-3); border-bottom:1px solid var(--jhs-border); cursor:pointer; box-sizing:border-box; min-width:0; }
.jhs-115-offline-files__list li:last-child .jhs-115-offline-files__row { border-bottom:0; }
.jhs-115-offline-files__row:hover { background:var(--jhs-surface-2); }
.jhs-115-offline-files__checkbox { flex:0 0 auto; margin-top:2px; }
.jhs-115-offline-files__file-info { display:grid; gap:var(--jhs-space-1); flex:1 1 auto; min-width:0; }
.jhs-115-offline-files__file-name { color:var(--jhs-text); font-size:var(--jhs-font-size-sm); line-height:var(--jhs-line-height-ui); overflow-wrap:anywhere; word-break:break-word; }
.jhs-115-offline-files__file-meta { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); }
.jhs-115-offline-files__footer { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--jhs-space-2); flex:0 0 auto; padding-top:var(--jhs-space-2); border-top:1px solid var(--jhs-border); }
.jhs-115-offline-files__empty-hint { color:var(--jhs-danger-text); font-size:var(--jhs-font-size-xs); margin-right:auto; }
@media (max-width:767px), (pointer:coarse) {
    .jhs-115-offline-files { padding:var(--jhs-space-3); gap:var(--jhs-space-2); }
    .jhs-115-offline-files :is(.jhs-btn, .jhs-115-offline-files__row) { min-height:var(--jhs-touch-target); }
    .jhs-115-offline-files__source-row { flex-direction:column; align-items:stretch; }
    .jhs-115-offline-files__notice { flex:1 1 auto; }
    .jhs-115-offline-files__footer { flex-direction:column-reverse; align-items:stretch; }
    .jhs-115-offline-files__empty-hint { margin-right:0; text-align:center; }
}
`;

/**
 * @typedef {import("../../contracts/offline-files.js").OfflineFile} OfflineTorrentFile
 * @typedef {{
 *   jquery?: (value: any) => any,
 *   document?: Document,
 *   dialog: Pick<import("../../contracts/ports.js").DialogPort, "open" | "close">,
 *   ui?: { jquery?: (value: any) => any, setupEscClose?: (id: number) => void, getDialogArea?: (size: string) => [string, string] },
 *   scope: LifecycleScope,
 *   loadOnline: () => Promise<readonly OfflineTorrentFile[]>,
 *   loadLocal: (file: File) => Promise<readonly OfflineTorrentFile[]>,
 * }} Open115OfflineFilesDialogOptions
 */

/**
 * Open a dialog allowing the user to load torrent file metadata (online or local .torrent)
 * and select original file indices before submitting a 115 magnet offline task.
 * The caller owns `scope` disposal in a `finally` block.
 *
 * @param {Open115OfflineFilesDialogOptions} options
 * @returns {Promise<number[] | null>}
 */
export function open115OfflineFilesDialog({
    jquery,
    document = globalThis.document,
    dialog,
    ui = {},
    scope,
    loadOnline,
    loadLocal,
}) {
    if (!scope || scope.disposed) return Promise.resolve(null);
    const jq = jquery ?? ui?.jquery ?? /** @type {any} */ (globalThis).$;

    return new Promise((resolve, reject) => {
        const root = document.createElement("section");
        root.className = "jhs-115-offline-files jhs-ui";
        root.style.display = "none";

        // Source controls: online read (explicit click only) + local .torrent picker (never uploaded).
        const sources = document.createElement("div");
        sources.className = "jhs-115-offline-files__sources";

        const onlineRow = document.createElement("div");
        onlineRow.className = "jhs-115-offline-files__source-row";
        const onlineBtn = document.createElement("button");
        onlineBtn.type = "button";
        onlineBtn.className = "jhs-btn jhs-btn--secondary jhs-115-offline-files__online-btn";
        onlineBtn.textContent = "在线读取";
        const onlineNotice = document.createElement("p");
        onlineNotice.className = "jhs-115-offline-files__notice jhs-115-offline-files__notice--warn";
        onlineNotice.textContent = "在线读取会将磁力哈希发送到 Sukebei（sukebei.nyaa.si）查询文件清单。";
        onlineRow.append(onlineBtn, onlineNotice);

        const localRow = document.createElement("div");
        localRow.className = "jhs-115-offline-files__source-row";
        const localBtn = document.createElement("button");
        localBtn.type = "button";
        localBtn.className = "jhs-btn jhs-btn--secondary jhs-115-offline-files__local-btn";
        localBtn.textContent = "选择本地 .torrent 文件";
        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = ".torrent,application/x-bittorrent";
        fileInput.className = "jhs-115-offline-files__file-input";
        fileInput.setAttribute("aria-hidden", "true");
        fileInput.tabIndex = -1;
        const localNotice = document.createElement("p");
        localNotice.className = "jhs-115-offline-files__notice";
        localNotice.textContent = "仅在本地解析，不上传种子文件。";
        localRow.append(localBtn, fileInput, localNotice);

        sources.append(onlineRow, localRow);

        // Summary and bulk selection toolbar (shown once a list is loaded).
        const toolbar = document.createElement("div");
        toolbar.className = "jhs-115-offline-files__toolbar";
        toolbar.hidden = true;

        const summary = document.createElement("p");
        summary.className = "jhs-115-offline-files__summary";
        summary.setAttribute("role", "status");
        summary.setAttribute("aria-live", "polite");

        const quickActions = document.createElement("div");
        quickActions.className = "jhs-115-offline-files__quick-actions";
        const recommendedBtn = document.createElement("button");
        recommendedBtn.type = "button";
        recommendedBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm jhs-115-offline-files__recommended-btn";
        recommendedBtn.textContent = "仅推荐";
        const selectAllBtn = document.createElement("button");
        selectAllBtn.type = "button";
        selectAllBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm jhs-115-offline-files__select-all-btn";
        selectAllBtn.textContent = "全选";
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm jhs-115-offline-files__clear-btn";
        clearBtn.textContent = "清空";
        quickActions.append(recommendedBtn, selectAllBtn, clearBtn);
        toolbar.append(summary, quickActions);

        // Scrollable content body.
        const body = document.createElement("div");
        body.className = "jhs-115-offline-files__body";

        const footer = document.createElement("div");
        footer.className = "jhs-115-offline-files__footer";
        const emptyHint = document.createElement("span");
        emptyHint.className = "jhs-115-offline-files__empty-hint";
        emptyHint.hidden = true;
        emptyHint.textContent = "请至少选择 1 个文件后再提交";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "jhs-btn jhs-btn--secondary jhs-115-offline-files__cancel-btn";
        cancelBtn.textContent = "取消";
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "jhs-btn jhs-btn--primary jhs-115-offline-files__confirm-btn";
        confirmBtn.disabled = true;
        confirmBtn.setAttribute("aria-disabled", "true");
        confirmBtn.textContent = "提交所选文件";
        footer.append(emptyHint, cancelBtn, confirmBtn);

        root.append(sources, toolbar, body, footer);

        // Internal lifecycle scope keeps listeners isolated while leaving caller `scope` undisposed.
        const viewScope = new LifecycleScope("one115-offline-files-dialog-view");
        let settled = false;
        let loading = false;
        let loaded = false;
        let requestGeneration = 0;
        /** @type {Array<{ file: OfflineTorrentFile, checkbox: HTMLInputElement }>} */
        let entries = [];
        let releaseParentScope = () => {};

        const isActive = () => !settled && !scope.disposed && !viewScope.disposed;

        /** @param {number[] | null} value */
        const finish = (value) => {
            if (settled) return;
            settled = true;
            releaseParentScope();
            try { viewScope.dispose(); }
            finally { resolve(value); }
        };

        const getSelectedIndices = () => entries
            .filter((entry) => entry.checkbox.checked)
            .map((entry) => entry.file.index);

        const syncSelectionState = () => {
            const selected = getSelectedIndices();
            const count = selected.length;
            const total = entries.length;
            const canSubmit = isActive() && !loading && loaded && count > 0;
            confirmBtn.disabled = !canSubmit;
            confirmBtn.setAttribute("aria-disabled", String(!canSubmit));
            confirmBtn.textContent = count > 0 ? `提交所选（${count}）` : "提交所选文件";
            emptyHint.hidden = !(loaded && !loading && count === 0);
            if (loaded && !loading) {
                summary.textContent = `已选 ${count} / ${total} 个文件 · 共 ${formatInspectionSize(entries.reduce((sum, { checkbox, file }) => checkbox.checked ? sum + file.size : sum, 0))}`;
            } else {
                summary.textContent = "";
            }
            const hasRecommended = entries.some((entry) => entry.file.recommended);
            recommendedBtn.disabled = !loaded || loading || !hasRecommended;
            selectAllBtn.disabled = !loaded || loading || total === 0;
            clearBtn.disabled = !loaded || loading || count === 0;
        };

        const renderInitialState = () => {
            entries = [];
            loaded = false;
            toolbar.hidden = true;
            renderStateView(body, {
                type: "empty",
                title: "尚未读取文件清单",
                description: "请选择「在线读取」或「选择本地 .torrent 文件」以获取文件列表，未选择文件不会提交任务。",
                jquery: jq,
            });
            syncSelectionState();
        };

        /** @param {"online" | "local"} mode */
        const renderLoadingState = (mode) => {
            entries = [];
            loaded = false;
            toolbar.hidden = true;
            renderStateView(body, {
                type: "loading",
                title: mode === "online" ? "正在读取在线文件清单…" : "正在解析本地种子文件…",
                description: mode === "online" ? "可随时改选本地 .torrent 文件或取消。" : "仅在浏览器本地处理，不会上传。",
                jquery: jq,
            });
            syncSelectionState();
        };

        /** @param {"online" | "local"} mode @param {string} description */
        const renderErrorState = (mode, description) => {
            entries = [];
            loaded = false;
            toolbar.hidden = true;
            renderStateView(body, {
                type: "error",
                title: "读取失败",
                description,
                actionLabel: mode === "online" ? "重试在线读取" : "重新选择本地文件",
                onAction: () => {
                    if (!isActive()) return;
                    if (mode === "online") void startLoad();
                    else fileInput.click();
                },
                jquery: jq,
            });
            syncSelectionState();
        };

        /** @param {readonly OfflineTorrentFile[]} files @param {"online" | "local"} mode */
        const renderFileList = (files, mode) => {
            if (!isActive()) return;
            if (!files.length) {
                entries = [];
                loaded = false;
                toolbar.hidden = true;
                renderStateView(body, {
                    type: "empty",
                    title: "未读取到可选文件",
                    description: mode === "local"
                        ? "未能从该本地种子文件中找到有效文件，请确认文件完整后重新选择。"
                        : "未能从该清单中找到有效文件，请重试或改选其他本地 .torrent 文件。",
                    actionLabel: mode === "local" ? "重新选择本地文件" : "重试在线读取",
                    onAction: () => {
                        if (!isActive()) return;
                        if (mode === "local") fileInput.click();
                        else void startLoad();
                    },
                    jquery: jq,
                });
                syncSelectionState();
                return;
            }

            entries = [];
            loaded = true;
            toolbar.hidden = false;
            body.setAttribute("aria-busy", "false");
            body.textContent = "";

            const list = document.createElement("ul");
            list.className = "jhs-115-offline-files__list";

            for (const file of files) {
                const item = document.createElement("li");
                const label = document.createElement("label");
                label.className = "jhs-115-offline-files__row";

                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.className = "jhs-checkbox jhs-115-offline-files__checkbox";
                checkbox.value = String(file.index);
                checkbox.checked = file.recommended;

                const info = document.createElement("span");
                info.className = "jhs-115-offline-files__file-info";

                const nameEl = document.createElement("span");
                nameEl.className = "jhs-115-offline-files__file-name";
                nameEl.textContent = file.name;

                const metaEl = document.createElement("span");
                metaEl.className = "jhs-115-offline-files__file-meta";

                const sizeEl = document.createElement("span");
                sizeEl.textContent = formatInspectionSize(file.size);
                metaEl.append(sizeEl);

                if (file.recommended) {
                    const badge = document.createElement("span");
                    badge.className = "jhs-badge jhs-badge--accent";
                    badge.textContent = "推荐";
                    metaEl.append(badge);
                }

                info.append(nameEl, metaEl);
                label.append(checkbox, info);
                item.append(label);
                list.append(item);
                entries.push({ file, checkbox });
            }

            body.append(list);
            syncSelectionState();
        };

        /** @param {File} [file] */
        const startLoad = async (file) => {
            const mode = file ? "local" : "online";
            if (!isActive()) return;
            const generation = ++requestGeneration;
            loading = true;
            onlineBtn.disabled = mode === "online";
            onlineBtn.setAttribute("aria-busy", mode === "online" ? "true" : "false");
            localBtn.disabled = mode === "local";
            localBtn.setAttribute("aria-busy", mode === "local" ? "true" : "false");
            renderLoadingState(mode);
            try {
                const rawResult = file ? await loadLocal(file) : await loadOnline();
                if (!isActive() || generation !== requestGeneration) return;
                loading = false;
                onlineBtn.disabled = false;
                onlineBtn.removeAttribute("aria-busy");
                localBtn.disabled = false;
                localBtn.removeAttribute("aria-busy");
                renderFileList(rawResult, mode);
            } catch {
                if (!isActive() || generation !== requestGeneration) return;
                loading = false;
                onlineBtn.disabled = false;
                onlineBtn.removeAttribute("aria-busy");
                localBtn.disabled = false;
                localBtn.removeAttribute("aria-busy");
                renderErrorState(
                    mode,
                    mode === "online"
                        ? "无法在线读取种子文件清单，请稍后重试，或改选本地 .torrent 文件。"
                        : "请确认是与当前磁力匹配的 v1 种子文件（不超过 8 MB）。",
                );
            }
        };

        viewScope.listen(onlineBtn, "click", () => {
            void startLoad();
        });
        viewScope.listen(localBtn, "click", () => {
            if (!isActive()) return;
            fileInput.click();
        });
        viewScope.listen(fileInput, "change", () => {
            const file = fileInput.files?.[0] ?? null;
            fileInput.value = "";
            if (!isActive() || !file) return;
            void startLoad(file);
        });
        viewScope.listen(body, "change", (event) => {
            const target = /** @type {Element | null} */ (event.target);
            if (target?.matches?.(".jhs-115-offline-files__checkbox")) syncSelectionState();
        });
        viewScope.listen(recommendedBtn, "click", () => {
            if (!isActive() || !loaded || loading) return;
            for (const entry of entries) entry.checkbox.checked = entry.file.recommended;
            syncSelectionState();
        });
        viewScope.listen(selectAllBtn, "click", () => {
            if (!isActive() || !loaded || loading) return;
            for (const entry of entries) entry.checkbox.checked = true;
            syncSelectionState();
        });
        viewScope.listen(clearBtn, "click", () => {
            if (!isActive() || !loaded || loading) return;
            for (const entry of entries) entry.checkbox.checked = false;
            syncSelectionState();
        });
        viewScope.listen(cancelBtn, "click", () => finish(null));
        viewScope.listen(confirmBtn, "click", () => {
            if (!isActive() || loading || !loaded) return;
            const selected = getSelectedIndices();
            if (!selected.length) {
                syncSelectionState();
                return;
            }
            finish(selected);
        });

        releaseParentScope = scope.addCleanup(() => finish(null));
        renderInitialState();
        document.body.append(root);

        try {
            openOwnedDialog(dialog, viewScope, {
                root, type: 1, title: "选择离线文件", content: jq(root), scrollbar: false,
                ui: { size: "md", body: "table", initialFocus: ".jhs-115-offline-files__online-btn" },
                success: (/** @type {unknown} */ _root, /** @type {number} */ id) => {
                    root.style.display = "";
                    ui?.setupEscClose?.(id);
                },
                end: () => finish(null),
            });
        } catch (error) {
            reject(error);
            finish(null);
        }
    });
}
