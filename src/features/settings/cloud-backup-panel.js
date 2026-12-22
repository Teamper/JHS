// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { formatUiDateTime } from "../../core/ui-date-time.js";

export const CLOUD_BACKUP_PANEL_STYLES = `
.jhs-cloud-backup-status-row .jhs-setting-row__control { width: auto; justify-self: end; }
.jhs-cloud-backup-actions { margin-top: var(--jhs-space-3); }
.jhs-cloud-backup-result,
.jhs-cloud-backup-history { display: grid; gap: var(--jhs-space-3); margin-top: var(--jhs-space-3); min-width: 0; }
.jhs-cloud-backup-result__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jhs-space-2); }
.jhs-cloud-backup-name { overflow-wrap: anywhere; word-break: break-word; }
.jhs-cloud-backup-dir-dialog { min-width: 0; }
.jhs-cloud-backup-dir-path { margin: 0; color: var(--jhs-text); font-size: var(--jhs-font-size-sm); font-weight: var(--jhs-font-weight-semibold); overflow-wrap: anywhere; }
.jhs-cloud-backup-dir-list { display: grid; gap: var(--jhs-space-2); max-height: 320px; overflow-y: auto; min-width: 0; }
.jhs-cloud-backup-dir-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jhs-space-2); padding: var(--jhs-space-2) var(--jhs-space-3); border: 1px solid var(--jhs-border); border-radius: var(--jhs-radius-sm); background: var(--jhs-surface); min-width: 0; }
.jhs-cloud-backup-dir-item__name { min-width: 0; flex: 1 1 160px; color: var(--jhs-text); overflow-wrap: anywhere; }
.jhs-cloud-backup-dir-item__actions { display: flex; flex-wrap: wrap; gap: var(--jhs-space-2); flex-shrink: 0; }
.jhs-cloud-backup-form-actions { display: flex; justify-content: flex-end; gap: var(--jhs-space-2); flex-wrap: wrap; }
`;

/** @typedef {{ folderId: string, folderName: string, updatedAt?: number }} CloudBackupTarget */
/** @typedef {{ authenticated: boolean, accountId: string, target: CloudBackupTarget | null, availabilityError: string | null }} CloudBackupStatus */
/** @typedef {{ directoryId: string, name: string, parentId: string }} CloudBackupFolderItem */
/** @typedef {{ key: string, accountId: string, folderId: string, folderName?: string, filename: string, size: number, state: string, message?: string, createdAt?: number, updatedAt?: number }} CloudBackupUploadRecord */
/** @typedef {{ fileId: string, name: string, size: number, sha1?: string, folderId: string }} CloudBackupRemoteFile */
/** @typedef {{ accountId: string, target: CloudBackupTarget | null, remoteFiles: CloudBackupRemoteFile[], uploadRecords: CloudBackupUploadRecord[] }} CloudBackupHistory */

/** @typedef {{
 *   getStatus: (options?: { scope?: LifecycleScope }) => Promise<CloudBackupStatus>,
 *   listFolders: (parentFolderId?: string, options?: { scope?: LifecycleScope }) => Promise<{ accountId: string, directoryId: string, parentId?: string, items: CloudBackupFolderItem[], hasMore?: boolean }>,
 *   saveTargetFolder: (input: { folderId: string, folderName: string }, options?: { scope?: LifecycleScope }) => Promise<CloudBackupTarget>,
 *   clearTargetFolder: (options?: { scope?: LifecycleScope }) => Promise<void>,
 *   createBackup: (options: { folderId?: string, scope?: LifecycleScope }) => Promise<{ record: CloudBackupUploadRecord, filename: string, size: number, folderId: string, accountId: string, backupBytes?: ArrayBuffer }>,
 *   listHistory: (options?: { folderId?: string, scope?: LifecycleScope }) => Promise<CloudBackupHistory>,
 *   reconcileRecord: (recordKeyOrRecord: string | { key: string }, options?: { scope?: LifecycleScope }) => Promise<CloudBackupUploadRecord>,
 * }} CloudBackupServiceLike */

/** @typedef {{
 *   cloudBackup?: CloudBackupServiceLike,
 *   utilities?: { download: (data: ArrayBuffer, filename: string) => unknown },
 *   dialog?: { open: (options: Record<string, any>) => number, close: (id: number) => void },
 *   jquery?: (value: any) => any,
 *   document: Document,
 *   window?: Window & typeof globalThis,
 *   notifications?: { ok?: (msg: string) => unknown, info?: (msg: string) => unknown, error?: (msg: string) => unknown },
 *   logger?: { error?: (...args: any[]) => void, warn?: (...args: any[]) => void },
 *   scope?: LifecycleScope,
 *   isActive?: () => boolean,
 * }} CloudBackupPanelDependencies */

