// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH, decryptCloudBackupEnvelope, isCloudBackupEnvelope } from "../../core/cloud-backup-envelope.js";
import { isCloudBackupFilename, sanitizeCloudBackupImport } from "../../core/cloud-backup-policy.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";
import { escapeHtml } from "../../core/constants.js";
import { createBackupFile, decryptBackupFile, parseBackupFile, previewBackupRestore } from "../../services/portable-backup-service.js";
import { createJhsTable } from "../../ui/table/create-jhs-table.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { formatUiDateTime } from "../../core/ui-date-time.js";

/** @typedef {{ name: string, size: number, createTime: string | number, fileId: string, canDelete?: false }} BackupFile */
/** @typedef {(diff: any, current: any, imported: any, options?: { settingsMode?: "cloud-overlay" }) => void} ShowDiffPreview */
/** @typedef {any} WebDavHandle */
/** @typedef {any} DialogHandle */
/** @typedef {{jquery: (value: any) => any, document: Document, backup: any, cloudBackup?: any, dialog?: any, settings?: {snapshot: () => Record<string, any>}, utilities?: any, notifications: any, logger: any, domUi: any, window: Window & typeof globalThis, getScope?: () => Promise<LifecycleScope>, scope?: LifecycleScope, isActive?: () => boolean}} BackupUiDependencies */
/** @typedef {{stage: string, result: string, durationMs: number, bytes?: number, code?: string, status?: number, timeoutMs?: number}} BackupStage */
const BACKUP_STAGES = new Set(["读取凭据", "导出数据", "加密", "建目录", "上传", "合计", "查看备份", "删除", "下载", "预览"]);
const BACKUP_ERROR_CODES = new Set(["TIMEOUT", "NETWORK_ERROR", "AUTH_REQUIRED", "CIRCUIT_OPEN", "RATE_LIMITED", "CF_BLOCKED", "ABORTED", "INVALID_URL", "INVALID_RESPONSE", "HTTP_4XX", "HTTP_5XX", "WEBDAV_CREDENTIAL_UNREADABLE", "CREDENTIAL_READ_FAILED"]);

/** @param {unknown} code @param {unknown} status */
function backupErrorCategory(code, status) {
    if (code === "TIMEOUT" || status === 408 || status === 504) return "TIMEOUT";
    if (code === "CF_BLOCKED") return "CF_BLOCKED";
    if (status === 401 || status === 403) return "AUTH_REQUIRED";
    if (status === 429) return "RATE_LIMITED";
    if (typeof status === "number" && status >= 400 && status < 600) return status < 500 ? "HTTP_4XX" : "HTTP_5XX";
    return typeof code === "string" && BACKUP_ERROR_CODES.has(code) ? code : "UNKNOWN";
}

/** @param {unknown} error */
function backupFailure(error) {
    const failure = /** @type {any} */ (error);
    return backupErrorCategory(failure?.code, failure?.details?.status);
}

/** Copyable diagnostics omit objects. Only emit fixed labels and numeric measurements.
 * @param {BackupStage} event @param {any} logger */
function logBackupStage(event, logger) {
    try {
        if (!BACKUP_STAGES.has(event.stage)) return;
        const success = event.result === "success";
        const status = success ? "SUCCESS" : backupErrorCategory(event.code, event.status);
        const fields = [`stage=${event.stage}`, `status=${status}`];
        if (Number.isFinite(event.durationMs)) fields.push(`durationMs=${Math.max(0, Math.round(event.durationMs))}`);
        if (event.bytes != null && Number.isSafeInteger(event.bytes) && event.bytes >= 0) fields.push(`bytes=${event.bytes}`);
        if (event.timeoutMs != null && Number.isSafeInteger(event.timeoutMs) && event.timeoutMs > 0) fields.push(`timeoutMs=${event.timeoutMs}`);
        if (success) logger.log?.("[WebDAV备份]", fields.join(" "));
        else if (event.stage === "合计") logger.warn?.("[WebDAV备份]", fields.join(" "));
        else logger.error?.("[WebDAV备份失败]", fields.join(" "));
    }
    catch { /* Logging must not change the backup result. */ }
}

