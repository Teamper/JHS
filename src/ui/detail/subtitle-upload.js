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
    const sourceField = document.createElement("label"), sourceSelect = document.createElement("select");
    sourceField.style.display = "flex";
    sourceField.style.flexDirection = "column";
    sourceField.style.gap = "var(--jhs-space-1)";
    sourceField.hidden = true;
    sourceSelect.className = "jhs-select-source";
    sourceSelect.setAttribute("aria-label", "匹配文件名来源");
    sourceField.append("匹配文件名来源", sourceSelect);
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
    root.append(note, form, sourceField, targets, results, actions);
    const directories = new Map();
    /** @param {any} match */
    const keyFor = match => JSON.stringify([match.accountId, String(match.folderId)]);
    /** @param {any} match */
    const videoKeyFor = match => match.fileId ? `id:${String(match.fileId)}` : `name:${String(match.name || "")}`;
    /** @param {{ match: any, videos: any[], state: string }} item */
    const formatRowText = item => {
        const label = item.videos.length > 1 ? `${item.match.name} 等 ${item.videos.length} 个视频` : String(item.match.name || "");
        return `${label} · 目录 ${item.match.folderId}${item.state ? " · " + item.state : ""}`;
    };
    const selectedEntries = () => [...directories.values()].filter(item => item.checkbox.checked);
    let hasSelection = false, currentBusy = false;
    scope.listen(targets, "change", () => { hasSelection = true; });
    scope.listen(sourceSelect, "change", () => {
        const [entry, ...other] = selectedEntries();
        if (!entry || other.length) return;
        const index = Number.parseInt(sourceSelect.value, 10);
        if (Number.isInteger(index) && index >= 0 && index < entry.videos.length) entry.selectedVideoIndex = index;
    });
    function syncVideoSource() {
        const [entry, ...other] = selectedEntries();
        if (!entry || other.length || entry.videos.length <= 1) {
            sourceField.hidden = true;
            if (sourceSelect.dataset.videosKey) {
                sourceSelect.replaceChildren();
                delete sourceSelect.dataset.videosKey;
            }
            return;
        }
        const videosKey = JSON.stringify([keyFor(entry.match), ...entry.videos.map(videoKeyFor)]);
        if (sourceSelect.dataset.videosKey !== videosKey) {
            sourceSelect.replaceChildren();
            entry.videos.forEach((/** @type {any} */ video, /** @type {number} */ index) => {
                const option = document.createElement("option");
                option.value = String(index);
                option.textContent = String(video.name || `视频 ${index + 1}`);
                sourceSelect.append(option);
            });
            sourceSelect.dataset.videosKey = videosKey;
        }
        const safeIndex = Math.max(0, Math.min(entry.videos.length - 1, entry.selectedVideoIndex || 0));
        entry.selectedVideoIndex = safeIndex;
        sourceSelect.value = String(safeIndex);
        sourceSelect.disabled = currentBusy;
        sourceField.hidden = false;
    }
    /** @param {any[]} matches */
    function add(matches) {
        for (const match of matches) {
            const key = keyFor(match);
            const existing = directories.get(key);
            if (existing) {
                const vKey = videoKeyFor(match);
                if (!existing.videos.some((/** @type {any} */ video) => videoKeyFor(video) === vKey)) {
                    existing.videos.push(match);
                    existing.text.textContent = formatRowText(existing);
                }
                continue;
            }
            const label = document.createElement("label"), checkbox = document.createElement("input"), text = document.createElement("span");
            label.className = "jhs-subtitles__row jhs-subtitles__actions";
            checkbox.type = "checkbox";
            checkbox.className = "jhs-checkbox";
            const entry = { checkbox, match, text, state: "", videos: [match], selectedVideoIndex: 0 };
            text.textContent = formatRowText(entry);
            label.append(checkbox, text);
            targets.append(label);
            directories.set(key, entry);
        }
        if (directories.size === 1 && !hasSelection) {
            const [item] = directories.values();
            if (!item.state) item.checkbox.checked = true;
        }
        syncVideoSource();
    }
    return {
        root, filename, sourceField, sourceSelect, button, add, results, targets, syncVideoSource,
        /** @param {string} text */ message(text) { note.textContent = text; },
        selected() { return selectedEntries().map(item => item.match); },
        selectedVideo() {
            const [entry, ...other] = selectedEntries();
            if (!entry || other.length) return null;
            return entry.videos[entry.selectedVideoIndex] ?? entry.match;
        },
        selectedVideos() {
            const [entry, ...other] = selectedEntries();
            return entry && !other.length ? [...entry.videos] : [];
        },
        /** @param {boolean} busy */
        setBusy(busy) {
            currentBusy = busy;
            filename.disabled = busy;
            sourceSelect.disabled = busy;
            for (const item of directories.values()) item.checkbox.disabled = busy || Boolean(item.state);
        },
        /** @param {any} match @param {string} state */
        mark(match, state) {
            const item = directories.get(keyFor(match));
            if (!item) return;
            item.state = state;
            if (state) item.checkbox.checked = false;
            item.text.textContent = formatRowText(item);
            syncVideoSource();
        },
        clearResults() { results.replaceChildren(); results.hidden = true; },
        /** @param {string} text */ result(text) { results.hidden = false; const node = document.createElement("p"); node.textContent = text; results.append(node); },
    };
}
