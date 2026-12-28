// @ts-check
import { createChildScope } from "../../core/lifecycle-scope.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { createCloudBackupDirectoryPickerView } from "../settings/cloud-backup-views.js";

export const DIRECTORY_BROWSER_STYLES = `
.jhs-cloud-backup-dir-dialog { min-width: 0; }
.jhs-cloud-backup-dir-path { margin: 0; color: var(--jhs-text); font-size: var(--jhs-font-size-sm); font-weight: var(--jhs-font-weight-semibold); overflow-wrap: anywhere; }
.jhs-cloud-backup-dir-list { display: grid; gap: var(--jhs-space-2); max-height: 320px; overflow-y: auto; min-width: 0; }
.jhs-cloud-backup-dir-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jhs-space-2); padding: var(--jhs-space-2) var(--jhs-space-3); border: 1px solid var(--jhs-border); border-radius: var(--jhs-radius-sm); background: var(--jhs-surface); min-width: 0; }
.jhs-cloud-backup-dir-item__name { min-width: 0; flex: 1 1 160px; color: var(--jhs-text); overflow-wrap: anywhere; }
.jhs-cloud-backup-dir-item__actions { display: flex; flex-wrap: wrap; gap: var(--jhs-space-2); flex-shrink: 0; }
`;

/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} Scope */
/** @typedef {{folderId: string, folderName: string}} Folder */
/** @typedef {Folder & {accountId: string}} OfflineFolder */
/** @typedef {{items: Array<{directoryId: string, name: string, parentId: string}>, nextOffset?: number, hasMore?: boolean}} FolderPage */

/** @param {{document: Document, scope: Scope, active: () => boolean,
 * list: (id: string, offset: number, scope: Scope) => Promise<FolderPage>,
 * selectFolder: (folder: Folder, button: HTMLButtonElement) => void}} options */
export function create115DirectoryBrowser({ document, scope, active, list, selectFolder }) {
    const stack = [{ folderId: "0", folderName: "根目录" }];
    let nextOffset = 0;
    /** @type {Scope | null} */ let request = null;
    const load = async (offset = 0) => {
        if (!active()) return;
        request?.dispose();
        const current = request = createChildScope(scope, "115-folder-load");
        const append = offset > 0;
        if (!append) {
            view.setPath(`当前目录：${stack.map(folder => folder.folderName).join(" / ")}`, stack.length > 1);
            view.clearList();
        } else view.setBusy(true);
        view.setFeedback(append ? "正在加载更多目录…" : "正在读取目录…");
        try {
            const page = await list(stack[stack.length - 1].folderId, offset, current);
            if (!active() || current.disposed) return;
            nextOffset = page.nextOffset ?? offset + page.items.length;
            const hasMore = Boolean(page.hasMore && nextOffset > offset);
            view.setFeedback(hasMore ? "还有更多子目录，可点击「加载更多」继续浏览" : "");
            view.renderItems(page.items, { append, hasMore });
        } catch (error) {
            if (!current.disposed && active()) view.setFeedback(error instanceof Error ? error.message : "目录加载失败，请重试", "error");
        } finally {
            if (request === current) {
                request = null;
                if (active()) view.setBusy(false);
            }
            current.dispose();
        }
    };
    const view = createCloudBackupDirectoryPickerView({
        document, scope,
        onNavigateUp() {
            if (!active() || stack.length <= 1) return;
            stack.pop();
            void load();
        },
        onEnterFolder(item) {
            if (!active()) return;
            stack.push({ folderId: item.directoryId, folderName: item.name });
            void load();
        },
        onSelectCurrent: button => selectFolder(stack[stack.length - 1], button),
        onSelectFolder: (item, button) => selectFolder({ folderId: item.directoryId, folderName: item.name }, button),
        onLoadMore: () => { void load(nextOffset); },
    });
    view.setPath("当前目录：根目录", false);
    return { ...view, load };
}

/** A choice belongs to one account and one caller. No backup target or setting is saved here.
 * @param {{document: Document, dialog: any, jquery: any, offline: any, scope: Scope, title: string, active: () => boolean}} options
 * @returns {Promise<OfflineFolder | null>} */
export async function pick115OfflineFolder({ document, dialog, jquery, offline, scope, title, active }) {
    const owner = createChildScope(scope, "115-offline-folder");
    try {
        const identity = async (/** @type {Scope} */ request) => {
            const { accountId } = await offline.getAccountIdentity("one115", { scope: request, force: true });
            request.assertActive();
            if (!/^[1-9]\d*$/.test(accountId)) throw new Error("请先登录 115");
            return String(accountId);
        };
        const accountId = await identity(owner);
        if (!active()) return null;
        /** @type {OfflineFolder | null} */ let choice = null;
        /** @type {Promise<OfflineFolder | null>} */
        const result = new Promise(resolve => owner.addCleanup(() => resolve(choice)));
        let saving = false;
        const alive = () => !owner.disposed && active();
        const read = async (/** @type {string} */ id, /** @type {number} */ offset, /** @type {Scope} */ request, limit = 100) => {
            const page = await offline.listDirectory("one115", id, { scope: request, offset, limit, verify: true });
            request.assertActive();
            if (page.directoryId && page.directoryId !== id) throw new Error("目录已变化，请重新选择");
            if (await identity(request) !== accountId) throw new Error("115 账号已切换，请关闭后重新选择");
            return page;
        };
        const view = create115DirectoryBrowser({
            document, scope: owner, active: () => alive() && !saving,
            list: async (id, offset, request) => {
                const page = await read(id, offset, request);
                return { ...page, items: page.items.filter((/** @type {any} */ item) =>
                    item.isFolder && !item.conflictingParent && /^[1-9]\d*$/.test(item.directoryId)) };
            },
            async selectFolder(folder) {
                if (!alive() || saving) return;
                saving = true;
                view.setBusy(true);
                view.setFeedback("正在核对目录…");
                try {
                    await read(folder.folderId, 0, owner, 1);
                    if (alive()) choice = { ...folder, accountId };
                    owner.dispose();
                } catch (error) {
                    if (alive()) view.setFeedback(error instanceof Error ? error.message : "目录验证失败", "error");
                } finally {
                    saving = false;
                    if (alive()) view.setBusy(false);
                }
            },
        });
        view.root.style.display = "none";
        document.body.append(view.root);
        openOwnedDialog(dialog, owner, {
            root: view.root, type: 1, title, content: jquery(view.root), scrollbar: false,
            ui: { size: "md", body: "scroll" }, success: () => {
                view.root.style.display = "";
                view.focusInitial();
            },
        });
        void view.load();
        return await result;
    } finally { owner.dispose(); }
}
