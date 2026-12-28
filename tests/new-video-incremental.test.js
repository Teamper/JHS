import { storageFromForage } from "./helpers/atomic-storage.js";
import { deferred } from "./helpers/deferred.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { NewVideoLifecycleController } from "../src/features/discovery/new-video-lifecycle-controller.js";
import { NewVideoWorkspaceController } from "../src/features/discovery/new-video-workspace-controller.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { NewVideoWorkspaceService } from "../src/features/discovery/new-video-workspace-service.js";
import { JhsEventBus } from "../src/core/event-bus.js";
import { normalizeCarNum } from "../src/core/constants.js";
import { StateService } from "../src/core/state-service.js";

const html = `<body><span id="newVideoCount"></span><div class="newVideoToolBox">
    <select id="nvSortBy"><option value="carNum_asc">asc</option><option value="carNum_desc">desc</option></select>
    <select id="nvCategoryFilter"><option value="all">all</option></select>
    <select id="nvStateFilter"><option value="pending">pending</option><option value="all">all</option><option value="favorite">favorite</option></select>
    <select id="nvDecisionFilter"><option value="pending">pending</option></select>
    <input id="nvSearch"><div id="new-video-list-container"></div><div id="new-video-list-footer"></div>
</div></body>`;
const harnesses = [];

async function createHarness(count = 9, { durableState = false } = {}) {
    const dom = new JSDOM(html, { url: "https://javdb.com/" }), $ = jqueryFactory(dom.window);
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("$", $);
    vi.stubGlobal("BroadcastChannel", class { addEventListener() {} postMessage() {} });
    vi.stubGlobal("clog", { error: vi.fn(), warn: vi.fn(), log: vi.fn(), debug: vi.fn() });
    vi.stubGlobal("show", { info: vi.fn(), ok: vi.fn(), error: vi.fn() });
    vi.stubGlobal("utils", { debounce: fn => Object.assign(fn, { cancel() {} }), q: vi.fn() });
    dom.window.matchMedia = () => ({ matches: true });
    dom.window.ImageHoverPreview = class {
        destroy() {}
        hidePreview() { this.currentTarget = null; }
    };
    let actresses = [{ name: "Fixture", starId: "fixture", actressType: "censored", newVideoList: Array.from({ length: count }, (_, index) => ({
        carNum: `ABC-${String(index + 1).padStart(3, "0")}`, title: index % 2 ? "Other" : "Keep",
        publishTime: "2026-09-09", coverUrl: `https://images.example.test/${index}.jpg`,
    })) }];
    const decisions = {}, bus = new JhsEventBus();
    const getFavoriteActressList = vi.fn(async () => actresses);
    let state = {
        getFavoriteActressList, getCarMap: vi.fn(async () => new Map()),
        getNewVideoDecisions: vi.fn(async () => decisions),
        removeFromNewVideoList: vi.fn(async (values, reason) => {
            const keys = values.map(normalizeCarNum), removed = new Set(keys);
            actresses = actresses.map(actress => ({ ...actress, newVideoList: actress.newVideoList.filter(item => !removed.has(item.carNum)) }));
            keys.forEach(key => { decisions[key] = { action: "dismissed" }; });
            await bus.emit("new-video-changed", { carNums: keys, reason }, { broadcast: false });
            return { changed: keys };
        }),
    };
    if (durableState) {
        const data = new Map([["favorite_actresses", actresses], ["car_list", []]]);
        const forage = {
            getItem: async key => structuredClone(data.get(key)),
            setItem: async (key, value) => data.set(key, structuredClone(value)),
            removeItem: async key => data.delete(key),
        };
        state = new StateService(storageFromForage(forage), bus);
    }
    const settings = { snapshot: vi.fn(() => ({ checkNewVideo_ruleTime: 8760, autoRemoveNewVideoMarkAfterBrowse: "yes" })) };
    const runtimeServices = {
        settings,
        state, movie: { externalSiteOrigin: () => "https://javdb.com" },
        storage: { getLocal: () => null }, actressInfo: { getAvatarSources: () => [] },
    };
    const plugin = new NewVideoWorkspaceService({ runtimeServices, jquery: $, utilities: globalThis.utils, notifications: globalThis.show, logger: globalThis.clog, events: bus, createImageHoverPreview: config => new dom.window.ImageHoverPreview(config), document: dom.window.document, window: dom.window });
    plugin.featureNewVideoWorkspaceController = new NewVideoWorkspaceController({ state, settings, movie: runtimeServices.movie });
    const scope = new LifecycleScope("new-video-incremental-test");
    const lifecycle = new NewVideoLifecycleController({ plugin, events: bus, scope, onError: error => { throw error; } });
    plugin.nvWorkspaceMounted = true, plugin.nvWorkspaceRoot = $(".newVideoToolBox"), plugin._viewMode = "list", plugin.nvPageSize = 3;
    lifecycle.start();
    await plugin.reloadNewVideoWorkspaceData();
    plugin.bindClick();
    $("#new-video-list-container").on("click.test", ".nv-card__link", event => event.preventDefault());
    const harness = { plugin, dom, $, state, settings, getFavoriteActressList, scope };
    harnesses.push(harness);
    return harness;
}

