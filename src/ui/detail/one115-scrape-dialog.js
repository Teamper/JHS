// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { LifecycleScope, createChildScope } from "../../core/lifecycle-scope.js";
import { assertArtworkUrl } from "../../core/movie-artwork.js";
import { format115Size } from "../../core/one-one-five-file-identity.js";
import { JhsSelect } from "../../core/ui-primitives.js";

export const ONE115_SCRAPE_STYLES = `
.jhs-115-scrape { display:grid; gap:var(--jhs-space-4); padding:var(--jhs-space-4); color:var(--jhs-text); box-sizing:border-box; min-width:0; }
.jhs-115-scrape__banner { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); padding:var(--jhs-space-2) var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); font-size:var(--jhs-font-size-sm); }
.jhs-115-scrape__section { display:grid; gap:var(--jhs-space-3); min-width:0; padding:var(--jhs-space-4); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-md); background:var(--jhs-surface); }
.jhs-115-scrape__section-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); }
.jhs-115-scrape__section-body { display:grid; gap:var(--jhs-space-3); min-width:0; }
.jhs-115-scrape__section-title { margin:0; font-size:var(--jhs-font-size-md); font-weight:var(--jhs-font-weight-semibold); color:var(--jhs-text); }
.jhs-115-scrape__hint { margin:0; color:var(--jhs-text-muted); font-size:var(--jhs-font-size-sm); overflow-wrap:anywhere; }
.jhs-115-scrape__field-row { display:grid; gap:var(--jhs-space-1); min-width:0; }
.jhs-115-scrape__field-row label { font-size:var(--jhs-font-size-xs); font-weight:var(--jhs-font-weight-semibold); color:var(--jhs-text-muted); }
.jhs-115-scrape__field-row select.jhs-select-source { width:100%; min-width:0; }
.jhs-115-scrape__meta-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:var(--jhs-space-2) var(--jhs-space-4); margin:0; }
.jhs-115-scrape__meta-item { display:grid; gap:var(--jhs-space-half); min-width:0; overflow-wrap:anywhere; }
.jhs-115-scrape__meta-label { font-size:var(--jhs-font-size-xs); color:var(--jhs-text-muted); }
.jhs-115-scrape__meta-value { font-size:var(--jhs-font-size-sm); color:var(--jhs-text); }
.jhs-115-scrape__details { border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); padding:var(--jhs-space-2) var(--jhs-space-3); min-width:0; }
.jhs-115-scrape__details summary { cursor:pointer; font-size:var(--jhs-font-size-sm); font-weight:var(--jhs-font-weight-semibold); color:var(--jhs-text); }
.jhs-115-scrape__xml { margin:var(--jhs-space-2) 0 0; padding:var(--jhs-space-3); max-height:260px; overflow:auto; border-radius:var(--jhs-radius-xs); background:var(--jhs-code-bg); color:var(--jhs-code-text); font-family:var(--jhs-font-mono); font-size:var(--jhs-font-size-xs); line-height:var(--jhs-line-height-ui); white-space:pre-wrap; overflow-wrap:anywhere; }
.jhs-115-scrape__actions { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); }
.jhs-115-scrape__status { display:flex; flex-wrap:wrap; align-items:center; gap:var(--jhs-space-2); font-size:var(--jhs-font-size-sm); color:var(--jhs-text-muted); overflow-wrap:anywhere; }
.jhs-115-scrape__pill--danger { border-color:color-mix(in srgb, var(--jhs-danger) 32%, transparent); background:var(--jhs-danger-tint); color:var(--jhs-danger-text); }
.jhs-115-scrape__assets { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:var(--jhs-space-3); }
.jhs-115-scrape__asset { display:grid; gap:var(--jhs-space-2); align-content:start; min-width:0; padding:var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); }
.jhs-115-scrape__asset-head { display:flex; align-items:center; gap:var(--jhs-space-2); cursor:pointer; font-weight:var(--jhs-font-weight-semibold); color:var(--jhs-text); }
.jhs-115-scrape__thumb-wrap { display:grid; place-items:center; min-height:140px; max-height:220px; overflow:hidden; border-radius:var(--jhs-radius-xs); border:1px solid var(--jhs-border); background:var(--jhs-surface); }
.jhs-115-scrape__thumb { display:block; max-width:100%; max-height:220px; object-fit:contain; }
.jhs-115-scrape__thumb-wrap[data-crop-mode="right-half"] .jhs-115-scrape__thumb { width:150px; aspect-ratio:2 / 3; object-fit:cover; object-position:right center; }
.jhs-115-scrape__pending-list { display:grid; gap:var(--jhs-space-2); }
.jhs-115-scrape__pending-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--jhs-space-2); padding:var(--jhs-space-2) var(--jhs-space-3); border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); }
@media (max-width:767px), (pointer:coarse) {
    .jhs-115-scrape { padding:var(--jhs-space-3); }
    .jhs-115-scrape :is(.jhs-btn, .jhs-field, select.jhs-select-source, summary) { min-height:var(--jhs-touch-target); }
    .jhs-115-scrape__assets { grid-template-columns:1fr; }
}
`;

const ARTWORK_LABELS = /** @type {const} */ ({
    poster: "海报 (Poster)",
    fanart: "背景图 (Fanart)",
});

