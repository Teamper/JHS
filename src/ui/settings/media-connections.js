// @ts-check
import { confirmRemoval } from "../../core/dialog-shell.js";
import { enhanceSettingRows } from "./setting-control-renderer.js";
import { buildMediaBadgeEntries, createMediaBrandIcon, MediaConnectionValidationError, mediaConnectionErrorLabel, normalizeMediaConnection } from "../../core/media-library-model.js";
import { getIcon } from "../../core/icons.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";

export const MEDIA_LIBRARY_STYLES = `
.jhs-media-connections { display:flex; flex-direction:column; gap:var(--jhs-space-3); padding:var(--jhs-space-4); color:var(--jhs-text); min-width:0; box-sizing:border-box; }
.jhs-media-connections fieldset { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); padding:var(--jhs-space-3); min-width:0; }
.jhs-media-connection-editor { margin-bottom:var(--jhs-space-3); }
.jhs-media-connection-editor > summary { padding:var(--jhs-space-2); cursor:pointer; color:var(--jhs-text); }
.jhs-media-connections label { display:flex; flex-direction:column; gap:var(--jhs-space-1); min-width:0; width:100%; }
.jhs-media-connections .jhs-field { width:100%; box-sizing:border-box; min-width:0; }
.jhs-media-connections input[aria-invalid="true"] { border-color:var(--jhs-danger); }
.jhs-media-result--error { color:var(--jhs-danger-text); }
.jhs-media-connections legend { color:var(--jhs-text); font-weight:var(--jhs-font-weight-semibold); }
.jhs-media-connections .jhs-media-choice { flex-direction:row; align-items:center; justify-content:space-between; }
.jhs-media-connections__wide { grid-column:1/-1; }
.jhs-media-actions,.jhs-media-filter { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); }
.jhs-media-badge { display:inline-flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-1); max-width:100%; }
.jhs-media-badge[data-media-variant="detail"] { gap:var(--jhs-space-2); }
.jhs-media-badge > .jhs-sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
.jhs-media-pill { display:inline-flex; align-items:center; gap:var(--jhs-space-1); min-height:24px; min-width:0; max-width:100%; margin:0; padding:2px var(--jhs-space-2); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-pill); background:var(--jhs-surface-2); color:var(--jhs-text-muted); font-family:var(--jhs-font); font-size:var(--jhs-font-size-xs); font-weight:var(--jhs-font-weight-semibold); line-height:var(--jhs-line-height-tight); white-space:nowrap; box-sizing:border-box; }
.jhs-media-badge[data-media-variant="detail"] .jhs-media-pill { min-height:var(--jhs-control-height-sm); padding-inline:var(--jhs-space-3); }
.jhs-media-pill__text { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.jhs-media-brand-icon, .jhs-media-refresh > svg { width:14px; height:14px; flex:none; display:block; }
.jhs-media-pill[data-media-status="present"] { --jhs-media-emby-icon:currentColor; --jhs-media-jellyfin-icon-start:currentColor; --jhs-media-jellyfin-icon-end:currentColor; color:var(--jhs-success-text); background:var(--jhs-success-tint); }
.jhs-media-pill[data-media-brand][data-media-status="present"] { color:var(--jhs-media-on); border-color:transparent; }
button.jhs-media-pill { cursor:pointer; }
.jhs-media-pill[data-media-brand="emby"][data-media-status="present"] { background:var(--jhs-media-emby); background-image:linear-gradient(135deg,var(--jhs-media-emby),var(--jhs-media-emby-end)); box-shadow:0 2px 8px color-mix(in srgb,var(--jhs-media-emby) 35%,transparent); }
.jhs-media-pill[data-media-brand="jellyfin"][data-media-status="present"] { background:var(--jhs-media-jellyfin); background-image:linear-gradient(135deg,var(--jhs-media-jellyfin),var(--jhs-media-jellyfin-end)); box-shadow:0 2px 8px color-mix(in srgb,var(--jhs-media-jellyfin-end) 35%,transparent); }
.jhs-media-pill[data-media-status="error"] { border-color:var(--jhs-danger); background:var(--jhs-danger-tint); color:var(--jhs-danger-text); }
.jhs-media-pill[data-media-status="loading"]::after { content:""; width:5px; height:5px; flex:none; border-radius:50%; background:currentColor; }
@media (prefers-reduced-motion:no-preference) {
    .jhs-media-pill[data-media-status="loading"]::after { animation:jhs-media-loading 1.2s ease-in-out infinite alternate; }
}
@keyframes jhs-media-loading { from { opacity:.35; } to { opacity:1; } }
.jhs-media-refresh { display:inline-grid; place-items:center; width:24px; height:24px; flex:none; box-sizing:border-box; margin:0; padding:0; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-pill); background:var(--jhs-surface); color:var(--jhs-text-muted); cursor:pointer; }
.jhs-media-badge[data-media-variant="detail"] .jhs-media-refresh { width:var(--jhs-control-height-sm); height:var(--jhs-control-height-sm); }
.jhs-media-refresh:disabled { cursor:wait; opacity:.55; }
button.jhs-media-pill:hover, .jhs-media-refresh:enabled:hover { filter:brightness(1.06); }
button.jhs-media-pill:focus-visible, .jhs-media-refresh:focus-visible { outline:2px solid var(--jhs-focus); outline-offset:2px; }
@media (forced-colors:active) {
    .jhs-media-pill, .jhs-media-pill[data-media-status="error"], .jhs-media-pill[data-media-status="present"], .jhs-media-pill[data-media-brand][data-media-status="present"], .jhs-media-refresh { background-image:none; box-shadow:none; border-color:ButtonText; }
    button.jhs-media-pill:focus-visible, .jhs-media-refresh:focus-visible { outline-color:Highlight; }
}
.jhs-media-details { display:flex; flex-direction:column; gap:var(--jhs-space-2); padding:var(--jhs-space-3) 0; }
.jhs-media-details a { color:var(--jhs-accent); overflow-wrap:anywhere; }
[data-jhs-media-filtered] { display:none!important; }
@media(max-width:480px) { .jhs-media-connections fieldset { grid-template-columns:minmax(0,1fr); } }
`;

