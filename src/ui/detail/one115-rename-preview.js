// @ts-check
export const ONE115_MATCH_STYLES = `
.jhs-115-match { display:flex; flex-wrap:wrap; width:100%; box-sizing:border-box; align-items:center; gap:var(--jhs-space-2); padding:var(--jhs-space-2) 0; color:var(--jhs-text); border-bottom:1px solid var(--jhs-border); }
.jhs-115-match-row { display:flex; flex-wrap:wrap; align-items:center; min-width:0; max-width:100%; gap:var(--jhs-space-1); }
.jhs-115-match-filename { min-width:0; max-width:100%; padding-block:var(--jhs-space-1); overflow-wrap:anywhere; white-space:normal; line-height:var(--jhs-line-height-ui); }
.jhs-115-list-match.jhs-btn { display:inline-flex; min-height:0; vertical-align:baseline; max-width:100%; padding:0 var(--jhs-space-1); margin-right:var(--jhs-space-1); font-size:var(--jhs-font-size-control, var(--jhs-font-size-xs)); white-space:normal; line-height:var(--jhs-line-height-ui); }
.jhs-115-list-match--matched.jhs-btn { color:var(--jhs-success-text); background:var(--jhs-success-tint); border-color:color-mix(in srgb, var(--jhs-success-text) 28%, transparent); }
.jhs-115-list-match--empty.jhs-btn { color:var(--jhs-text-muted); }
.jhs-115-list-match--auth.jhs-btn { color:var(--jhs-warning-text); background:var(--jhs-warning-tint); border-color:color-mix(in srgb, var(--jhs-warning-text) 28%, transparent); }
.jhs-115-list-match--failed.jhs-btn { color:var(--jhs-danger-text); background:var(--jhs-danger-tint); border-color:color-mix(in srgb, var(--jhs-danger-text) 28%, transparent); }
.jhs-115-matches-dialog { display:flex; flex-direction:column; gap:var(--jhs-space-2); padding:var(--jhs-space-4); color:var(--jhs-text); min-width:0; box-sizing:border-box; }
.jhs-115-matches-list { display:grid; gap:var(--jhs-space-2); margin:0; padding:0; list-style:none; }
.jhs-115-matches-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); padding:var(--jhs-space-2) var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface); min-width:0; }
.jhs-115-matches-name { min-width:0; flex:1 1 200px; overflow-wrap:anywhere; word-break:break-word; }
.jhs-115-matches-size { color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); white-space:nowrap; }
@media (max-width:767px), (pointer:coarse) {
    .jhs-115-list-match.jhs-btn { min-height:var(--jhs-touch-target); padding:var(--jhs-space-1) var(--jhs-space-2); }
    .jhs-115-matches-row { min-height:var(--jhs-touch-target); }
}
`;

export const ONE115_RENAME_STYLES = `
.jhs-115-rename-preview { display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden; gap:var(--jhs-space-3); padding:var(--jhs-space-4); color:var(--jhs-text); box-sizing:border-box; }
.jhs-115-rename-preview__header { display:grid; gap:var(--jhs-space-2); flex:0 0 auto; min-width:0; }
.jhs-115-rename-preview__note { margin:0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); line-height:var(--jhs-line-height-ui); }
.jhs-115-rename-preview__list { flex:1 1 0; min-height:120px; overflow:auto; overscroll-behavior:contain; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); padding:0 var(--jhs-space-3); background:var(--jhs-surface); min-width:0; }
.jhs-115-rename-preview label.jhs-115-rename-preview__row { display:flex; width:100%; box-sizing:border-box; gap:var(--jhs-space-2); align-items:start; padding:var(--jhs-space-3) 0; border-bottom:1px solid var(--jhs-border); overflow-wrap:anywhere; min-width:0; }
.jhs-115-rename-preview label.jhs-115-rename-preview__row:last-child { border-bottom:0; }
.jhs-115-rename-preview__text { display:grid; min-width:0; flex:1 1 auto; gap:var(--jhs-space-1); }
.jhs-115-rename-preview__text strong { color:var(--jhs-text); overflow-wrap:anywhere; word-break:break-word; }
.jhs-115-rename-preview__status { color:var(--jhs-text-muted); font-size:var(--jhs-font-size-xs); }
.jhs-115-rename-preview__status--conflict { color:var(--jhs-danger-text); }
.jhs-115-rename-preview__footer { display:flex; flex:0 0 auto; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--jhs-space-2); padding-top:var(--jhs-space-3); border-top:1px solid var(--jhs-border); }
.jhs-115-rename-preview__progress { margin:0 auto 0 0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); overflow-wrap:anywhere; }
@media (max-width:767px), (pointer:coarse) {
    .jhs-115-rename-preview { padding:var(--jhs-space-3); gap:var(--jhs-space-2); }
    .jhs-115-rename-preview :is(.jhs-btn, .jhs-115-rename-preview__row) { min-height:var(--jhs-touch-target); }
    .jhs-115-rename-preview__footer { flex-direction:column-reverse; align-items:stretch; }
    .jhs-115-rename-preview__progress { margin:0; text-align:center; }
}
`;

/** @param {any} record @param {string} name */
function collisionKey(record, name) {
    const account = String(record?.accountId ?? "").trim();
    const folder = String(record?.folderId ?? "").trim();
    const normalized = String(name ?? "").normalize("NFKC").trim().toLowerCase();
    return `${account}\0${folder}\0${normalized}`;
}