/** @param {string} stage @param {string} category */
function backupFailureMessage(stage, category) {
    if (category === "WEBDAV_CREDENTIAL_UNREADABLE") return "无法读取 WebDAV 密码，请重新输入并保存";
    if (stage === "读取凭据") return "读取 WebDAV 连接设置失败，尚未上传备份";
    if (stage === "导出数据") return "导出备份数据失败，尚未上传";
    if (stage === "加密") return "加密备份数据失败，尚未上传";
    if (category === "AUTH_REQUIRED") return "WebDAV 拒绝写入，请核对账号和目录写入权限";
    if (category === "CIRCUIT_OPEN" || category === "RATE_LIMITED") return "WebDAV 暂时不可用，请稍后再试";
    if (stage === "建目录") return `WebDAV 创建备份目录${category === "TIMEOUT" ? "超时" : "失败"}，尚未上传备份`;
    if (stage === "上传") {
        if (category === "HTTP_4XX") return "WebDAV 拒绝上传，请检查备份目录和文件大小限制";
        return `WebDAV 上传${category === "TIMEOUT" ? "超时，" : ""}结果不明，请先点“查看备份”核对，避免重复上传`;
    }
    if (category === "TIMEOUT") return "WebDAV 备份超时，请先点“查看备份”核对上传结果";
    return "WebDAV 备份准备失败，请检查连接设置";
}
/**
 * Prompt for passphrase to locally decrypt a CloudBackupEnvelopeV1 file and hand off to diff preview.
 * @param {{
 *   rawText: string,
 *   envelope: Record<string, any>,
 *   showDiffPreviewFn: ShowDiffPreview,
 *   dependencies: BackupUiDependencies,
 *   scope: LifecycleScope,
 * }} options
 */
