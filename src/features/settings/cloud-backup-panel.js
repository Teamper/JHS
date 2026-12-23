// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { LifecycleScope, createChildScope } from "../../core/lifecycle-scope.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import {
    createCloudBackupDirectoryPickerView,
    renderCloudBackupHistoryView,
    renderCloudBackupResultView,
} from "../../ui/settings/cloud-backup-views.js";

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

/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupTarget} CloudBackupTarget */
/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupFolderItem} CloudBackupFolderItem */
/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupUploadRecord} CloudBackupUploadRecord */
/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupRemoteFile} CloudBackupRemoteFile */
/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupHistory} CloudBackupHistory */
/** @typedef {import("../../ui/settings/cloud-backup-views.js").CloudBackupResultSnapshot} CloudBackupResultSnapshot */
/** @typedef {{ folderId: string, updatedAt?: number } | null} CloudBackupTargetSnapshot */
/** @typedef {{ authenticated: boolean, accountId: string, authState?: "ready" | "signedOut" | "unavailable", target: CloudBackupTarget | null, availabilityError: string | null }} CloudBackupStatus */

/** @typedef {{
 *   scope?: LifecycleScope,
 *   expectedAccountId?: string,
 *   expectedTarget?: CloudBackupTargetSnapshot,
 * }} CloudBackupWriteOptions */

/** @typedef {{
 *   getStatus: (options?: { scope?: LifecycleScope }) => Promise<CloudBackupStatus>,
 *   listFolders: (parentFolderId?: string, options?: { scope?: LifecycleScope, offset?: number, limit?: number, expectedAccountId?: string }) => Promise<{ accountId: string, directoryId: string, parentId?: string, items: CloudBackupFolderItem[], nextOffset?: number, hasMore?: boolean, total?: number }>,
 *   saveTargetFolder: (input: { folderId: string, folderName: string }, options?: CloudBackupWriteOptions) => Promise<CloudBackupTarget>,
 *   clearTargetFolder: (options?: CloudBackupWriteOptions) => Promise<void>,
 *   createBackup: (options: { folderId?: string } & CloudBackupWriteOptions) => Promise<{ record: CloudBackupUploadRecord, filename: string, size: number, folderId: string, accountId: string, backupBytes?: ArrayBuffer }>,
 *   listHistory: (options?: { folderId?: string, scope?: LifecycleScope }) => Promise<CloudBackupHistory>,
 *   reconcileRecord: (recordKeyOrRecord: string | { key: string }, options?: { scope?: LifecycleScope }) => Promise<CloudBackupUploadRecord>,
 * }} CloudBackupServiceLike */

/** @param {CloudBackupStatus | null} status @returns {"ready" | "signedOut" | "unavailable"} */
function resolveAuthState(status) {
    if (!status) return "unavailable";
    if (status.authState === "ready" || status.authState === "signedOut" || status.authState === "unavailable") {
        if (status.authState === "ready" && (!status.authenticated || !status.accountId)) return "signedOut";
        return status.authState;
    }
    return status.authenticated && status.accountId ? "ready" : "signedOut";
}

/** @typedef {{
 *   cloudBackup?: CloudBackupServiceLike,
 *   utilities?: { download: (data: ArrayBuffer, filename: string) => unknown },
 *   dialog?: { open: (options: Record<string, any>) => number, close: (id: number) => void, confirm?: (message: string, options: Record<string, any>, onConfirm: (id: number) => void) => number },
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

/** @param {unknown} error */
function isAbortError(error) {
    return error instanceof DOMException && error.name === "AbortError";
}

/** @param {CloudBackupTarget | null | undefined} target @returns {CloudBackupTargetSnapshot} */
function snapshotTarget(target) {
    if (!target) return null;
    return { folderId: target.folderId, updatedAt: target.updatedAt };
}