/** @param {{document: Document, records: any[], knownNames?: Array<{accountId?: string, folderId?: string, name: string, fileId?: string}>, onCancel?: () => void}} options */
export function create115RenamePreview({ document, records, knownNames = [], onCancel }) {
    const root = document.createElement("div");
    root.className = "jhs-115-rename-preview";

    const header = document.createElement("div");
    header.className = "jhs-115-rename-preview__header";
    const note = document.createElement("p");
    note.className = "jhs-115-rename-preview__note";
    note.textContent = "勾选需要重命名的文件，核对新名称后确认执行。扩展名与分卷号会保留（仅校验本批次与同目录已知文件重名）。";
    const actions = document.createElement("div");
    actions.className = "jhs-toolbar";
    const selectAll = document.createElement("button");
    selectAll.type = "button"; selectAll.className = "jhs-btn jhs-btn--secondary"; selectAll.textContent = "全选";
    const invert = document.createElement("button");
    invert.type = "button"; invert.className = "jhs-btn jhs-btn--secondary"; invert.textContent = "反选";
    actions.append(selectAll, invert);
    header.append(note, actions);

    // Count target name frequencies within the batch and against known same-directory files.
    /** @type {Map<string, number>} */
    const targetCounts = new Map();
    /** @type {Map<string, Set<string>>} */
    const existingOwners = new Map();
    const addExisting = (/** @type {any} */ item, /** @type {string} */ name) => {
        if (!name) return;
        const key = collisionKey(item, name);
        let owners = existingOwners.get(key);
        if (!owners) { owners = new Set(); existingOwners.set(key, owners); }
        owners.add(String(item?.fileId ?? name));
    };
    for (const record of records) {
        addExisting(record, record.name);
        if (record.fileId && record.name !== record.nextName && record.nextName) {
            const key = collisionKey(record, record.nextName);
            targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
        }
    }
    for (const known of knownNames) addExisting(known, known.name);

    const list = document.createElement("div");
    list.className = "jhs-115-rename-preview__list";
    const entries = records.map(record => {
        const row = document.createElement("label"), checkbox = document.createElement("input"), text = document.createElement("span"), before = document.createElement("span"), after = document.createElement("strong"), status = document.createElement("span");
        row.className = "jhs-115-rename-preview__row";
        text.className = "jhs-115-rename-preview__text";
        checkbox.type = "checkbox";
        checkbox.className = "jhs-checkbox";
        const unchanged = record.name === record.nextName;
        const targetKey = collisionKey(record, record.nextName);
        const selfOwner = String(record.fileId ?? record.name);
        const owners = existingOwners.get(targetKey);
        const hasExistingCollision = Boolean(!unchanged && owners && [...owners].some(owner => owner !== selfOwner));
        const hasBatchCollision = Boolean(!unchanged && (targetCounts.get(targetKey) ?? 0) > 1);
        const conflict = Boolean(record.fileId && !unchanged && (hasExistingCollision || hasBatchCollision));
        const eligible = Boolean(record.fileId && !unchanged && !conflict);
        checkbox.disabled = !eligible;
        checkbox.checked = eligible;
        before.textContent = record.name;
        after.textContent = `→ ${record.nextName}`;
        status.className = conflict ? "jhs-115-rename-preview__status jhs-115-rename-preview__status--conflict" : "jhs-115-rename-preview__status";
        status.textContent = !record.fileId ? "文件信息不完整"
            : unchanged ? "名称已规范，无需修改"
            : conflict ? (hasBatchCollision ? "与本批次目标名称冲突，已阻止勾选" : "与同目录已知文件重名，已阻止勾选")
            : "未开始";
        text.append(before, after, status);
        row.append(checkbox, text);
        list.append(row);
        return { record, checkbox, status, eligible, conflict };
    });

    const footer = document.createElement("div");
    footer.className = "jhs-115-rename-preview__footer";
    const progress = document.createElement("p");
    progress.className = "jhs-115-rename-preview__progress";
    progress.setAttribute("role", "status");
    progress.setAttribute("aria-live", "polite");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "jhs-btn jhs-btn--secondary";
    cancel.textContent = "取消";
    if (onCancel) cancel.addEventListener("click", onCancel);
    const submit = document.createElement("button");
    submit.type = "button";
    submit.className = "jhs-btn jhs-btn--primary";
    footer.append(progress, cancel, submit);

    let running = false;
    const sync = () => {
        const count = entries.filter(({ checkbox }) => checkbox.checked && !checkbox.disabled).length;
        selectAll.disabled = running || !entries.some(entry => entry.eligible && entry.checkbox.dataset.done !== "1");
        invert.disabled = selectAll.disabled;
        submit.disabled = running || count === 0;
        submit.setAttribute("aria-busy", running ? "true" : "false");
        submit.textContent = running ? "重命名中…" : count > 0 ? `确认重命名所选（${count}）` : "确认重命名所选";
    };
    /** @param {boolean} next */
    const setRunning = (next) => {
        running = next;
        for (const entry of entries) entry.checkbox.disabled = running || !entry.eligible || entry.checkbox.dataset.done === "1";
        sync();
    };
    selectAll.addEventListener("click", () => {
        if (running) return;
        for (const { checkbox } of entries) if (!checkbox.disabled) checkbox.checked = true;
        sync();
    });
    invert.addEventListener("click", () => {
        if (running) return;
        for (const { checkbox } of entries) if (!checkbox.disabled) checkbox.checked = !checkbox.checked;
        sync();
    });
    root.append(header, list, footer);
    root.addEventListener("change", sync);
    sync();
    return { root, entries, progress, submit, cancel, selectAll, invert, sync, setRunning };
}
