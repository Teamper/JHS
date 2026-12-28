// @ts-check

import { isSamePageUrl } from "./batch-scope.js";

/**
 * 规范化分页 URL 用于环路检测（去除 hash 与尾部多余斜杠）。
 * @param {string | null | undefined} rawUrl
 * @param {string | null | undefined} [baseUrl]
 * @returns {string | null}
 */
function normalizePageUrl(rawUrl, baseUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed, baseUrl || undefined);
        parsed.hash = "";
        if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
        return parsed.href;
    } catch {
        const withoutHash = trimmed.split("#")[0];
        const [path, query] = withoutHash.split("?");
        const normalizedPath = path.length > 1 ? (path.replace(/\/+$/, "") || "/") : path;
        return query !== undefined ? `${normalizedPath}?${query}` : normalizedPath;
    }
}

/**
 * 为返回值附加结构化分页元数据，同时保持数组形态兼容旧调用方。
 * @param {Array<Record<string, any>>} records
 * @param {{completed: boolean, truncated: boolean, reason: string, nextUrl: string | null, pagesScanned: number}} meta
 * @returns {Array<Record<string, any>> & {items: Array<Record<string, any>>, completed: boolean, truncated: boolean, reason: string, nextUrl: string | null, pagesScanned: number}}
 */
function createScanResult(records, meta) {
    return /** @type {any} */ (Object.defineProperties(records, {
        items: { value: records, enumerable: false },
        completed: { value: meta.completed, enumerable: false },
        truncated: { value: meta.truncated, enumerable: false },
        reason: { value: meta.reason, enumerable: false },
        nextUrl: { value: meta.nextUrl, enumerable: false },
        pagesScanned: { value: meta.pagesScanned, enumerable: false },
    }));
}

/**
 * 跨分页批量扫描器（纯协调逻辑，可单测）：
 * 总是从当前搜索条件的第一页开始逐页解析（firstPageUrl 与当前页不同时先请求第一页），
 * 维护规范化分页 URL 集合与页面内容指纹以防止死循环与无进展重复扫描，
 * 使用调用方注入的 ListEvaluator 判定，
 * 只收集 matchesCurrentFilter === true 的记录并按番号去重。
 */

/** @param {any} options */
export async function scanAllPages({
    startDom,
    resolvePage = null,
    itemSelector,
    nextPageSelector,
    fetchHtml,
    parseItem,
    evaluate,
    isCancelled = () => false,
    onProgress = () => {},
    pageDelayMs = 500,
    maxPages = 200,
    currentUrl = null,
    firstPageUrl = null,
}) {
    /** @type {Array<Record<string, any>>} */
    const records = [];
    const seen = new Set();
    const visitedUrls = new Set();
    const seenFingerprints = new Set();
    let dom = startDom, page = 1, scanned = 0, pagesScanned = 0;
    let activeUrl = normalizePageUrl(currentUrl);
    let completed = true, truncated = false, reason = "end";
    /** @type {string | null} */
    let lastNextUrl = null;

    if (firstPageUrl && currentUrl && !isSamePageUrl(firstPageUrl, currentUrl)) {
        if (isCancelled()) return createScanResult(records, { completed: false, truncated: true, reason: "cancelled", nextUrl: firstPageUrl, pagesScanned: 0 });
        const normalizedFirst = normalizePageUrl(firstPageUrl, currentUrl);
        if (normalizedFirst) visitedUrls.add(normalizedFirst);
        activeUrl = normalizedFirst;
        const html = await fetchHtml(firstPageUrl);
        if (isCancelled()) return createScanResult(records, { completed: false, truncated: true, reason: "cancelled", nextUrl: null, pagesScanned: 0 });
        const parsed = new DOMParser().parseFromString(html, "text/html");
        dom = $(parsed);
    } else if (activeUrl) {
        visitedUrls.add(activeUrl);
    } else if (firstPageUrl) {
        const normalizedFirst = normalizePageUrl(firstPageUrl);
        if (normalizedFirst) visitedUrls.add(normalizedFirst);
        activeUrl = normalizedFirst;
    }

    while (dom && dom.length) {
        if (isCancelled()) {
            completed = false;
            truncated = true;
            reason = "cancelled";
            break;
        }
        onProgress({ page, scanned, matched: records.length });
        const resolved = resolvePage?.(dom);
        const items = resolved ? resolved.items : dom.find(itemSelector).toArray();
        /** @type {string[]} */
        const pageCarNums = [];
        let cancelledMidPage = false;
        for (const element of items) {
            if (isCancelled()) {
                cancelledMidPage = true;
                break;
            }
            let item = null;
            try { item = parseItem($(element)); } catch { continue; }
            if (!item?.carNum) continue;
            pageCarNums.push(item.carNum);
            scanned++;
            const evaluated = evaluate(item);
            if (evaluated?.matchesCurrentFilter && !seen.has(item.carNum)) {
                seen.add(item.carNum);
                records.push({ ...item, flags: evaluated.flags, visibilityReasons: evaluated.visibilityReasons, hardHidden: evaluated.hardHidden });
            }
        }
        pagesScanned = page;
        if (cancelledMidPage) {
            completed = false;
            truncated = true;
            reason = "cancelled";
            break;
        }
        const rawNextUrl = resolved ? resolved.nextUrl : dom.find(nextPageSelector).attr("href");
        const nextUrl = rawNextUrl ? String(rawNextUrl) : null;
        lastNextUrl = nextUrl;

        const fingerprint = pageCarNums.length ? `cars:${pageCarNums.join("\n")}` : `empty:${items.length}`;
        if (page > 1 && seenFingerprints.has(fingerprint)) {
            completed = false;
            truncated = true;
            reason = "no-progress";
            break;
        }
        seenFingerprints.add(fingerprint);

        if (!nextUrl) {
            lastNextUrl = null;
            break;
        }
        const normalizedNext = normalizePageUrl(nextUrl, activeUrl || currentUrl || firstPageUrl || undefined);
        if (normalizedNext && visitedUrls.has(normalizedNext)) {
            completed = false;
            truncated = true;
            reason = "loop-url";
            break;
        }
        if (isCancelled()) {
            completed = false;
            truncated = true;
            reason = "cancelled";
            break;
        }
        if (page >= maxPages) {
            completed = false;
            truncated = true;
            reason = "max-pages";
            break;
        }
        if (pageDelayMs) await new Promise((resolve) => setTimeout(resolve, pageDelayMs));
        if (isCancelled()) {
            completed = false;
            truncated = true;
            reason = "cancelled";
            break;
        }
        if (normalizedNext) visitedUrls.add(normalizedNext);
        activeUrl = normalizedNext;
        const html = await fetchHtml(nextUrl);
        if (isCancelled()) {
            completed = false;
            truncated = true;
            reason = "cancelled";
            break;
        }
        const parsed = new DOMParser().parseFromString(html, "text/html");
        dom = $(parsed);
        page++;
    }
    return createScanResult(records, { completed, truncated, reason, nextUrl: lastNextUrl, pagesScanned });
}
