// @ts-check
import { formatUiDateTime } from "../../core/ui-date-time.js";

/** @typedef {{ folderId: string, folderName: string, updatedAt?: number }} CloudBackupTarget */
/** @typedef {{ directoryId: string, name: string, parentId: string }} CloudBackupFolderItem */
/** @typedef {{ key: string, accountId: string, folderId: string, folderName?: string, filename: string, size: number, state: string, message?: string, createdAt?: number, updatedAt?: number }} CloudBackupUploadRecord */
/** @typedef {{ fileId: string, name: string, size: number, sha1?: string, folderId: string }} CloudBackupRemoteFile */
/** @typedef {{ accountId: string, target: CloudBackupTarget | null, remoteFiles: CloudBackupRemoteFile[], uploadRecords: CloudBackupUploadRecord[] }} CloudBackupHistory */
/** @typedef {{ record: CloudBackupUploadRecord, filename: string, size: number, folderId?: string, accountId?: string, targetLabel?: string, backupBytes?: ArrayBuffer }} CloudBackupResultSnapshot */

/** @param {number} size */
export function formatBackupBytes(size) {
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
export function backupStateMeta(state) {
    switch (state) {
        case "success": return { label: "已完成", badgeClass: "jhs-badge jhs-badge--success" };
        case "pending":
        case "dispatching": return { label: "待核验", badgeClass: "jhs-badge jhs-badge--accent" };
        case "failed": return { label: "失败", badgeClass: "jhs-badge jhs-badge--danger" };
        case "skipped": return { label: "已跳过", badgeClass: "jhs-badge jhs-badge--neutral" };
        default: return { label: state || "未知", badgeClass: "jhs-badge jhs-badge--neutral" };
    }
}

/**
 * Create the pure DOM view for the 115 backup directory picker dialog.
 * @param {{
 *   document: Document,
 *   scope: import("../../core/lifecycle-scope.js").LifecycleScope,
 *   onNavigateUp: () => void,
 *   onSelectCurrent: (button: HTMLButtonElement) => void,
 *   onEnterFolder: (item: CloudBackupFolderItem) => void,
 *   onSelectFolder: (item: CloudBackupFolderItem, button: HTMLButtonElement) => void,
 *   onLoadMore?: (button: HTMLButtonElement) => void,
 * }} options
 */
export function createCloudBackupDirectoryPickerView({ document: doc, scope, onNavigateUp, onSelectCurrent, onEnterFolder, onSelectFolder, onLoadMore }) {
    const root = doc.createElement("div");
    root.className = "jhs-form-dialog jhs-cloud-backup-dir-dialog";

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

    const loadMoreBtn = doc.createElement("button");
    loadMoreBtn.type = "button";
    loadMoreBtn.id = "cloud-backup-dir-load-more-btn";
    loadMoreBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
    loadMoreBtn.textContent = "加载更多";
    loadMoreBtn.hidden = true;

    root.append(pathEl, toolbarEl, feedbackEl, listEl, loadMoreBtn);

    scope.listen(upBtn, "click", () => onNavigateUp());
    scope.listen(chooseCurrentBtn, "click", () => onSelectCurrent(chooseCurrentBtn));
    scope.listen(loadMoreBtn, "click", () => onLoadMore?.(loadMoreBtn));

    /** @type {Array<() => void>} */
    let rowCleanups = [];
    /** @type {HTMLButtonElement[]} */
    let rowButtons = [];
    let canGoUp = false;
    let pickerBusy = false;
    let itemCount = 0;

    const clearRows = () => {
        for (const cleanup of rowCleanups) cleanup();
        rowCleanups = [];
        rowButtons = [];
        itemCount = 0;
        loadMoreBtn.hidden = true;
        listEl.replaceChildren();
    };
    scope.addCleanup(clearRows);

    const syncButtons = () => {
        upBtn.disabled = pickerBusy || !canGoUp;
        chooseCurrentBtn.disabled = pickerBusy;
        loadMoreBtn.disabled = pickerBusy;
        for (const button of rowButtons) button.disabled = pickerBusy;
    };

    return {
        root,
        focusInitial: () => {
            if (!upBtn.disabled) upBtn.focus?.({ preventScroll: true });
            else if (!chooseCurrentBtn.disabled) chooseCurrentBtn.focus?.({ preventScroll: true });
            else /** @type {HTMLElement | null} */ (root.querySelector("button:not(:disabled)"))?.focus?.({ preventScroll: true });
        },
        /** @param {string} pathText @param {boolean} nextCanGoUp */
        setPath(pathText, nextCanGoUp) {
            pathEl.textContent = pathText;
            canGoUp = nextCanGoUp;
            syncButtons();
        },
        /** @param {string} text @param {"help" | "error"} [tone] */
        setFeedback(text, tone = "help") {
            feedbackEl.className = tone === "error" ? "jhs-field-error" : "jhs-setting-help";
            feedbackEl.textContent = text;
        },
        /** @param {boolean} busy */
        setBusy(busy) {
            pickerBusy = busy;
            syncButtons();
        },
        clearList: clearRows,
        /** @param {CloudBackupFolderItem[]} items @param {{ append?: boolean, hasMore?: boolean }} [options] */
        renderItems(items, { append = false, hasMore = false } = {}) {
            if (!append) clearRows();
            else listEl.querySelector(".jhs-empty-note")?.remove();

            const rows = items.map((item) => {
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
                const handleEnter = () => onEnterFolder(item);
                enterBtn.addEventListener("click", handleEnter);
                rowCleanups.push(() => enterBtn.removeEventListener("click", handleEnter));

                const selectBtn = doc.createElement("button");
                selectBtn.type = "button";
                selectBtn.className = "jhs-btn jhs-btn--ghost jhs-btn--sm";
                selectBtn.textContent = "选定";
                const handleSelect = () => onSelectFolder(item, selectBtn);
                selectBtn.addEventListener("click", handleSelect);
                rowCleanups.push(() => selectBtn.removeEventListener("click", handleSelect));

                rowButtons.push(enterBtn, selectBtn);
                actions.append(enterBtn, selectBtn);
                row.append(nameSpan, actions);
                return row;
            });

            if (rows.length) {
                listEl.append(...rows);
                itemCount += rows.length;
            }
            if (!itemCount) {
                const emptyEl = doc.createElement("p");
                emptyEl.className = "jhs-empty-note";
                emptyEl.textContent = hasMore
                    ? "当前页未找到子目录，可点击「加载更多」继续查找"
                    : "此目录下暂无子目录，可直接点击「选定当前目录」";
                listEl.append(emptyEl);
            }
            loadMoreBtn.hidden = !hasMore;
            syncButtons();
        },
    };
}

/**
 * Render the latest cloud backup result card purely from snapshot data and callbacks.
 * @param {{
 *   document: Document,
 *   container: HTMLElement,
 *   scope: import("../../core/lifecycle-scope.js").LifecycleScope,
 *   result: CloudBackupResultSnapshot | null,
 *   canSaveLocal: boolean,
 *   onSaveLocal: () => void,
 *   onRetry: () => void,
 *   onReconcile: (recordKey: string, button: HTMLButtonElement) => void,
 * }} options
 */
export function renderCloudBackupResultView({ document: doc, scope, container, result, canSaveLocal, onSaveLocal, onRetry, onReconcile }) {
    if (!result) {
        container.hidden = true;
        container.replaceChildren();
        return;
    }
    const { record, filename, size, targetLabel } = result;
    const meta = backupStateMeta(record.state);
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
    const targetPrefix = targetLabel ? `原目标：${targetLabel} · ` : "";
    detailEl.textContent = `${targetPrefix}大小：${formatBackupBytes(size)} · ${record.message || meta.label}`;

    card.append(head, detailEl);
    if (record.state === "failed") {
        const actions = doc.createElement("div");
        actions.className = "jhs-toolbar";
        if (canSaveLocal) {
            const saveBtn = doc.createElement("button");
            saveBtn.type = "button";
            saveBtn.className = "jhs-btn jhs-btn--primary jhs-btn--sm";
            saveBtn.textContent = "保存备份到本地";
            scope.listen(saveBtn, "click", onSaveLocal);
            actions.append(saveBtn);
            detailEl.textContent += "。请在关闭设置或再次备份前保存此文件。";
        }
        const retryBtn = doc.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
        retryBtn.textContent = "重新备份";
        scope.listen(retryBtn, "click", onRetry);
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
        scope.listen(reconcileBtn, "click", () => onReconcile(record.key, reconcileBtn));
        actionRow.append(reconcileBtn);
        card.append(actionRow);
    }

    container.replaceChildren(card);
    container.hidden = false;
}

/**
 * Render the backup history section clearly distinguishing directory remote files
 * from account-wide local upload records.
 * @param {{
 *   document: Document,
 *   container: HTMLElement,
 *   scope: import("../../core/lifecycle-scope.js").LifecycleScope,
 *   history: CloudBackupHistory | null,
 *   onReconcile: (recordKey: string, button: HTMLButtonElement) => void,
 * }} options
 */
export function renderCloudBackupHistoryView({ document: doc, scope, container, history, onReconcile }) {
    if (!history) {
        container.hidden = true;
        container.replaceChildren();
        return;
    }
    const { accountId, target, remoteFiles, uploadRecords } = history;
    const nodes = [];

    const remoteHeading = doc.createElement("h4");
    remoteHeading.className = "jhs-setting-subheading";
    const targetSuffix = target ? ` · ${target.folderName || target.folderId}` : "";
    remoteHeading.textContent = `目标目录备份文件（${remoteFiles.length}）${targetSuffix}`;
    nodes.push(remoteHeading);

    if (!remoteFiles.length) {
        const emptyRemote = doc.createElement("p");
        emptyRemote.className = "jhs-empty-note";
        emptyRemote.textContent = target ? "目标目录暂无 JHS 云端备份文件" : "尚未绑定目标目录，仅展示本机上传记录";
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
            tdSize.textContent = formatBackupBytes(file.size);
            tr.append(tdName, tdSize);
            tbody.append(tr);
        }
        table.append(thead, tbody);
        scroll.append(table);
        nodes.push(scroll);
    }

    const recordHeading = doc.createElement("h4");
    recordHeading.className = "jhs-setting-subheading";
    const accountSuffix = accountId ? ` · 账号 ${accountId}` : "";
    recordHeading.textContent = `本机上传记录（${uploadRecords.length}）${accountSuffix}`;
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
            const meta = backupStateMeta(record.state);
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
                scope.listen(reconcileBtn, "click", () => onReconcile(record.key, reconcileBtn));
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

    container.replaceChildren(...nodes);
    container.hidden = false;
}