function openCloudBackupPassphraseModal({ rawText, envelope, showDiffPreviewFn, dependencies, scope }) {
    const { document: doc, backup, cloudBackup, dialog, jquery, logger: clog, domUi } = dependencies;
    const active = () => !scope.disposed && dependencies.isActive?.() !== false;

    const form = doc.createElement("form");
    form.className = "jhs-form-dialog jhs-cloud-backup-restore-form";
    form.noValidate = true;

    const hint = doc.createElement("p");
    hint.className = "jhs-helper-text";
    hint.textContent = "检测到 115 云端加密备份文件，请输入备份口令在本地解密并预览恢复内容。";

    const fieldWrap = doc.createElement("div");
    fieldWrap.className = "jhs-form-field";
    const label = doc.createElement("label");
    label.className = "jhs-form-label";
    const inputId = `jhs-cloud-restore-pass-${Math.random().toString(36).slice(2, 8)}`;
    label.htmlFor = inputId;
    label.textContent = "备份口令";
    const input = doc.createElement("input");
    input.id = inputId;
    input.type = "password";
    input.className = "jhs-field";
    input.autocomplete = "current-password";
    input.placeholder = `请输入至少 ${CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH} 位备份口令`;
    fieldWrap.append(label, input);

    const errorEl = doc.createElement("p");
    errorEl.className = "jhs-field-error";
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;

    const actions = doc.createElement("div");
    actions.className = "jhs-toolbar";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "jhs-btn jhs-btn--ghost";
    cancelBtn.textContent = "取消";
    const submitBtn = doc.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "jhs-btn jhs-btn--primary";
    submitBtn.textContent = "解密并预览";
    actions.append(cancelBtn, submitBtn);

    form.append(hint, fieldWrap, errorEl, actions);

    scope.addCleanup(() => { input.value = ""; });

    let busy = false;
    const setError = (/** @type {string} */ message) => {
        errorEl.textContent = message;
        errorEl.hidden = false;
        input.setAttribute("aria-invalid", "true");
        input.focus?.();
        input.select?.();
    };

    const submit = async () => {
        if (!active() || busy) return;
        errorEl.textContent = "";
        errorEl.hidden = true;
        input.removeAttribute("aria-invalid");

        const passphrase = input.value;
        if (!passphrase || !passphrase.trim() || passphrase.length < CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH) {
            setError(`备份口令至少需要 ${CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH} 个字符，不能全为空白`);
            return;
        }

        busy = true;
        submitBtn.disabled = true;
        cancelBtn.disabled = true;
        input.disabled = true;
        submitBtn.setAttribute("aria-busy", "true");
        const indicator = domUi?.loading?.();
        const releaseLoading = scope.addCleanup(() => indicator?.close?.());
        let decrypted;
        try {
            decrypted = cloudBackup?.prepareRestoreFromText
                ? await cloudBackup.prepareRestoreFromText(rawText, passphrase)
                : sanitizeCloudBackupImport(await decryptCloudBackupEnvelope(envelope, passphrase));
        } catch (error) {
            if (!active()) return;
            clog.error(error);
            releaseLoading();
            busy = false;
            submitBtn.disabled = false;
            cancelBtn.disabled = false;
            input.disabled = false;
            submitBtn.removeAttribute("aria-busy");
            setError(error instanceof Error ? error.message : "备份口令错误或文件已损坏");
            return;
        }

        if (!active()) return;
        try {
            const diff = await previewBackupRestore(backup, decrypted, active, { settingsMode: "cloud-overlay" });
            if (!active()) return;
            input.value = "";
            scope.dispose();
            showDiffPreviewFn(diff, decrypted, null, { settingsMode: "cloud-overlay" });
        } catch (error) {
            if (!active()) return;
            clog.error(error);
            releaseLoading();
            busy = false;
            submitBtn.disabled = false;
            cancelBtn.disabled = false;
            input.disabled = false;
            submitBtn.removeAttribute("aria-busy");
            setError("导入预览失败，请重试");
        }
    };

    scope.listen(cancelBtn, "click", () => scope.dispose());
    scope.listen(form, "submit", (event) => {
        event.preventDefault();
        void submit();
    });
    scope.listen(input, "keydown", (event) => {
        if (/** @type {KeyboardEvent} */ (event).key !== "Enter") return;
        event.preventDefault();
        void submit();
    });

    try {
        if (dialog?.open) {
            /** @type {number | null} */ let dialogId = null;
            form.style.display = "none";
            doc.body.appendChild(form);
            scope.addCleanup(() => {
                if (dialogId != null) {
                    const id = dialogId;
                    dialogId = null;
                    try { dialog.close(id); } catch { /* ignore */ }
                }
                form.remove();
            });
            dialogId = dialog.open({
                type: 1,
                title: "解密云端备份",
                content: typeof jquery === "function" ? jquery(form) : form,
                ui: { size: "sm", body: "scroll" },
                scrollbar: false,
                anim: -1,
                success: () => {
                    if (scope.disposed) return;
                    form.style.display = "";
                    input.focus?.({ preventScroll: true });
                },
                end: () => {
                    dialogId = null;
                    scope.dispose();
                },
            });
        } else {
            const modal = doc.createElement("dialog");
            modal.className = "jhs-dialog jhs-ui";
            modal.setAttribute("aria-label", "解密云端备份");
            const header = doc.createElement("div");
            header.className = "jhs-toolbar jhs-toolbar--between jhs-dialog-title";
            const titleEl = doc.createElement("h3");
            titleEl.textContent = "解密云端备份";
            header.append(titleEl);
            modal.append(header, form);
            doc.body.appendChild(modal);
            scope.listen(modal, "cancel", (event) => {
                event.preventDefault();
                scope.dispose();
            });
            scope.addCleanup(() => {
                if (typeof modal.close === "function" && modal.open) {
                    try { modal.close(); } catch { /* ignore */ }
                }
                modal.remove();
            });
            if (typeof modal.showModal === "function") modal.showModal();
            else modal.setAttribute("open", "");
            input.focus?.({ preventScroll: true });
        }
    } catch (error) {
        scope.dispose();
        throw error;
    }
}

