import { MANUAL_SETTINGS } from "../src/contracts/manual-settings.js";
import { buildListFilterContext } from "../src/features/list/list-filter-context.js";
import { evaluateListItem } from "../src/features/list/list-evaluator.js";
import { ListCardStatePresenter } from "../src/features/list/list-card-state-presenter.js";
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { ListController } from "../src/features/list/list-controller.js";
import { matchCollectedActressEntriesForWork, buildFavoriteActressWorkIndex, matchCollectedActressesForWork, resolveFavoriteActressHighlightStyle } from "../src/core/favorite-actress-highlight.js";
import { readCardNames, readCardStarIds } from "../src/core/list-item-reader.js";

describe("favorite actress poster-wall highlight", () => {
    it("resolves border settings safely with invalid color/width fallbacks", () => {
        expect(resolveFavoriteActressHighlightStyle({ enableFavoriteActresses: "yes", highlightedTagNumber: 3, highlightedTagColor: "#ff6b81" })).toEqual({
            enabled: true, width: 3, color: "#ff6b81",
        });
        expect(resolveFavoriteActressHighlightStyle({ enableFavoriteActresses: "no", highlightedTagNumber: 0, highlightedTagColor: "javascript:bad" })).toEqual({
            enabled: false, width: 1, color: "var(--jhs-danger)",
        });
    });

    it("matches collected actresses via newVideoList, car_list names, card actor links, and alias boundaries", () => {
        const index = buildFavoriteActressWorkIndex([
            { starId: "st-1", name: "三上悠亜(無碼)", allName: ["三上悠亞", "Eimi Fukada"], newVideoList: [{ carNum: "SSIS-001" }] },
            { starId: "st-2", name: "Ai", allName: ["Ai"], newVideoList: [] },
        ]);
        expect(matchCollectedActressesForWork({ carNum: "ssis_001" }, index)).toEqual(["三上悠亜"]);
        expect(matchCollectedActressesForWork({ carNum: "ABC-001", recordNames: "OtherActor Eimi Fukada" }, index)).toEqual(["三上悠亜"]);
        expect(matchCollectedActressesForWork({ carNum: "ABC-002", recordNames: "Airi" }, index)).toEqual([]);
        expect(matchCollectedActressesForWork({ carNum: "ABC-003", cardStarIds: ["st-2"] }, index)).toEqual(["Ai"]);
    });

    it("reads inline actor names and starIds cleanly without jQuery globals", () => {
        const dom = new JSDOM(`
            <article class="item">
                <div class="tags"><a href="/actors/abc123">Alice</a></div>
                <span onmouseover="star_('x')"><a href="/star/xyz">Bob</a></span>
            </article>
        `);
        const item = dom.window.document.querySelector(".item");
        expect(readCardNames(item)).toBe("Alice Bob");
        expect(readCardStarIds(item)).toEqual(["abc123"]);
        dom.window.close();
    });

    it("matches historical and unread codes once, ignoring actresses removed from favorites", () => {
        const index = buildFavoriteActressWorkIndex([
            { starId: "a", name: "Alice", newVideoList: ["ABC-001"] },
            { starId: "b", name: "Bob", newVideoList: [] },
        ], { schema: 1, actors: {
            a: { works: ["ABC-001", "ABC-002"] },
            b: { works: ["ABC-002"] },
            removed: { works: ["ABC-003"] },
        } });
        expect(matchCollectedActressesForWork({ carNum: "ABC-001" }, index)).toEqual(["Alice"]);
        expect(matchCollectedActressesForWork({ carNum: "ABC-002" }, index)).toEqual(["Alice", "Bob"]);
        expect(matchCollectedActressesForWork({ carNum: "ABC-003" }, index)).toEqual([]);
    });

    it("registers and live-updates ListController highlight CSS and releases it on dispose", async () => {
        const dom = new JSDOM(`<div class="movie-list" data-jhs-primary-list="true"></div>`, { url: "https://javdb.com/" });
        const settingsListeners = new Set();
        let currentSettings = { enableFavoriteActresses: "yes", highlightedTagNumber: 2, highlightedTagColor: "#ff6b81" };
        let favoriteFeatureEnabled = true;
        const registered = new Map();
        const styles = {
            register: vi.fn((id, css) => {
                registered.set(id, css);
                return () => { if (registered.get(id) === css) registered.delete(id); };
            }),
        };
        const scope = new LifecycleScope("test-list");
        const controller = new ListController({
            legacyPlugin: { requestListRefresh: vi.fn(async () => {}), getSettingsSnapshot: () => currentSettings },
            hostAdapter: { site: "javdb", document: dom.window.document, window: dom.window, resolveListBoundary: () => null, locateListRoot: () => null, getLiveListSelectors: () => ({ boxSelector: ".movie-list", itemSelector: ".movie-list .item" }) },
            scope,
            styles,
            settings: {
                snapshot: () => currentSettings,
                addEventListener: (_name, fn) => settingsListeners.add(fn),
                removeEventListener: (_name, fn) => settingsListeners.delete(fn),
            },
            isFavoriteActressesFeatureEnabled: () => favoriteFeatureEnabled,
            readCardIdentity: () => ({ carNum: "ABC-123", title: "T" }),
        });

        await controller.registerStyles();
        await controller.start();
        expect(registered.get("jhs-list-favorite-actresses-feature")).toContain("box-shadow:0 0 0 2px #ff6b81");
        currentSettings.favoriteActressListHighlight = "off";
        for (const fn of settingsListeners) fn({ detail: { names: ["favoriteActressListHighlight"] } });
        expect(registered.has("jhs-list-favorite-actresses-feature")).toBe(false);

        currentSettings = { enableFavoriteActresses: "yes", highlightedTagNumber: 5, highlightedTagColor: "#00ff88" };
        controller.refreshFavoriteActressHighlightStyle();
        expect(registered.get("jhs-list-favorite-actresses-feature")).toContain("box-shadow:0 0 0 5px #00ff88");

        currentSettings = { enableFavoriteActresses: "no", highlightedTagNumber: 5, highlightedTagColor: "#00ff88" };
        controller.refreshFavoriteActressHighlightStyle();
        expect(registered.has("jhs-list-favorite-actresses-feature")).toBe(false);

        currentSettings = { enableFavoriteActresses: "yes", highlightedTagNumber: 4, highlightedTagColor: "#112233" };
        favoriteFeatureEnabled = false;
        controller.refreshFavoriteActressHighlightStyle();
        expect(registered.has("jhs-list-favorite-actresses-feature")).toBe(false);

        favoriteFeatureEnabled = true;
        controller.refreshFavoriteActressHighlightStyle();
        expect(registered.has("jhs-list-favorite-actresses-feature")).toBe(true);
        controller.dispose();
        expect(registered.has("jhs-list-favorite-actresses-feature")).toBe(false);
        dom.window.close();
    });
});