/** @param {{document: Document, scope: any, connections: any[], enabled: boolean, onSave: (connections: any[], enabled: boolean) => Promise<void>, onTest: (connection: any, scope: LifecycleScope) => Promise<any>, embedded?: boolean, requireHttps?: boolean, bindDraft?: (editor: any) => void, dialog?: import("../../contracts/ports.js").DialogPort, onValidationError?: () => void}} options */
export function createMediaConnections(options) {
    const { document, scope } = options;
    const root = document.createElement("div");
    root.className = "jhs-media-connections jhs-ui";
    const enabledLabel = document.createElement("label"), enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.className = "jhs-switch";
    enabled.setAttribute("role", "switch");
    enabled.checked = options.enabled;
    enabledLabel.className = "jhs-media-choice";
    enabledLabel.dataset.jhsSetting = "enableMediaLibrary";
    enabledLabel.append("启用媒体库联动", enabled);
    const rows = document.createElement("div"), actions = document.createElement("div"), status = document.createElement("p");
    actions.className = "jhs-media-actions";
    status.setAttribute("role", "status");
    /** @type {Array<{root: HTMLElement, read: () => any, validate: () => any, showError: (error: any) => void}>} */ const entries = [];
    const button = (/** @type {HTMLElement} */ host, /** @type {string} */ text, /** @type {(button: HTMLButtonElement) => void} */ action, owner = scope) => {
        const node = document.createElement("button");
        node.type = "button";
        node.className = text === "移除此服务器" ? "jhs-btn jhs-btn--danger-soft jhs-btn--sm" : text === "保存连接与启用状态" ? "jhs-btn jhs-btn--primary" : "jhs-btn jhs-btn--secondary jhs-btn--sm";
        node.textContent = text;
        owner.listen(node, "click", () => { action(node); root.dispatchEvent(new (/** @type {any} */ (document.defaultView)).Event("input", { bubbles: true })); });
        host.append(node);
        return node;
    };
    const append = (/** @type {any} */ connection) => {
        const id = connection.id || crypto.randomUUID(), row = document.createElement("fieldset"), legend = document.createElement("legend");
        const rowScope = new LifecycleScope(`media:connection:${id}`);
        const release = scope.addCleanup(() => rowScope.dispose());
        rowScope.addCleanup(release);
        legend.className = "jhs-sr-only";
        legend.textContent = connection.name || "新服务器";
        const editor = document.createElement("details"), summary = document.createElement("summary");
        summary.textContent = legend.textContent;
        editor.className = "jhs-media-connection-editor";
        editor.open = !connection.id || entries.length === 0;
        editor.append(summary, row);
        row.append(legend);
        rowScope.listen(editor, "toggle", () => { if (editor.open) for (const other of rows.querySelectorAll("details")) if (other !== editor) other.open = false; });
        const field = (/** @type {string} */ text, /** @type {string} */ value, type = "text") => {
            const label = document.createElement("label"), input = document.createElement("input");
            input.type = type;
            input.className = "jhs-field";
            input.value = value;
            if (type === "password") { input.autocomplete = "new-password"; input.spellcheck = false; }
            label.append(text, input);
            row.append(label);
            return input;
        };
        const name = field("名称", connection.name || "");
        const address = field(options.requireHttps ? "服务器地址（HTTPS，可含代理子路径）" : "服务器地址（含代理子路径）", connection.address || "");
        if (options.requireHttps) address.inputMode = "url";
        const apiKey = field("API Key", connection.apiKey || "", "password"), userId = field("用户 ID 范围（可选）", connection.userId || "");
        rowScope.listen(name, "input", () => { legend.textContent = name.value.trim() || "新服务器"; summary.textContent = legend.textContent; });
        const typeHost = document.createElement("div");
        typeHost.className = "jhs-media-actions";
        typeHost.setAttribute("role", "group");
        typeHost.setAttribute("aria-label", "服务器类型");
        let type = connection.type || "jellyfin";
        const types = ["emby", "jellyfin"].map(value => button(typeHost, value === "emby" ? "Emby" : "Jellyfin", () => { type = value; renderType(); }, rowScope));
        const renderType = () => types.forEach((node, index) => {
            const selected = ["emby", "jellyfin"][index] === type;
            node.setAttribute("aria-pressed", String(selected));
            node.classList.toggle("jhs-btn--primary", selected);
            node.classList.toggle("jhs-btn--secondary", !selected);
        });
        renderType();
        row.append(typeHost);
        const enableLabel = document.createElement("label"), enable = document.createElement("input");
        enable.type = "checkbox";
        enable.className = "jhs-switch";
        enable.setAttribute("role", "switch");
        enable.checked = connection.enabled === true;
        enableLabel.className = "jhs-media-choice";
        enableLabel.append("启用此服务器", enable);
        row.append(enableLabel);
        const footer = document.createElement("div"), result = document.createElement("div");
        footer.className = "jhs-media-actions jhs-media-connections__wide";
        result.className = "jhs-media-connections__wide";
        result.setAttribute("role", "status");
        result.id = `jhs-media-test-result-${crypto.randomUUID()}`;
        const fields = /** @type {Record<string, HTMLInputElement>} */ ({ name, address, apiKey, userId });
        const showError = (/** @type {any} */ error) => {
            result.textContent = mediaConnectionErrorLabel(error);
            result.classList.add("jhs-media-result--error");
            if (error instanceof MediaConnectionValidationError) {
                editor.open = true;
                const input = fields[error.field];
                input?.closest("label")?.after(result);
                input?.setAttribute("aria-invalid", "true");
                input?.setAttribute("aria-describedby", result.id);
                input?.focus();
            } else footer.after(result);
            result.scrollIntoView?.({ block: "nearest" });
        };
        rowScope.listen(row, "input", event => {
            const input = /** @type {HTMLInputElement} */ (event.target);
            if (!Object.values(fields).includes(input)) return;
            if (input.getAttribute("aria-describedby") === result.id) {
                result.textContent = "";
                footer.after(result);
            }
            input.removeAttribute("aria-invalid");
            input.removeAttribute("aria-describedby");
        });
        const read = () => ({ id, name: name.value, address: address.value, apiKey: apiKey.value, userId: userId.value, type, enabled: enable.checked });
        const validate = () => {
            for (const input of Object.values(fields)) {
                input.removeAttribute("aria-invalid");
                input.removeAttribute("aria-describedby");
            }
            const connection = normalizeMediaConnection(read());
            if (options.requireHttps && !connection.address.startsWith("https://")) {
                throw new MediaConnectionValidationError("address", "服务器地址必须使用 HTTPS");
            }
            return connection;
        };
        let testing = false;
        const test = button(footer, "测试连接", async () => {
            if (testing) return;
            try {
                const value = validate();
                testing = true;
                test.setAttribute("aria-busy", "true");
                test.setAttribute("aria-disabled", "true");
                result.classList.remove("jhs-media-result--error");
                footer.after(result);
                result.textContent = "连接中…";
                const info = await options.onTest(value, rowScope);
                if (!rowScope.disposed && row.isConnected) result.textContent = `连接成功 · ${info.name}`;
            } catch (error) {
                if (!rowScope.disposed && row.isConnected) showError(error);
            } finally {
                testing = false;
                if (!rowScope.disposed) {
                    test.removeAttribute("aria-busy");
                    test.removeAttribute("aria-disabled");
                }
            }
        }, rowScope);
        const remove = () => {
            const index = entries.findIndex(item => item.root === editor);
            if (index < 0) return false;
            entries.splice(index, 1);
            editor.remove();
            refreshAdd();
            add.focus();
            rowScope.dispose();
            return true;
        };
        button(footer, "移除此服务器", trigger => {
            if (!options.dialog) { remove(); return; }
            confirmRemoval(options.dialog, rowScope, trigger, "删除此媒体库连接及其凭据？", () => {
                if (remove()) root.dispatchEvent(new (/** @type {any} */ (document.defaultView)).Event("input", { bubbles: true }));
            });
        }, rowScope);
        row.append(footer, result);
        if (options.embedded) enhanceSettingRows(row);
        rows.append(editor);
        entries.push({ root: editor, read, validate, showError });
        if (!connection.id) name.focus();
    };
    const add = button(actions, "添加服务器", () => { append({}); refreshAdd(); });
    const limit = document.createElement("span");
    limit.className = "jhs-setting-help";
    limit.textContent = "最多配置 20 台媒体服务器";
    actions.append(limit);
    const refreshAdd = () => {
        add.disabled = entries.length >= 20;
        limit.hidden = !add.disabled;
    };
    const save = button(actions, "保存连接与启用状态", () => {
        save.disabled = true;
        status.textContent = "正在保存…";
        void options.onSave(entries.map(item => item.read()), enabled.checked).then(() => { if (!scope.disposed) status.textContent = "已保存"; }, error => { if (!scope.disposed) status.textContent = error instanceof TypeError ? error.message : "保存失败，请检查配置后重试"; }).finally(() => { if (!scope.disposed) save.disabled = false; });
    });
    save.hidden = options.embedded === true;
    root.append(enabledLabel, rows, actions, status);
    for (const connection of options.connections) append(connection);
    refreshAdd();
    if (options.embedded) enhanceSettingRows(root);
    options.bindDraft?.({ validate: () => {
        for (const entry of entries) {
            try { entry.validate(); }
            catch (error) { options.onValidationError?.(); entry.showError(error); throw error; }
        }
    }, capture: () => entries.map(item => item.read()), enabled: () => enabled.checked, applyPreferences: (/** @type {any} */ value) => { enabled.checked = [true, "yes"].includes(value.enableMediaLibrary); } });
    return root;
}

