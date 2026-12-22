// @ts-check
export const ONE115_MATCH_STYLES = `
.jhs-115-match { display:flex; flex-wrap:wrap; width:100%; box-sizing:border-box; align-items:center; gap:var(--jhs-space-2); padding:var(--jhs-space-2) 0; }
.jhs-115-match-row { display:flex; flex-wrap:wrap; align-items:center; min-width:0; max-width:100%; gap:var(--jhs-space-1); }
.jhs-115-match-filename { min-width:0; max-width:100%; overflow-wrap:anywhere; white-space:normal; }
.jhs-115-list-match.jhs-btn { display:inline-flex; min-height:0; vertical-align:baseline; max-width:100%; padding:0 var(--jhs-space-1); margin-right:var(--jhs-space-1); font-size:var(--jhs-font-size-control, var(--jhs-font-size-xs)); white-space:normal; line-height:var(--jhs-line-height-ui); }
`;

export const ONE115_RENAME_STYLES = `
.jhs-115-rename-preview { padding:var(--jhs-space-4); color:var(--jhs-text); }
.jhs-115-rename-preview label.jhs-115-rename-preview__row { display:flex; width:100%; box-sizing:border-box; gap:var(--jhs-space-2); align-items:start; padding:var(--jhs-space-3) 0; border-bottom:1px solid var(--jhs-border); overflow-wrap:anywhere; }
.jhs-115-rename-preview__text { display:grid; min-width:0; gap:var(--jhs-space-1); }
.jhs-115-rename-preview__text strong { color:var(--jhs-text); }
.jhs-115-rename-preview__status { color:var(--jhs-text-muted); }
`;

/** @param {{document: Document, records: any[]}} options */
export function create115RenamePreview({ document, records }) {
    const root = document.createElement("div");
    root.className = "jhs-115-rename-preview";
    const note = document.createElement("p");
    note.textContent = "勾选需要重命名的文件，核对新名称后确认执行。扩展名会保留。";
    root.append(note);
    const entries = records.map(record => {
        const row = document.createElement("label"), checkbox = document.createElement("input"), text = document.createElement("span"), before = document.createElement("span"), after = document.createElement("strong"), status = document.createElement("span");
        row.className = "jhs-115-rename-preview__row";
        text.className = "jhs-115-rename-preview__text";
        checkbox.type = "checkbox";
        checkbox.className = "jhs-checkbox";
        const eligible = Boolean(record.fileId && record.name !== record.nextName);
        checkbox.disabled = !eligible;
        checkbox.checked = eligible;
        before.textContent = record.name;
        after.textContent = `→ ${record.nextName}`;
        status.className = "jhs-115-rename-preview__status";
        status.textContent = !record.fileId ? "文件信息不完整" : record.name === record.nextName ? "名称已规范，无需修改" : "未开始";
        text.append(before, after, status);
        row.append(checkbox, text);
        root.append(row);
        return { record, checkbox, status, eligible };
    });
    const actions = document.createElement("div");
    actions.className = "jhs-toolbar";
    for (const label of ["全选", "反选"]) {
        const button = document.createElement("button");
        button.type = "button"; button.className = "jhs-btn jhs-btn--secondary"; button.textContent = label;
        button.addEventListener("click", () => {
            for (const { checkbox } of entries) if (!checkbox.disabled) checkbox.checked = label === "全选" || !checkbox.checked;
            sync();
        });
        actions.append(button);
    }
    root.prepend(actions);
    const progress = document.createElement("p"), submit = document.createElement("button");
    progress.setAttribute("role", "status"); progress.setAttribute("aria-live", "polite");
    submit.type = "button"; submit.className = "jhs-btn jhs-btn--primary"; submit.textContent = "确认重命名所选文件";
    const sync = () => { submit.disabled = !entries.some(({ checkbox }) => checkbox.checked && !checkbox.disabled); };
    root.addEventListener("change", sync);
    sync();
    root.append(progress, submit);
    return { root, entries, progress, submit, sync };
}
