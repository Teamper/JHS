// @ts-check

/** Keep the ordinary offline action one click away, including in single-provider mode.
 * @param {HTMLElement | null} submit @param {boolean} enabled */
export function sync115FolderAction(submit, enabled) {
    if (!submit) return;
    const previous = submit.previousElementSibling;
    if (previous?.classList.contains("jhs-offline-folder-btn")) {
        if (!enabled) previous.remove();
        return;
    }
    if (!enabled) return;
    const button = submit.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "jhs-btn jhs-btn--ghost jhs-btn--sm jhs-offline-folder-btn";
    button.textContent = "选目录";
    button.title = "115 离线到指定目录（仅本次）";
    button.setAttribute("aria-label", button.title);
    submit.before(button);
}
