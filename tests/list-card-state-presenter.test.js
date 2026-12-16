import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { ListCardStatePresenter } from "../src/features/list/list-card-state-presenter.js";
import { createListEvaluationContext } from "../src/features/list/list-evaluator.js";

function createHarness(site, html, readCardIdentity = () => ({ carNum: "ABC-123", title: "ABC title" }), yieldFrame) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: `https://${site}.com/` });
    const adapter = site === "javdb"
        ? new JavDbHostAdapter(dom.window.document, dom.window.location)
        : new JavBusHostAdapter(dom.window.document, dom.window.location);
    return { dom, adapter, presenter: new ListCardStatePresenter({ hostAdapter: adapter, document: dom.window.document, readCardIdentity, yieldFrame }) };
}

const evaluation = (overrides = {}) => ({
    flags: { blocked: true, favorite: true, downloaded: false, watched: false },
    visibilityReasons: { keyword: true, actorBlacklist: true, actressBlacklist: false },
    recent: true,
    hardHidden: true,
    ...overrides,
});

describe("ListCardStatePresenter", () => {
    it("collects explicit cards without resolving the page boundary", () => {
        const { dom, adapter, presenter } = createHarness("javdb", '<div class="movie-list"><article class="item"></article></div>');
        const resolve = vi.spyOn(adapter, "getLiveListSelectors");
        const item = dom.window.document.querySelector(".item");
        presenter.updateSummary(item, evaluation());
        expect(presenter.collectSummary([]).total).toBe(0);
        expect(presenter.getSummary().total).toBe(1);
        expect(resolve).not.toHaveBeenCalled();
        dom.window.close();
    });
    afterEach(() => vi.unstubAllGlobals());
    it("opens text-only rule reasons outside the host link and cleans up when the card is redrawn", () => {
        const { dom, presenter } = createHarness("javdb", '<div class="movie-list"><article class="item"><a href="/v/test">详情</a><div class="tags"></div></article></div>');
        const item = dom.window.document.querySelector(".item"), context = { titleKeywords: ["ABC"], actorCarNumToNameMap: new Map([["ABC-123", "<img src=x>"]]), actressCarNumToNameMap: new Map() };
        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC", evaluation: evaluation(), context });
        const trigger = item.querySelector(".jhs-card-reason"); expect(trigger.closest("a")).toBeNull(); trigger.click();
        const panel = dom.window.document.querySelector('[role="dialog"]'); expect(panel.textContent).toContain("<img src=x>"); expect(panel.querySelector("img")).toBeNull();
        expect(trigger.getAttribute("aria-expanded")).toBe("true");
        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC", evaluation: evaluation({ flags: {}, visibilityReasons: {} }), context });
        expect(dom.window.document.querySelector('[role="dialog"]')).toBeNull(); expect(item.querySelector(".jhs-card-reason")).toBeNull(); presenter.dispose(); dom.window.close();
    });

    it("keeps JavDB badge placement, state attributes, and renders external names as text", () => {
        const { dom, adapter, presenter } = createHarness("javdb", '<div class="movie-list"><article class="item"><div class="tags"></div></article></div>');
        const item = dom.window.document.querySelector(".item"), externalName = '<img src=x onerror="alert(1)">';
        const context = {
            titleKeywords: ["ABC"], actorCarNumToNameMap: new Map([["ABC-123", externalName]]), actressCarNumToNameMap: new Map(),
        };

        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC title", evaluation: evaluation(), context, tagPosition: "leftTop" });

        expect(item.dataset.jhsFlags).toBe(JSON.stringify(evaluation().flags));
        expect(item.dataset.jhsVisibility).toBe(JSON.stringify(evaluation().visibilityReasons));
        expect(item.dataset.jhsRecent).toBe("yes");
        expect(item.dataset.jhsTagPosition).toBe("leftTop");
        const badges = [...item.querySelectorAll(".jhs-status-tags .status-tag")];
        expect(badges.map((badge) => badge.textContent)).toEqual(["已屏蔽", "已收藏", "关键词屏蔽", "男演员屏蔽"]);
        expect(badges[3].dataset.tip).toBe(externalName);
        expect(item.querySelector(".jhs-status-tags img")).toBeNull();
        expect(item.querySelector(".jhs-status-tags").classList.contains("jhs-status-tags--left")).toBe(true);
        expect(item.querySelector(".jhs-badge").classList.contains("jhs-badge--success")).toBe(true);

        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC title", evaluation: evaluation(), context, tagPosition: "leftTop" });
        expect(item.querySelectorAll(".jhs-status-tags")).toHaveLength(1);
        expect(adapter.site).toBe("javdb");
    });

    it("uses the JavBus tag host and its neutral badge treatment", () => {
        const { dom, presenter } = createHarness("javbus", '<div class="masonry"><article class="item"><div class="item-tag"></div></article></div>');
        const item = dom.window.document.querySelector(".item");
        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC", evaluation: evaluation(), context: { titleKeywords: [], actorCarNumToNameMap: new Map(), actressCarNumToNameMap: new Map() } });

        expect(item.querySelector(".item-tag > .jhs-status-tags")).not.toBeNull();
        expect(item.querySelector(".jhs-badge").classList.contains("jhs-badge--neutral")).toBe(true);
    });

    it("evaluates the card batch in the Feature and returns only visible cards", async () => {
        const { dom, presenter } = createHarness("javdb", '<div class="movie-list"><article id="hidden" class="item"><div class="tags"></div></article><article id="visible" class="item"><div class="tags"></div></article></div>',
            (item) => ({ carNum: item.id === "hidden" ? "ABC-001" : "ABC-002", title: item.id }));
        const context = createListEvaluationContext({ carMap: new Map([["ABC-001", { stateFlags: { blocked: true } }]]) });
        const items = [...dom.window.document.querySelectorAll(".item")];
        const visible = await presenter.processItems(items, { context, filter: "waitCheck", isCurrent: () => true });

        expect(visible).toEqual([items[1]]);
        expect(items[0].dataset.jhsFlags).toContain('"blocked":true');
        expect(items[1].dataset.jhsFlags).toContain('"blocked":false');
    });

    it("does not mutate cards after a generation becomes stale during a frame yield", async () => {
        vi.spyOn(performance, "now").mockReturnValue(0);
        let current = true;
        const yieldFrame = vi.fn(async () => { current = false; });
        const { dom, presenter } = createHarness("javdb", `<div class="movie-list">${Array.from({ length: 13 }, (_, index) => `<article id="card-${index}" class="item"><div class="tags"></div></article>`).join("")}</div>`,
            (item) => ({ carNum: item.id, title: item.id }), yieldFrame);
        const items = [...dom.window.document.querySelectorAll(".item")];

        await expect(presenter.processItems(items, {
            context: createListEvaluationContext(), filter: "all", isCurrent: () => current,
        })).resolves.toBeNull();

        expect(yieldFrame).toHaveBeenCalledOnce();
        expect(items[11].hasAttribute("data-jhs-flags")).toBe(true);
        expect(items[12].hasAttribute("data-jhs-flags")).toBe(false);
    });

    it("leaves JavBus actor profile cards outside movie-card evaluation", async () => {
        const { dom, presenter } = createHarness("javbus", '<div class="masonry"><article class="item"><div class="avatar-box"></div></article><article id="movie" class="item"><div class="item-tag"></div></article></div>',
            (item) => ({ carNum: item.id, title: item.id }));
        const items = [...dom.window.document.querySelectorAll(".item")];
        const visible = await presenter.processItems(items, {
            context: createListEvaluationContext(), filter: "all", isCurrent: () => true,
        });

        expect(visible).toEqual([items[1]]);
        expect(items[0].hasAttribute("data-jhs-flags")).toBe(false);
        expect(items[1].hasAttribute("data-jhs-flags")).toBe(true);
    });

    it("keeps exact summary deltas for a single changed card and a later removal", async () => {
        const { dom, presenter } = createHarness("javdb", '<div class="movie-list"><article id="A-1" class="item"><div class="tags"></div></article><article id="A-2" class="item"><div class="tags"></div></article></div>', item => ({ carNum: item.id, title: item.id }));
        const items = [...dom.window.document.querySelectorAll(".item")];
        await presenter.processItems(items, { context: createListEvaluationContext(), filter: "all", isCurrent: () => true });
        expect(presenter.getSummary()).toMatchObject({ total: 2, pending: 2, favorite: 0 });
        const context = createListEvaluationContext({ carMap: new Map([["A-1", { stateFlags: { favorite: true } }]]) });
        const collect = vi.spyOn(presenter, "collectSummary");
        await presenter.processItems([items[0]], { context, filter: "all", isCurrent: () => true });
        expect(presenter.getSummary()).toMatchObject({ total: 2, pending: 1, favorite: 1 });
        expect(collect).not.toHaveBeenCalled();
        expect(presenter.getSummary()).toEqual(presenter.collectSummary(items));
        items[1].remove(); presenter.removeDetachedSummaries();
        expect(presenter.getSummary()).toMatchObject({ total: 1, pending: 0, favorite: 1 });
        presenter.resetSummary(); expect(presenter.summaryItems.size).toBe(0);
    });

    it("collects the existing summary contract and skips JavBus actor-list cards", () => {
        const { dom, presenter } = createHarness("javbus", `<div class="masonry">
            <article class="item" data-jhs-flags='{}' data-jhs-visibility='{}'></article>
            <article class="item" data-jhs-flags='{"blocked":true}' data-jhs-visibility='{"keyword":true,"actorBlacklist":true}'></article>
            <article class="item" data-jhs-flags='{"favorite":true}' data-jhs-visibility='{"actressBlacklist":true}'></article>
            <article class="item" data-jhs-flags='{"downloaded":true,"watched":true}' data-jhs-visibility='{}'></article>
            <article class="item"><div class="avatar-box"></div></article>
        </div>`);

        expect(presenter.collectSummary()).toEqual({
            total: 4, pending: 1, blockedItems: 2, favorite: 1, downloaded: 1, watched: 1,
            debug: { manualBlocked: 1, keywordBlocked: 1, actorBlocked: 1, actressBlocked: 1 },
        });
        expect(dom.window.document.querySelector(".avatar-box")).not.toBeNull();
    });

    it("clears old badges when card state changes and tolerates malformed summary attributes", () => {
        const { dom, presenter } = createHarness("javdb", '<div class="movie-list"><article class="item"><div class="tags"></div></article></div>');
        const item = dom.window.document.querySelector(".item"), context = { titleKeywords: [], actorCarNumToNameMap: new Map(), actressCarNumToNameMap: new Map() };
        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC", evaluation: evaluation(), context });
        presenter.presentCard({ item, carNum: "ABC-123", title: "ABC", evaluation: evaluation({ flags: {}, visibilityReasons: {}, recent: false, hardHidden: false }), context });

        expect(item.querySelectorAll(".jhs-status-tags")).toHaveLength(0);
        item.setAttribute("data-jhs-flags", "invalid");
        item.setAttribute("data-jhs-visibility", "invalid");
        expect(presenter.collectSummary()).toMatchObject({ total: 1, pending: 1, blockedItems: 0 });
    });

    it("marks poster-wall cards for collected actresses without altering summary counts", async () => {
        const { dom, presenter } = createHarness(
            "javdb",
            '<div class="movie-list"><article id="c1" class="item"><div class="tags"><a href="/actors/a1">Alice</a></div></article><article id="c2" class="item"><div class="tags"></div></article></div>',
            (item) => ({ carNum: item.id === "c1" ? "ABC-001" : "ABC-002", title: item.id })
        );
        const context = createListEvaluationContext({
            carMap: new Map([["ABC-002", { stateFlags: { favorite: true }, names: "Bob" }]]),
            favoriteActresses: [
                { starId: "a1", name: "Alice", allName: ["Alice"] },
                { starId: "b1", name: "Bob", allName: ["Bob"] },
            ],
            settings: { enableFavoriteActresses: "yes" },
        });
        const items = [...dom.window.document.querySelectorAll(".item")];
        await presenter.processItems(items, { context, filter: "waitCheck", isCurrent: () => true });

        expect(items[0].getAttribute("data-jhs-favorite-actress")).toBe("yes");
        expect(items[0].getAttribute("data-jhs-favorite-actress-names")).toBe("Alice");
        expect(items[0].querySelector(".status-tag--favorite-actress")?.textContent).toBe("收藏演员");
        expect(items[0].querySelector(".status-tag--favorite-actress")?.getAttribute("data-tip")).toBe("收藏演员：Alice");
        expect(items[1].getAttribute("data-jhs-favorite-actress")).toBe("yes");
        expect(presenter.getSummary()).toMatchObject({ total: 2, pending: 1, blockedItems: 0, favorite: 1 });
        dom.window.close();
    });
});