/** @param {{document: Document, onRefresh: () => void, onRetry?: (id:string) => void, onOpen: (result: any) => void, connections?: Parameters<typeof buildMediaBadgeEntries>[1], variant?: "compact" | "detail"}} options */
export function createMediaStatus({ document, onRefresh, onRetry, onOpen, connections = [], variant = "detail" }) {
    const root = document.createElement("div"), label = document.createElement("span"), refresh = document.createElement("button");
    root.className = "jhs-media-badge jhs-ui";
    root.setAttribute("data-jhs-media-control", "");
    root.dataset.mediaVariant = variant;
    label.className = "jhs-sr-only";
    label.setAttribute("role", "status");
    label.setAttribute("aria-live", "polite");
    refresh.type = "button";
    refresh.className = "jhs-media-refresh";
    refresh.title = "刷新媒体库";
    refresh.setAttribute("aria-label", refresh.title);
    refresh.innerHTML = getIcon("refresh-cw");
    refresh.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); onRefresh(); });
    root.append(label, refresh);

    /** @param {string} text @param {{status?: import("../../core/media-library-model.js").MediaBadgeStatus, type?: import("../../core/media-library-model.js").MediaServerType, title?: string, open?: () => void}} options */
    const createPill = (text, { status, type, title, open }) => {
        const pill = open ? document.createElement("button") : document.createElement("span");
        pill.className = "jhs-media-pill";
        if (status) pill.dataset.mediaStatus = status;
        if (type) pill.dataset.mediaBrand = type;
        if (title) pill.title = title;
        if (open) {
            pill.setAttribute("type", "button");
            pill.setAttribute("aria-label", title || text);
            pill.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); open(); });
        }
        const icon = createMediaBrandIcon(document, type);
        if (icon) pill.append(icon);
        const caption = document.createElement("span");
        caption.className = "jhs-media-pill__text";
        caption.textContent = text;
        pill.append(caption);
        return pill;
    };
    /** @param {ReturnType<typeof buildMediaBadgeEntries>[number]} entry */
    const describe = entry => `${entry.serverName} · ${entry.error || entry.statusText}`;
    return {
        root,
        refresh,
        /** @param {Partial<import("../../core/media-library-model.js").MediaLibraryResult>} value */
        render(value) {
            const entries = buildMediaBadgeEntries(value, connections).map((entry, index) => ({ ...entry, id: value.servers?.[index]?.id }));
            const labels = { loading: "媒体库查询中", present: "已入库", absent: "未入库", unknown: "结果未知", error: "媒体库查询失败" };
            const status = value.status === "unknown" && entries.some(entry => entry.status === "error") ? "error" : value.status || "unknown";
            const summary = status === "unknown" && entries.length ? "待查询" : labels[status];
            if (label.textContent !== summary) label.textContent = summary;
            refresh.disabled = value.status === "loading" || entries.some(entry => entry.status === "loading");
            root.querySelectorAll(".jhs-media-pill").forEach(pill => pill.remove());
            if (!entries.length) {
                const open = value.hits?.length ? () => onOpen(value) : undefined;
                refresh.before(createPill(summary, { status, title: open ? `${summary}，查看详情 / 播放` : undefined, open }));
                return;
            }
            const priority = { present: 1, error: 1, absent: 0, loading: 0, unknown: 0 };
            const overflow = variant === "compact" && entries.length > 3
                ? entries.sort((a, b) => priority[b.status] - priority[a.status]).splice(3) : [];
            for (const entry of entries) {
                const id = entry.id;
                const retry = entry.status === "error" && !refresh.disabled && onRetry && id ? () => onRetry(id) : undefined;
                const text = `${entry.prefix} ${entry.statusText}${entry.hitCount > 1 ? ` · ${entry.hitCount}` : ""}${retry ? " · 重试" : ""}`;
                const hits = entry.hits.length ? entry.hits : value.hits;
                const open = entry.status === "present" && hits?.length ? () => onOpen({ ...value, hits }) : undefined;
                const serverName = entry.serverName === entry.prefix ? "" : ` · ${entry.serverName}`;
                const title = open ? `${text}${serverName}，查看详情 / 播放` : describe(entry) + (retry ? "，仅重试此服务器" : "");
                refresh.before(createPill(text, { status: entry.status, type: entry.type, title, open: open || retry }));
            }
            if (overflow.length) {
                const suffix = overflow.every(entry => entry.status === "absent") ? "未入库" : "其他";
                refresh.before(createPill(`+${overflow.length} ${suffix}`, { title: overflow.map(describe).join("\n") }));
            }
        },
    };
}
