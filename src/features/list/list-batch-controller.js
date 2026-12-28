// @ts-check

import { readCardNames, readListItem } from "../../core/list-item-reader.js";
import { requestHostPage } from "../../core/host-page-request.js";
import { legacyActionToFlag } from "../../core/state-model.js";
import { assertMovieStateEligible, getMovieStateEligibility } from "../../core/movie-identity.js";
import { classifyJavDbPage } from "../../core/site-context.js";
import { isBatchRunCancelled, isActiveBatchRun, requestCancelBatchRun, tryBeginBatchRun, endBatchRun } from "./batch-coordinator.js";
import { scanAllPages } from "./batch-scanner.js";
import { enrichCardActorIdentity } from "./list-card-state-presenter.js";
import { evaluateListItem } from "./list-evaluator.js";
import { QUICK_FILTER_LABELS, isCardVisible, normalizeQuickFilterKey } from "../../core/list-filters.js";

/** Feature-owned cross-page batch operations over injected evaluation and presentation capabilities. */
export class ListBatchController {
    /** @param {{hostAdapter: any, state: any, http: any, scope: import("../../core/lifecycle-scope.js").LifecycleScope, ui: any, getEvaluationContext: () => Promise<any>, getActiveFilter?: () => unknown, document?: Document, location?: Location}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.state = options.state;
        this.http = options.http;
        this.scope = options.scope;
        this.document = options.document ?? globalThis.document;
        this.location = options.location ?? globalThis.location;
        this.ui = options.ui ?? null;
        this.getEvaluationContext = options.getEvaluationContext;
        this.getActiveFilter = options.getActiveFilter ?? (() => "waitCheck");
        /** @type {any} */ this.activeRun = null;
        /** @type {any} */ this.activeProgress = null;
        this.disposed = false;
    }

    /**
     * Batch-mark matches from every search page, while keeping ranking and imported catalogs page-scoped.
     * @param {{kind?: "actor" | "search", displayName?: string, recordName?: string}} batchScope
     * @param {string} action
     * @param {{filter?: unknown, confirm?: boolean, root?: any}} [options]
     */
    async run(batchScope, action, options = {}) {
        if (this.disposed || this.scope.disposed) throw new DOMException("List batch feature is disposed", "AbortError");
        const { filter = this.getActiveFilter(), confirm = true, root = null } = options;
        const stateFlag = legacyActionToFlag(action);
        if (!stateFlag) throw new TypeError(`不支持的状态操作: ${action}`);
        if (!this.ui) throw new Error("List batch presentation adapter is unavailable");

        const normalized = normalizeQuickFilterKey(filter), filterLabel = QUICK_FILTER_LABELS[normalized];
        const actorScope = batchScope?.kind === "actor", recordName = actorScope ? String(batchScope.recordName || "") : "";
        const pageContext = this.hostAdapter?.getPageContext?.() ?? classifyJavDbPage(this.location);
        const pageKind = pageContext?.kind ?? "unknown";
        const isRankingPage = ["movie-ranking", "playback-ranking", "top250-ranking"].includes(pageKind);
        const isExternalCatalog = pageKind === "external-fc2-catalog";
        const mediaRestricted = Boolean(this.document.querySelector(".jhs-media-filter button[data-media-filter]:not([data-media-filter='all'])[aria-pressed='true']"));
        const isPageScopedList = isRankingPage || isExternalCatalog || mediaRestricted;
        const pageName = isExternalCatalog ? "当前片库页" : isRankingPage ? "当前榜单页" : "当前页";
        const confirmText = isPageScopedList
            ? `将处理${pageName}内符合「${filterLabel}」筛选的可见影片。`
            : `将处理当前搜索全部分页中符合「${filterLabel}」筛选的影片。`;
        const actionText = { blocked: "屏蔽", favorite: "收藏", downloaded: "标记已下载", watched: "标记已观看" }[stateFlag];
        if (confirm && !await this.ui.confirm(confirmText, { confirmText: actionText, ...(stateFlag === "blocked" ? { tone: "danger" } : {}) })) return { cancelled: true };
        if (this.disposed || this.scope.disposed) return { cancelled: true };

        const run = tryBeginBatchRun();
        if (!run) {
            this.ui.error("已有批量任务正在执行");
            return { cancelled: true, busy: true };
        }
        this.activeRun = run;
        /** @type {any} */ let progress = null;
        const setProgress = (/** @type {string} */ text) => this.ui.setProgress(progress, text);
        const onProgress = (/** @type {{page: number, scanned: number, matched: number}} */ value) => {
            setProgress(`已扫描 ${value.page} 页 · 匹配 ${value.matched} 项`);
            this.ui.debug(`批量扫描第 ${value.page} 页 · 已扫描 ${value.scanned} · 匹配 ${value.matched}`);
        };
        let matched = 0, updated = 0, processed = 0, skipped = 0, writing = false;
        try {
            const context = await this.getEvaluationContext();
            const selectors = this.hostAdapter?.getListSelectors?.();
            if (!selectors?.requestDomItemSelector || !selectors?.nextPageSelector) throw new Error("List batch host selectors are unavailable");
            const isCancelled = () => isBatchRunCancelled(run) || this.disposed || this.scope.disposed;
            if (isCancelled()) return { cancelled: true };

            progress = this.ui.beginProgress(run);
            this.activeProgress = progress;
            this.ui.setButtonsDisabled(true);
            const pageUrl = this.location?.href ?? globalThis.window?.location?.href ?? "";
            const firstPageUrl = isPageScopedList || root ? null : (this.hostAdapter?.resolveFirstPageUrl?.(pageUrl) ?? pageUrl);
            const scanResult = await scanAllPages({
                startDom: root ? $(root) : $(this.document),
                resolvePage: (/** @type {any} */ dom) => {
                    if (!this.hostAdapter.resolveListBoundary) {
                        if (dom[0].nodeType === 9 && this.hostAdapter.isValidListPage?.(dom[0]) === false) throw new Error("分页不是有效的影片列表，已停止批量扫描");
                        return null;
                    }
                    const boundary = this.hostAdapter.resolveListBoundary(dom[0]);
                    if (!boundary) throw new Error("分页不是有效的影片列表，已停止批量扫描");
                    return { items: boundary.items ?? [...boundary.root.querySelectorAll(":scope > .item")], nextUrl: root ? null : boundary.nextLink?.getAttribute("href") ?? null };
                },
                currentUrl: isPageScopedList || root ? null : pageUrl,
                firstPageUrl,
                itemSelector: selectors.requestDomItemSelector,
                nextPageSelector: selectors.nextPageSelector,
                maxPages: isPageScopedList ? 1 : 200,
                fetchHtml: (/** @type {string} */ url) => requestHostPage(this.http, url, this.scope),
                parseItem: (/** @type {any} */ item) => {
                    let parsed;
                    try { parsed = readListItem(item); } catch (error) { skipped++; throw error; }
                    if (!getMovieStateEligibility(parsed).eligible) skipped++;
                    return { ...parsed, sourceCard: item, ...(actorScope ? {} : { names: readCardNames(item) }) };
                },
                evaluate: (/** @type {any} */ item) => {
                    const card = item.sourceCard?.nodeType ? item.sourceCard : item.sourceCard?.[0];
                    if (!getMovieStateEligibility(item).eligible || card?.isConnected && !isCardVisible(card)) return { matchesCurrentFilter: false };
                    return evaluateListItem(enrichCardActorIdentity(item, card ?? item.sourceCard, context), context, { filter: normalized });
                },
                isCancelled,
                onProgress,
            });
            if (isCancelled() || scanResult.reason === "cancelled") {
                this.ui.removeProgress(progress);
                return { cancelled: true };
            }
            const scannedRecords = scanResult.items ?? scanResult;
            const scanTruncated = !isPageScopedList && Boolean(scanResult.truncated);
            const truncationNotice = scanTruncated
                ? ({
                    "loop-url": `仅扫描前 ${scanResult.pagesScanned} 页（检测到分页链接回环，已停止）`,
                    "no-progress": `仅扫描前 ${scanResult.pagesScanned} 页（检测到重复页内容无进展，已停止）`,
                    "max-pages": `仅扫描前 ${scanResult.pagesScanned} 页（已达页数上限，仍有未扫描页面）`,
                }[scanResult.reason] ?? `仅扫描前 ${scanResult.pagesScanned} 页（扫描未完整完成）`)
                : "";

            // Re-read every source before the first chunk, so later-page mutations cannot cause partial writes.
            /** @type {Array<Record<string, any>>} */ const records = scannedRecords.flatMap((item) => {
                let source;
                try { source = readListItem(item.sourceCard); } catch { skipped++; return []; }
                const stateEligibility = getMovieStateEligibility(source);
                if (!stateEligibility.eligible || source.carNum !== item.carNum) { skipped++; return []; }
                return [{ ...item, ...source, stateEligibility }];
            });
            records.forEach(assertMovieStateEligible);

            // Even callers that already confirmed the full range have not approved a partial write.
            if (scanTruncated && records.length) {
                const accepted = await this.ui.confirm(
                    `${truncationNotice}。匹配「${filterLabel}」${records.length} 项，跳过 ${skipped} 项。仅对已扫描结果执行${actionText}？取消不会写入记录。`,
                    { confirmText: `仅处理这 ${records.length} 项`, ...(stateFlag === "blocked" ? { tone: "danger" } : {}) },
                );
                if (!accepted || isCancelled()) {
                    this.ui.removeProgress(progress);
                    return { cancelled: true };
                }
            }

            // Once writes start the cancel button is disabled, matching the 6.5.1 interaction contract.
            matched = records.length; writing = true;
            this.ui.markWriting(progress);
            setProgress("正在写入，无法取消…");
            for (let index = 0; index < records.length; index += 75) {
                if (this.disposed || this.scope.disposed) {
                    this.ui.removeProgress(progress);
                    return { cancelled: true, ...(updated ? { matched: records.length, updated } : {}) };
                }
                const chunk = records.slice(index, index + 75);
                const patchResult = await this.state.patch(chunk.map((item) => item.carNum), { [stateFlag]: true }, {
                    type: stateFlag === "blocked" ? "actor-page-block" : "actor-page-batch-state",
                    records: chunk.map((item) => ({ carNum: item.carNum, url: item.url || "", names: item.names ?? recordName, publishTime: item.publishTime || "", fc2Source: item.fc2Source, stateEligibility: item.stateEligibility })),
                });
                const changedCount = Array.isArray(patchResult?.changed)
                    ? patchResult.changed.length
                    : typeof patchResult?.changed === "number"
                        ? patchResult.changed
                        : patchResult === undefined
                            ? chunk.length
                            : 0;
                processed += chunk.length;
                updated += changedCount;
                if (this.disposed || this.scope.disposed) {
                    this.ui.removeProgress(progress);
                    return { cancelled: true, matched: records.length, updated };
                }
                setProgress(`已处理 ${processed}/${records.length} 项 · 实际更新 ${updated} 项`);
            }
            const updateText = records.length > 0 && updated === 0
                ? "无需更新（实际更新 0 项）"
                : `已更新 ${updated} 项`;
            const skipText = skipped ? ` · 已跳过 ${skipped} 项番号不可靠的影片` : "";
            const truncateText = truncationNotice ? ` · ${truncationNotice}` : "";
            setProgress(`批量完成：匹配 ${records.length} 项 · ${updateText}${skipText}${truncateText}`);
            if (scanTruncated) this.ui.error(truncationNotice);
            this.ui.completeProgress(progress);
            return {
                matched: records.length,
                updated,
                ...(skipped ? { skipped } : {}),
                ...(scanTruncated ? { truncated: true, reason: scanResult.reason, pagesScanned: scanResult.pagesScanned, nextUrl: scanResult.nextUrl } : {}),
            };
        } catch (error) {
            if (this.disposed || this.scope.disposed) {
                this.ui.removeProgress(progress);
                return { cancelled: true };
            }
            this.ui.reportError(error);
            const completedCount = processed;
            const actualDetail = updated !== completedCount ? `（实际更新 ${updated} 项）` : "";
            const message = writing ? `批量处理未完成：已完成 ${completedCount} 项${actualDetail}，剩余 ${matched - completedCount} 项未完成` : "批量扫描失败，未写入任何记录，请重试";
            this.ui.failProgress(progress, message);
            throw error;
        } finally {
            if (isActiveBatchRun(run)) endBatchRun(run);
            if (this.activeRun === run) this.activeRun = null;
            if (this.activeProgress === progress) this.activeProgress = null;
            this.ui.setButtonsDisabled(false);
        }
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        requestCancelBatchRun(this.activeRun);
        this.ui?.removeProgress(this.activeProgress);
        this.activeProgress = null;
        this.ui?.setButtonsDisabled(false);
    }
}