describe("favorite actress list scope", () => {
    const actors = [
        { starId: "a", name: "Alice", allName: ["Ali", "Shared"] },
        { starId: "b", name: "Bob", allName: ["Shared"] },
        { starId: "c", name: "Alice" },
    ];
    const contextFor = mode => buildListFilterContext({ favoriteActresses: actors, settings: { favoriteActressListHighlight: mode } });
    const pageActor = { site: "javdb", starId: "a", name: "Alice" };
    it("defaults missing and invalid manual settings to all", () => {
        const descriptor = MANUAL_SETTINGS.find(item => item.key === "favoriteActressListHighlight");
        expect(descriptor.defaultValue).toBe("all");
        for (const value of [undefined, null, "bad", false]) expect(descriptor.normalize(value)).toBe("all");
    });
    it.each([[undefined, ["Alice"]], ["all", ["Alice"]], ["off", []], ["excludeCurrent", []]])("keeps quick filtering in %s", (mode, names) => {
        expect(evaluateListItem({ cardStarIds: ["a"] }, contextFor(mode), { filter: "favoriteActress", pageActor }))
            .toMatchObject({ favoriteActresses: names, collectedActress: true, matchesCurrentFilter: true });
    });
    it("excludes only the exact JavDB identity before deduplicating names", () => {
        const context = contextFor("excludeCurrent");
        const record = { cardStarIds: ["a", "b", "c", "a"] };
        expect(matchCollectedActressEntriesForWork(record, context.favoriteActressIndex).map(m => m.starId)).toEqual(["a", "b", "c"]);
        expect(evaluateListItem(record, context, { pageActor }).favoriteActresses).toEqual(["Bob", "Alice"]);
        expect(evaluateListItem({ cardStarIds: ["a", "b"] }, context, { pageActor }).favoriteActresses).toEqual(["Bob"]);
    });
    it.each([["Ali(無碼)", ["Bob"]], ["Shared", ["Alice", "Bob"]], [undefined, ["Alice", "Bob"]]])("uses only unique JavBus aliases (%s)", (name, names) => {
        expect(evaluateListItem({ cardStarIds: ["a", "b"] }, contextFor("excludeCurrent"), {
            pageActor: { site: "javbus", starId: "b", name },
        }).favoriteActresses).toEqual(names);
    });
    it("scopes route fallback to main cards and clears stale display on refresh", async () => {
        const dom = new JSDOM('<article class="item"><div class="cover"></div></article>', { url: "https://javdb.com/actors/a" });
        const document = dom.window.document, item = document.querySelector("article");
        const presenter = new ListCardStatePresenter({ hostAdapter: { site: "javdb", document }, readCardIdentity: () => ({ carNum: "ABC-001", title: "", cardStarIds: ["a"], cardNames: "" }) });
        const options = { context: contextFor("excludeCurrent"), filter: "all", isCurrent: () => true };
        await presenter.processItems([item], { ...options, applyCurrentActorExclusion: true });
        expect(item.hasAttribute("data-jhs-favorite-actress")).toBe(false);
        await presenter.processItems([item], options);
        expect(item.getAttribute("data-jhs-favorite-actress")).toBe("yes");
        expect(item.querySelector(".status-tag--favorite-actress")).not.toBeNull();
        await presenter.processItems([item], { ...options, context: contextFor("off") });
        expect(item.hasAttribute("data-jhs-favorite-actress")).toBe(false);
        expect(item.hasAttribute("data-jhs-collected-actress")).toBe(true);
        expect(item.querySelector(".status-tag--favorite-actress")).toBeNull();
        presenter.dispose();
        dom.window.close();
    });
});
