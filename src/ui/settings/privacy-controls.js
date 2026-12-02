// @ts-check
import { enhanceSettingRows } from "./setting-control-renderer.js";
import { JhsError } from "../../core/jhs-error.js";
import { bindShortcutInput } from "./shortcut-recorder.js";
import { readDetailShortcuts, shortcutLabel, shortcutMatches } from "../../core/detail-shortcuts.js";

export const PRIVACY_STYLES = `
html[data-jhs-privacy-active] [data-jhs-privacy-text] { color:transparent!important; text-shadow:none!important; background:var(--jhs-surface-2)!important; user-select:none; }
html[data-jhs-privacy-active] [data-jhs-privacy-media] { visibility:hidden!important; }
.jhs-privacy-tools { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); align-items:center; }
.jhs-privacy-config { display:flex; flex-direction:column; gap:var(--jhs-space-3); padding:var(--jhs-space-4); color:var(--jhs-text); }
.jhs-privacy-config label { display:flex; gap:var(--jhs-space-2); align-items:center; }
.jhs-privacy-config label:has(> .jhs-switch) { justify-content:space-between; }
.jhs-privacy-config label.jhs-privacy-config__shortcut { flex-direction:column; align-items:stretch; }
.jhs-privacy-config .jhs-field { min-width:0; width:100%; }
`;

/** @param {{document: Document, scope: any, settings: any, onClose: () => void, embedded?:boolean, bindDraft?:(editor:any)=>void}} options */
export function createPrivacyPreferences({ document, scope, settings, onClose, embedded, bindDraft }) {
    const root = document.createElement("div");
    root.className = "jhs-privacy-config jhs-ui";
    const values = settings.snapshot();
    const selected = Array.isArray(values.privacyTargets) ? values.privacyTargets : ["title", "code", "actors", "images", "video"];
    /** @type {Map<string, HTMLInputElement>} */ const inputs = new Map();
    for (const [value, text] of Object.entries({ title: "影片标题", code: "番号", actors: "演员信息", images: "封面与截图", video: "视频画面" })) {
        const label = document.createElement("label"), input = document.createElement("input");
        input.type = "checkbox";
        input.className = "jhs-switch";
        input.setAttribute("role", "switch");
        input.checked = selected.includes(value);
        inputs.set(value, input);
        label.dataset.jhsSetting = "privacyTargets";
        label.append(text, input);
        root.append(label);
    }
    const row = document.createElement("div"), label = document.createElement("label"), shortcut = document.createElement("input"), clear = document.createElement("button");
    row.className = "jhs-setting-row";
    row.dataset.jhsSetting = "privacyShortcut";
    const fields = document.createElement("div");
    fields.className = "jhs-shortcut-fields";
    shortcut.id = `jhs-privacy-shortcut-${crypto.randomUUID()}`;
    shortcut.dataset.jhsPrivacyShortcut = "";
    label.htmlFor = shortcut.id;
    let binding = values.privacyShortcut || null;
    shortcut.type = "text";
    shortcut.className = "jhs-field";
    shortcut.readOnly = true;
    shortcut.placeholder = "聚焦后按键录制";
    shortcut.value = shortcutLabel(binding);
    label.className = "jhs-privacy-config__shortcut";
    label.textContent = "切换快捷键";
    clear.type = "button";
    clear.className = "jhs-btn jhs-btn--secondary";
    clear.textContent = "清除";
    clear.setAttribute("aria-label", "清除遮罩快捷键");
    fields.append(shortcut, clear);
    row.append(label, fields);
    root.append(row);
    const changeBinding = (/** @type {import("../../core/detail-shortcuts.js").DetailShortcut | null} */ value) => {
        binding = value;
        shortcut.value = shortcutLabel(binding);
        root.dispatchEvent(new (/** @type {any} */ (document.defaultView)).Event("input", { bubbles: true }));
    };
    bindShortcutInput(shortcut, scope, changeBinding);
    scope.listen(clear, "click", () => changeBinding(null));
    const note = document.createElement("p");
    note.className = "jhs-helper-text";
    note.textContent = "遮罩从脚本运行后生效。首次加载可能短暂显示内容。临时查看松开后恢复，视频需手动继续播放。";
    const status = document.createElement("p"), save = document.createElement("button");
    status.setAttribute("role", "status");
    save.type = "button";
    save.className = "jhs-btn jhs-btn--primary";
    save.textContent = "保存遮罩偏好";
    scope.listen(save, "click", async () => {
        save.disabled = true;
        try {
            status.className = "";
            status.textContent = "";
            if (binding && Object.values(readDetailShortcuts(settings.snapshot().detailShortcuts)).some(value => shortcutMatches(value, binding))) {
                status.className = "jhs-field-error";
                status.textContent = "该快捷键已用于影片状态操作，请换一个快捷键";
                save.disabled = false;
                return;
            }
            await settings.patch({ privacyTargets: [...inputs].filter(([, input]) => input.checked).map(([key]) => key), privacyShortcut: binding });
            if (!scope.disposed) onClose();
        } catch { if (!scope.disposed) { status.className = "jhs-field-error"; status.textContent = "保存失败，请重试"; save.disabled = false; } }
    });
    save.hidden = embedded === true;
    if (embedded) enhanceSettingRows(root);
    bindDraft?.({ validate: () => {
        if (binding && Object.values(readDetailShortcuts(settings.snapshot().detailShortcuts)).some(value => shortcutMatches(value, binding))) throw new JhsError("CONTENT_REJECTED", "该快捷键已用于影片状态操作，请换一个快捷键", { details: { field: "[data-jhs-privacy-shortcut]" } });
    }, applyPreferences: (/** @type {any} */ value) => {
        const targets = value.privacyTargets ?? ["title", "code", "actors", "images", "video"];
        for (const [key, input] of inputs) input.checked = targets.includes(key);
        binding = value.privacyShortcut || null;
        shortcut.value = shortcutLabel(binding);
    }, capture: () => ({ privacyTargets: [...inputs].filter(([, input]) => input.checked).map(([key]) => key), privacyShortcut: binding }) });
    root.append(note, status, save);
    return root;
}
