// @ts-check

/** @param {{document: Document, scope: any}} options */
export function createSubtitleUploadView({ document, scope }) {
    const root = document.createElement("div");
    root.className = "jhs-subtitles";
    const note = document.createElement("p");
    note.setAttribute("role", "status");
    note.setAttribute("aria-live", "polite");
    note.textContent = "正在核对 115 账号和影片目录…";
    const form = document.createElement("label"), filename = document.createElement("input");
    form.style.display = "flex";
    form.style.flexDirection = "column";
    form.style.gap = "var(--jhs-space-1)";
    filename.className = "jhs-field";
    form.append("最终字幕文件名", filename);
    const targets = document.createElement("div"), results = document.createElement("div"), actions = document.createElement("div");
    targets.className = "jhs-subtitles__results";
    results.className = "jhs-subtitles__results";
    results.hidden = true;
    targets.setAttribute("aria-label", "115 匹配目录");
    actions.className = "jhs-subtitles__actions";
    const button = (/** @type {string} */ text, /** @type {() => void} */ run, /** @type {"secondary" | "primary" | "ghost"} */ variant = "secondary") => {
        const node = document.createElement("button");
        node.type = "button";
        node.className = `jhs-btn jhs-btn--${variant}`;
        node.textContent = text;
        scope.listen(node, "click", run);
        actions.append(node);
        return node;
    };
    root.append(note, form, targets, results, actions);
    const directories = new Map();
    /** @param {any} match */
    const keyFor = match => JSON.stringify([match.accountId, String(match.folderId)]);
    let hasSelection = false;
    scope.listen(targets, "change", () => { hasSelection = true; });
    /** @param {any[]} matches */
    function add(matches) {
        for (const match of matches) {
            const key = keyFor(match);
            if (directories.has(key)) continue;
            const label = document.createElement("label"), checkbox = document.createElement("input"), text = document.createElement("span");
            label.className = "jhs-subtitles__row jhs-subtitles__actions";
            checkbox.type = "checkbox";
            checkbox.className = "jhs-checkbox";
            text.textContent = `${match.name} · 目录 ${match.folderId}`;
            label.append(checkbox, text);
            targets.append(label);
            directories.set(key, { checkbox, match, text, state: "" });
        }
        if (directories.size === 1 && !hasSelection) {
            const [item] = directories.values();
            if (!item.state) item.checkbox.checked = true;
        }
    }
    return {
        root, filename, button, add, results, targets,
        /** @param {string} text */ message(text) { note.textContent = text; },
        selected() { return [...directories.values()].filter(item => item.checkbox.checked).map(item => item.match); },
        /** @param {boolean} busy */
        setBusy(busy) { filename.disabled = busy; for (const item of directories.values()) item.checkbox.disabled = busy || Boolean(item.state); },
        /** @param {any} match @param {string} state */
        mark(match, state) {
            const item = directories.get(keyFor(match));
            if (!item) return;
            item.state = state;
            if (state) item.checkbox.checked = false;
            item.text.textContent = `${item.match.name} · 目录 ${item.match.folderId}${state ? " · " + state : ""}`;
        },
        clearResults() { results.replaceChildren(); results.hidden = true; },
        /** @param {string} text */ result(text) { results.hidden = false; const node = document.createElement("p"); node.textContent = text; results.append(node); },
    };
}
