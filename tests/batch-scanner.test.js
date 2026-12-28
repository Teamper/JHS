// @vitest-environment jsdom
import jquery from "jquery";
import { beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => { globalThis.$ = jquery; });
import { scanAllPages } from "../src/features/list/batch-scanner.js";
import { createListEvaluationContext, evaluateListItem } from "../src/features/list/list-evaluator.js";

function pageDom(body) {
    const dom = new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");
    return jquery(dom);
}

function makeContext(cars) {
    const carMap = new Map(Object.entries(cars).map(([carNum, stateFlags]) => [carNum, { stateFlags }]));
    return createListEvaluationContext({ carMap, titleKeywords: [ "禁" ] });
}

describe("cross-page batch scanner", () => {
    it("keeps ranking and external-catalog batches on their loaded page", async () => {
        const page = pageDom('<div class="item" data-id="R-001"></div><a class="next" href="/rankings/top?page=2"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="R-002"></div>');
        const records = await scanAllPages({
            startDom: page, itemSelector: ".item", nextPageSelector: ".next", maxPages: 1,
            fetchHtml, parseItem: item => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }), pageDelayMs: 0,
        });
        expect(records.map(item => item.carNum)).toEqual(["R-001"]);
        expect(fetchHtml).not.toHaveBeenCalled();
    });

    it("collects only records matching the current filter across all pages", async () => {
        const page1 = pageDom('<div class="item" data-id="A-001"></div><div class="item" data-id="A-002"></div><a class="next" href="/p2"></a>');
        const page2Html = '<div class="item" data-id="A-003"></div><div class="item" data-id="A-004"></div><a class="next" href="/p3"></a>';
        const page3Html = '<div class="item" data-id="A-005"></div>';
        const fetchHtml = vi.fn(async (url) => url === "/p2" ? page2Html : page3Html);
        const context = makeContext({ "A-002": { favorite: true }, "A-004": { favorite: true } });
        const records = await scanAllPages({
            startDom: page1,
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "favorite" }),
            pageDelayMs: 0,
        });
        expect(fetchHtml).toHaveBeenCalledTimes(2);
        expect(records.map((item) => item.carNum)).toEqual([ "A-002", "A-004" ]);
    });

    it("treats all as the true full set including hard-hidden records", async () => {
        const page1 = pageDom('<div class="item" data-id="B-001"></div><div class="item" data-id="B-002"></div>');
        const context = makeContext({ "B-001": { blocked: true } });
        const records = await scanAllPages({
            startDom: page1, itemSelector: ".item", nextPageSelector: ".next",
            fetchHtml: vi.fn(), parseItem: (item) => ({ carNum: item.attr("data-id"), title: "禁播合集" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "all" }),
            pageDelayMs: 0,
        });
        expect(records.map((item) => item.carNum)).toEqual([ "B-001", "B-002" ]);
    });

    it("deduplicates repeated car numbers across pages", async () => {
        const page1 = pageDom('<div class="item" data-id="C-001"></div><a class="next" href="/p2"></a>');
        const context = makeContext({ "C-001": {} });
        const records = await scanAllPages({
            startDom: page1, itemSelector: ".item", nextPageSelector: ".next",
            fetchHtml: async () => '<div class="item" data-id="C-001"></div>', parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "waitCheck" }),
            pageDelayMs: 0,
        });
        expect(records).toHaveLength(1);
    });

    it("stops on cancellation and reports progress", async () => {
        const page1 = pageDom('<div class="item" data-id="D-001"></div><a class="next" href="/p2"></a>');
        let cancelled = false;
        const context = makeContext({ "D-001": {}, "D-002": {} });
        const progress = vi.fn();
        const records = await scanAllPages({
            startDom: page1, itemSelector: ".item", nextPageSelector: ".next",
            fetchHtml: async () => '<div class="item" data-id="D-002"></div>', parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "waitCheck" }),
            isCancelled: () => cancelled,
            onProgress: progress,
            pageDelayMs: 0,
        });
        expect(records).toHaveLength(2);
        cancelled = true;
        const cancelledRecords = await scanAllPages({
            startDom: page1, itemSelector: ".item", nextPageSelector: ".next",
            fetchHtml: vi.fn(), parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }),
            isCancelled: () => cancelled,
            pageDelayMs: 0,
        });
        expect(cancelledRecords).toHaveLength(0);
        expect(progress).toHaveBeenCalled();
    });

    it("starts from the first page even when the user is on a later page", async () => {
        const currentPage = pageDom('<div class="item" data-id="P3-01"></div><a class="next" href="/p4"></a>');
        const firstPageHtml = '<div class="item" data-id="P1-01"></div><a class="next" href="/p2"></a>';
        const page2Html = '<div class="item" data-id="P2-01"></div><a class="next" href="/p3"></a>';
        const page3Html = '<div class="item" data-id="P3-01"></div><a class="next" href="/p4"></a>';
        const page4Html = '<div class="item" data-id="P4-01"></div><a class="next" href="/p5"></a>';
        const page5Html = '<div class="item" data-id="P5-01"></div>';
        const fetchHtml = vi.fn(async (url) => ({ "/page/1": firstPageHtml, "/p2": page2Html, "/p3": page3Html, "/p4": page4Html, "/p5": page5Html }[url]));
        const context = makeContext({});
        const records = await scanAllPages({
            startDom: currentPage,
            currentUrl: "/page/3",
            firstPageUrl: "/page/1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "waitCheck" }),
            pageDelayMs: 0,
        });
        expect(fetchHtml.mock.calls.map((call) => call[0])).toEqual([ "/page/1", "/p2", "/p3", "/p4", "/p5" ]);
        expect(records.map((item) => item.carNum)).toEqual([ "P1-01", "P2-01", "P3-01", "P4-01", "P5-01" ]);
    });

    it("reuses the current DOM when already on the first page", async () => {
        const page1 = pageDom('<div class="item" data-id="A-001"></div><a class="next" href="/p2"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="A-002"></div>');
        const context = makeContext({});
        const records = await scanAllPages({
            startDom: page1,
            currentUrl: "/page/1",
            firstPageUrl: "/page/1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: (item) => evaluateListItem({ carNum: item.carNum, title: item.title }, context, { filter: "waitCheck" }),
            pageDelayMs: 0,
        });
        expect(fetchHtml).toHaveBeenCalledTimes(1);
        expect(records.map((item) => item.carNum)).toEqual([ "A-001", "A-002" ]);
        expect(records.completed).toBe(true);
        expect(records.truncated).toBe(false);
        expect(records.reason).toBe("end");
        expect(records.nextUrl).toBeNull();
        expect(records.items).toBe(records);
    });

    it("stops immediately when nextUrl loops back to a visited normalized URL", async () => {
        const page1 = pageDom('<div class="item" data-id="L-001"></div><a class="next" href="https://javdb.com/search?q=x&page=1#top"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="L-002"></div>');
        const result = await scanAllPages({
            startDom: page1,
            currentUrl: "https://javdb.com/search?q=x&page=1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }),
            pageDelayMs: 0,
        });
        expect(fetchHtml).not.toHaveBeenCalled();
        expect(result.map((item) => item.carNum)).toEqual(["L-001"]);
        expect(result.completed).toBe(false);
        expect(result.truncated).toBe(true);
        expect(result.reason).toBe("loop-url");
        expect(result.pagesScanned).toBe(1);
    });

    it("stops on a multi-hop URL loop instead of spinning until maxPages", async () => {
        const page1 = pageDom('<div class="item" data-id="M-001"></div><a class="next" href="/search?page=2"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="M-002"></div><a class="next" href="/search?page=1"></a>');
        const result = await scanAllPages({
            startDom: page1,
            currentUrl: "https://javdb.com/search?page=1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }),
            pageDelayMs: 0,
            maxPages: 200,
        });
        expect(fetchHtml).toHaveBeenCalledTimes(1);
        expect(result.items.map((item) => item.carNum)).toEqual(["M-001", "M-002"]);
        expect(result.completed).toBe(false);
        expect(result.truncated).toBe(true);
        expect(result.reason).toBe("loop-url");
        expect(result.nextUrl).toBe("/search?page=1");
    });

    it("stops immediately when a subsequent page repeats the same content fingerprint", async () => {
        const page1 = pageDom('<div class="item" data-id="S-001"></div><div class="item" data-id="S-002"></div><a class="next" href="/search?page=2"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="S-001"></div><div class="item" data-id="S-002"></div><a class="next" href="/search?page=3"></a>');
        const result = await scanAllPages({
            startDom: page1,
            currentUrl: "https://javdb.com/search?page=1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }),
            pageDelayMs: 0,
            maxPages: 200,
        });
        expect(fetchHtml).toHaveBeenCalledTimes(1);
        expect(result.map((item) => item.carNum)).toEqual(["S-001", "S-002"]);
        expect(result.completed).toBe(false);
        expect(result.truncated).toBe(true);
        expect(result.reason).toBe("no-progress");
        expect(result.nextUrl).toBe("/search?page=3");
    });

    it("reports max-pages truncation when more pages remain", async () => {
        const page1 = pageDom('<div class="item" data-id="P-001"></div><a class="next" href="/p2"></a>');
        const fetchHtml = vi.fn(async () => '<div class="item" data-id="P-002"></div><a class="next" href="/p3"></a>');
        const result = await scanAllPages({
            startDom: page1,
            currentUrl: "https://javdb.com/p1",
            itemSelector: ".item",
            nextPageSelector: ".next",
            fetchHtml,
            parseItem: (item) => ({ carNum: item.attr("data-id"), title: "" }),
            evaluate: () => ({ matchesCurrentFilter: true }),
            pageDelayMs: 0,
            maxPages: 2,
        });
        expect(fetchHtml).toHaveBeenCalledTimes(1);
        expect(result.completed).toBe(false);
        expect(result.truncated).toBe(true);
        expect(result.reason).toBe("max-pages");
        expect(result.nextUrl).toBe("/p3");
        expect(result.pagesScanned).toBe(2);
    });
});