/** @param {CloudBackupTargetSnapshot} a @param {CloudBackupTargetSnapshot} b */
function sameTargetSnapshot(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.folderId === b.folderId && a.updatedAt === b.updatedAt;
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
 * Mount the 115 cloud backup panel into `#cloud-backup-panel`.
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
    /** @type {CloudBackupResultSnapshot | null} */
    let lastUploadResult = null;

    // Monotonic context version per mount; bumped on account, folder, or binding version changes
    // so even A -> B -> A rejects round 1 A responses.
    let contextVersion = 0;
    let statusGeneration = 0;
    let historyGeneration = 0;
    /** @type {LifecycleScope | null} */ let statusScope = null;
    /** @type {LifecycleScope | null} */ let historyScope = null;
    /** @type {LifecycleScope | null} */ let activePickerScope = null;
    /** @type {LifecycleScope | null} */ let activeCreateScope = null;

    // Build panel DOM purely via createElement / textContent.
    const header = doc.createElement("header");
    header.className = "jhs-setting-section__header";
    const titleEl = doc.createElement("h3");
    titleEl.textContent = "115 网盘备份";
    header.append(titleEl);

    const helpEl = doc.createElement("p");
    helpEl.className = "jhs-setting-help";
    helpEl.textContent = "备份保存为明文 JSON，包含收藏、观看记录及通用基础设置（恢复时保留当前设备独有的 115/离线等设置），不含账号凭证、密钥和 Cookie。此处目录修改即时生效。下载后可通过「导入数据」恢复。旧版加密文件仍需原口令。";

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
    const loginLink = doc.createElement("a");
    loginLink.id = "cloud-backup-login-link";
    loginLink.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
    loginLink.href = "https://115.com";
    loginLink.target = "_blank";
    loginLink.rel = "noopener noreferrer";
    loginLink.textContent = "去登录";
    loginLink.hidden = true;
    const statusBadge = doc.createElement("span");
    statusBadge.id = "cloud-backup-status-badge";
    statusBadge.className = "jhs-badge jhs-badge--neutral";
    statusBadge.textContent = "检查中";
    statusControl.append(loginLink, statusBadge);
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

    const closeCreateDialog = () => {
        const dialogScope = activeCreateScope;
        activeCreateScope = null;
        dialogScope?.dispose();
    };

    const closePickerDialog = () => {
        const dialogScope = activePickerScope;
        activePickerScope = null;
        dialogScope?.dispose();
    };

    const closeActiveDialogs = () => {
        closePickerDialog();
        closeCreateDialog();
    };

    const cancelStatusRead = () => {
        statusGeneration += 1;
        const previousScope = statusScope;
        statusScope = null;
        previousScope?.dispose();
    };

    const cancelHistoryRead = () => {
        historyGeneration += 1;
        const previousScope = historyScope;
        historyScope = null;
        previousScope?.dispose();
    };

    const hasConfirmedIdentity = () => Boolean(currentStatus?.authenticated && currentStatus.accountId);

    /** @type {LifecycleScope | undefined} */ let resultViewScope;
    const renderResult = () => {
        if (!active()) return;
        const captured = lastUploadResult;
        resultViewScope?.dispose();
        resultViewScope = createChildScope(panelScope, "cloud-backup-result-view");
        renderCloudBackupResultView({
            scope: resultViewScope,
            document: doc,
            container: resultBox,
            result: captured,
            canSaveLocal: Boolean(captured?.record.state === "failed" && captured.backupBytes && dependencies.utilities?.download),
            onSaveLocal: async () => {
                if (!active() || !captured || lastUploadResult !== captured || !captured.backupBytes) return;
                try {
                    await dependencies.utilities?.download(captured.backupBytes, captured.filename);
                } catch {
                    if (active()) notifications?.error?.("保存失败，请检查浏览器下载权限");
                }
            },
            onRetry: () => {
                if (!active()) return;
                createBtn.click();
            },
            onReconcile: (recordKey, button) => {
                void reconcileRecordWithButton(recordKey, button);
            },
        });
    };

    /** @type {LifecycleScope | undefined} */ let historyViewScope;
    const renderHistory = () => {
        if (!active()) return;
        historyViewScope?.dispose();
        historyViewScope = createChildScope(panelScope, "cloud-backup-history-view");
        renderCloudBackupHistoryView({
            scope: historyViewScope,
            document: doc,
            container: historyBox,
            history: currentHistory,
            onReconcile: (recordKey, button) => {
                void reconcileRecordWithButton(recordKey, button);
            },
        });
    };

    const isHistoryExpanded = () => !historyBox.hidden && Boolean(currentHistory);
    let historyAutoRefreshing = false;
    const maybeRefreshHistory = () => {
        if (!active() || historyAutoRefreshing || !hasConfirmedIdentity() || !isHistoryExpanded()) return;
        historyAutoRefreshing = true;
        void loadHistory().finally(() => { historyAutoRefreshing = false; });
    };

    const renderStatus = () => {
        if (!active()) return;
        const status = currentStatus;
        if (!status) {
            statusBadge.className = "jhs-badge jhs-badge--neutral";
            statusBadge.textContent = "检查中";
            loginLink.hidden = true;
            pickDirBtn.disabled = true;
            createBtn.disabled = true;
            historyBtn.disabled = true;
            clearDirBtn.hidden = true;
            clearDirBtn.disabled = true;
            return;
        }
        const authState = resolveAuthState(status);
        if (authState === "unavailable") {
            statusBadge.className = "jhs-badge jhs-badge--neutral";
            statusBadge.textContent = "不可用";
            loginLink.hidden = true;
            statusText.textContent = `115 网络或服务暂不可用${status.availabilityError ? `（${status.availabilityError}）` : ""}`;
            targetText.textContent = status.target ? `目标目录：${status.target.folderName || status.target.folderId}` : "目标目录：等待服务恢复";
            pickDirBtn.disabled = true;
            createBtn.disabled = true;
            historyBtn.disabled = true;
            clearDirBtn.hidden = true;
            clearDirBtn.disabled = true;
            return;
        }
        if (authState === "signedOut") {
            statusBadge.className = "jhs-badge jhs-badge--danger";
            statusBadge.textContent = "未登录";
            loginLink.hidden = false;
            const extraError = status.availabilityError && status.availabilityError !== "请先登录 115 或检查网络" ? `（${status.availabilityError}）` : "";
            statusText.textContent = `请先登录 115 网页版${extraError}`;
            targetText.textContent = "目标目录：尚未绑定";
            pickDirBtn.disabled = true;
            createBtn.disabled = true;
            historyBtn.disabled = true;
            clearDirBtn.hidden = true;
            clearDirBtn.disabled = true;
            return;
        }

        loginLink.hidden = true;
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
            clearDirBtn.disabled = true;
            return;
        }

        statusBadge.className = status.availabilityError ? "jhs-badge jhs-badge--danger" : "jhs-badge jhs-badge--success";
        statusBadge.textContent = status.availabilityError ? "受限" : "已就绪";
        targetText.textContent = `目标目录：${status.target.folderName || status.target.folderId}`;
        createBtn.disabled = Boolean(status.availabilityError);
        clearDirBtn.hidden = false;
        clearDirBtn.disabled = false;
    };

    const clearIdentityBoundState = () => {
        contextVersion += 1;
        cancelHistoryRead();
        closeActiveDialogs();
        currentHistory = null;
        lastUploadResult = null;
        renderHistory();
        renderResult();
    };

    /** @param {CloudBackupStatus} nextStatus */
    const applyStatus = (nextStatus) => {
        const nextAuthState = resolveAuthState(nextStatus);
        const prevAccountId = hasConfirmedIdentity() && currentStatus ? currentStatus.accountId : "";
        const nextAccountId = nextAuthState === "ready" && nextStatus.accountId ? nextStatus.accountId : "";
        const prevTarget = snapshotTarget(currentStatus?.target);
        const nextTarget = snapshotTarget(nextStatus.target);

        if (nextAuthState === "unavailable") {
            // Transient service/network failure: close active remote dialogs, disable writes,
            // but preserve lastUploadResult/backupBytes so the user can still save locally.
            contextVersion += 1;
            cancelHistoryRead();
            closeActiveDialogs();
        } else if (nextAuthState === "signedOut") {
            // Explicitly signed out: close dialogs, clear history/results/failed bytes, disable writes.
            if (prevAccountId || currentHistory || lastUploadResult || activePickerScope || activeCreateScope) {
                clearIdentityBoundState();
            }
        } else if (prevAccountId && nextAccountId !== prevAccountId) {
            // Account changed: close dialogs, clear history/results/failed bytes.
            clearIdentityBoundState();
        } else if (!sameTargetSnapshot(prevTarget, nextTarget)) {
            // Same account, target folder or binding version changed:
            // invalidate prior history reads, clear old directory view, close stale create confirm.
            // Preserve any failed backupBytes snapshot so user can still save locally with its original target label.
            contextVersion += 1;
            cancelHistoryRead();
            const hadCreateDialog = Boolean(activeCreateScope && !activeCreateScope.disposed);
            closeActiveDialogs();
            currentHistory = null;
            renderHistory();
            if (hadCreateDialog) notifications?.info?.("备份目录已变更，请重新确认");
        }

        currentStatus = nextStatus;
        renderStatus();
    };

    /**
     * Invalidate in-flight status & history reads after a binding mutation (save/clear).
     * @param {CloudBackupTarget | null} nextTarget
     */
    const commitTargetMutation = (nextTarget) => {
        const shouldRefreshHistory = isHistoryExpanded();
        contextVersion += 1;
        cancelStatusRead();
        cancelHistoryRead();
        if (!shouldRefreshHistory) {
            currentHistory = null;
            renderHistory();
        }
        if (currentStatus) {
            currentStatus = { ...currentStatus, target: nextTarget };
        }
        renderStatus();
        if (shouldRefreshHistory) maybeRefreshHistory();
    };

    /**
     * @param {string} recordKey
     * @param {HTMLButtonElement} button
     */
    const reconcileRecordWithButton = async (recordKey, button) => {
        if (!active() || !hasConfirmedIdentity()) return;
        const version = contextVersion;
        const ownerAccountId = currentStatus?.accountId || "";
        const release = acquireButtonBusy(button);
        if (!release) return;
        const opScope = createChildScope(panelScope, "cloud-backup-reconcile");
        try {
            const updated = await cloudBackup.reconcileRecord(recordKey, { scope: opScope });
            if (!active() || version !== contextVersion || opScope.disposed || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
            if (lastUploadResult?.record.key === updated.key) {
                lastUploadResult = { ...lastUploadResult, record: updated };
                renderResult();
            }
            if (currentHistory && currentHistory.accountId === ownerAccountId) {
                const records = currentHistory.uploadRecords.map(item => (item.key === updated.key ? updated : item));
                currentHistory = { ...currentHistory, uploadRecords: records };
                renderHistory();
            }
            if (updated.state === "success") {
                notifications?.ok?.("核验完成：远端文件已确认");
                maybeRefreshHistory();
            } else notifications?.info?.(updated.message || "远端文件暂未确认，请稍后重试");
        } catch (error) {
            if (!active() || version !== contextVersion || opScope.disposed || isAbortError(error) || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
            logger?.error?.("115 备份记录核验失败", error);
            notifications?.error?.(error instanceof Error ? error.message : "核验失败，请重试");
        } finally {
            opScope.dispose();
            release();
        }
    };

    const refreshStatus = async () => {
        if (!active()) return;
        cancelStatusRead();
        const token = statusGeneration;
        const opScope = createChildScope(panelScope, "cloud-backup-status");
        statusScope = opScope;
        try {
            statusText.textContent = "正在检查 115 登录状态…";
            const status = await cloudBackup.getStatus({ scope: opScope });
            if (!active() || opScope.disposed || token !== statusGeneration) return;
            applyStatus(status);
        } catch (error) {
            if (!active() || opScope.disposed || token !== statusGeneration || isAbortError(error)) return;
            logger?.error?.("115 备份状态检查失败", error);
            const code = /** @type {{code?: string}} */ (error)?.code;
            const isSignedOut = code === "AUTH_REQUIRED" || code === "LOGIN_REQUIRED";
            applyStatus({
                authenticated: false,
                authState: isSignedOut ? "signedOut" : "unavailable",
                accountId: "",
                target: currentStatus?.target ?? null,
                availabilityError: error instanceof Error ? error.message : "状态检查失败",
            });
        } finally {
            if (statusScope === opScope) statusScope = null;
            opScope.dispose();
        }
    };

    const openDirectoryPicker = () => {
        if (!active() || !hasConfirmedIdentity() || !currentStatus) return;
        const ownerContextVersion = contextVersion;
        const ownerAccountId = currentStatus.accountId;
        const ownerTarget = snapshotTarget(currentStatus.target);
        const releaseBusy = acquireButtonBusy(pickDirBtn);
        if (!releaseBusy) return;

        closePickerDialog();
        const dialogScope = createChildScope(panelScope, "cloud-backup-folder-picker");
        activePickerScope = dialogScope;
        dialogScope.addCleanup(() => {
            if (activePickerScope === dialogScope) activePickerScope = null;
            releaseBusy();
        });

        /** @type {Array<{ folderId: string, folderName: string }>} */
        const stack = [{ folderId: "0", folderName: "根目录" }];
        let nextOffset = 0;
        let loadGeneration = 0;
        let savingTarget = false;
        /** @type {LifecycleScope | null} */
        let loadScope = null;
        dialogScope.addCleanup(() => {
            loadGeneration += 1;
            const prev = loadScope;
            loadScope = null;
            prev?.dispose();
        });

        const isDialogAlive = () => !dialogScope.disposed && active() && contextVersion === ownerContextVersion && hasConfirmedIdentity() && currentStatus?.accountId === ownerAccountId;

        /** @param {{ folderId: string, folderName: string }} targetFolder @param {HTMLButtonElement} triggerBtn */
        const selectFolder = async (targetFolder, triggerBtn) => {
            if (!isDialogAlive() || savingTarget) return;
            const release = acquireButtonBusy(triggerBtn);
            if (!release) return;
            savingTarget = true;
            pickerView.setBusy(true);
            const opScope = createChildScope(dialogScope, "cloud-backup-save-target");
            try {
                pickerView.setFeedback("正在验证并保存目录…", "help");
                const saved = await cloudBackup.saveTargetFolder(targetFolder, {
                    scope: opScope,
                    expectedAccountId: ownerAccountId,
                    expectedTarget: ownerTarget,
                });
                if (!isDialogAlive() || opScope.disposed) return;
                commitTargetMutation(saved);
                notifications?.ok?.("已绑定 115 备份目录");
                dialogScope.dispose();
                void refreshStatus();
            } catch (error) {
                if (!active() || dialogScope.disposed || opScope.disposed || isAbortError(error)) return;
                pickerView.setFeedback(error instanceof Error ? error.message : "保存目录失败，请重试", "error");
                // Keep original binding and re-verify state against storage.
                void refreshStatus();
            } finally {
                opScope.dispose();
                savingTarget = false;
                if (!dialogScope.disposed) pickerView.setBusy(false);
                release();
            }
        };

        /** @param {string} folderId @param {number} [offset] */
        const loadDirectory = async (folderId, offset = 0) => {
            if (!isDialogAlive() || savingTarget) return;
            const token = ++loadGeneration;
            const prev = loadScope;
            loadScope = null;
            prev?.dispose();
            const currentScope = createChildScope(dialogScope, "cloud-backup-folder-load");
            loadScope = currentScope;

            const append = offset > 0;
            if (!append) {
                nextOffset = 0;
                pickerView.setPath(`当前目录：${stack.map(item => item.folderName).join(" / ")}`, stack.length > 1);
                pickerView.setFeedback("正在读取目录…", "help");
                pickerView.clearList();
            } else {
                pickerView.setFeedback("正在加载更多目录…", "help");
                pickerView.setBusy(true);
            }
            try {
                const page = await cloudBackup.listFolders(folderId, {
                    scope: currentScope,
                    offset,
                    limit: 100,
                    expectedAccountId: ownerAccountId,
                });
                if (!isDialogAlive() || currentScope.disposed || loadScope !== currentScope || token !== loadGeneration) return;
                if (page.accountId && page.accountId !== ownerAccountId) {
                    dialogScope.dispose();
                    void refreshStatus();
                    return;
                }
                nextOffset = typeof page.nextOffset === "number" ? page.nextOffset : offset + page.items.length;
                const hasMore = Boolean(page.hasMore);
                pickerView.setFeedback(hasMore ? "还有更多子目录，可点击「加载更多」继续浏览" : "", "help");
                pickerView.renderItems(page.items, { append, hasMore });
            } catch (error) {
                if (!isDialogAlive() || currentScope.disposed || loadScope !== currentScope || token !== loadGeneration || isAbortError(error)) return;
                pickerView.setFeedback(error instanceof Error ? error.message : "目录加载失败，请重试", "error");
            } finally {
                if (loadScope === currentScope) loadScope = null;
                currentScope.dispose();
                if (!dialogScope.disposed && !savingTarget) pickerView.setBusy(false);
            }
        };

        const pickerView = createCloudBackupDirectoryPickerView({
            document: doc,
            scope: dialogScope,
            onNavigateUp: () => {
                if (stack.length <= 1 || savingTarget) return;
                stack.pop();
                const current = stack[stack.length - 1];
                void loadDirectory(current.folderId, 0);
            },
            onSelectCurrent: (button) => {
                const current = stack[stack.length - 1];
                void selectFolder(current, button);
            },
            onEnterFolder: (item) => {
                if (!isDialogAlive() || savingTarget) return;
                stack.push({ folderId: item.directoryId, folderName: item.name });
                void loadDirectory(item.directoryId, 0);
            },
            onSelectFolder: (item, button) => {
                void selectFolder({ folderId: item.directoryId, folderName: item.name }, button);
            },
            onLoadMore: () => {
                if (!isDialogAlive() || savingTarget) return;
                const current = stack[stack.length - 1];
                void loadDirectory(current.folderId, nextOffset);
            },
        });

        pickerView.setPath(`当前目录：${stack.map(item => item.folderName).join(" / ")}`, false);
        openManagedDialog({
            title: "选择 115 备份目录",
            size: "md",
            contentEl: pickerView.root,
            scope: dialogScope,
            dependencies,
            onOpen: () => pickerView.focusInitial(),
        });
        void loadDirectory("0");
    };

    const openCreateBackupDialog = () => {
        if (!active() || !hasConfirmedIdentity() || !currentStatus) return;
        const target = currentStatus.target;
        if (!target) {
            notifications?.info?.("请先选择 115 备份目录");
            return;
        }
        const ownerContextVersion = contextVersion;
        const ownerAccountId = currentStatus.accountId;
        const ownerTarget = snapshotTarget(target);
        const ownerTargetLabel = target.folderName || target.folderId;

        const releaseBusy = acquireButtonBusy(createBtn);
        if (!releaseBusy) return;

        closeCreateDialog();
        const dialogScope = createChildScope(panelScope, "cloud-backup-create");
        activeCreateScope = dialogScope;
        dialogScope.addCleanup(() => {
            if (activeCreateScope === dialogScope) activeCreateScope = null;
            releaseBusy();
        });

        const form = doc.createElement("form");
        form.className = "jhs-form-dialog";
        form.noValidate = true;

        const hint = doc.createElement("p");
        hint.className = "jhs-helper-text";
        hint.textContent = `将明文 JSON 备份上传至「${ownerTargetLabel}」。能访问该文件的人可查看其中的收藏和观看记录。`;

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
            if (submitting || dialogScope.disposed || !active() || contextVersion !== ownerContextVersion || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
            errorEl.textContent = "";
            errorEl.hidden = true;
            const release = acquireButtonBusy(submitBtn);
            if (!release) return;
            submitting = true;
            cancelBtn.disabled = true;
            const opScope = createChildScope(dialogScope, "cloud-backup-upload");
            try {
                const uploaded = await cloudBackup.createBackup({
                    scope: opScope,
                    expectedAccountId: ownerAccountId,
                    expectedTarget: ownerTarget,
                });
                if (dialogScope.disposed || opScope.disposed || !active() || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
                lastUploadResult = { ...uploaded, targetLabel: ownerTargetLabel };
                renderResult();
                if (uploaded.record.state === "success") notifications?.ok?.("备份已上传并核验");
                else if (uploaded.record.state === "failed") notifications?.error?.(uploaded.record.message || "备份上传失败");
                else notifications?.info?.(uploaded.record.message || "备份已提交，请核验上传结果");
                maybeRefreshHistory();
                dialogScope.dispose();
            } catch (error) {
                if (dialogScope.disposed || opScope.disposed || !active() || isAbortError(error)) return;
                errorEl.textContent = error instanceof Error ? error.message : "上传失败，请重试";
                errorEl.hidden = false;
                void refreshStatus();
            } finally {
                opScope.dispose();
                submitting = false;
                release();
                if (!dialogScope.disposed) cancelBtn.disabled = false;
            }
        };

        dialogScope.listen(cancelBtn, "click", () => dialogScope.dispose());
        dialogScope.listen(form, "submit", (/** @type {Event} */ event) => {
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
        if (!active() || !hasConfirmedIdentity() || !currentStatus) return;
        const release = acquireButtonBusy(historyBtn);
        if (!release) return;
        cancelHistoryRead();
        const token = historyGeneration;
        const capturedContext = contextVersion;
        const ownerAccountId = currentStatus.accountId;
        const ownerTarget = snapshotTarget(currentStatus.target);
        const opScope = createChildScope(panelScope, "cloud-backup-history");
        historyScope = opScope;
        opScope.addCleanup(release);
        try {
            const history = await cloudBackup.listHistory({ scope: opScope });
            if (!active() || opScope.disposed || token !== historyGeneration || capturedContext !== contextVersion) return;
            if (!hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
            if (history.accountId && history.accountId !== ownerAccountId) {
                void refreshStatus();
                return;
            }
            if (!sameTargetSnapshot(ownerTarget, snapshotTarget(history.target))) {
                void refreshStatus();
                return;
            }
            currentHistory = history;
            renderHistory();
        } catch (error) {
            if (!active() || opScope.disposed || token !== historyGeneration || capturedContext !== contextVersion || isAbortError(error)) return;
            logger?.error?.("115 备份历史加载失败", error);
            notifications?.error?.(error instanceof Error ? error.message : "备份历史加载失败，请重试");
        } finally {
            if (historyScope === opScope) historyScope = null;
            opScope.dispose();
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
        if (!active() || !hasConfirmedIdentity() || !currentStatus) return;
        const ownerContextVersion = contextVersion;
        const ownerAccountId = currentStatus.accountId;
        const ownerTarget = snapshotTarget(currentStatus.target);
        const executeClear = async () => {
            if (!active() || contextVersion !== ownerContextVersion || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
            const release = acquireButtonBusy(clearDirBtn);
            if (!release) return;
            const opScope = createChildScope(panelScope, "cloud-backup-clear-target");
            try {
                await cloudBackup.clearTargetFolder({
                    scope: opScope,
                    expectedAccountId: ownerAccountId,
                    expectedTarget: ownerTarget,
                });
                if (!active() || opScope.disposed || contextVersion !== ownerContextVersion || !hasConfirmedIdentity() || currentStatus?.accountId !== ownerAccountId) return;
                commitTargetMutation(null);
                notifications?.ok?.("已清除 115 备份目录绑定");
                void refreshStatus();
            } catch (error) {
                if (!active() || opScope.disposed || isAbortError(error)) return;
                if (contextVersion !== ownerContextVersion) return;
                logger?.error?.("清除 115 备份目录失败", error);
                notifications?.error?.(error instanceof Error ? error.message : "清除目录失败，请重试");
                void refreshStatus();
            } finally {
                opScope.dispose();
                release();
            }
        };
        if (typeof dependencies.dialog?.confirm === "function") {
            dependencies.dialog.confirm("仅取消备份目录绑定，不会删除 115 云端文件。确定清除？", {
                title: "清除备份目录",
                confirmText: "清除绑定",
                cancelText: "取消",
                tone: "danger",
                ui: { size: "compact", body: "scroll" },
            }, (/** @type {number} */ id) => {
                dependencies.dialog?.close?.(id);
                void executeClear();
            });
            return;
        }
        await executeClear();
    });

    panelScope.addCleanup(() => {
        contextVersion += 1;
        cancelStatusRead();
        cancelHistoryRead();
        closeActiveDialogs();
        currentStatus = null;
        currentHistory = null;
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
