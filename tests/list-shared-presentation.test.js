import { afterEach, describe, expect, it, vi } from "vitest";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { initializeRuntimeConstants } from "../src/core/constants.js";
import { ListCoverImageController } from "../src/features/list/list-cover-image-controller.js";
import { ListPageService } from "../src/features/list/list-page-service.js";
import { ListView } from "../src/features/list/list-view.js";
import { ListActionsController } from "../src/features/list/list-actions-controller.js";
import { ListSortController } from "../src/features/list/list-sort-controller.js";
import { SettingsService } from "../src/services/settings-service.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

function harness(site = "javdb") {
    const dom = new JSDOM('<main><div class="movie-list"></div><span class="jhs-mobile-filter-label"></span><button class="jhs-mobile-filter-option" data-jhs-filter="favorite"></button></main>', { url: site === "javdb" ? "https://javdb.com/" : "https://www.javbus.com/" });
    const $ = jqueryFactory(dom.window);
    vi.stubGlobal("window", dom.window); vi.stubGlobal("document", dom.window.document); vi.stubGlobal("$", $);
    initializeRuntimeConstants(dom.window.location);
    return { dom, $ };
}

describe("list presentation through Feature rendering", () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each(["yes", "no"])("keeps the last preset's default order while a score write is pending (autoPage %s)", async autoPage => {
        const { dom, $ } = harness();
        $(".movie-list").html('<div class="item" id="first"><span class="score">3分</span></div><div class="item" id="second"><span class="score">5分</span></div>');
        $("main").append('<button id="sort-toggle-btn"><span id="jhs-sort-current"></span></button>');
        let stored = { autoPage, sortMethod: "default", listFilterPresets: [{ filter: "favorite", sort: "score" }, { filter: "all", sort: "default" }] };
        let release;
        const settings = new SettingsService({
            get: async () => stored,
            set: async (_, value) => {
                if (value.sortMethod === "score") await new Promise(resolve => { release = resolve; });
                stored = value;
            },
        });
        await settings.load();
        const hostAdapter = { site: "javdb", document, location: dom.window.location, getListSelectors: () => ({ boxSelector: ".movie-list", itemSelector: ".item" }) };
        const sortController = new ListSortController({ hostAdapter, settings });
        const list = new ListPageService();
        list.setQuickFilter = vi.fn(key => list.beginQuickFilterTransition(key));
        const owner = new ListActionsController({ hostAdapter, list, settings, sortController, scope: new LifecycleScope("presets"), ui: { jquery: $ } });
        const menu = $('<div><div class="jhs-filter-menu__separator"></div></div>');
        owner.renderFilterPresets(menu, vi.fn());
        const presets = menu.find('[data-jhs-preset="apply"]');
        const first = presets.eq(0).triggerHandler("click");
        await vi.waitFor(() => expect(release).toBeTypeOf("function"));
        const second = presets.eq(1).triggerHandler("click");
        release();
        await Promise.all([first, second]);
        expect(stored.sortMethod).toBe("default");
        expect(sortController.activeSortMethod()).toBe("default");
        expect($("#jhs-sort-current").text()).toBe("默认");
        expect($(".movie-list .item").first().attr("id")).toBe("first");
        expect(list.setQuickFilter.mock.calls).toEqual([["all"]]);
        owner.dispose(); dom.window.close();
    });

    it("keeps the later quick filter when a saved preset finishes sorting", async () => {
        const { dom, $ } = harness();
        const list = new ListPageService();
        list.setQuickFilter = vi.fn(key => list.beginQuickFilterTransition(key));
        const settings = { update: vi.fn(), snapshot: () => ({ listFilterPresets: [{ filter: "favorite", sort: "score" }] }) };
        let finish;
        const sortController = { selectSortMethod: vi.fn(() => new Promise(resolve => { finish = resolve; })) };
        const owner = new ListActionsController({ list, settings, sortController, scope: new LifecycleScope("presets"), ui: { jquery: $ } });
        const menu = $('<div><div class="jhs-filter-menu__separator"></div></div>');
        owner.renderFilterPresets(menu, vi.fn());
        const apply = menu.find('[data-jhs-preset="apply"]').triggerHandler("click");
        expect(sortController.selectSortMethod).toHaveBeenCalledWith("score");
        list.setQuickFilter("hasWatch");
        finish();
        await apply;
        expect(list.activeQuickFilter).toBe("hasWatch");
        expect(list.setQuickFilter).toHaveBeenCalledOnce();
        owner.dispose(); dom.window.close();
    });

    it("saves, applies and removes filter/sort presets using the latest settings without adding a quick filter", async () => {
        const { dom, $ } = harness();
        let stored = { autoPage: "no", sortMethod: "score", listFilterPresets: [{ filter: "<img>", sort: "invalid" }] };
        const settings = new SettingsService({ get: async () => stored, set: async (_, value) => { stored = value; } });
        await settings.load();
        const selectors = { boxSelector: ".movie-list", itemSelector: ".item" };
        const hostAdapter = { document: dom.window.document, location: dom.window.location, site: "javdb", getListSelectors: () => selectors };
        const sortController = new ListSortController({ hostAdapter, settings });
        const list = { activeQuickFilter: "downloadedUnwatched", setQuickFilter: vi.fn(key => { list.activeQuickFilter = key; view.syncQuickFilterUi(key); }) };
        const owner = new ListActionsController({
            hostAdapter, list, settings, sortController, scope: new LifecycleScope("presets"), ui: { jquery: $ },
            notifications: { info: vi.fn(), error: vi.fn() },
        });
        const view = new ListView({ hostAdapter, selectors, renderFilterPresets: owner.renderFilterPresets.bind(owner) });
        view.createQuickFilter(list.activeQuickFilter);
        stored = { ...stored, unrelated: 17, listFilterPresets: [{ filter: "all", sort: "date" }] };
        const open = () => $(".jhs-quick-filter__toggle").trigger("click");
        open();
        expect($(".jhs-list-presets img")).toHaveLength(0);
        const save = $('[data-jhs-preset="save"]');
        $(".jhs-filter-option")[0].focus();
        dom.window.document.activeElement.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        expect(dom.window.document.activeElement).toBe(save[0]);
        save.trigger("click");
        expect(dom.window.document.activeElement).toBe($(".jhs-quick-filter__toggle")[0]);
        await settings.waitForIdle();
        expect(stored.listFilterPresets).toEqual([{ filter: "downloadedUnwatched", sort: "score" }, { filter: "all", sort: "date" }]);
        expect(stored.unrelated).toBe(17);
        list.activeQuickFilter = "all";
        await settings.set("sortMethod", "date");
        open();
        expect($('[data-jhs-preset="save"]')).toHaveLength(0);
        expect($('[data-jhs-preset="apply"]').first().text()).toBe("下载未观看 · 站点评分");
        $('[data-jhs-preset="apply"]').first().trigger("click");
        await vi.waitFor(() => expect(list.setQuickFilter).toHaveBeenCalledWith("downloadedUnwatched"));
        expect(sortController.activeSortMethod()).toBe("score");
        expect($(".jhs-quick-filter__label").text()).toContain("下载未观看");
        open();
        $('[data-jhs-preset="remove"]').first().trigger("click");
        await settings.waitForIdle();
        expect(stored.listFilterPresets).toEqual([{ filter: "all", sort: "date" }]);
        expect(list.activeQuickFilter).toBe("downloadedUnwatched");
        expect(owner.notifications.error).not.toHaveBeenCalled();
        owner.dispose(); view.dispose(); dom.window.close();
    });

    it.each([
        ["javdb", "https://c0.jdbstatic.com/thumbs/a.jpg", "https://c0.jdbstatic.com/covers/a.jpg"],
        ["javbus", "https://www.javbus.com/imgs/thumb/a.jpg", "https://www.javbus.com/imgs/cover/a_b.jpg"],
        ["javbus", "https://www.javbus.com/pics/thumbs/a.jpeg", "https://www.javbus.com/pics/cover/a_b.jpeg"],
        ["javbus", "https://pics.dmm.co.jp/a/abcps.jpg", "https://pics.dmm.co.jp/a/abcpl.jpg"],
        ["javdb", "https://unrelated.example/thumbs/a.jpg", "https://unrelated.example/thumbs/a.jpg"],
    ])("preserves cover upgrade, title and original-image recovery: %s %s", (site, original, upgraded) => {
        const { dom } = harness(site);
        const controller = new ListCoverImageController({ hostAdapter: { site, document: dom.window.document }, window: dom.window });
        const replace = image => controller.replaceOne(image);
        const image = dom.window.document.createElement("img");
        image.src = original; image.title = "原始标题";
        replace(image);
        expect(image.src).toBe(upgraded);
        if (original !== upgraded) {
            expect(image.dataset.full).toBe(upgraded);
            expect(image.dataset.hdReplaced).toBe("true");
            expect(image.title).toBe("");
            if (site === "javbus") expect(image.dataset.title).toBe("原始标题");
            replace(image);
            expect(image.src).toBe(upgraded);
            image.dispatchEvent(new dom.window.Event("error"));
            expect(image.src).toBe(original);
            expect(image.onerror).toBeNull();
        } else expect(image.title).toBe("原始标题");
        controller.dispose(); dom.window.close();
    });

    it.each(["feature", "compatibility"])("preserves primary/secondary selection, ARIA and mobile labels: %s", mode => {
        const { dom, $ } = harness();
        const view = new ListView({ hostAdapter: {}, selectors: { boxSelector: ".movie-list", itemSelector: ".item" } });
        view.createQuickFilter("waitCheck");
        const legacy = new ListPageService({ controllers: { items: { view } } });
        const sync = filter => {
            if (mode === "feature") view.syncQuickFilterUi(filter);
            else { legacy.activeQuickFilter = filter; legacy.syncQuickFilterUi(); }
        };
        sync("favorite");
        expect($('.jhs-segmented__item[aria-selected="true"]').data("jhs-filter")).toBe("favorite");
        expect($('.jhs-segmented__item[data-jhs-filter="favorite"]').attr("tabindex")).toBe("0");
        expect($(".jhs-quick-filter__label").text()).toBe("更多筛选");
        expect($(".jhs-mobile-filter-label").text()).toBe("筛选：收藏");
        expect($(".jhs-mobile-filter-option").attr("aria-checked")).toBe("true");
        sync("blockedItems");
        expect($('.jhs-segmented__item[aria-selected="true"]')).toHaveLength(0);
        expect($('.jhs-filter-option[aria-checked="true"]').data("jhs-filter")).toBe("blockedItems");
        expect($(".jhs-quick-filter__label").text()).toBe("筛选：屏蔽项");
        expect($(".jhs-mobile-filter-option").attr("aria-checked")).toBe("false");
        view.dispose(); dom.window.close();
    });
});