/** @typedef {{
 *   scope: LifecycleScope,
 *   refreshStatus: () => Promise<void>,
 *   host: HTMLElement,
 * }} PanelState */

/** @type {WeakMap<HTMLElement, PanelState>} */
const panelStates = new WeakMap();

/** @param {number} size */
function formatBytes(size) {
    if (!Number.isFinite(size) || size < 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let index = 0;
    let value = size;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${index === 0 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(2)} ${units[index]}`;
}

/** @param {string} state */
function stateMeta(state) {
    switch (state) {
        case "success": return { label: "已完成", badgeClass: "jhs-badge jhs-badge--success" };
        case "pending":
        case "dispatching": return { label: "待核验", badgeClass: "jhs-badge jhs-badge--accent" };
        case "failed": return { label: "失败", badgeClass: "jhs-badge jhs-badge--danger" };
        case "skipped": return { label: "已跳过", badgeClass: "jhs-badge jhs-badge--neutral" };
        default: return { label: state || "未知", badgeClass: "jhs-badge jhs-badge--neutral" };
    }
}

/** @param {unknown} error */
function isAbortError(error) {
    return error instanceof DOMException && error.name === "AbortError";
}

/** @param {any} root @param {Document} doc @returns {HTMLElement | null} */
function resolveHost(root, doc) {
    const base = root?.jquery ? root[0] : root || doc;
    if (!base) return null;
    if (base.id === "cloud-backup-panel") return /** @type {HTMLElement} */ (base);
    return base.querySelector?.("#cloud-backup-panel") ?? null;
}

/**
 * Open a modal dialog using `dependencies.dialog.open` (or native `<dialog>` fallback).
 * @param {{
 *   title: string,
 *   size?: "sm" | "md",
 *   contentEl: HTMLElement,
 *   scope: LifecycleScope,
 *   dependencies: CloudBackupPanelDependencies,
 *   onOpen?: () => void,
 * }} options
 */
function openManagedDialog({ title, size = "sm", contentEl, scope, dependencies, onOpen }) {
    const { document: doc, dialog, jquery } = dependencies;
    if (dialog?.open) {
        contentEl.style.display = "none";
        doc.body.append(contentEl);
        openOwnedDialog(dialog, scope, {
            root: contentEl,
            type: 1,
            title,
            content: typeof jquery === "function" ? jquery(contentEl) : contentEl,
            ui: { size, body: "scroll" },
            scrollbar: false,
            anim: -1,
            success: () => {
                if (scope.disposed) return;
                contentEl.style.display = "";
                onOpen?.();
            },
        });
        return;
    }

    const modal = doc.createElement("dialog");
    modal.className = "jhs-dialog jhs-ui";
    modal.setAttribute("aria-label", title);
    const header = doc.createElement("div");
    header.className = "jhs-toolbar jhs-toolbar--between jhs-dialog-title";
    const heading = doc.createElement("h3");
    heading.textContent = title;
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
    closeBtn.textContent = "关闭";
    scope.listen(closeBtn, "click", () => scope.dispose());
    scope.listen(modal, "cancel", (event) => {
        event.preventDefault();
        scope.dispose();
    });
    header.append(heading, closeBtn);
    modal.append(header, contentEl);
    doc.body.append(modal);
    scope.addCleanup(() => {
        if (typeof modal.close === "function" && modal.open) {
            try { modal.close(); } catch { /* ignore */ }
        }
        modal.remove();
    });
    if (typeof modal.showModal === "function") modal.showModal();
    else modal.setAttribute("open", "");
    onOpen?.();
}

/**
 * Mount the 115 encrypted cloud backup panel into `#cloud-backup-panel`.
 * @param {any} root
 * @param {CloudBackupPanelDependencies} dependencies
 * @param {{ immediate?: boolean }} [options]
 */
export function mountCloudBackupPanel(root, dependencies, options = {}) {
    const { document: doc, cloudBackup, notifications, logger } = dependencies;
    if (!doc || !cloudBackup || dependencies.isActive?.() === false) return null;
    const host = resolveHost(root, doc);
    if (!host) return null;

    const previous = panelStates.get(host);
    if (previous) {
        previous.scope.dispose();
        panelStates.delete(host);
    }

    const panelScope = new LifecycleScope("cloud-backup-panel");
    if (dependencies.scope) {
        if (dependencies.scope.disposed) {
            panelScope.dispose();
            return null;
        }
        const releaseParent = dependencies.scope.addCleanup(() => panelScope.dispose());
        panelScope.addCleanup(() => releaseParent?.());
    }

    const active = () => !panelScope.disposed && !dependencies.scope?.disposed && dependencies.isActive?.() !== false && host.isConnected;

    /** @type {CloudBackupStatus | null} */
    let currentStatus = null;
    /** @type {CloudBackupHistory | null} */
    let currentHistory = null;
    /** @type {{ record: CloudBackupUploadRecord, filename: string, size: number, backupBytes?: ArrayBuffer } | null} */
    let lastUploadResult = null;
    let statusGeneration = 0;
    let historyGeneration = 0;

    // Build panel DOM purely via createElement / textContent.
    const header = doc.createElement("header");
    header.className = "jhs-setting-section__header";
    const titleEl = doc.createElement("h3");
    titleEl.textContent = "115 网盘备份";
    header.append(titleEl);

    const helpEl = doc.createElement("p");
    helpEl.className = "jhs-setting-help";
    helpEl.textContent = "备份保存为明文 JSON，包含收藏、观看记录等数据，不含账号凭证、密钥和 Cookie。下载后可通过「导入数据」恢复。旧版加密文件仍需原口令。";

    const statusRow = doc.createElement("div");
    statusRow.className = "jhs-setting-row jhs-cloud-backup-status-row";
    const statusCopy = doc.createElement("span");
    statusCopy.className = "jhs-setting-row__copy";
    const statusLabel = doc.createElement("span");
    statusLabel.className = "jhs-setting-row__label";
    statusLabel.textContent = "115 账号与备份目录";
    const statusText = doc.createElement("span");
    statusText.id = "cloud-backup-status-text";
    statusText.className = "jhs-setting-row__description";
    statusText.setAttribute("role", "status");
    statusText.setAttribute("aria-live", "polite");
    statusText.textContent = "正在检查 115 登录状态…";
    const targetText = doc.createElement("span");
    targetText.id = "cloud-backup-target-text";
    targetText.className = "jhs-setting-row__description";
    targetText.textContent = "目标目录：等待检查";
    statusCopy.append(statusLabel, statusText, targetText);

    const statusControl = doc.createElement("div");
    statusControl.className = "jhs-setting-row__control";
    const statusBadge = doc.createElement("span");
    statusBadge.id = "cloud-backup-status-badge";
    statusBadge.className = "jhs-badge jhs-badge--neutral";
    statusBadge.textContent = "检查中";
    statusControl.append(statusBadge);
    statusRow.append(statusCopy, statusControl);

    const toolbar = doc.createElement("div");
    toolbar.className = "jhs-toolbar jhs-cloud-backup-actions";

    const pickDirBtn = doc.createElement("button");
    pickDirBtn.type = "button";
    pickDirBtn.id = "cloud-backup-pick-dir-btn";
    pickDirBtn.className = "jhs-btn jhs-btn--secondary";
    pickDirBtn.textContent = "选择 115 目录";

    const createBtn = doc.createElement("button");
    createBtn.type = "button";
    createBtn.id = "cloud-backup-create-btn";
    createBtn.className = "jhs-btn jhs-btn--secondary";
    createBtn.textContent = "备份到 115";

    const historyBtn = doc.createElement("button");
    historyBtn.type = "button";
    historyBtn.id = "cloud-backup-history-btn";
    historyBtn.className = "jhs-btn jhs-btn--secondary";
    historyBtn.textContent = "查看备份历史";

    const clearDirBtn = doc.createElement("button");
    clearDirBtn.type = "button";
    clearDirBtn.id = "cloud-backup-clear-dir-btn";
    clearDirBtn.className = "jhs-btn jhs-btn--ghost";
    clearDirBtn.textContent = "清除目录";
    clearDirBtn.hidden = true;

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "cloud-backup-refresh-btn";
    refreshBtn.className = "jhs-btn jhs-btn--ghost";
    refreshBtn.textContent = "刷新状态";

    toolbar.append(pickDirBtn, createBtn, historyBtn, clearDirBtn, refreshBtn);

    const resultBox = doc.createElement("div");
    resultBox.id = "cloud-backup-result";
    resultBox.className = "jhs-cloud-backup-result";
    resultBox.setAttribute("role", "status");
    resultBox.setAttribute("aria-live", "polite");
    resultBox.hidden = true;

    const historyBox = doc.createElement("div");
    historyBox.id = "cloud-backup-history";
    historyBox.className = "jhs-cloud-backup-history";
    historyBox.hidden = true;

    host.replaceChildren(header, helpEl, statusRow, toolbar, resultBox, historyBox);

    const renderStatus = () => {
        if (!active()) return;
        const status = currentStatus;
        if (!status) {
            statusBadge.className = "jhs-badge jhs-badge--neutral";
            statusBadge.textContent = "检查中";
            pickDirBtn.disabled = true;
            createBtn.disabled = true;
            historyBtn.disabled = true;
            clearDirBtn.hidden = true;
            return;
        }
        if (!status.authenticated) {
            statusBadge.className = "jhs-badge jhs-badge--danger";
            statusBadge.textContent = "未登录";
            const extraError = status.availabilityError && status.availabilityError !== "请先登录 115 或检查网络" ? `（${status.availabilityError}）` : "";
            statusText.textContent = `请先登录 115 网页版${extraError}`;
            targetText.textContent = "目标目录：尚未绑定";
            pickDirBtn.disabled = true;
            createBtn.disabled = true;
            historyBtn.disabled = true;
            clearDirBtn.hidden = true;
            return;
        }

        const availabilitySuffix = status.availabilityError ? `（${status.availabilityError}）` : "";
        statusText.textContent = `已登录 115 账号 ${status.accountId}${availabilitySuffix}`;
        pickDirBtn.disabled = false;
        historyBtn.disabled = false;

        if (!status.target) {
            statusBadge.className = status.availabilityError ? "jhs-badge jhs-badge--danger" : "jhs-badge jhs-badge--neutral";
            statusBadge.textContent = status.availabilityError ? "受限" : "未选目录";
            targetText.textContent = "目标目录：尚未选择备份目录";
            createBtn.disabled = true;
            clearDirBtn.hidden = true;
            return;
        }

        statusBadge.className = status.availabilityError ? "jhs-badge jhs-badge--danger" : "jhs-badge jhs-badge--success";
        statusBadge.textContent = status.availabilityError ? "受限" : "已就绪";
        targetText.textContent = `目标目录：${status.target.folderName || status.target.folderId}`;
        createBtn.disabled = Boolean(status.availabilityError);
        clearDirBtn.hidden = false;
    };

    /**
     * @param {string} recordKey
     * @param {HTMLButtonElement} button
     */
    const reconcileRecordWithButton = async (recordKey, button) => {
        if (!active()) return;
        const release = acquireButtonBusy(button);
        if (!release) return;
        const opScope = new LifecycleScope("cloud-backup-reconcile");
        const releaseOp = panelScope.addCleanup(() => opScope.dispose());
        opScope.addCleanup(() => releaseOp?.());
        try {
            const updated = await cloudBackup.reconcileRecord(recordKey, { scope: opScope });
            if (!active()) return;
            if (lastUploadResult?.record.key === updated.key) {
                lastUploadResult = { ...lastUploadResult, record: updated };
                renderResult();
            }
            if (currentHistory) {
                const records = currentHistory.uploadRecords.map(item => (item.key === updated.key ? updated : item));
                currentHistory = { ...currentHistory, uploadRecords: records };
                renderHistory();
            }
            if (updated.state === "success") notifications?.ok?.("核验完成：远端文件已确认");
            else notifications?.info?.(updated.message || "远端文件暂未确认，请稍后重试");
        } catch (error) {
            if (!active() || isAbortError(error)) return;
            logger?.error?.("115 备份记录核验失败", error);
            notifications?.error?.(error instanceof Error ? error.message : "核验失败，请重试");
        } finally {
            opScope.dispose();
            release();
        }
    };

    const renderResult = () => {
        if (!active()) return;
        if (!lastUploadResult) {
            resultBox.hidden = true;
            resultBox.replaceChildren();
            return;
        }
        const { record, filename, size } = lastUploadResult;
        const meta = stateMeta(record.state);
        const card = doc.createElement("div");
        card.className = "jhs-card";

        const head = doc.createElement("div");
        head.className = "jhs-cloud-backup-result__head";
        const nameEl = doc.createElement("strong");
        nameEl.className = "jhs-cloud-backup-name";
        nameEl.textContent = filename;
        const badge = doc.createElement("span");
        badge.className = meta.badgeClass;
        badge.textContent = meta.label;
        head.append(nameEl, badge);

        const detailEl = doc.createElement("p");
        detailEl.className = "jhs-caption";
        detailEl.textContent = `大小：${formatBytes(size)} · ${record.message || meta.label}`;

        card.append(head, detailEl);
        if (record.state === "failed") {
            const actions = doc.createElement("div");
            actions.className = "jhs-toolbar";
            if (lastUploadResult.backupBytes && dependencies.utilities?.download) {
                const saveBtn = doc.createElement("button");
                saveBtn.type = "button";
                saveBtn.className = "jhs-btn jhs-btn--primary jhs-btn--sm";
                saveBtn.textContent = "保存备份到本地";
                saveBtn.addEventListener("click", async () => {
                    if (!active() || lastUploadResult?.record !== record || !lastUploadResult.backupBytes) return;
                    try { await dependencies.utilities?.download(lastUploadResult.backupBytes, filename); }
                    catch { if (active()) notifications?.error?.("保存失败，请检查浏览器下载权限"); }
                });
                actions.append(saveBtn);
                detailEl.textContent += "。请在关闭设置或再次备份前保存此文件。";
            }
            const retryBtn = doc.createElement("button");
            retryBtn.type = "button";
            retryBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
            retryBtn.textContent = "重新备份";
            retryBtn.addEventListener("click", () => createBtn.click());
            actions.append(retryBtn);
            card.append(actions);
        }
        if (record.state === "pending" || record.state === "dispatching") {
            const actionRow = doc.createElement("div");
            actionRow.className = "jhs-toolbar";
            const reconcileBtn = doc.createElement("button");
            reconcileBtn.type = "button";
            reconcileBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
            reconcileBtn.textContent = "重新核验";
            reconcileBtn.setAttribute("data-cloud-backup-reconcile", record.key);
            reconcileBtn.addEventListener("click", () => void reconcileRecordWithButton(record.key, reconcileBtn));
            actionRow.append(reconcileBtn);
            card.append(actionRow);
        }

        resultBox.replaceChildren(card);
        resultBox.hidden = false;
    };

    const renderHistory = () => {
        if (!active()) return;
        if (!currentHistory) {
            historyBox.hidden = true;
            historyBox.replaceChildren();
            return;
        }
        const { remoteFiles, uploadRecords } = currentHistory;
        const nodes = [];

        const remoteHeading = doc.createElement("h4");
        remoteHeading.className = "jhs-setting-subheading";
        remoteHeading.textContent = `目标目录备份文件（${remoteFiles.length}）`;
        nodes.push(remoteHeading);

        if (!remoteFiles.length) {
            const emptyRemote = doc.createElement("p");
            emptyRemote.className = "jhs-empty-note";
            emptyRemote.textContent = "目标目录暂无 JHS 云端备份文件";
            nodes.push(emptyRemote);
        } else {
            const scroll = doc.createElement("div");
            scroll.className = "jhs-table-scroll";
            const table = doc.createElement("table");
            table.className = "jhs-data-table";
            const thead = doc.createElement("thead");
            const headRow = doc.createElement("tr");
            const thName = doc.createElement("th");
            thName.textContent = "文件名";
            const thSize = doc.createElement("th");
            thSize.className = "is-right";
            thSize.textContent = "大小";
            headRow.append(thName, thSize);
            thead.append(headRow);

            const tbody = doc.createElement("tbody");
            for (const file of remoteFiles) {
                const tr = doc.createElement("tr");
                const tdName = doc.createElement("td");
                tdName.className = "jhs-cloud-backup-name";
                tdName.textContent = file.name;
                const tdSize = doc.createElement("td");
                tdSize.className = "is-right";
                tdSize.textContent = formatBytes(file.size);
                tr.append(tdName, tdSize);
                tbody.append(tr);
            }
            table.append(thead, tbody);
            scroll.append(table);
            nodes.push(scroll);
        }

        const recordHeading = doc.createElement("h4");
        recordHeading.className = "jhs-setting-subheading";
        recordHeading.textContent = `本机上传记录（${uploadRecords.length}）`;
        nodes.push(recordHeading);

        if (!uploadRecords.length) {
            const emptyRecords = doc.createElement("p");
            emptyRecords.className = "jhs-empty-note";
            emptyRecords.textContent = "当前 115 账号暂无上传记录";
            nodes.push(emptyRecords);
        } else {
            const scroll = doc.createElement("div");
            scroll.className = "jhs-table-scroll";
            const table = doc.createElement("table");
            table.className = "jhs-data-table";
            const thead = doc.createElement("thead");
            const headRow = doc.createElement("tr");
            for (const [text, cls] of [["文件名", ""], ["目录", ""], ["时间", ""], ["状态", "is-center"], ["操作", "is-center"]]) {
                const th = doc.createElement("th");
                if (cls) th.className = cls;
                th.textContent = text;
                headRow.append(th);
            }
            thead.append(headRow);

            const tbody = doc.createElement("tbody");
            for (const record of uploadRecords) {
                const meta = stateMeta(record.state);
                const tr = doc.createElement("tr");

                const tdName = doc.createElement("td");
                tdName.className = "jhs-cloud-backup-name";
                tdName.textContent = record.filename;

                const tdFolder = doc.createElement("td");
                tdFolder.textContent = record.folderName || record.folderId;

                const tdTime = doc.createElement("td");
                tdTime.className = "is-muted";
                tdTime.textContent = formatUiDateTime(record.updatedAt || record.createdAt);

                const tdState = doc.createElement("td");
                tdState.className = "is-center";
                const badge = doc.createElement("span");
                badge.className = meta.badgeClass;
                badge.textContent = meta.label;
                tdState.append(badge);
                if (record.message) {
                    const msg = doc.createElement("div");
                    msg.className = "jhs-caption";
                    msg.textContent = record.message;
                    tdState.append(msg);
                }

                const tdAction = doc.createElement("td");
                tdAction.className = "is-center";
                if (record.state === "pending" || record.state === "dispatching") {
                    const reconcileBtn = doc.createElement("button");
                    reconcileBtn.type = "button";
                    reconcileBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
                    reconcileBtn.textContent = "重新核验";
                    reconcileBtn.setAttribute("data-cloud-backup-reconcile", record.key);
                    reconcileBtn.addEventListener("click", () => void reconcileRecordWithButton(record.key, reconcileBtn));
                    tdAction.append(reconcileBtn);
                } else {
                    const dash = doc.createElement("span");
                    dash.className = "is-muted";
                    dash.textContent = "-";
                    tdAction.append(dash);
                }

                tr.append(tdName, tdFolder, tdTime, tdState, tdAction);
                tbody.append(tr);
            }
            table.append(thead, tbody);
            scroll.append(table);
            nodes.push(scroll);
        }

        historyBox.replaceChildren(...nodes);
        historyBox.hidden = false;
    };

    const refreshStatus = async () => {
        if (!active()) return;
        const token = ++statusGeneration;
        const opScope = new LifecycleScope("cloud-backup-status");
        const releaseOp = panelScope.addCleanup(() => opScope.dispose());
        opScope.addCleanup(() => releaseOp?.());
        try {
            statusText.textContent = "正在检查 115 登录状态…";
            const status = await cloudBackup.getStatus({ scope: opScope });
            if (!active() || token !== statusGeneration) return;
            currentStatus = status;
            renderStatus();
        } catch (error) {
            if (!active() || token !== statusGeneration || isAbortError(error)) return;
            logger?.error?.("115 备份状态检查失败", error);
            currentStatus = {
                authenticated: false,
                accountId: "",
                target: null,
                availabilityError: error instanceof Error ? error.message : "状态检查失败",
            };
            renderStatus();
        } finally {
            opScope.dispose();
        }
    };

    const openDirectoryPicker = () => {
        if (!active()) return;
        const releaseBusy = acquireButtonBusy(pickDirBtn);
        if (!releaseBusy) return;
        const dialogScope = new LifecycleScope("cloud-backup-folder-picker");
        dialogScope.addCleanup(releaseBusy);
        const releaseParent = panelScope.addCleanup(() => dialogScope.dispose());
        dialogScope.addCleanup(() => releaseParent?.());

        const content = doc.createElement("div");
        content.className = "jhs-form-dialog jhs-cloud-backup-dir-dialog";

        const pathEl = doc.createElement("p");
        pathEl.className = "jhs-cloud-backup-dir-path";

        const toolbarEl = doc.createElement("div");
        toolbarEl.className = "jhs-toolbar jhs-toolbar--between";
        const upBtn = doc.createElement("button");
        upBtn.type = "button";
        upBtn.id = "cloud-backup-dir-up-btn";
        upBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
        upBtn.textContent = "返回上级";

        const chooseCurrentBtn = doc.createElement("button");
        chooseCurrentBtn.type = "button";
        chooseCurrentBtn.id = "cloud-backup-dir-select-current-btn";
        chooseCurrentBtn.className = "jhs-btn jhs-btn--primary jhs-btn--sm";
        chooseCurrentBtn.textContent = "选定当前目录";

        toolbarEl.append(upBtn, chooseCurrentBtn);

        const feedbackEl = doc.createElement("p");
        feedbackEl.className = "jhs-setting-help";
        feedbackEl.setAttribute("role", "status");

        const listEl = doc.createElement("div");
        listEl.className = "jhs-cloud-backup-dir-list";

        content.append(pathEl, toolbarEl, feedbackEl, listEl);

        /** @type {Array<{ folderId: string, folderName: string }>} */
        const stack = [{ folderId: "0", folderName: "根目录" }];
        let loadGeneration = 0;
        /** @type {LifecycleScope | null} */
        let loadScope = null;
        dialogScope.addCleanup(() => { loadScope?.dispose(); loadScope = null; });

        const updateHeader = () => {
            pathEl.textContent = `当前目录：${stack.map(item => item.folderName).join(" / ")}`;
            upBtn.disabled = stack.length <= 1;
        };

        /** @param {{ folderId: string, folderName: string }} targetFolder @param {HTMLButtonElement} triggerBtn */
        const selectFolder = async (targetFolder, triggerBtn) => {
            if (dialogScope.disposed || !active()) return;
            const release = acquireButtonBusy(triggerBtn);
            if (!release) return;
            try {
                feedbackEl.className = "jhs-setting-help";
                feedbackEl.textContent = "正在验证并保存目录…";
                const saved = await cloudBackup.saveTargetFolder(targetFolder, { scope: dialogScope });
                if (dialogScope.disposed || !active()) return;
                currentStatus = currentStatus
                    ? { ...currentStatus, target: saved }
                    : { authenticated: true, accountId: "", target: saved, availabilityError: null };
                renderStatus();
                notifications?.ok?.("已绑定 115 备份目录");
                dialogScope.dispose();
            } catch (error) {
                if (dialogScope.disposed || !active() || isAbortError(error)) return;
                feedbackEl.className = "jhs-field-error";
                feedbackEl.textContent = error instanceof Error ? error.message : "保存目录失败，请重试";
            } finally {
                release();
            }
        };

        /** @param {string} folderId */
        const loadDirectory = async (folderId) => {
            if (dialogScope.disposed || !active()) return;
            const token = ++loadGeneration;
            loadScope?.dispose();
            loadScope = new LifecycleScope("cloud-backup-folder-load");
            const currentScope = loadScope;
            updateHeader();
            feedbackEl.className = "jhs-setting-help";
            feedbackEl.textContent = "正在读取目录…";
            listEl.replaceChildren();
            try {
                const page = await cloudBackup.listFolders(folderId, { scope: currentScope });
                if (dialogScope.disposed || currentScope.disposed || token !== loadGeneration || !active()) return;
                feedbackEl.textContent = page.hasMore ? "当前仅展示前 100 个子目录" : "";
                if (!page.items.length) {
                    const emptyEl = doc.createElement("p");
                    emptyEl.className = "jhs-empty-note";
                    emptyEl.textContent = "此目录下暂无子目录，可直接点击「选定当前目录」";
                    listEl.replaceChildren(emptyEl);
                    return;
                }
                const rows = page.items.map((item) => {
                    const row = doc.createElement("div");
                    row.className = "jhs-cloud-backup-dir-item";
                    const nameSpan = doc.createElement("span");
                    nameSpan.className = "jhs-cloud-backup-dir-item__name";
                    nameSpan.textContent = item.name;
                    const actions = doc.createElement("div");
                    actions.className = "jhs-cloud-backup-dir-item__actions";

                    const enterBtn = doc.createElement("button");
                    enterBtn.type = "button";
                    enterBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
                    enterBtn.textContent = "进入";
                    enterBtn.addEventListener("click", () => {
                        stack.push({ folderId: item.directoryId, folderName: item.name });
                        void loadDirectory(item.directoryId);
                    });

                    const selectBtn = doc.createElement("button");
                    selectBtn.type = "button";
                    selectBtn.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
                    selectBtn.textContent = "选定";
                    selectBtn.addEventListener("click", () => {
                        void selectFolder({ folderId: item.directoryId, folderName: item.name }, selectBtn);
                    });

                    actions.append(enterBtn, selectBtn);
                    row.append(nameSpan, actions);
                    return row;
                });
                listEl.replaceChildren(...rows);
            } catch (error) {
                if (dialogScope.disposed || currentScope.disposed || token !== loadGeneration || !active() || isAbortError(error)) return;
                feedbackEl.className = "jhs-field-error";
                feedbackEl.textContent = error instanceof Error ? error.message : "目录加载失败，请重试";
            }
        };

        dialogScope.listen(upBtn, "click", () => {
            if (stack.length <= 1) return;
            stack.pop();
            const current = stack[stack.length - 1];
            void loadDirectory(current.folderId);
        });
        dialogScope.listen(chooseCurrentBtn, "click", () => {
            const current = stack[stack.length - 1];
            void selectFolder(current, chooseCurrentBtn);
        });

        openManagedDialog({
            title: "选择 115 备份目录",
            size: "md",
            contentEl: content,
            scope: dialogScope,
            dependencies,
            onOpen: () => {
                upBtn.focus?.({ preventScroll: true });
            },
        });
        void loadDirectory("0");
    };

    const openCreateBackupDialog = () => {
        if (!active()) return;
        const target = currentStatus?.target;
        if (!target) {
            notifications?.info?.("请先选择 115 备份目录");
            return;
        }
        const releaseBusy = acquireButtonBusy(createBtn);
        if (!releaseBusy) return;
        const dialogScope = new LifecycleScope("cloud-backup-create");
        dialogScope.addCleanup(releaseBusy);
        const releaseParent = panelScope.addCleanup(() => dialogScope.dispose());
        dialogScope.addCleanup(() => releaseParent?.());

        const form = doc.createElement("form");
        form.className = "jhs-form-dialog";
        form.noValidate = true;

        const hint = doc.createElement("p");
        hint.className = "jhs-helper-text";
        hint.textContent = `将明文 JSON 备份上传至「${target.folderName || target.folderId}」。能访问该文件的人可查看其中的收藏和观看记录。`;

        const errorEl = doc.createElement("p");
        errorEl.className = "jhs-field-error";
        errorEl.setAttribute("role", "alert");
        errorEl.hidden = true;

        const actions = doc.createElement("div");
        actions.className = "jhs-cloud-backup-form-actions";
        const cancelBtn = doc.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "jhs-btn jhs-btn--ghost";
        cancelBtn.textContent = "取消";
        const submitBtn = doc.createElement("button");
        submitBtn.type = "submit";
        submitBtn.className = "jhs-btn jhs-btn--primary";
        submitBtn.textContent = "确认上传";
        actions.append(cancelBtn, submitBtn);

        form.append(hint, errorEl, actions);

        let submitting = false;
        const submitBackup = async () => {
            if (submitting || dialogScope.disposed || !active()) return;
            errorEl.textContent = "";
            errorEl.hidden = true;
            const release = acquireButtonBusy(submitBtn);
            if (!release) return;
            submitting = true;
            cancelBtn.disabled = true;
            try {
                const uploaded = await cloudBackup.createBackup({ scope: dialogScope });
                if (dialogScope.disposed || !active()) return;
                lastUploadResult = uploaded;
                renderResult();
                if (uploaded.record.state === "success") notifications?.ok?.("备份已上传并核实");
                else if (uploaded.record.state === "failed") notifications?.error?.(uploaded.record.message || "备份上传失败");
                else notifications?.info?.(uploaded.record.message || "备份已提交，请核验上传结果");
                dialogScope.dispose();
            } catch (error) {
                if (dialogScope.disposed || !active() || isAbortError(error)) return;
                errorEl.textContent = error instanceof Error ? error.message : "上传失败，请重试";
                errorEl.hidden = false;
            } finally {
                submitting = false;
                release();
                if (!dialogScope.disposed) cancelBtn.disabled = false;
            }
        };

        dialogScope.listen(cancelBtn, "click", () => dialogScope.dispose());
        dialogScope.listen(form, "submit", (event) => {
            event.preventDefault();
            void submitBackup();
        });

        openManagedDialog({
            title: "备份到 115",
            size: "sm",
            contentEl: form,
            scope: dialogScope,
            dependencies,
            onOpen: () => {
                cancelBtn.focus?.({ preventScroll: true });
            },
        });
    };

    const loadHistory = async () => {
        if (!active()) return;
        const release = acquireButtonBusy(historyBtn);
        if (!release) return;
        const token = ++historyGeneration;
        const opScope = new LifecycleScope("cloud-backup-history");
        const releaseOp = panelScope.addCleanup(() => opScope.dispose());
        opScope.addCleanup(() => releaseOp?.());
        try {
            const history = await cloudBackup.listHistory({ scope: opScope });
            if (!active() || token !== historyGeneration) return;
            currentHistory = history;
            renderHistory();
        } catch (error) {
            if (!active() || token !== historyGeneration || isAbortError(error)) return;
            logger?.error?.("115 备份历史加载失败", error);
            notifications?.error?.(error instanceof Error ? error.message : "备份历史加载失败，请重试");
        } finally {
            opScope.dispose();
            release();
        }
    };

    panelScope.listen(pickDirBtn, "click", openDirectoryPicker);
    panelScope.listen(createBtn, "click", openCreateBackupDialog);
    panelScope.listen(historyBtn, "click", () => void loadHistory());
    panelScope.listen(refreshBtn, "click", async () => {
        const release = acquireButtonBusy(refreshBtn);
        if (!release) return;
        try { await refreshStatus(); }
        finally { release(); }
    });
    panelScope.listen(clearDirBtn, "click", async () => {
        const release = acquireButtonBusy(clearDirBtn);
        if (!release) return;
        const opScope = new LifecycleScope("cloud-backup-clear-target");
        const releaseOp = panelScope.addCleanup(() => opScope.dispose());
        opScope.addCleanup(() => releaseOp?.());
        try {
            await cloudBackup.clearTargetFolder({ scope: opScope });
            if (!active()) return;
            currentStatus = currentStatus ? { ...currentStatus, target: null } : null;
            renderStatus();
            notifications?.ok?.("已清除 115 备份目录绑定");
        } catch (error) {
            if (!active() || isAbortError(error)) return;
            logger?.error?.("清除 115 备份目录失败", error);
            notifications?.error?.(error instanceof Error ? error.message : "清除目录失败，请重试");
        } finally {
            opScope.dispose();
            release();
        }
    });

    panelScope.addCleanup(() => {
        statusGeneration += 1;
        historyGeneration += 1;
        lastUploadResult = null;
        panelStates.delete(host);
    });

    const state = { scope: panelScope, refreshStatus, host };
    panelStates.set(host, state);
    renderStatus();
    if (options.immediate !== false) void refreshStatus();
    return state;
}

/**
 * Refresh status for an already-mounted `#cloud-backup-panel` (or mount it if needed).
 * @param {any} root
 * @param {CloudBackupPanelDependencies} dependencies
 */
export function refreshCloudBackupPanel(root, dependencies) {
    const doc = dependencies.document;
    if (!doc || !dependencies.cloudBackup || dependencies.isActive?.() === false) return Promise.resolve();
    const host = resolveHost(root, doc);
    if (!host) return Promise.resolve();
    const existing = panelStates.get(host);
    if (existing && !existing.scope.disposed) return existing.refreshStatus();
    const mounted = mountCloudBackupPanel(root, dependencies, { immediate: true });
    return mounted ? Promise.resolve() : Promise.resolve();
}
