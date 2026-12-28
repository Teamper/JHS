// @ts-check
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { subtitleUploadEnabled } from "../../core/enhancement-controls.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { subtitleFilename } from "../../core/subtitle-asset.js";
import { createSubtitleUploadView } from "../../ui/detail/subtitle-upload.js";

export class SubtitleUploadController {
    /** @param {{document: Document, dialog: any, ui: any, settings: any, matching: any, uploads: any}} options */
    constructor(options) { this.options = options; }

    /** Recovery remains reachable even if the original subtitle source has disappeared. @param {{movie: {carNum: string}, scope: LifecycleScope, trigger: HTMLElement}} input */
    async openRecords(input) {
        const { document, dialog, ui, uploads } = this.options;
        const scope = new LifecycleScope("subtitle-upload-records");
        const release = input.scope.addCleanup(() => scope.dispose());
        scope.addCleanup(release);
        const view = createSubtitleUploadView({ document, scope });
        if (view.filename.parentElement) view.filename.parentElement.hidden = true;
        view.targets.hidden = true;
        const refresh = async () => {
            button.disabled = true;
            try {
                const { accountId } = await uploads.currentAccount({ scope });
                const records = await uploads.records({ accountId, carNum: input.movie.carNum });
                scope.assertActive();
                view.clearResults();
                for (const record of records) {
                    let current = record;
                    if (["pending", "dispatching"].includes(record.state)) {
                        try { current = await uploads.reconcile(record, { scope }); }
                        catch (error) { current = { ...record, message: error instanceof Error ? error.message : String(error) }; }
                    }
                    scope.assertActive();
                    view.result(`目录 ${current.folderId} · ${current.filename} · ${current.message}`);
                }
                view.message(records.length ? "当前账号上传记录已读取，待确认项已核验远端" : "当前账号暂无该影片的上传记录");
            } catch (error) { if (!scope.disposed) view.message(error instanceof Error ? error.message : String(error)); }
            finally { if (!scope.disposed) button.disabled = false; }
        };
        const button = view.button("重新核验", () => void refresh());
        scope.addCleanup(() => { if (input.trigger.isConnected) input.trigger.focus({ preventScroll: true }); });
        view.root.style.display = "none";
        document.body.append(view.root);
        try {
            openOwnedDialog(dialog, scope, {
                root: view.root, type: 1, title: `字幕上传记录 ${input.movie.carNum}`,
                content: ui.jquery(view.root), area: ui.getResponsiveArea(["70%", "76%"]),
                scrollbar: false, anim: -1, ui: { size: "md", body: "table" },
                success: (/** @type {any} */ _root, /** @type {number} */ id) => { ui.setupEscClose(id); void refresh(); },
            });
        } catch (error) { scope.dispose(); throw error; }
    }