/** Handle JSON file import via file input, run diff analysis, show preview. */
/** @param {ShowDiffPreview} showDiffPreviewFn @param {BackupUiDependencies} dependencies @param {() => void} [onClose] */
export async function importSettingData(showDiffPreviewFn, dependencies, onClose) {
    const { document, backup, notifications: show, logger: clog, domUi, window } = dependencies;
    const loading = () => domUi.loading();
    const pickerScope = new LifecycleScope("backup-file-picker");
    if (onClose) pickerScope.addCleanup(onClose);
    try {
        const parentScope = await dependencies.getScope?.();
        if (parentScope?.disposed) return void pickerScope.dispose();
        const releaseParent = parentScope?.addCleanup(() => pickerScope.dispose());
        pickerScope.addCleanup(() => releaseParent?.());
        const input = document.createElement("input");
        input.type = "file", input.accept = ".json", input.hidden = true;
        let timer = 0;
        const cleanup = () => pickerScope.dispose();
        let inputRemoved = false;
        const removeInput = () => { if (!inputRemoved) { inputRemoved = true; input.remove(); } };
        pickerScope.addCleanup(() => { window.clearTimeout(timer); removeInput(); });
        pickerScope.listen(input, "cancel", cleanup, { once: true });
        pickerScope.listen(window, "pagehide", cleanup, { once: true });
        timer = window.setTimeout(cleanup, 3e5);
        input.onchange = async (/** @type {Event} */ e) => {
            const t = /** @type {HTMLInputElement} */ (e.currentTarget).files?.[0];
            if (!t) return void cleanup();
            window.clearTimeout(timer); removeInput();
            const n = new window.FileReader;
            pickerScope.addCleanup(() => { n.onload = null; n.onerror = null; if (n.readyState === 1) n.abort(); });
            n.onload = async () => {
                if (pickerScope.disposed) return;
                let handoff = false;
                try {
                    const rawText = String(n.result || "");
                    const incoming = parseBackupFile(rawText);
                    if (isCloudBackupEnvelope(incoming)) {
                        handoff = true;
                        openCloudBackupPassphraseModal({ rawText, envelope: incoming, showDiffPreviewFn, dependencies, scope: pickerScope });
                        return;
                    }
                    const cloudPlaintext = isCloudBackupFilename(t.name);
                    const previewOptions = cloudPlaintext ? { settingsMode: /** @type {const} */ ("cloud-overlay") } : undefined;
                    const payload = cloudPlaintext ? sanitizeCloudBackupImport(incoming) : incoming;
                    const indicator = loading();
                    const releaseLoading = pickerScope.addCleanup(() => indicator.close());
                    try {
                        const diff = await previewBackupRestore(backup, payload, () => !pickerScope.disposed, previewOptions);
                        if (pickerScope.disposed) return;
                        releaseLoading();
                        if (previewOptions) showDiffPreviewFn(diff, payload, null, previewOptions);
                        else showDiffPreviewFn(diff, payload, null);
                    } catch (i) {
                        if (!pickerScope.disposed) { clog.error(i); show.error("导入预览失败，请重试"); }
                    }
                } catch (t) {
                    if (!pickerScope.disposed) { clog.error(t); show.error("导入失败，请检查文件格式"); }
                } finally { if (!handoff) cleanup(); }
            }, n.onerror = () => {
                if (!pickerScope.disposed) show.error("文件读取失败，请重试");
                cleanup();
            }, n.readAsText(t);
        }, document.body.appendChild(input), input.click();
    } catch (e) {
        pickerScope.dispose();
        clog.error(e), show.error("导入失败，请重新选择文件");
    }
}