const RECORD_BADGE = /** @type {Record<string, { label: string, tone: string }>} */ ({
    success: { label: "成功", tone: "jhs-pill--success" },
    skipped: { label: "已跳过", tone: "jhs-pill--warn" },
    pending: { label: "待核验", tone: "jhs-pill--info" },
    dispatching: { label: "待核验", tone: "jhs-pill--info" },
    failed: { label: "失败", tone: "jhs-pill--danger" },
});

/** @param {string | undefined | null} state */
function isPendingRecordState(state) {
    return state === "pending" || state === "dispatching";
}

/** @param {HTMLSelectElement | null | undefined} select */
function refreshSelect(select) {
    if (!select) return;
    if (JhsSelect?.instances?.get?.(select)) JhsSelect.instances.get(select)?.refresh?.();
    else if (typeof /** @type {any} */ (globalThis).$ === "function" && typeof JhsSelect?.refresh === "function") JhsSelect.refresh(select);
}

/** @typedef {NonNullable<import("../../contracts/movie-scrape.js").PlanInput["expectedTarget"]>} ExpectedScrapeTarget */

/** @param {unknown} error */
function toErrorText(error) {
    if (error instanceof Error && error.message) return error.message;
    return typeof error === "string" && error ? error : "操作失败，请重试";
}

/** @param {unknown} error */
function isAbortError(error) {
    return error instanceof DOMException && error.name === "AbortError";
}

/** @param {any} plan @returns {ExpectedScrapeTarget} */
function toExpectedTarget(plan) {
    return {
        accountId: plan.accountId,
        fileId: plan.videoFile.fileId,
        name: plan.videoFile.name,
        folderId: plan.folderId,
    };
}

/** @param {ExpectedScrapeTarget} a @param {ExpectedScrapeTarget} b */
function sameExpectedTarget(a, b) {
    return a.accountId === b.accountId
        && a.fileId === b.fileId
        && a.name === b.name
        && a.folderId === b.folderId;
}

/** @param {string} value */
function validatePreviewUrl(value) {
    try { return assertArtworkUrl(value).href; } catch { return ""; }
}

/** @param {any} candidate */
function formatCandidateLabel(candidate) {
    const size = candidate?.size ? ` · ${format115Size(candidate.size)}` : "";
    return `${candidate.name}（目录 ${candidate.folderId}${size}）`;
}

/** @param {Document} doc @param {string} text @param {string} className */
function createPill(doc, text, className = "") {
    const pill = doc.createElement("span");
    pill.className = className ? `jhs-pill ${className}` : "jhs-pill";
    pill.textContent = text;
    return pill;
}

/** @param {Document} doc @param {string} label @param {string} className @param {() => void} onClick */
function createButton(doc, label, className, onClick) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
}

/** @param {Document} doc @param {string} titleText @param {string} sectionKey */
function createSection(doc, titleText, sectionKey) {
    const section = doc.createElement("section");
    section.className = "jhs-115-scrape__section";
    section.dataset.jhsScrapeSection = sectionKey;
    const head = doc.createElement("div");
    head.className = "jhs-115-scrape__section-head";
    const title = doc.createElement("h3");
    title.className = "jhs-115-scrape__section-title";
    title.textContent = titleText;
    const badgeHost = doc.createElement("div");
    head.append(title, badgeHost);
    const body = doc.createElement("div");
    body.className = "jhs-115-scrape__section-body";
    section.append(head, body);
    return { section, badgeHost, body };
}

/**
 * Create the 115 scrape & organize dialog view/controller.
 * @param {{
 *   document: Document,
 *   scope: LifecycleScope,
 *   movie: Record<string, any>,
 *   pageMetadata?: Record<string, any>,
 *   movieScrape?: any,
 *   movieNfo?: any,
 *   movieArtwork?: any,
 *   onError?: (message: string, error: unknown) => void,
 * }} options
 */