    /** @param {{movie: {carNum: string}, asset: any, filename: string, scope: LifecycleScope, trigger: HTMLElement}} input */
    async open(input) {
        const { document, dialog, ui, settings, matching, uploads } = this.options;
        if (![true, "yes", "true"].includes(settings.snapshot().enable115Match)) throw new TypeError("请先在设置中启用「115 文件匹配」并登录账号");
        if (!subtitleUploadEnabled(settings.snapshot())) throw new TypeError("115 字幕直传已关闭");
        const unavailable = uploads.availability();
        if (unavailable) throw new TypeError(unavailable);
        const scope = new LifecycleScope("subtitle-upload");
        scope.listen(settings, "settings.changed", () => {
            if (!subtitleUploadEnabled(settings.snapshot())) scope.dispose();
        });
        const releaseParent = input.scope.addCleanup(() => scope.dispose());
        scope.addCleanup(releaseParent);
        const view = createSubtitleUploadView({ document, scope });
        view.filename.value = input.filename;
        let continuation = /** @type {any} */ (null), busy = false, canLoadMore = true;
        /** @type {any[]} */ let allMatches = [];
        const pending = new Map();
        const summary = document.createElement("p");
        summary.setAttribute("role", "status");
        view.targets.before(summary);
        const ready = () => {
            const filename = view.filename.value.trim();
            return filename && subtitleFilename(filename, input.asset.extension) === filename;
        };
        const update = () => {
            view.syncVideoSource();
            const count = view.selected().length, filename = view.filename.value.trim();
            summary.textContent = count ? `已选 ${count} 个目录 · ${ready() ? filename : "请填写有效的字幕文件名"}` : "请选择上传目录";
            view.setBusy(busy);
            confirm.disabled = busy || !count || !ready();
            recover.disabled = busy;
            matchFilename.disabled = busy || count !== 1;
            loadMore.disabled = busy;
            loadMore.hidden = !canLoadMore;
        };
        const load = async () => {
            if (busy) return;
            busy = true;
            update();
            try {
                const result = await matching.matchMovie({ carNum: input.movie.carNum }, { scope, continuation, force: !continuation, requireAccount: true });
                scope.assertActive();
                allMatches = result.matches;
                continuation = result.continuation;
                view.add(result.matches);
                const status = result.complete ? "匹配完成" : "结果未完整";
                view.message(`${status} · ${new Set(result.matches.map((/** @type {any} */ match) => match.folderId)).size} 个目录。同名文件默认跳过。`);
                canLoadMore = Boolean(continuation);
            } catch (error) { if (!scope.disposed) view.message(error instanceof Error ? error.message : String(error)); }
            finally { busy = false; if (!scope.disposed) update(); }
        };
        const loadMore = view.button("继续加载匹配目录", () => void load());
        const matchFilename = view.button("匹配选中视频文件名", () => {
            const [match, ...other] = view.selected();
            if (!match || other.length) return view.message("请先勾选一个匹配视频");
            const selectedVideo = view.selectedVideo() ?? match;
            view.filename.value = subtitleFilename(String(selectedVideo.name || "").replace(/\.[^.]+$/u, ""), input.asset.extension);
            view.filename.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const confirm = view.button("上传至所选目录", async () => {
            if (busy || !ready()) return;
            const selected = view.selected(), filename = view.filename.value.trim();
            if (!selected.length) return;
            busy = true;
            let succeeded = 0, skipped = 0, failed = 0, needsReview = 0;
            try {
                update();
                view.clearResults();
                view.message("正在上传至所选目录…");
                for (const match of selected) {
                    if (scope.disposed || !subtitleUploadEnabled(settings.snapshot())) break;
                    try {
                        const result = await uploads.submit({ carNum: input.movie.carNum, accountId: match.accountId, folderId: match.folderId, filename, bytes: input.asset.bytes }, { scope });
                        if (scope.disposed) return;
                        view.result(`目录 ${match.folderId} · ${result.message}`);
                        if (result.state === "success") {
                            succeeded++;
                            view.mark(match, "已完成");
                        } else if (result.state === "skipped") {
                            skipped++;
                            view.mark(match, "已跳过");
                        } else if (["pending", "dispatching"].includes(result.state)) {
                            needsReview++;
                            pending.set(result.key, match);
                            view.mark(match, "待核验");
                        } else failed++;
                    } catch (error) {
                        if (scope.disposed) return;
                        failed++;
                        view.result(`目录 ${match.folderId} · ${error instanceof Error ? error.message : String(error)}`);
                    }
                }
                if (scope.disposed) return;
                const remaining = selected.length - succeeded - skipped - failed - needsReview;
                const details = [
                    `${succeeded} 个成功`,
                    skipped && `${skipped} 个跳过`,
                    failed && `${failed} 个失败，可重试`,
                    needsReview && `${needsReview} 个待核验`,
                    remaining && `${remaining} 个未提交`,
                ].filter(Boolean);
                view.message(succeeded === selected.length ? `本次提交已结算，全部 ${succeeded} 个目录上传成功` : `本次提交已结算，${details.join("，")}`);
            } finally {
                busy = false;
                if (!scope.disposed) update();
            }
        }, "primary");
        const recover = view.button("核验待确认记录", async () => {
            if (busy) return;
            busy = true;
            update();
            try {
                const accountId = allMatches[0]?.accountId || (await uploads.currentAccount?.({ scope }))?.accountId;
                if (!accountId) throw new TypeError("请先确认当前账号与目录");
                const records = await uploads.records({ carNum: input.movie.carNum, accountId });
                const pendingRecords = records.filter((/** @type {any} */ item) => ["pending", "dispatching"].includes(item.state));
                if (!pendingRecords.length) {
                    if (!scope.disposed) view.message("当前账号暂无待核验记录");
                    return;
                }
                let failed = 0;
                for (const record of pendingRecords) {
                    try {
                        const result = await uploads.reconcile(record, { scope });
                        if (scope.disposed) return;
                        view.result(`目录 ${result.folderId} · ${result.filename} · ${result.message}`);
                        const match = pending.get(record.key);
                        if (match && (result.state === "success" || result.state === "skipped")) {
                            view.mark(match, result.state === "success" ? "已完成" : "已跳过");
                            pending.delete(record.key);
                        }
                    } catch (error) {
                        if (scope.disposed) return;
                        failed++;
                        view.result(`目录 ${record.folderId} · ${record.filename} · 核验失败：${error instanceof Error ? error.message : String(error)}`);
                    }
                }
                if (!scope.disposed) view.message(failed ? `待确认记录核验完成，${failed} 条核验失败` : "待确认记录核验完成");
            } catch (error) { if (!scope.disposed) view.message(error instanceof Error ? error.message : String(error)); }
            finally { busy = false; if (!scope.disposed) update(); }
        });
        scope.listen(view.filename, "input", update);
        scope.listen(view.targets, "change", update);
        update();
        scope.addCleanup(() => { if (input.trigger.isConnected) input.trigger.focus({ preventScroll: true }); });
        view.root.style.display = "none";
        document.body.append(view.root);
        try {
            openOwnedDialog(dialog, scope, {
                root: view.root, type: 1, title: `字幕上传 ${input.movie.carNum}`,
                content: ui.jquery(view.root), area: ui.getResponsiveArea(["70%", "76%"]),
                scrollbar: false, anim: -1, ui: { size: "md", body: "table" },
                success: (/** @type {any} */ _root, /** @type {number} */ id) => { ui.setupEscClose(id); void load(); },
            });
        } catch (error) { scope.dispose(); throw error; }
    }
}