/** Create encrypted backup and upload via WebDAV. */
/** @param {string} folderName @param {WebDavHandle} webdavService @param {BackupUiDependencies} dependencies */
export async function backupDataByWebDav(folderName, webdavService, dependencies) {
    const { backup, notifications: show, logger, domUi, window, scope } = dependencies;
    const active = () => !scope?.disposed && dependencies.isActive?.() !== false;
    if (!active()) return;
    const assertActive = () => {
        if (!active()) throw new DOMException("备份已取消", "AbortError");
    };
    const loading = domUi.loading();
    const releaseLoading = scope?.addCleanup(() => loading.close());
    const startedAt = window.performance.now();
    let stage = "读取凭据", result = "error", bytes, code;
    /** @param {BackupStage} event */
    const recordStage = event => {
        if (!active()) return;
        stage = event.stage;
        if (stage === "上传") bytes = event.bytes;
        logBackupStage(event, logger);
    };
    /** @template T @param {string} step @param {() => Promise<T>} action */
    const measure = async (step, action) => {
        const start = window.performance.now();
        try {
            const value = await action();
            recordStage({ stage: step, result: "success", durationMs: window.performance.now() - start });
            return value;
        } catch (error) {
            recordStage({ stage: step, result: "error", durationMs: window.performance.now() - start, code: backupFailure(error) });
            throw error;
        }
    };
    try {
        const { url, username, password } = await measure("读取凭据", () => webdavService.getProfile());
        assertActive();
        if (!url) return void show.error("请填写并保存服务地址");
        if (!username) return void show.error("请填写并保存用户名");
        if (!password) return void show.error("请填写并保存密码");
        const { name, content } = await createBackupFile(backup, { encrypted: true, assertActive, measure });
        assertActive();
        stage = "准备备份";
        const client = webdavService.createClient({ url, username, password }, { scope });
        await client.backup(folderName, name, content, recordStage);
        assertActive();
        result = "success";
    } catch (error) {
        if (!active()) return;
        code = backupFailure(error);
        show.error(backupFailureMessage(stage, code));
    } finally {
        if (active()) logBackupStage({ stage: "合计", result, durationMs: window.performance.now() - startedAt, bytes, code }, logger);
        try { releaseLoading ? releaseLoading() : loading.close(); }
        catch {
            try { logger.warn("[WebDAV备份] 关闭加载提示失败"); }
            catch { /* A completed upload must remain successful if diagnostics fail. */ }
        }
    }
    if (result === "success" && active()) {
        try { show.ok("已备份数据"); }
        catch {
            try { logger.warn("[WebDAV备份] 上传成功，但完成提示失败"); }
            catch { /* The upload was already acknowledged. */ }
        }
    }
}

/** List WebDAV backups and open the file list dialog. */
/** @param {string} folderName @param {Function} openFileListDialogFn @param {WebDavHandle} webdavService @param {BackupUiDependencies} dependencies */
export async function backupListBtnByWebDav(folderName, openFileListDialogFn, webdavService, dependencies) {
    const { notifications: show, logger: clog, domUi } = dependencies;
    if (dependencies.isActive?.() === false) return;
    const scope = new LifecycleScope("backup-list-load");
    const releaseParent = dependencies.scope?.addCleanup(() => scope.dispose());
    scope.addCleanup(() => releaseParent?.());
    const active = () => !scope.disposed && dependencies.isActive?.() !== false;
    const loading = domUi.loading();
    scope.addCleanup(() => loading.close());
    const startedAt = performance.now();
    try {
        const t = await webdavService.getProfile(), n = t.url;
        if (!active()) return;
        if (!n) return void show.error("请填写并保存服务地址");
        const a = t.username;
        if (!a) return void show.error("请填写并保存用户名");
        if (!t.password) return void show.error("请填写并保存密码");
        const i = t.password;
        const e = webdavService.createClient({ url: n, username: a, password: i }, { scope: dependencies.scope }), files = await e.getBackupList(folderName);
        if (active()) openFileListDialogFn(files, e, PRODUCT_NAMES.webdav);
    } catch (error) {
        if (active()) {
            const code = backupFailure(error);
            logBackupStage({ stage: "查看备份", result: "error", durationMs: performance.now() - startedAt, code }, clog);
            show.error(code === "TIMEOUT" ? "读取 WebDAV 备份列表超时，请稍后重试" : "备份列表加载失败，请重试");
        }
    } finally {
        scope.dispose();
    }
}