export function create115ScrapeDialog({ document, scope, movie, pageMetadata = {}, movieScrape = null, movieNfo = null, movieArtwork = null, onError }) {
    const root = document.createElement("div");
    root.className = "jhs-115-scrape";

    const banner = document.createElement("div");
    banner.className = "jhs-115-scrape__banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");

    const targetSec = createSection(document, "1. 目标视频文件", "target");
    const pendingSec = createSection(document, "待核验上传记录", "pending");
    pendingSec.section.hidden = true;
    const nfoSec = createSection(document, "2. NFO 元数据与上传", "nfo");
    const artworkSec = createSection(document, "3. 海报与背景图上传", "artwork");

    root.append(banner, targetSec.section, pendingSec.section, nfoSec.section, artworkSec.section);

    /** @type {string | undefined} */ let selectedFileId;
    let planGeneration = 0;
    let nfoGeneration = 0;
    let artworkGeneration = 0;
    let activeUploadCount = 0;
    /** @type {LifecycleScope | null} */ let previewScope = null;
    /** @type {HTMLSelectElement | null} */ let targetSelectEl = null;
    /** @type {any[]} */ let knownCandidates = [];
    /** @type {Array<{asset: any, checkbox: HTMLInputElement, cropSelect: HTMLSelectElement | null, statusBox: HTMLElement, failed: boolean, settled: boolean}>} */
    let artworkEntries = [];

    const disposePreviewScope = () => {
        const previous = previewScope;
        previewScope = null;
        previous?.dispose();
    };
    scope.addCleanup(disposePreviewScope);

    const syncTargetSwitchLock = () => {
        if (targetSelectEl) {
            targetSelectEl.disabled = activeUploadCount > 0;
            refreshSelect(targetSelectEl);
        }
    };

    /** @param {string} text @param {string} [tone] */
    function setBanner(text, tone = "jhs-pill--info") {
        banner.replaceChildren(createPill(document, text, `${tone} jhs-pill--wrap`));
    }

    /**
     * Render a durable upload record state into a status container with optional reconcile trigger.
     * @param {HTMLElement} container
     * @param {any} record
     * @param {{prefix?: string, onReconcile?: (button: HTMLButtonElement) => Promise<void>}} [options]
     */
    function renderRecordStatus(container, record, options = {}) {
        const state = record?.state || "failed";
        const badge = RECORD_BADGE[state] || RECORD_BADGE.failed;
        const nodes = [createPill(document, badge.label, badge.tone)];
        const detail = document.createElement("span");
        const message = record?.message || "";
        detail.textContent = [options.prefix, message].filter(Boolean).join(" · ");
        nodes.push(detail);
        if (isPendingRecordState(state) && options.onReconcile) {
            const reconcile = createButton(document, "重新核验", "jhs-btn jhs-btn--secondary", () => {
                void options.onReconcile?.(reconcile);
            });
            nodes.push(reconcile);
        }
        container.replaceChildren(...nodes);
    }

    /** @param {any} service @param {any} record @param {HTMLButtonElement} button @param {() => boolean} isAlive @param {(updated: any) => void} onDone @param {string} errLabel @param {LifecycleScope} [roundScope] */
    async function runReconcile(service, record, button, isAlive, onDone, errLabel, roundScope) {
        const release = acquireButtonBusy(button);
        if (!release) return;
        const reconcileScope = roundScope ? createChildScope(roundScope, "115-scrape-reconcile") : null;
        activeUploadCount += 1;
        syncTargetSwitchLock();
        try {
            const updated = await service.reconcileRecord(record, { scope: reconcileScope ?? scope });
            if (!isAlive() || reconcileScope?.disposed) return;
            onDone(updated);
        } catch (error) {
            if (!isAlive() || reconcileScope?.disposed || isAbortError(error)) return;
            onError?.(errLabel, error);
            onDone({ ...record, state: "pending", message: toErrorText(error) });
        } finally {
            reconcileScope?.dispose();
            activeUploadCount = Math.max(0, activeUploadCount - 1);
            syncTargetSwitchLock();
            release();
        }
    }

    /** @param {any[]} candidates @param {string | undefined} currentId @param {string} labelText */
    function buildCandidateSelect(candidates, currentId, labelText) {
        const wrap = document.createElement("div");
        wrap.className = "jhs-115-scrape__field-row";
        const label = document.createElement("label");
        label.textContent = labelText;
        const select = document.createElement("select");
        select.className = "jhs-field jhs-select-source";
        select.setAttribute("aria-label", labelText);
        if (!currentId) {
            const placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = "请选择目标视频文件…";
            select.append(placeholder);
        }
        for (const candidate of candidates) {
            const option = document.createElement("option");
            option.value = candidate.fileId;
            option.textContent = formatCandidateLabel(candidate);
            select.append(option);
        }
        select.value = currentId || "";
        select.disabled = activeUploadCount > 0;
        refreshSelect(select);
        select.addEventListener("change", () => {
            if (activeUploadCount > 0) {
                select.value = currentId || "";
                refreshSelect(select);
                return;
            }
            if (select.value && select.value !== selectedFileId) void loadPlan(select.value);
        });
        targetSelectEl = select;
        wrap.append(label, select);
        return wrap;
    }

    /** @param {any} metadata */
    function buildMetadataSummary(metadata) {
        const grid = document.createElement("div");
        grid.className = "jhs-115-scrape__meta-grid";
        /** @type {Array<[string, string]>} */
        const fields = [
            ["番号", metadata?.carNum || "—"],
            ["标题", metadata?.title || "—"],
            ["发行日期", metadata?.releaseDate || "—"],
            ["时长", metadata?.durationMinutes ? `${metadata.durationMinutes} 分钟` : "—"],
            ["演员", metadata?.actors?.length ? metadata.actors.join("、") : "—"],
            ["片商", metadata?.studio || "—"],
            ["数据来源", metadata?.sourceIds?.length ? metadata.sourceIds.join(", ") : "当前页面"],
        ];
        for (const [label, value] of fields) {
            const item = document.createElement("div");
            item.className = "jhs-115-scrape__meta-item";
            const k = document.createElement("span");
            k.className = "jhs-115-scrape__meta-label";
            k.textContent = label;
            const v = document.createElement("span");
            v.className = "jhs-115-scrape__meta-value";
            v.textContent = value;
            item.append(k, v);
            grid.append(item);
        }
        return grid;
    }

    /**
     * @param {any} service
     * @param {typeof renderNfoSection | typeof renderArtworkSection} render
     * @param {number} generation
     * @param {ExpectedScrapeTarget} target
     * @param {LifecycleScope} round
     */
    function retryButton(service, render, generation, target, round) {
        const button = createButton(document, "重试加载", "jhs-btn jhs-btn--secondary", async () => {
            if (round.disposed || generation !== planGeneration) return;
            if (!service?.preparePlan) return loadPlan(selectedFileId);
            const release = acquireButtonBusy(button);
            if (!release) return;
            const retry = createChildScope(round, "115-scrape-retry");
            try {
                const plan = await service.preparePlan({ movie, pageMetadata, selectedFileId: target.fileId, scope: retry });
                if (retry.disposed) return;
                if (plan?.status !== "ready" || !sameExpectedTarget(toExpectedTarget(plan), target)) {
                    return void loadPlan(target.fileId);
                }
                render(plan, null, generation, target, round);
            } catch (error) {
                if (!retry.disposed && !isAbortError(error)) render(null, error, generation, target, round);
            } finally {
                retry.dispose();
                release();
            }
        });
        return button;
    }

    /** @param {any} nfoPlan @param {unknown} nfoError @param {number} currentPlanGen @param {ExpectedScrapeTarget} expectedTarget @param {LifecycleScope} roundScope */
    function renderNfoSection(nfoPlan, nfoError, currentPlanGen, expectedTarget, roundScope) {
        if (!movieNfo && !nfoPlan && !nfoError) {
            nfoSec.section.hidden = true;
            return null;
        }
        nfoSec.section.hidden = false;
        nfoSec.badgeHost.replaceChildren();
        const isAlive = () => !scope.disposed && currentPlanGen === planGeneration;
        if (nfoError) {
            const err = document.createElement("p");
            err.className = "jhs-115-scrape__hint";
            err.textContent = `NFO 准备失败：${toErrorText(nfoError)}`;
            const retry = retryButton(movieNfo, renderNfoSection, currentPlanGen, expectedTarget, roundScope);
            nfoSec.body.replaceChildren(err, retry);
            return null;
        }
        if (!nfoPlan) {
            nfoSec.section.hidden = true;
            return null;
        }
        const metaGrid = buildMetadataSummary(nfoPlan.metadata);
        const targetInfo = document.createElement("p");
        targetInfo.className = "jhs-115-scrape__hint";
        targetInfo.textContent = `目标 NFO：${nfoPlan.filename}（${format115Size(nfoPlan.size)}）· 同名文件默认跳过`;

        const details = document.createElement("details");
        details.className = "jhs-115-scrape__details";
        details.open = false;
        const summary = document.createElement("summary");
        summary.textContent = `预览 ${nfoPlan.filename}`;
        const pre = document.createElement("pre");
        pre.className = "jhs-115-scrape__xml";
        pre.textContent = nfoPlan.xml || "";
        details.append(summary, pre);

        const status = document.createElement("div");
        status.className = "jhs-115-scrape__status";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        status.textContent = "未上传";

        /** @param {any} record */
        const applyRecord = (record) => {
            const state = record?.state || "failed";
            if (state === "success" || state === "skipped" || isPendingRecordState(state)) {
                uploadBtn.disabled = true;
            } else {
                uploadBtn.disabled = false;
            }
            renderRecordStatus(status, record, {
                prefix: nfoPlan.filename,
                onReconcile: (btn) => runReconcile(movieNfo, record, btn, isAlive, applyRecord, "115 NFO 核验失败", roundScope),
            });
        };

        const uploadBtn = createButton(document, "上传 NFO", "jhs-btn jhs-btn--primary", () => {
            if (!movieNfo?.uploadNfo) return;
            const release = acquireButtonBusy(uploadBtn);
            if (!release) return;
            const opGen = ++nfoGeneration;
            const opScope = createChildScope(scope, "115-scrape-nfo-upload");
            activeUploadCount += 1;
            syncTargetSwitchLock();
            status.replaceChildren(createPill(document, "上传中…", "jhs-pill--info"));
            void (async () => {
                try {
                    const result = await movieNfo.uploadNfo({
                        movie,
                        pageMetadata,
                        selectedFileId: expectedTarget.fileId,
                        expectedTarget: { ...expectedTarget },
                        scope: opScope,
                    });
                    if (!isAlive() || opScope.disposed || opGen !== nfoGeneration) return;
                    applyRecord(result.record);
                } catch (error) {
                    if (!isAlive() || opScope.disposed || opGen !== nfoGeneration || isAbortError(error)) return;
                    onError?.("115 NFO 上传失败", error);
                    renderRecordStatus(status, { state: "failed", message: toErrorText(error) }, { prefix: nfoPlan.filename });
                } finally {
                    opScope.dispose();
                    activeUploadCount = Math.max(0, activeUploadCount - 1);
                    syncTargetSwitchLock();
                    release();
                }
            })();
        });

        const actions = document.createElement("div");
        actions.className = "jhs-115-scrape__actions";
        actions.append(uploadBtn, status);
        nfoSec.body.replaceChildren(metaGrid, targetInfo, details, actions);
        return applyRecord;
    }

    /** @param {any} artworkPlan @param {unknown} artworkError @param {number} currentPlanGen @param {ExpectedScrapeTarget} expectedTarget @param {LifecycleScope} roundScope */
    function renderArtworkSection(artworkPlan, artworkError, currentPlanGen, expectedTarget, roundScope) {
        artworkEntries = [];
        if (!movieArtwork && !artworkPlan && !artworkError) {
            artworkSec.section.hidden = true;
            return null;
        }
        artworkSec.section.hidden = false;
        artworkSec.badgeHost.replaceChildren();
        const isAlive = () => !scope.disposed && currentPlanGen === planGeneration;
        if (artworkError) {
            const err = document.createElement("p");
            err.className = "jhs-115-scrape__hint";
            err.textContent = `图片准备失败：${toErrorText(artworkError)}`;
            const retry = retryButton(movieArtwork, renderArtworkSection, currentPlanGen, expectedTarget, roundScope);
            artworkSec.body.replaceChildren(err, retry);
            return null;
        }
        if (!artworkPlan) {
            artworkSec.section.hidden = true;
            return null;
        }
        const assets = artworkPlan?.assets || [];
        if (!assets.length) {
            const empty = document.createElement("p");
            empty.className = "jhs-115-scrape__hint";
            empty.textContent = "未获取到可用的海报或背景图链接。";
            artworkSec.body.replaceChildren(empty);
            return null;
        }

        const grid = document.createElement("div");
        grid.className = "jhs-115-scrape__assets";

        const summaryStatus = document.createElement("div");
        summaryStatus.className = "jhs-115-scrape__status";
        summaryStatus.setAttribute("role", "status");
        summaryStatus.setAttribute("aria-live", "polite");

        const uploadBtn = createButton(document, "上传所选图片", "jhs-btn jhs-btn--primary", () => void submitArtwork(false, uploadBtn));
        const retryFailedBtn = createButton(document, "仅重传失败项", "jhs-btn jhs-btn--secondary", () => void submitArtwork(true, retryFailedBtn));
        retryFailedBtn.hidden = true;

        const syncControls = (busy = false) => {
            const hasChecked = artworkEntries.some(entry => entry.checkbox.checked);
            const hasFailed = artworkEntries.some(entry => entry.failed);
            uploadBtn.disabled = busy || !hasChecked;
            retryFailedBtn.hidden = !hasFailed;
            retryFailedBtn.disabled = busy || !hasFailed;
            for (const entry of artworkEntries) {
                entry.checkbox.disabled = busy;
                if (entry.cropSelect) {
                    entry.cropSelect.disabled = busy;
                    refreshSelect(entry.cropSelect);
                }
            }
        };

        /** @param {typeof artworkEntries[number]} entry @param {any} record @param {string} [filename] */
        const applyAssetRecord = (entry, record, filename) => {
            const state = record?.state || "failed";
            entry.settled = state === "success" || state === "skipped" || isPendingRecordState(state);
            entry.failed = state === "failed";
            if (entry.settled) entry.checkbox.checked = false;
            renderRecordStatus(entry.statusBox, record, {
                prefix: filename || entry.asset.filenameStem,
                onReconcile: (btn) => runReconcile(movieArtwork, record, btn, isAlive, (updated) => {
                    applyAssetRecord(entry, updated, filename || updated?.filename);
                    syncControls(false);
                }, "115 图片核验失败", roundScope),
            });
        };

        /** @param {boolean} onlyFailed @param {HTMLButtonElement} trigger */
        async function submitArtwork(onlyFailed, trigger) {
            if (!movieArtwork?.uploadArtwork) return;
            const targets = artworkEntries.filter(entry => (onlyFailed ? entry.failed : entry.checkbox.checked));
            if (!targets.length) {
                summaryStatus.textContent = onlyFailed ? "当前没有失败项" : "请先勾选需要上传的图片";
                return;
            }
            const release = acquireButtonBusy(trigger);
            if (!release) return;
            const opGen = ++artworkGeneration;
            const opScope = createChildScope(scope, "115-scrape-artwork-upload");
            activeUploadCount += 1;
            syncTargetSwitchLock();
            syncControls(true);
            summaryStatus.replaceChildren(createPill(document, `正在上传 ${targets.length} 张图片…`, "jhs-pill--info"));
            for (const entry of targets) {
                entry.failed = false;
                entry.statusBox.replaceChildren(createPill(document, "上传中…", "jhs-pill--info"));
            }
            try {
                const items = targets.map(entry => ({
                    kind: entry.asset.kind,
                    sourceUrl: entry.asset.sourceUrl,
                    ...(entry.cropSelect ? { cropMode: entry.cropSelect.value } : {}),
                }));
                const response = await movieArtwork.uploadArtwork({
                    movie,
                    pageMetadata,
                    selectedFileId: expectedTarget.fileId,
                    expectedTarget: { ...expectedTarget },
                    items,
                    scope: opScope,
                });
                if (!isAlive() || opScope.disposed || opGen !== artworkGeneration) return;
                const results = Array.isArray(response?.results) ? response.results : [];
                let okCount = 0, skippedCount = 0, pendingCount = 0, failCount = 0;
                targets.forEach((entry, index) => {
                    const res = results.find((/** @type {any} */ item) => item.kind === entry.asset.kind) ?? results[index];
                    if (!res) {
                        failCount++;
                        entry.failed = true;
                        entry.checkbox.checked = true;
                        renderRecordStatus(entry.statusBox, { state: "failed", message: "未返回上传结果" }, { prefix: entry.asset.filenameStem });
                        return;
                    }
                    if (res.ok || res.record?.state === "success") {
                        okCount++;
                        applyAssetRecord(entry, res.record || { state: "success", message: "上传成功" }, res.filename);
                    } else if (res.record?.state === "skipped") {
                        skippedCount++;
                        applyAssetRecord(entry, res.record, res.filename);
                    } else if (isPendingRecordState(res.record?.state)) {
                        pendingCount++;
                        applyAssetRecord(entry, res.record, res.filename);
                    } else {
                        failCount++;
                        entry.failed = true;
                        entry.checkbox.checked = true;
                        renderRecordStatus(entry.statusBox, {
                            state: "failed",
                            message: res.error || res.record?.message || "图片上传失败",
                        }, { prefix: res.filename || entry.asset.filenameStem });
                    }
                });
                const parts = [`成功 ${okCount}`];
                if (skippedCount) parts.push(`跳过 ${skippedCount}`);
                if (pendingCount) parts.push(`待核验 ${pendingCount}`);
                parts.push(`失败 ${failCount}`);
                summaryStatus.replaceChildren(createPill(document, parts.join(" · "), failCount ? "jhs-pill--warn" : "jhs-pill--success"));
            } catch (error) {
                if (!isAlive() || opScope.disposed || opGen !== artworkGeneration || isAbortError(error)) return;
                onError?.("115 图片上传失败", error);
                const message = toErrorText(error);
                for (const entry of targets) {
                    entry.failed = true;
                    entry.checkbox.checked = true;
                    renderRecordStatus(entry.statusBox, { state: "failed", message }, { prefix: entry.asset.filenameStem });
                }
                summaryStatus.replaceChildren(createPill(document, message, "jhs-pill--danger"));
            } finally {
                opScope.dispose();
                activeUploadCount = Math.max(0, activeUploadCount - 1);
                syncTargetSwitchLock();
                release();
                if (isAlive()) syncControls(false);
            }
        }

        for (const asset of assets) {
            const card = document.createElement("div");
            card.className = "jhs-115-scrape__asset";
            card.dataset.jhsScrapeKind = asset.kind;

            const head = document.createElement("label");
            head.className = "jhs-115-scrape__asset-head";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = "jhs-checkbox";
            checkbox.checked = true;
            checkbox.addEventListener("change", () => syncControls(false));
            const title = document.createElement("span");
            title.textContent = ARTWORK_LABELS[/** @type {keyof typeof ARTWORK_LABELS} */ (asset.kind)] || asset.kind;
            head.append(checkbox, title);

            const prefixNote = document.createElement("p");
            prefixNote.className = "jhs-115-scrape__hint";
            prefixNote.textContent = `目标前缀：${asset.filenameStem}`;

            const thumbWrap = document.createElement("div");
            thumbWrap.className = "jhs-115-scrape__thumb-wrap";
            const safeUrl = validatePreviewUrl(asset.sourceUrl);
            if (safeUrl) {
                const img = document.createElement("img");
                img.className = "jhs-115-scrape__thumb";
                img.referrerPolicy = "no-referrer";
                img.loading = "lazy";
                img.alt = `${title.textContent} 预览`;
                roundScope.listen(img, "error", () => {
                    const fallback = document.createElement("span");
                    fallback.className = "jhs-115-scrape__hint";
                    fallback.textContent = "图片预览加载失败";
                    thumbWrap.replaceChildren(fallback);
                });
                img.src = safeUrl;
                thumbWrap.append(img);
            } else {
                const invalid = document.createElement("span");
                invalid.className = "jhs-115-scrape__hint";
                invalid.textContent = "图片链接未通过 HTTPS 安全校验";
                thumbWrap.append(invalid);
            }

            /** @type {HTMLSelectElement | null} */ let cropSelect = null;
            if (asset.kind === "poster") {
                const cropRow = document.createElement("div");
                cropRow.className = "jhs-115-scrape__field-row";
                const cropLabel = document.createElement("label");
                cropLabel.textContent = "海报裁切模式";
                cropSelect = document.createElement("select");
                cropSelect.className = "jhs-field jhs-select-source";
                cropSelect.setAttribute("aria-label", "海报裁切模式");
                for (const [value, text] of [["none", "不裁切（原图）"], ["right-half", "右半边 2:3 竖版裁切"]]) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = text;
                    cropSelect.append(option);
                }
                const initialCrop = asset.suggestedCrop === "right-half" ? "right-half" : "none";
                cropSelect.value = initialCrop;
                refreshSelect(cropSelect);
                thumbWrap.dataset.cropMode = initialCrop;
                const activeSelect = cropSelect;
                activeSelect.addEventListener("change", () => {
                    thumbWrap.dataset.cropMode = activeSelect.value;
                });
                cropRow.append(cropLabel, cropSelect);
                card.append(head, prefixNote, thumbWrap, cropRow);
            } else {
                card.append(head, prefixNote, thumbWrap);
            }

            const statusBox = document.createElement("div");
            statusBox.className = "jhs-115-scrape__status";
            statusBox.setAttribute("role", "status");
            statusBox.setAttribute("aria-live", "polite");
            statusBox.textContent = "未上传";
            card.append(statusBox);
            grid.append(card);

            artworkEntries.push({ asset, checkbox, cropSelect, statusBox, failed: false, settled: false });
        }

        const actions = document.createElement("div");
        actions.className = "jhs-115-scrape__actions";
        actions.append(uploadBtn, retryFailedBtn, summaryStatus);
        artworkSec.body.replaceChildren(grid, actions);
        syncControls(false);

        return (/** @type {string} */ kind, /** @type {any} */ record) => {
            const entry = artworkEntries.find(item => item.asset.kind === kind);
            if (!entry) return false;
            applyAssetRecord(entry, record, record?.filename);
            syncControls(false);
            return true;
        };
    }

    /**
     * Load existing pending durable records and attach them either to current ready sections or to the pending list.
     * @param {string} accountId
     * @param {string} carNum
     * @param {number} currentPlanGen
     * @param {LifecycleScope} roundScope
     * @param {{videoFileId?: string, applyNfoRecord?: ((record: any) => void) | null, applyArtworkRecord?: ((kind: string, record: any) => boolean) | null}} hooks
     */
    async function hydratePendingRecords(accountId, carNum, currentPlanGen, roundScope, hooks) {
        if (!accountId || !carNum) return;
        const [nfoList, artworkList] = await Promise.all([
            movieNfo?.listRecords ? movieNfo.listRecords({ accountId, carNum }).catch(() => []) : Promise.resolve([]),
            movieArtwork?.listRecords ? movieArtwork.listRecords({ accountId, carNum }).catch(() => []) : Promise.resolve([]),
        ]);
        if (scope.disposed || roundScope.disposed || currentPlanGen !== planGeneration) return;

        /** @type {Array<{service: any, record: any}>} */ const remaining = [];
        for (const record of nfoList || []) {
            if (!isPendingRecordState(record?.state)) continue;
            if (hooks.videoFileId && record.videoFileId === hooks.videoFileId && hooks.applyNfoRecord) {
                hooks.applyNfoRecord(record);
            } else {
                remaining.push({ service: movieNfo, record });
            }
        }
        for (const record of artworkList || []) {
            if (!isPendingRecordState(record?.state)) continue;
            if (hooks.videoFileId && record.videoFileId === hooks.videoFileId && hooks.applyArtworkRecord?.(record.kind, record)) {
                continue;
            }
            remaining.push({ service: movieArtwork, record });
        }

        if (!remaining.length) {
            pendingSec.section.hidden = true;
            pendingSec.body.replaceChildren();
            return;
        }

        const list = document.createElement("div");
        list.className = "jhs-115-scrape__pending-list";
        const isAlive = () => !scope.disposed && currentPlanGen === planGeneration;
        for (const item of remaining) {
            const row = document.createElement("div");
            row.className = "jhs-115-scrape__pending-row";
            const status = document.createElement("div");
            status.className = "jhs-115-scrape__status";
            const renderRow = (/** @type {any} */ rec) => {
                renderRecordStatus(status, rec, {
                    prefix: rec.filename || rec.kind,
                    onReconcile: (btn) => runReconcile(item.service, rec, btn, isAlive, renderRow, "115 未决记录核验失败", roundScope),
                });
            };
            renderRow(item.record);
            row.append(status);
            list.append(row);
        }
        pendingSec.section.hidden = false;
        pendingSec.body.replaceChildren(list);
    }

    /** @param {string} [nextSelectedFileId] */
    async function loadPlan(nextSelectedFileId = selectedFileId) {
        if (scope.disposed || activeUploadCount > 0) return;
        disposePreviewScope();
        const roundScope = createChildScope(scope, "115-scrape-preview");
        previewScope = roundScope;
        selectedFileId = nextSelectedFileId;
        const currentPlanGen = ++planGeneration;
        nfoGeneration++;
        artworkGeneration++;
        artworkEntries = [];
        targetSelectEl = null;

        setBanner("正在加载 115 匹配与影片元数据…", "jhs-pill--info");
        targetSec.badgeHost.replaceChildren();
        targetSec.body.setAttribute("aria-busy", "true");
        const loadingHint = document.createElement("p");
        loadingHint.className = "jhs-115-scrape__hint";
        loadingHint.textContent = "正在核对 115 视频文件并补全元数据…";
        targetSec.body.replaceChildren(loadingHint);
        pendingSec.section.hidden = true;
        nfoSec.section.hidden = true;
        artworkSec.section.hidden = true;

        const input = { movie, pageMetadata, ...(selectedFileId != null ? { selectedFileId } : {}), scope: roundScope };
        /** @type {any} */ let nfoPlan = null;
        /** @type {unknown} */ let nfoError = null;
        /** @type {any} */ let artworkPlan = null;
        /** @type {unknown} */ let artworkError = null;

        if (movieScrape?.preparePreview) {
            try {
                const preview = await movieScrape.preparePreview(input);
                if (scope.disposed || roundScope.disposed || currentPlanGen !== planGeneration) return;
                targetSec.body.removeAttribute("aria-busy");
                nfoPlan = preview?.nfoPlan ?? null;
                artworkPlan = preview?.artworkPlan ?? null;
                nfoError = preview?.nfoError ?? null;
                artworkError = preview?.artworkError ?? null;
            } catch (error) {
                if (scope.disposed || roundScope.disposed || currentPlanGen !== planGeneration || isAbortError(error)) return;
                targetSec.body.removeAttribute("aria-busy");
                setBanner("准备刮削计划失败", "jhs-pill--danger");
                const errText = document.createElement("p");
                errText.className = "jhs-115-scrape__hint";
                errText.textContent = toErrorText(error);
                const retry = createButton(document, "重试", "jhs-btn jhs-btn--secondary", () => void loadPlan(selectedFileId));
                targetSec.body.replaceChildren(errText, retry);
                onError?.("115 整理刮削加载失败", error);
                return;
            }
        } else {
            const [nfoOutcome, artworkOutcome] = await Promise.allSettled([
                movieNfo ? movieNfo.preparePlan(input) : Promise.resolve(null),
                movieArtwork ? movieArtwork.preparePlan(input) : Promise.resolve(null),
            ]);
            if (scope.disposed || roundScope.disposed || currentPlanGen !== planGeneration) return;
            targetSec.body.removeAttribute("aria-busy");

            nfoPlan = nfoOutcome.status === "fulfilled" ? nfoOutcome.value : null;
            nfoError = nfoOutcome.status === "rejected" ? nfoOutcome.reason : null;
            artworkPlan = artworkOutcome.status === "fulfilled" ? artworkOutcome.value : null;
            artworkError = artworkOutcome.status === "rejected" ? artworkOutcome.reason : null;
        }

        const candidates = artworkPlan?.candidates?.length ? artworkPlan.candidates
            : nfoPlan?.candidates?.length ? nfoPlan.candidates : null;
        if (candidates) knownCandidates = candidates;

        const hasReady = nfoPlan?.status === "ready" || artworkPlan?.status === "ready";
        const needsSelectionPlan = nfoPlan?.status === "needs-selection" ? nfoPlan
            : artworkPlan?.status === "needs-selection" ? artworkPlan : null;

        if (!hasReady && needsSelectionPlan) {
            setBanner("需要显式选择目标视频文件", "jhs-pill--warn");
            targetSec.badgeHost.replaceChildren(createPill(document, needsSelectionPlan.reason || "多文件待确认", "jhs-pill--warn"));
            const reasonHint = document.createElement("p");
            reasonHint.className = "jhs-115-scrape__hint";
            reasonHint.textContent = `${needsSelectionPlan.reason || "存在多个匹配视频"}：请显式选择需要整理刮削的视频文件（不会自动默认替您上传）。`;
            const selector = buildCandidateSelect(knownCandidates, undefined, "目标 115 视频文件");
            targetSec.body.replaceChildren(reasonHint, selector);
            void hydratePendingRecords(needsSelectionPlan.accountId, needsSelectionPlan.metadata?.carNum || movie.carNum, currentPlanGen, roundScope, {});
            return;
        }

        if (!hasReady) {
            const primaryError = nfoError || artworkError || new Error("暂无可用的 115 刮削服务");
            setBanner("准备刮削计划失败", "jhs-pill--danger");
            const errText = document.createElement("p");
            errText.className = "jhs-115-scrape__hint";
            errText.textContent = toErrorText(primaryError);
            const retry = createButton(document, "重试", "jhs-btn jhs-btn--secondary", () => void loadPlan(selectedFileId));
            targetSec.body.replaceChildren(errText, retry);
            onError?.("115 整理刮削加载失败", primaryError);
            return;
        }

        if (nfoPlan?.status === "ready" && artworkPlan?.status === "ready"
            && !sameExpectedTarget(toExpectedTarget(nfoPlan), toExpectedTarget(artworkPlan))) {
            const mismatchError = new Error("NFO 与图片计划指向的目标视频不一致，请重新预览");
            setBanner("目标视频不一致，已停止操作", "jhs-pill--danger");
            const errText = document.createElement("p");
            errText.className = "jhs-115-scrape__hint";
            errText.textContent = mismatchError.message;
            const retry = createButton(document, "重新预览", "jhs-btn jhs-btn--secondary", () => void loadPlan(selectedFileId));
            targetSec.body.replaceChildren(errText, retry);
            onError?.("115 整理刮削目标不一致", mismatchError);
            return;
        }

        const readyPlan = nfoPlan?.status === "ready" ? nfoPlan : artworkPlan;
        const expectedTarget = toExpectedTarget(readyPlan);
        const videoFile = readyPlan.videoFile;
        selectedFileId = expectedTarget.fileId;
        const folderId = expectedTarget.folderId;
        const accountId = expectedTarget.accountId;
        const carNum = readyPlan.metadata?.carNum || movie.carNum;

        setBanner("已就绪：可分别预览并上传 NFO 与图片", "jhs-pill--success");
        targetSec.badgeHost.replaceChildren(createPill(document, `目录 ${folderId}`, "jhs-pill--info"));

        const targetInfo = document.createElement("p");
        targetInfo.className = "jhs-115-scrape__hint";
        targetInfo.textContent = `当前视频：${videoFile.name} · 目录 ID：${folderId}`;
        if (knownCandidates.length > 1) {
            targetSec.body.replaceChildren(targetInfo, buildCandidateSelect(knownCandidates, videoFile.fileId, "切换目标视频文件"));
        } else {
            targetSec.body.replaceChildren(targetInfo);
        }

        const applyNfoRecord = renderNfoSection(nfoPlan, nfoError, currentPlanGen, expectedTarget, roundScope);
        const applyArtworkRecord = renderArtworkSection(artworkPlan, artworkError, currentPlanGen, expectedTarget, roundScope);

        void hydratePendingRecords(accountId, carNum, currentPlanGen, roundScope, {
            videoFileId: videoFile.fileId,
            applyNfoRecord,
            applyArtworkRecord,
        });
    }

    void loadPlan(undefined);
    return { root, loadPlan };
}
