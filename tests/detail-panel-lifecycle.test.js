import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RelatedPanel } from "../src/ui/detail/related-panel.js";
import { ReviewPanel } from "../src/ui/detail/review-panel.js";

afterEach(() => vi.unstubAllGlobals());

function loadPanels({ settings = { enableLoadReview: "yes", enableLoadRelated: "yes", enableTitleSelectFilter: "yes" } } = {}) {
    const dom = new JSDOM('<div id="review-a"></div><div id="review-b"></div><div id="related-a"></div><div id="related-b"></div>', { url: "https://javdb.com/v/a" }), $ = jqueryFactory(dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    const reviewFetch = vi.fn(async movieRef => [{ author: movieRef.movieId, score: 1, createdAt: "2026-08-22", likes: 0, content: "ok" }]);
    const relatedFetch = vi.fn(async movieRef => [{ id: movieRef.movieId, name: movieRef.movieId, movieCount: 1, collectionCount: 0, viewCount: 0, createdAt: "today" }]);
    const reviewKeywords = [];
    const runtimeServices = { review: { list: reviewFetch }, related: { list: relatedFetch }, settings: { snapshot: () => settings, set: vi.fn(async (name, value) => settings[name] = value) }, keywordRules: { getReviewKeywords: vi.fn(async () => reviewKeywords), addReviewKeyword: vi.fn(async value => { reviewKeywords.push(value); }) }, scope: async () => null };
    const Review = new ReviewPanel({
        review: runtimeServices.review, settings: runtimeServices.settings, keywordRules: runtimeServices.keywordRules,
        scope: runtimeServices.scope, jquery: $, document: dom.window.document, window: dom.window,
        ui: { formatDate: value => value, confirm: (_event, _message, callback) => callback() },
    });
    const Related = new RelatedPanel({
        related: runtimeServices.related, settings: runtimeServices.settings, scope: runtimeServices.scope,
        jquery: $, formatDate: value => value, document: dom.window.document,
    });
    return { $, Review, Related, reviewFetch, relatedFetch, keywordRules: runtimeServices.keywordRules, window: dom.window };
}

describe("detail panel instance lifecycle", () => {
  it("loads reviews by default when the preference was never saved", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels({ settings: {} });
        const panel = await plugin.show("A", $("#review-a"));
        expect(reviewFetch).toHaveBeenCalledOnce();
        expect(panel.find(".jhs-review-toggle").attr("aria-expanded")).toBe("true");
    });

    it("uses web pagination and skips a shifted review between batches", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels({ settings: { reviewCount: 10 } });
        const first = { id: "r1", content: "one" };
        reviewFetch.mockResolvedValueOnce(Object.assign([first], { hasNext: true }))
            .mockResolvedValueOnce(Object.assign([first, { id: "r2", content: "two" }], { hasNext: false }));
        const panel = await plugin.show("A", $("#review-a"));
        panel.find(".jhs-review-load-more").trigger("click");
        await vi.waitFor(() => expect(panel.find(".jhs-review-item")).toHaveLength(2));
        expect(panel.find(".jhs-review-load-more")).toHaveLength(0);
        expect(panel.find(".jhs-review-floor").text()).toBe("#1楼#2楼");
    });

    it("shows page one while page two is pending, then retries only page two", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels({ settings: { reviewCount: 30 } });
        let fail;
        reviewFetch.mockResolvedValueOnce(Object.assign([{ id: "r1", content: "first" }], { hasNext: true }))
            .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
            .mockResolvedValueOnce(Object.assign([{ id: "r2", content: "second" }], { hasNext: true }));
        const shown = plugin.show("A", $("#review-a"));
        await vi.waitFor(() => expect(reviewFetch).toHaveBeenCalledTimes(2));
        expect($(".jhs-review-content").text()).toBe("first");
        fail(new Error("simulated network failure"));
        await shown;
        expect($(".jhs-review-content").text()).toBe("first");
        const retry = $(".jhs-review-footer button");
        expect(retry.text()).toBe("重试");
        retry.trigger("click").trigger("click");
        await vi.waitFor(() => expect($(".jhs-review-content")).toHaveLength(2));
        expect(reviewFetch.mock.calls.map(([, options]) => options.page)).toEqual([1, 2, 2]);
        expect($(".jhs-review-floor").text()).toBe("#1楼#2楼");
        expect($(".jhs-review-load-more")).toHaveLength(1);
    });

    it("discards a cancelled second page and continues from the same page after reopening", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels();
        let finish;
        reviewFetch.mockResolvedValueOnce(Object.assign([{ id: "r1", content: "first" }], { hasNext: true }))
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValueOnce(Object.assign([{ id: "r2", content: "current" }], { hasNext: false }));
        const shown = plugin.show("A", $("#review-a"));
        await vi.waitFor(() => expect(reviewFetch).toHaveBeenCalledTimes(2));
        $(".jhs-review-toggle").trigger("click");
        expect(reviewFetch.mock.calls[1][1].scope.signal.aborted).toBe(true);
        $(".jhs-review-toggle").trigger("click");
        $(".jhs-review-load-more").trigger("click");
        await vi.waitFor(() => expect($(".jhs-review-content").text()).toBe("firstcurrent"));
        finish([{ content: "stale" }]);
        await shown;
        expect($(".jhs-review-content").text()).toBe("firstcurrent");
        expect(reviewFetch.mock.calls.map(([, options]) => options.page)).toEqual([1, 2, 2]);
    });

    it("keeps reviews closed when explicitly disabled", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels({ settings: { enableLoadReview: "no" } });
        const panel = await plugin.show("A", $("#review-a"));
        expect(reviewFetch).not.toHaveBeenCalled();
        expect(panel.find(".jhs-review-toggle").attr("aria-expanded")).toBe("false");
    });

    it("keeps review floor, loading state, and panel ownership per target", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels();
        const panelA = await plugin.show("A", $("#review-a")), panelB = await plugin.show("B", $("#review-b"));
        expect(panelA[0]).not.toBe(panelB[0]);
        expect(panelA.find(".jhs-review-floor").text()).toBe("#1楼");
        expect(panelB.find(".jhs-review-floor").text()).toBe("#1楼");
        expect((await plugin.show("A", $("#review-a")))[0]).toBe(panelA[0]);
        expect(reviewFetch).toHaveBeenCalledTimes(2);
        expect($("[id]").map(((index, item) => item.id)).get()).toEqual([ "review-a", "review-b", "related-a", "related-b" ]);
    });

    it("keeps related numbering and duplicate suppression per target", async () => {
        const { $, Related: plugin, relatedFetch } = loadPanels();
        const panelA = await plugin.show($("#related-a"), "A"), panelB = await plugin.show($("#related-b"), "B");
        expect(panelA[0]).not.toBe(panelB[0]);
        expect(panelA.find(".jhs-related-index").text()).toBe("#1");
        expect(panelB.find(".jhs-related-index").text()).toBe("#1");
        expect((await plugin.show($("#related-a"), "A"))[0]).toBe(panelA[0]);
        expect(relatedFetch).toHaveBeenCalledTimes(2);
    });

    it("binds the review context-menu handler exactly once across multiple panels", async () => {
        const { $, Review: plugin, keywordRules, window } = loadPanels();
        await plugin.show("A", $("#review-a")), await plugin.show("B", $("#review-b"));
        window.getSelection = () => ({ anchorNode: $("#review-a .review-content")[0], toString: () => "keyword" });
        $("#review-a .review-content").trigger("contextmenu");
        await vi.waitFor((() => expect(keywordRules.addReviewKeyword).toHaveBeenCalledOnce()));
    });

    it("adopts owned workspace headers and does not prefetch the second review page", async () => {
        const { $, Review: plugin, reviewFetch } = loadPanels();
        const section = $('<section><header><div data-jhs-section-actions="reviews"></div></header><div id="owned-reviews"></div></section>').appendTo("body");
        reviewFetch.mockResolvedValueOnce(Array.from({ length: 20 }, ((_, index) => ({ author: String(index), score: 1, createdAt: "2026", likes: 0, content: "ok" }))));
        const panel = await plugin.show("owned", section.find("#owned-reviews"), { ownedSection: section, isActive: () => true });
        expect(panel.children(".jhs-panel-header")).toHaveLength(0), expect(section.find('> header [data-jhs-section-actions="reviews"] .jhs-review-toggle')).toHaveLength(1);
        expect(reviewFetch).toHaveBeenCalledTimes(1), expect(panel.find(".jhs-review-load-more")).toHaveLength(1);
    });
});