/** Backup file lists own their table, operations and nested confirmations. */
/** @param {BackupFile[]} files @param {WebDavHandle} client @param {string} label @param {string} folderName @param {ShowDiffPreview} showDiffPreviewFn @param {DialogHandle} dialog @param {BackupUiDependencies} dependencies */
export function openFileListDialog(files, client, label, folderName, showDiffPreviewFn, dialog, dependencies) {
    if (dependencies.isActive?.() === false) return;
    const { jquery: $, backup, utilities: utils, notifications: show, logger: clog, domUi } = dependencies;
    const scope = new LifecycleScope("backup-file-list");
    /** @type {number | null} */ let index = null;
    /** @type {any} */ let table = null;
    /** @type {HTMLElement | null} */ let root = null;
    let busy = false;
    const releaseParent = dependencies.scope?.addCleanup(() => scope.dispose());
    scope.addCleanup(() => releaseParent?.());
    scope.addCleanup(() => { if (index != null) dialog.close(index); table?.destroy?.(); table = null; });
    const active = () => !scope.disposed && dependencies.isActive?.() !== false && (!root || root.isConnected);
    const formatSize = (/** @type {number} */ size) => {
        const units = ["B", "KB", "MB", "GB", "TB", "PB"];
        let i = 0, value = size;
        while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
        return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(2)} ${units[i]}`;
    };
    const buttons = (/** @type {BackupFile} */ file) => {
        const actions = [["download", "下载", "secondary"], ["import", "导入", "primary"]];
        if (file.canDelete !== false) actions.unshift(["delete", "删除", "danger"]);
        return `<div data-backup-file="${escapeHtml(file.fileId)}">${actions.map(([action,text,kind]) => `<button type="button" class="jhs-btn jhs-btn--${kind} backup-${action} jhs-backup-btn jhs-backup-btn-${kind}" data-action="${action}" data-backup-action="${action}">${text}</button>`).join(" ")}</div>`;
    };
    const mobile = utils.isMobileMode();
    const renderCards = () => files.length ? files.map(file => `<article class="jhs-card jhs-record-card jhs-backup-card"><div class="jhs-backup-card-name">${escapeHtml(file.name)}</div><div class="jhs-backup-card-meta">${formatSize(file.size)} · ${formatUiDateTime(file.createTime)}</div><div class="jhs-backup-card-actions">${buttons(file)}</div></article>`).join("") : '<div class="jhs-state jhs-state--empty jhs-backup-empty"><div class="jhs-state__content"><p class="jhs-state__title">暂无备份</p></div></div>';
    /** @type {number | null} */ let confirmation = null;
    const perform = async (/** @type {string} */ action, /** @type {BackupFile} */ file) => {
        if (!active() || busy) return;
        busy = true;
        root?.querySelectorAll("[data-backup-action]").forEach(button => { /** @type {HTMLButtonElement} */ (button).disabled = true; });
        const loading = domUi.loading(), releaseLoading = scope.addCleanup(() => loading.close());
        const startedAt = performance.now();
        let deleted = false;
        try {
            if (action === "delete") {
                await client.deleteFile(file.fileId); deleted = true;
                if (!active()) return;
                files = await client.getBackupList(folderName);
                if (!active()) return;
                if (table) await table.replaceData(files);
                else $(root).find(".jhs-backup-cards").html(renderCards());
                if (active()) show.ok("已删除备份");
            } else {
                let content = await client.getFileContent(file.fileId);
                if (!active()) return;
                content = await decryptBackupFile(content);
                if (!active()) return;
                if (action === "download") utils.download(content, file.name);
                else {
                    const parsed = parseBackupFile(content);
                    const diff = await previewBackupRestore(backup, parsed, active);
                    if (active()) { releaseLoading(); showDiffPreviewFn(diff, null, parsed); }
                }
            }
        } catch (error) {
            if (active()) {
                const stage = deleted ? "查看备份" : action === "delete" ? "删除" : action === "download" ? "下载" : "预览";
                const code = backupFailure(error);
                logBackupStage({ stage, result: "error", durationMs: performance.now() - startedAt, code }, clog);
                if (deleted) show.error("备份已删除，列表刷新失败，请重新打开列表");
                else if (action === "delete") show.error(code === "TIMEOUT" ? "删除备份超时，结果不明，请先重新打开备份列表核对" : "未能确认删除结果，请先重新打开备份列表核对");
                else if (code === "TIMEOUT") show.error("下载 WebDAV 备份超时，请稍后重试");
                else show.error(action === "download" ? "备份下载失败，请重试" : "备份预览失败，请检查文件");
            }
        } finally {
            busy = false; releaseLoading();
            if (active()) root?.querySelectorAll("[data-backup-action]").forEach(button => { /** @type {HTMLButtonElement} */ (button).disabled = false; });
        }
    };
    index = dialog.open({
        type: 1, title: label + "备份文件", ui: {body: mobile ? "scroll" : "table"},
        content: mobile ? `<div id="jhs-backup-card-list" class="jhs-backup-cards">${renderCards()}</div>` : '<div class="jhs-table-dialog"><div id="table-container" class="jhs-table-dialog__content"></div></div>',
        area: utils.getResponsiveArea(["800px", "70%"]), anim: -1,
        end: () => { index = null; scope.dispose(); },
        success: (/** @type {any} */ element) => {
            const elementRoot = /** @type {HTMLElement} */ (element?.jquery ? element[0] : element);
            root = elementRoot;
            if (!active()) return;
            if (!mobile) table = createJhsTable(domUi.tableConstructor, /** @type {HTMLElement} */ (elementRoot.querySelector(".jhs-table-dialog__content")), {
                pagination: false, layout: "fitColumns", placeholder: "暂无备份", data: files,
                columnDefaults: {headerHozAlign:"center",hozAlign:"center"},
                columns: [
                    {title:"文件名",field:"name",minWidth:200,responsive:0,headerSort:false},
                    {title:"文件大小",field:"size",responsive:1,headerSort:false,formatter:(/** @type {any} */ cell)=>formatSize(cell.getValue())},
                    {title:"备份日期",field:"createTime",responsive:2,headerSort:false,formatter:(/** @type {any} */ cell)=>formatUiDateTime(cell.getValue())},
                    {title:"操作",minWidth:250,responsive:0,headerSort:false,formatter:(/** @type {any} */ cell)=>buttons(cell.getData())},
                ],
            });
            scope.listen(elementRoot, "click", event => {
                const button = /** @type {Element} */ (event.target).closest?.("[data-backup-action]");
                if (!button || !active() || busy || confirmation !== null) return;
                const file = files.find(file => file.fileId === button.closest("[data-backup-file]")?.getAttribute("data-backup-file"));
                if (!file) return;
                const action = button.getAttribute("data-backup-action") || "";
                if (action !== "delete") { void perform(action, file); return; }
                const unlock = acquireButtonBusy(/** @type {HTMLElement} */ (button));
                if (!unlock) return;
                const release = scope.addCleanup(() => { unlock(); if (confirmation != null) dialog.close(confirmation); });
                confirmation = dialog.confirm(`删除备份“${escapeHtml(file.name)}”？此操作无法撤销`, {
                    icon:3,title:"提示",confirmText:"删除",cancelText:"取消",tone:"danger",ui:{size:"sm",body:"scroll"},end:()=>{confirmation=null;release();},
                }, (/** @type {number} */ id) => {
                    confirmation = null;
                    release();
                    dialog.close(id);
                    if (active()) void perform("delete", file);
                });
            });
        },
    });
    return index;
}

/** Export all data as a downloadable JSON file. */
/** @param {BackupUiDependencies} dependencies */
export async function exportSettingData(dependencies) {
    const { backup, utilities: utils, notifications: show, logger: clog } = dependencies;
    try {
        const { name, content } = await createBackupFile(backup);
        utils.download(content, name);
        show.ok("已导出数据");
    } catch (t) {
        clog.error(t), show.error("数据导出失败，请重试");
    }
}