function visibleKeys($) {
    return $("#nv-grid .nv-card").map((_, card) => card.getAttribute("data-car")).get();
}

afterEach(async () => {
    for (const { plugin, dom, scope } of harnesses.splice(0)) {
        plugin.cleanupNewVideoWorkspace();
        scope.dispose();
        await plugin.nvWorkspaceReloadPromise;
        dom.window.close();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("new-video browse removal", () => {
    it("withdraws stale actor batch actions immediately and applies removals even if the count read fails", async () => {
        const { plugin, state, $ } = await createHarness(2, { durableState: true });
        plugin.nvActorReview = { starId: "fixture" };
        await plugin.renderNewVideoList();
        $("#nvSelectFiltered").trigger("click");
        const oldButton = $("#batchMarkFavorite")[0];
        expect(oldButton).toBeTruthy();
        const error = new Error("count unavailable");
        vi.spyOn(plugin.featureNewVideoWorkspaceController, "getPendingSummary").mockRejectedValueOnce(error);
        const notified = new Promise(resolve => plugin.events.on("new-video-changed", resolve));
        await state.patch(["ABC-001"], { watched: true });
        await notified;
        expect($("#new-video-list-footer button")).toHaveLength(0);
        const patch = vi.spyOn(state, "patch");
        plugin.executeBatchAction(oldButton.id, { currentTarget: oldButton });
        expect(patch).not.toHaveBeenCalled();
        await plugin.flushWorkspaceReload();
        expect(plugin.logger.warn).toHaveBeenCalledWith("新作品数量刷新失败", error);
        expect(visibleKeys($)).toEqual(["ABC-002"]);
        $("#nvSelectFiltered").trigger("click");
        $("#batchMarkFavorite").trigger("click");
        expect(patch.mock.calls[0][0]).toEqual(["ABC-002"]);
        await patch.mock.results[0].value;
        expect((await state.getState("ABC-001")).stateFlags.favorite).toBe(false);
    });

    it("does not block or overwrite a newer invalidation when a count read finishes late", async () => {
        const { plugin, state, $ } = await createHarness(3);
        const count = deferred();
        vi.spyOn(plugin.featureNewVideoWorkspaceController, "getPendingSummary").mockReturnValueOnce(count.promise);
        await state.removeFromNewVideoList(["ABC-001"], "browse");
        await plugin.flushWorkspaceReload();
        expect(visibleKeys($)).toEqual(["ABC-002", "ABC-003"]);
        await state.removeFromNewVideoList(["ABC-002"], "browse");
        await plugin.flushWorkspaceReload();
        expect(visibleKeys($)).toEqual(["ABC-003"]);
        count.resolve({ count: 2, decisions: { "ABC-003": { action: "ignored" } } });
        await count.promise;
        await Promise.resolve();
        expect($("#newVideoCount").text()).toBe("1");
        expect(plugin.nvDecisionsCache["ABC-003"]).toBeUndefined();
    });

    it("keeps batch actions single-flight while the footer is rendered again", async () => {
        const { $, plugin, state } = await createHarness();
        plugin.nvSelected.add("ABC-001");
        plugin.renderBatchBar();
        const write = deferred();
        state.patch = vi.fn(() => write.promise);
        $("#batchMarkFavorite")[0].click();
        expect($("#batchMarkFavorite").prop("disabled")).toBe(true);
        expect($("#batchMarkFavorite").attr("aria-busy")).toBe("true");
        plugin.renderBatchBar();
        expect($("#batchMarkFavorite").prop("disabled")).toBe(true);
        $("#batchMarkWatched")[0].click();
        expect(state.patch).toHaveBeenCalledOnce();
        write.reject(new Error("write failed"));
        await vi.waitFor(() => expect($("#batchMarkFavorite").prop("disabled")).toBe(false));
        expect($("#batchMarkFavorite").attr("aria-busy")).toBeUndefined();
        expect(plugin.notifications.error).toHaveBeenCalledWith("批量更新失败，请重试");
        expect(plugin.nvSelected.has("ABC-001")).toBe(true);
    });
    it("reloads authoritative data after a change while viewing a non-pending filter", async () => {
        const { plugin, $, state, getFavoriteActressList } = await createHarness();
        $("#nvStateFilter").val("all");
        await plugin.refreshCurrentView();
        getFavoriteActressList.mockClear();
        await state.removeFromNewVideoList(["ABC-002"], "manual");
        await plugin.flushWorkspaceReload();
        expect(getFavoriteActressList).toHaveBeenCalled();
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-003", "ABC-004"]);
    });

    it("keeps the mounted grid when flushed before a durable removal notification is delivered", async () => {
        const { plugin, $, state, dom } = await createHarness(9, { durableState: true });
        dom.window.matchMedia = () => ({ matches: false });
        const grid = $("#nv-grid")[0], pagination = $("#nv-pagination-bar")[0];
        let finish;
        vi.spyOn($.fn, "animate").mockImplementation(function(_properties, _duration, complete) {
            finish = complete;
            return this;
        });
        await state.removeFromNewVideoList(["ABC-002"], "manual");
        await plugin.flushWorkspaceReload();
        expect($("#nv-grid")[0]).toBe(grid);
        expect($("#nv-pagination-bar")[0]).toBe(pagination);
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-002", "ABC-003"]);
        await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
        finish();
        await plugin.flushWorkspaceReload();
        expect($("#nv-grid")[0]).toBe(grid);
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-003", "ABC-004"]);
        expect(plugin.nvFlatListCache).toHaveLength(8);
    });

    it("keeps the page, both scroll containers, retained card/image nodes and selection while filling the gap", async () => {
        const { plugin, $, state, dom, getFavoriteActressList } = await createHarness();
        plugin.nvCurrentPage = 2, plugin.nvRenderPage();
        const grid = $("#nv-grid")[0], retained = $('.nv-card[data-car="ABC-006"]')[0], image = $(retained).find("img")[0];
        $(retained).find(".nv-select").prop("checked", true).trigger("change");
        $('.nv-card[data-car="ABC-005"] .nv-card__link')[0].focus();
        $("#new-video-list-container").scrollTop(180), $(".newVideoToolBox").scrollTop(90);
        const reload = vi.spyOn(plugin, "reloadNewVideoWorkspaceData");
        getFavoriteActressList.mockClear();
        await state.removeFromNewVideoList(["abc_005"], "browse");
        await plugin.flushWorkspaceReload();
        expect(reload).not.toHaveBeenCalled();
        expect(getFavoriteActressList).toHaveBeenCalledOnce();
        expect($("#nv-grid")[0]).toBe(grid);
        expect(visibleKeys($)).toEqual(["ABC-004", "ABC-006", "ABC-007"]);
        expect($('.nv-card[data-car="ABC-006"]')[0]).toBe(retained);
        expect($(retained).find("img")[0]).toBe(image);
        expect($(retained).find(".nv-select").prop("checked")).toBe(true);
        expect(plugin.nvCurrentPage).toBe(2);
        expect($("#new-video-list-container").scrollTop()).toBe(180);
        expect($(".newVideoToolBox").scrollTop()).toBe(90);
        expect($(dom.window.document.activeElement).closest(".nv-card").attr("data-car")).toBe("ABC-006");
        expect($("#nv-pagination-bar").text()).toContain("共 8 条");
        expect($("#newVideoCount").text()).toBe("8");
        expect(plugin.nvAllItemsMap.has("ABC-005")).toBe(false);
        expect(plugin.nvActressesCache[0].newVideoList.some(item => normalizeCarNum(item.carNum) === "ABC-005")).toBe(false);
    });

    it("coalesces consecutive removals and retains the remaining selected card", async () => {
        const { plugin, $, state } = await createHarness(10);
        plugin.nvCurrentPage = 2, plugin.nvRenderPage();
        const retained = $('.nv-card[data-car="ABC-004"]')[0];
        $(retained).find(".nv-select").prop("checked", true).trigger("change");
        await Promise.all([ state.removeFromNewVideoList(["ABC-005"], "browse"), state.removeFromNewVideoList(["ABC-006"], "browse") ]);
        await plugin.flushWorkspaceReload();
        expect(visibleKeys($)).toEqual(["ABC-004", "ABC-007", "ABC-008"]);
        expect($('.nv-card[data-car="ABC-004"]')[0]).toBe(retained);
        expect([...plugin.nvSelected]).toEqual(["ABC-004"]);
        expect(plugin.nvCurrentPageItems.map(item => item.carNum)).toEqual(visibleKeys($));
    });

    it("uses the existing search and sort rules to choose the replacement card", async () => {
        const { plugin, $, state } = await createHarness(10);
        $("#nvSearch").val("keep"), $("#nvSortBy").val("carNum_desc");
        await plugin.renderNewVideoList();
        expect(visibleKeys($)).toEqual(["ABC-009", "ABC-007", "ABC-005"]);
        await state.removeFromNewVideoList(["ABC-007"], "browse");
        await plugin.flushWorkspaceReload();
        expect(visibleKeys($)).toEqual(["ABC-009", "ABC-005", "ABC-003"]);
        expect($("#nvSearch").val()).toBe("keep");
        expect($("#nvSortBy").val()).toBe("carNum_desc");
    });

    it("clamps an emptied last page to the previous page using the existing pagination", async () => {
        const { plugin, $, state } = await createHarness(4);
        plugin.nvCurrentPage = 2, plugin.nvRenderPage();
        const grid = $("#nv-grid")[0];
        await state.removeFromNewVideoList(["ABC-004"], "browse");
        await plugin.flushWorkspaceReload();
        expect(plugin.nvCurrentPage).toBe(1);
        expect($("#nv-grid")[0]).toBe(grid);
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-002", "ABC-003"]);
        expect($("#nv-pagination-bar")).toHaveLength(0);
    });

    it("reuses the empty view after the final item and clears the current-page selection source", async () => {
        const { plugin, $, state } = await createHarness(1);
        await state.removeFromNewVideoList(["ABC-001"], "browse");
        await plugin.flushWorkspaceReload();
        expect($(".nv-card")).toHaveLength(0);
        expect($("#new-video-list-container").text()).toContain("暂无新作品记录");
        expect(plugin.nvCurrentPageItems).toEqual([]);
        expect($("#newVideoCount").text()).toBe("0");
    });

    it("does not remove a clicked card when persistence fails or automatic removal is disabled", async () => {
        const { plugin, $, state, getFavoriteActressList } = await createHarness();
        state.removeFromNewVideoList.mockRejectedValueOnce(new Error("storage failed"));
        $('.nv-card[data-car="ABC-002"] .nv-card__link').trigger("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-002", "ABC-003"]);
        expect(plugin.nvAllItemsMap.has("ABC-002")).toBe(true);
        state.removeFromNewVideoList.mockClear();
        plugin.runtimeServices.settings.snapshot.mockReturnValue({ checkNewVideo_ruleTime: 8760, autoRemoveNewVideoMarkAfterBrowse: "no" });
        $('.nv-card[data-car="ABC-002"] .nv-card__link').trigger("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(state.removeFromNewVideoList).not.toHaveBeenCalled();
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-002", "ABC-003"]);
    });

    it("keeps the fading card in layout until completion and rejects the old callback after reopening", async () => {
        const { plugin, $, state, dom } = await createHarness();
        let finish;
        const animate = vi.spyOn($.fn, "animate").mockImplementation(function(properties, duration, complete) {
            expect(properties).toEqual({ opacity: 0 });
            expect(duration).toBe(180);
            finish = complete;
            return this;
        });
        dom.window.matchMedia = () => ({ matches: false });
        await state.removeFromNewVideoList(["ABC-002"], "browse");
        const pending = plugin.flushWorkspaceReload();
        for (let attempt = 0; !finish && attempt < 20; attempt++) await Promise.resolve();
        expect(animate).toHaveBeenCalledOnce();
        expect($('.nv-card[data-car="ABC-002"]')).toHaveLength(1);
        expect($('.nv-card[data-car="ABC-002"]').css("display")).not.toBe("none");
        plugin.cleanupNewVideoWorkspace();
        $(".newVideoToolBox").remove();
        $(dom.window.document.body).append($(html).find(".newVideoToolBox").addBack(".newVideoToolBox"));
        plugin.nvWorkspaceMounted = true, plugin.nvWorkspaceRoot = $(".newVideoToolBox");
        await plugin.reloadNewVideoWorkspaceData();
        const newGrid = $("#nv-grid")[0], before = visibleKeys($);
        expect(newGrid).toBeDefined();
        expect(before).toEqual(["ABC-001", "ABC-003", "ABC-004"]);
        finish();
        await pending;
        expect($("#nv-grid")[0]).toBe(newGrid);
        expect(visibleKeys($)).toEqual(before);
        expect(plugin.nvRemovingCards.size).toBe(0);
    });

    it("preserves a filter change during fading and prunes a fading card selected again", async () => {
        const { plugin, $, state, dom } = await createHarness();
        dom.window.matchMedia = () => ({ matches: false });
        await state.removeFromNewVideoList(["ABC-002"], "browse");
        const pending = plugin.flushWorkspaceReload();
        await vi.waitFor(() => expect(plugin.nvRemovingCards.size).toBe(1));
        $('.nv-card[data-car="ABC-002"] .nv-select').prop("checked", true).trigger("change");
        $('.nv-card[data-car="ABC-003"] .nv-select').prop("checked", true).trigger("change");
        $("#nvSearch").val("keep"), plugin.nvRenderGeneration++;
        await plugin.renderNewVideoList();
        const grid = $("#nv-grid")[0];
        await pending;
        expect($("#nv-grid")[0]).toBe(grid);
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-003", "ABC-005"]);
        expect([...plugin.nvSelected]).toEqual(["ABC-003"]);
        expect($('.nv-card[data-car="ABC-003"] .nv-select').prop("checked")).toBe(true);
        expect($("#nvSearch").val()).toBe("keep");
    });

    it.each([
        { name: "returns to an updated first page", count: 9, removed: ["ABC-002"], target: 2, back: true, page: 1, expected: ["ABC-001", "ABC-003", "ABC-004"] },
        { name: "clamps an old last-page button", count: 7, removed: ["ABC-002"], target: 3, page: 2, expected: ["ABC-005", "ABC-006", "ABC-007"] },
        { name: "shows the empty view after all records are removed", count: 4, removed: ["ABC-001", "ABC-002", "ABC-003", "ABC-004"], target: 2, page: 1, expected: [] },
    ])("pagination during a removal $name", async ({ count, removed, target, back, page, expected }) => {
        const { plugin, $, state, dom } = await createHarness(count, { durableState: true }), finishes = [];
        dom.window.matchMedia = () => ({ matches: false });
        vi.spyOn($.fn, "animate").mockImplementation(function(_properties, _duration, complete) {
            finishes.push(complete);
            return this;
        });
        await state.removeFromNewVideoList(removed, "manual");
        await vi.waitFor(() => expect(finishes.length).toBeGreaterThan(0));
        const pending = plugin.flushWorkspaceReload();
        try {
            $(`.nv-card[data-car="${removed[0]}"] .nv-select`).prop("checked", true).trigger("change");
            $('.nv-card[data-car="ABC-003"] .nv-select').prop("checked", true).trigger("change");
            $(`#nv-pagination-bar [data-nvpage="${target}"]`).trigger("click");
        } finally {
            finishes.forEach(finish => finish());
            await pending;
        }
        if (back) $('#nv-pagination-bar [data-nvpage="1"]').trigger("click");
        expect(visibleKeys($)).toEqual(expected);
        expect(plugin.nvCurrentPage).toBe(page);
        expect(plugin.nvCurrentPageItems.map(item => item.carNum)).toEqual(expected);
        expect(plugin.nvFlatListCache).toHaveLength(count - removed.length);
        expect([...plugin.nvSelected]).toEqual(removed.includes("ABC-003") ? [] : ["ABC-003"]);
        if (expected.length) expect($("#nv-pagination-bar").text()).toContain(`共 ${count - removed.length} 条`);
        else {
            expect($("#nv-pagination-bar")).toHaveLength(0);
            expect($("#new-video-list-container").text()).toContain("暂无新作品记录");
        }
    });

    it.each(["state-handled", "manual"])("shares the same incremental path for a committed %s removal", async reason => {
        const { plugin, $, state } = await createHarness();
        const grid = $("#nv-grid")[0], reload = vi.spyOn(plugin, "reloadNewVideoWorkspaceData");
        await state.removeFromNewVideoList(["ABC-002"], reason);
        await plugin.flushWorkspaceReload();
        expect(reload).not.toHaveBeenCalled();
        expect($("#nv-grid")[0]).toBe(grid);
        expect(visibleKeys($)).toEqual(["ABC-001", "ABC-003", "ABC-004"]);
    });
});
