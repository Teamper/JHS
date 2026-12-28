import vm from "node:vm";
import { NewVideoWorkspaceService } from "../src/features/discovery/new-video-workspace-service.js";
import { deliverFeedback } from "../src/core/logger.js";
import { prepareDialogOptions } from "../src/core/dialog-shell.js";
import { patchLayerRuntime } from "../src/platform/userscript/layer-dialog-adapter.js";
import { CUP_FILTER_OPTIONS } from "../src/core/actress-measurements.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { join } from "node:path";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewVideoWorkspaceController } from "../src/features/discovery/new-video-workspace-controller.js";

function normalizeCarNum(value) {
    const normalized = String(value || "").trim().toUpperCase().replace(/[_\s]+/g, "-");
    return normalized;
}

function createHarness() {
    const dom = new JSDOM(`<body><div class="newVideoToolBox"><div id="nv-filter-panel"><select id="paramActressType"><option value="all" selected>all</option></select><select id="paramSortBy"><option value="default" selected>default</option></select><select id="nvCategoryFilter"><option value="all" selected>all</option></select><select id="nvStateFilter"><option value="pending" selected>pending</option></select><select id="nvDecisionFilter"><option value="pending" selected>pending</option></select><select id="nvSortBy"><option value="publishTime_desc" selected>sort</option></select><input id="nvHeightMin" type="number" class="jhs-field"><input id="nvHeightMax" type="number" class="jhs-field"><input id="nvAgeMin" type="number" class="jhs-field"><input id="nvAgeMax" type="number" class="jhs-field">${CUP_FILTER_OPTIONS.map(c => `<label class="jhs-choice"><input type="checkbox" class="jhs-nv-cup-checkbox" value="${c}"></label>`).join("")}<button type="button" id="nvBodyReset" class="jhs-btn" hidden>重置身材</button></div><input id="nvSearch"><div id="actress-card-container"></div><div id="actress-pagination"></div><div id="new-video-list-container"></div><div id="new-video-list-footer"></div><div id="jhs-task-status-list"></div></div></body>`, { url: "https://javdb.com/" }), $ = jqueryFactory(dom.window);
    const actresses = [{ name: "Alice", starId: "alice", actressType: "censored", newVideoList: [{ carNum: "abc_001", title: "One", publishTime: "2026-08-01" }, { carNum: "ABC-002", title: "Two", publishTime: "2026-08-02" }] }];
    const storageManager = {
        getFavoriteActressList: vi.fn(async () => actresses),
        getCarMap: vi.fn(async () => new Map),
        getSetting: vi.fn(async () => 8760)
    };
    const stateService = {
        getNewVideoDecisions: vi.fn(async () => ({})),
        getFavoriteActressList: vi.fn(() => storageManager.getFavoriteActressList()),
        getCarMap: vi.fn(() => storageManager.getCarMap()),
        clearActressProfileBackfillAttempts: vi.fn(async () => {}),
        updateFavoriteActress: (...args) => storageManager.updateFavoriteActress(...args),
        rebindFavoriteActress: vi.fn(async () => ({ ok: true, merged: false, actress: { ...actresses[0], starId: "rebound" } })),
        removeFavoriteActress: vi.fn(starId => storageManager.removeFavoriteActress?.(starId) ?? true),
    };
    const beans = {
        OtherSitePlugin: { getJavDbUrl: vi.fn(async () => "https://javdb.com") },
        TaskPlugin: { getTaskStatusSnapshot: vi.fn(() => ({ state: "idle", completedAt: null, nextAt: null })), checkOneNewVideo: vi.fn(async () => true) }
    };
    const runtimeServices = {
        profile: Object.assign(new dom.window.EventTarget(), { current: () => "wide" }),
        actressInfo: { placeholderUrl: vi.fn(() => "https://c0.jdbstatic.com/images/actor_unknow.jpg"), getAvatarSources: vi.fn(() => []), searchActors: vi.fn(async () => ({ state: "valid", actors: [] })), uncollect: vi.fn(async () => ({ success: true })) },
        storage: { getLocal: vi.fn(() => null), setLocal: vi.fn() },
        state: stateService,
        movie: { externalSiteOrigin: vi.fn(() => "https://javdb.com") },
    };
    class ImageHoverPreview { constructor() {} bindEvents() {} destroy() {} }
    dom.window.ImageHoverPreview = ImageHoverPreview;
    const context = {
        utils: { q: vi.fn(), setupEscClose: vi.fn(), releaseEscClose: vi.fn() },
        show: { info: vi.fn(), ok: vi.fn(), error: vi.fn() },
        clog: { error: vi.fn(), warn: vi.fn(), log: vi.fn(), debug: vi.fn() },
        jhsEventBus: { on: vi.fn() }, loading: vi.fn(),
    };
    for (const name of ["window", "document", "Element", "HTMLElement", "MutationObserver", "Node"]) {
        vi.stubGlobal(name, name === "window" ? dom.window : dom.window[name]);
    }
    vi.stubGlobal("$", $);
    const featureScope = new LifecycleScope("new-video-feature");
    const plugin = new NewVideoWorkspaceService({ runtimeServices: { ...runtimeServices, settings:{snapshot:()=>({})}, state: stateService, scope: () => featureScope }, resolveDependency: name => beans[name], task: { available: () => Boolean(beans.TaskPlugin), current: () => beans.TaskPlugin, activate: async () => beans.TaskPlugin }, requestProfileBackfill: options => beans.TaskPlugin?.triggerProfileBackfill?.(options), jquery: $, utilities: context.utils, notifications: context.show, logger: context.clog, events: context.jhsEventBus, startLoading: context.loading, createImageHoverPreview: config => new dom.window.ImageHoverPreview(config), document: dom.window.document, window: dom.window });
    plugin.nvDialogScope = new LifecycleScope("new-video-dialog");
    runtimeServices.actressInfo.movies = vi.fn(async () => []);
    plugin.nvWorkspaceMounted = true, plugin._viewMode = "list";
    plugin.featureNewVideoWorkspaceController = new NewVideoWorkspaceController({
        state: stateService,
        settings: { snapshot: () => ({ checkNewVideo_ruleTime: 8760 }) },
        movie: runtimeServices.movie,
    });
    return { plugin, $, actresses, storageManager, stateService, beans, runtimeServices, dom, context };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("new video workspace snapshot", () => {
    it("accepts the initial snapshot after a filter changes while it is loading", async () => {
        const { plugin, $, dom } = createHarness();
        const snapshot = await plugin.featureNewVideoWorkspaceController.loadWorkspace();
        snapshot.items[0].isVr = true;
        let finish;
        plugin.featureNewVideoWorkspaceController.loadWorkspace = vi.fn(() => new Promise(resolve => finish = resolve));
        plugin.utils.debounce = fn => Object.assign(fn, { cancel() {} });
        plugin.hydrateVisibleCovers = vi.fn();
        $("#nvCategoryFilter").append('<option value="vr">VR</option>');
        plugin.bindClick();
        const pending = plugin.reloadNewVideoWorkspaceData();
        $("#nvCategoryFilter").val("vr").trigger("change");
        await Promise.resolve();
        expect($("#new-video-list-container").text()).toContain("加载中");
        finish(snapshot); await pending;
        expect(plugin.nvAllItemsMap.size).toBe(2);
        expect($("#nv-grid .nv-card")).toHaveLength(1);
        expect($("#nvCategoryFilter").val()).toBe("vr");
        dom.window.close();
    });

    it("keeps current-page selection available to append another page and retains its focus", async () => {
        const { plugin, $, dom } = createHarness();
        plugin.nvPageSize = 1; plugin.hydrateVisibleCovers = vi.fn();
        await plugin.reloadNewVideoWorkspaceData(); plugin.bindBatchActions();
        $("#nvSelectPage").trigger("focus").trigger("click");
        expect($("#nvSelectPage")).toHaveLength(1);
        expect(dom.window.document.activeElement.id).toBe("nvSelectPage");
        const first = [...plugin.nvSelected];
        plugin.nvCurrentPage = 2; plugin.nvRenderPage(); plugin.renderBatchBar();
        $("#nvSelectPage").trigger("click").trigger("click");
        expect(plugin.nvSelected.size).toBe(2);
        expect([...plugin.nvSelected]).toEqual(expect.arrayContaining(first));
        $("#nvClearSelection").trigger("focus").trigger("click");
        expect(plugin.nvSelected.size).toBe(0);
        expect($("#nvSelectPage")).toHaveLength(1);
        expect(dom.window.document.activeElement.id).toBe("nvSelectPage");
        dom.window.close();
    });

    it("does not apply a delayed confirmation to a different selection of the same size", async () => {
        const { plugin, $, dom, context } = createHarness();
        plugin.hydrateVisibleCovers = vi.fn();
        plugin.featureNewVideoBatchController = { run: vi.fn() };
        await plugin.reloadNewVideoWorkspaceData();
        plugin.bindBatchActions();
        $('.nv-select[value="ABC-001"]').trigger("click");
        $("#batchMarkBlocked").trigger("click");
        const confirm = context.utils.q.mock.calls[0][2];
        $('.nv-select[value="ABC-001"], .nv-select[value="ABC-002"]').trigger("click");
        expect([...plugin.nvSelected]).toEqual(["ABC-002"]);
        await confirm();
        expect(plugin.featureNewVideoBatchController.run).not.toHaveBeenCalled();
        expect($("#batchMarkFavorite").prop("disabled")).toBe(false);
        plugin.dispose();
        dom.window.close();
    });

    it.each(["state", "decision", "search", "sort", "view"])("uses the latest %s after a pending workspace load", async action => {
        const { plugin, $, dom } = createHarness(), snapshot = await plugin.featureNewVideoWorkspaceController.loadWorkspace();
        let finish;
        plugin.featureNewVideoWorkspaceController.loadWorkspace = vi.fn(() => new Promise(resolve => finish = resolve));
        plugin.utils.debounce = fn => Object.assign(fn, { cancel() {} });
        plugin.hydrateVisibleCovers = vi.fn(); plugin.bindClick();
        const pending = plugin.reloadNewVideoWorkspaceData();
        if (action === "state") { snapshot.items[0].flags.favorite = true; $("#nvStateFilter").append('<option value="favorite">收藏</option>').val("favorite").trigger("change"); }
        if (action === "decision") { snapshot.items[0].decisionState = "ignored"; $("#nvDecisionFilter").append('<option value="ignored">已忽略</option>').val("ignored").trigger("change"); }
        if (action === "search") $("#nvSearch").val(snapshot.items[0].carNum).trigger("input");
        if (action === "sort") $("#nvSortBy").append('<option value="publishTime_asc">发行升序</option>').val("publishTime_asc").trigger("change");
        if (action === "view") plugin.setViewMode("actress");
        await Promise.resolve();
        expect($(action === "view" ? "#actress-card-container" : "#new-video-list-container").text()).toContain("加载中");
        finish(snapshot); await pending;
        expect(plugin.nvAllItemsMap.size).toBe(2);
        if (action === "view") expect($(".actress-card")).toHaveLength(1);
        else expect($("#nv-grid .nv-card")).toHaveLength(action === "sort" ? 2 : 1);
        if (action === "sort") expect(plugin.nvSortBy).toBe("publishTime_asc");
        expect(plugin.nvWorkspaceLoading).toBe(false);
        dom.window.close();
    });

    it.each(["older-first", "newer-first", "reopen"])("ignores obsolete workspace loads without clearing a newer loading state (%s)", async order => {
        const { plugin, $, dom } = createHarness(), snapshot = await plugin.featureNewVideoWorkspaceController.loadWorkspace(), completions = [];
        plugin.featureNewVideoWorkspaceController.loadWorkspace = vi.fn(() => new Promise(resolve => completions.push(resolve)));
        plugin.hydrateVisibleCovers = vi.fn();
        const first = plugin.reloadNewVideoWorkspaceData();
        if (order === "reopen") { plugin.cleanupNewVideoWorkspace(); plugin.nvWorkspaceMounted = true; }
        const second = plugin.reloadNewVideoWorkspaceData();
        if (order === "older-first") {
            completions[0]({ ...snapshot, items: [] }); await first;
            expect(plugin.nvWorkspaceLoading).toBe(true);
            expect($("#new-video-list-container").attr("aria-busy")).toBe("true");
        }
        completions[1](snapshot); await second;
        if (order !== "older-first") { completions[0]({ ...snapshot, items: [] }); await first; }
        expect(plugin.nvAllItemsMap.size).toBe(2);
        expect($("#nv-grid .nv-card")).toHaveLength(2);
        expect(plugin.nvWorkspaceLoading).toBe(false);
        dom.window.close();
    });

    it("shows a loading error in the current view and permits a filtered retry", async () => {
        const { plugin, $, dom } = createHarness(), snapshot = await plugin.featureNewVideoWorkspaceController.loadWorkspace();
        let reject;
        plugin.featureNewVideoWorkspaceController.loadWorkspace = vi.fn(() => new Promise((_resolve, fail) => reject = fail));
        const pending = plugin.reloadNewVideoWorkspaceData();
        plugin.setViewMode("actress"); reject(new Error("fixture failure")); await pending;
        expect($("#actress-card-container [role=alert] .jhs-state__title").text()).toBe("加载失败");
        expect($("#actress-card-container [role=alert] button").text()).toBe("重试");
        expect(plugin.nvWorkspaceLoading).toBe(false);
        plugin._viewMode = "list"; $("#nvSearch").val(snapshot.items[0].carNum);
        plugin.featureNewVideoWorkspaceController.loadWorkspace.mockResolvedValueOnce(snapshot); plugin.hydrateVisibleCovers = vi.fn();
        await plugin.reloadNewVideoWorkspaceData({ preservePage: true });
        expect($("#nv-grid .nv-card")).toHaveLength(1);
        dom.window.close();
    });

    it("owns Escape and settings listeners before loading and rejects an old dialog completion", async () => {
        const { plugin, $ } = createHarness(), listeners = new Set(), completions = [];
        plugin.runtimeServices.settings = {
            addEventListener: vi.fn((_name, listener) => listeners.add(listener)),
            removeEventListener: vi.fn((_name, listener) => listeners.delete(listener)),
        };
        const vendorOpen = vi.fn(() => vendorOpen.mock.calls.length), mounted = new Map();
        const layer = { open: vendorOpen, close: id => mounted.get(id)?.() };
        const esc = { setupEscClose: vi.fn(), releaseEscClose: vi.fn() };
        patchLayerRuntime(layer, esc, plugin.document);
        plugin.runtimeServices.dialog = layer;
        plugin.utils.getDialogArea = () => ["600px", "500px"];
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));
        plugin.bindClick = plugin.applyViewMode = plugin.renderTaskStatuses = vi.fn();
        plugin.reloadNewVideoWorkspaceData = vi.fn(() => new Promise(resolve => completions.push(resolve)));

        await plugin.openDialog();
        const first = vendorOpen.mock.calls[0][0], firstRoot = $('<div id="layui-layer1"></div>').append(first.content).appendTo("body");
        mounted.set(1, () => { first.end(); firstRoot.remove(); });
        first.success(firstRoot, 1);
        expect(esc.setupEscClose).toHaveBeenCalledWith(1);
        expect(listeners.size).toBe(1);
        layer.close(1);
        await plugin.openDialog();
        const second = vendorOpen.mock.calls[1][0], secondRoot = $('<div id="layui-layer2"></div>').append(second.content).appendTo("body");
        mounted.set(2, () => { second.end(); secondRoot.remove(); });
        second.success(secondRoot, 2);
        completions[0](); completions[1]();
        await Promise.resolve();
        first.end();
        expect(plugin.nvWorkspaceRoot).toBe(secondRoot);
        expect(listeners.size).toBe(1);
        layer.close(2);
        expect(listeners.size).toBe(0);
        expect(plugin.runtimeServices.settings.addEventListener).toHaveBeenCalledTimes(2);
        expect(esc.setupEscClose).toHaveBeenCalledTimes(2);
        expect(esc.releaseEscClose).toHaveBeenCalledTimes(2);
    });

    it("merges pending opens and never opens after disposal during tip loading", async () => {
        const { plugin } = createHarness();
        let finishTips;
        plugin.runtimeServices.dialog = { open: vi.fn() };
        plugin.getTaskButtonTips = vi.fn(() => new Promise(resolve => finishTips = resolve));
        const first = plugin.openDialog(), second = plugin.openDialog();
        await vi.waitFor(() => expect(plugin.getTaskButtonTips).toHaveBeenCalledOnce());
        plugin.dispose();
        finishTips({ favorite: "", newVideo: "" });
        await Promise.all([first, second]);
        expect(plugin.runtimeServices.dialog.open).not.toHaveBeenCalled();
    });

    it("does not let a disposed activation open after a replacement activation", async () => {
        const { plugin } = createHarness(), tips = [];
        plugin.runtimeServices.dialog = { open: vi.fn(() => 9) };
        plugin.utils.getDialogArea = () => ["600px", "500px"];
        plugin.getTaskButtonTips = vi.fn(() => new Promise(resolve => tips.push(resolve)));
        const first = plugin.openDialog();
        await vi.waitFor(() => expect(tips).toHaveLength(1));
        plugin.dispose(); plugin.prepareFeatureActivation();
        const second = plugin.openDialog();
        await vi.waitFor(() => expect(tips).toHaveLength(2));
        tips[0]({ favorite: "", newVideo: "" }); await first;
        expect(plugin.runtimeServices.dialog.open).not.toHaveBeenCalled();
        tips[1]({ favorite: "", newVideo: "" }); await second;
        expect(plugin.runtimeServices.dialog.open).toHaveBeenCalledOnce();
        expect(plugin.nvDialogId).toBe(9);
    });

    it("allows another open after a failed prerequisite", async () => {
        const { plugin } = createHarness();
        plugin.runtimeServices.dialog = { open: vi.fn(() => 9) };
        plugin.utils.getDialogArea = () => ["600px", "500px"];
        plugin.getTaskButtonTips = vi.fn().mockRejectedValueOnce(new Error("tips unavailable")).mockResolvedValueOnce({ favorite: "", newVideo: "" });
        await expect(plugin.openDialog()).rejects.toThrow("tips unavailable");
        await plugin.openDialog();
        expect(plugin.runtimeServices.dialog.open).toHaveBeenCalledOnce();
    });

    it("renders readable card tooltips while keeping actor text escaped", async () => {
        const { plugin, $, actresses } = createHarness();
        const name = 'Alice"><img id="jhs-tooltip-injection" src=x>';
        actresses[0].name = name;
        actresses[0].newVideoList[0].voteCount = 12;
        actresses[0].newVideoList[0].coverUrl = "https://img.example.test/thumbs/test.jpg";
        await plugin.reloadNewVideoWorkspaceData();
        const card = $('.nv-card[data-car="ABC-001"]');
        expect(card.attr("title")).toContain(`番号：ABC-001\n演员：${name}\n发行：2026-08-01`);
        expect(card.attr("title")).not.toContain("\\n");
        expect(card.find("#jhs-tooltip-injection")).toHaveLength(0);
        expect(card.find(".nv-card__rating").text()).toBe("12 人评价");
        expect(card.find(".nv-cover-img").attr("data-full")).toBe("https://img.example.test/covers/test.jpg");
        const image = card.find(".nv-cover-img")[0];
        vm.runInNewContext(`(function () { ${image.getAttribute("onerror")} }).call(image)`, { image });
        expect(card.find(".nv-cover-img").hasClass("jhs-is-hidden")).toBe(true);
        expect(card.find('[data-jhs-role="cover-fallback"]').hasClass("jhs-is-hidden")).toBe(false);
        expect(card.find(".nv-card__rating").text()).toBe("12 人评价");
        plugin.nvSelected.add("ABC-001");
        plugin.renderBatchBar();
        expect($("#batchMarkWatched").text()).toBe("已观看");
        expect($("#batchRemoveFromNewVideo").text()).toBe("从新作品列表移除");
        expect($(".jhs-new-video-batch__more summary [data-jhs-icon=chevron-down]")).toHaveLength(1);
    });

    it("settles missing or failed cover hydration and permits a later successful retry", async () => {
        for (const fails of [false, true]) {
            const { plugin, $ } = createHarness(), failure = new Error("synthetic cover request failure");
            const item = { carNum: "ABC-001", actressName: "Alice", actresses: ["Alice"], starId: "alice", flags: {}, decisionState: "pending" };
            plugin.nvFlatListCache = [item];
            const hydrate = plugin.hydrateVisibleCovers;
            plugin.hydrateVisibleCovers = vi.fn(async () => {});
            plugin.nvRenderPage();
            expect($(".nv-placeholder").text()).toBe("加载中…");
            plugin.getActorCoverRequest = fails ? vi.fn().mockRejectedValueOnce(failure) : vi.fn().mockResolvedValueOnce(new Map());
            await hydrate.call(plugin, [item], plugin.nvRenderGeneration);
            expect($(".nv-placeholder").text()).toBe("暂无封面");
            expect($(".nv-placeholder").hasClass("jhs-is-hidden")).toBe(false);
            expect(plugin.nvCoverCache.size).toBe(0);
            if (fails) expect(plugin.logger.warn).toHaveBeenCalledWith("获取演员封面失败: alice", failure);
            plugin.getActorCoverRequest.mockResolvedValueOnce(new Map([["ABC-001", { coverUrl: "https://img.example/cover.jpg" }]]));
            await hydrate.call(plugin, [item], plugin.nvRenderGeneration);
            expect(plugin.getActorCoverRequest).toHaveBeenCalledTimes(2);
            expect($(".nv-cover-img").attr("src")).toBe("https://img.example/cover.jpg");
            expect($('[data-jhs-role="cover-fallback"]').hasClass("jhs-is-hidden")).toBe(true);
        }
    });

    it("counts existing records with cleared flags as pending, matching the workspace", async () => {
        const {plugin,storageManager}=createHarness();
        const records=new Map([
            ["ABC-001",{carNum:"ABC-001",stateFlags:{favorite:false,downloaded:false,watched:false,blocked:false}}],
            ["ABC-002",{carNum:"ABC-002",stateFlags:{favorite:true}}],
        ]);
        storageManager.getCarMap.mockResolvedValue(records);
        plugin.renderCurrentView=vi.fn(async()=>{});
        plugin.renderTaskStatuses=vi.fn();
        await plugin.reloadNewVideoWorkspaceData();
        const pending=await plugin.getNewVideoFlatList();
        expect(pending.map(item=>item.carNum)).toEqual(["ABC-001"]);
        expect(await plugin.getPendingNewVideoTotal()).toBe(pending.length);
        records.get("ABC-002").stateFlags.favorite=false;
        expect(await plugin.getPendingNewVideoTotal()).toBe(2);
    });

    it("reads each source once and keeps view-only filtering in memory", async () => {
        const harness = createHarness();
        harness.plugin.renderCurrentView = vi.fn(async () => {}), harness.plugin.renderTaskStatuses = vi.fn();
        await harness.plugin.reloadNewVideoWorkspaceData();
        expect(harness.storageManager.getFavoriteActressList).toHaveBeenCalledOnce();
        expect(harness.storageManager.getCarMap).toHaveBeenCalledOnce();
        expect(harness.stateService.getNewVideoDecisions).toHaveBeenCalledOnce();
        expect(harness.plugin.nvAllItemsMap.has("ABC-001")).toBe(true);
        harness.$("#nvSearch").val("two");
        const filtered = await harness.plugin.getNewVideoFlatList();
        expect(filtered.map(item => item.carNum)).toEqual(["ABC-002"]);
        expect(harness.storageManager.getFavoriteActressList).toHaveBeenCalledOnce();
        expect(harness.storageManager.getCarMap).toHaveBeenCalledOnce();
    });

    it("coalesces invalidations and clears only successfully processed selection", async () => {
        vi.useFakeTimers();
        const { plugin } = createHarness();
        plugin.showNewVideoCount = vi.fn(async () => {}), plugin.reloadNewVideoWorkspaceData = vi.fn(async () => {});
        plugin.scheduleWorkspaceReload(), plugin.scheduleWorkspaceReload(), plugin.scheduleWorkspaceReload();
        await vi.runAllTimersAsync();
        expect(plugin.showNewVideoCount).toHaveBeenCalledOnce();
        expect(plugin.reloadNewVideoWorkspaceData).toHaveBeenCalledOnce();
        plugin.nvSelected = new Set(["ABC-001", "ABC-002", "ABC-003"]), plugin.renderBatchBar = vi.fn();
        plugin.applyProcessedSelection({ changed: ["abc_001", "ABC-002"] });
        expect([...plugin.nvSelected]).toEqual(["ABC-003"]);
    });

    it("hydrates only visible actors, deduplicates them, and rejects stale commits", async () => {
        const { plugin } = createHarness(), covers = new Map([["ABC-001", { coverUrl: "https://img/1.jpg" }], ["ABC-002", { coverUrl: "https://img/2.jpg" }]]);
        plugin.getActorCoverRequest = vi.fn(async () => covers);
        await plugin.hydrateVisibleCovers([{ carNum: "ABC-001", starId: "alice" }, { carNum: "ABC-002", starId: "alice" }], plugin.nvRenderGeneration);
        expect(plugin.getActorCoverRequest).toHaveBeenCalledOnce();
        expect(plugin.nvCoverCache.size).toBe(2);
        plugin.nvCoverCache = new Map, plugin.nvRenderGeneration++;
        await plugin.hydrateVisibleCovers([{ carNum: "ABC-001", starId: "alice" }], plugin.nvRenderGeneration - 1);
        expect(plugin.nvCoverCache.size).toBe(0);
    });

    it("renders and hydrates the current page without invalidating covers on checkbox changes", () => {
        const { plugin, $ } = createHarness();
        plugin.nvPageSize = 2, plugin.nvFlatListCache = Array.from({ length: 5 }, (_, index) => ({ carNum: `ABC-00${index + 1}`, actressName: "Alice", actresses: ["Alice"], starId: "alice", flags: {}, decisionState: "pending" }));
        plugin.hydrateVisibleCovers = vi.fn(async () => {}), plugin.renderBatchBar = vi.fn();
        const generation = plugin.nvRenderGeneration;
        plugin.nvRenderPage(generation);
        expect(plugin.hydrateVisibleCovers).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ carNum: "ABC-001" }), expect.objectContaining({ carNum: "ABC-002" })]), generation);
        expect(plugin.hydrateVisibleCovers.mock.calls[0][0]).toHaveLength(2);
        $(".nv-select").first().prop("checked", true).trigger("change");
        expect(plugin.nvRenderGeneration).toBe(generation);
    });

    it("renders imported actress fields through DOM setters and normalized URLs", async () => {
        const { plugin, $ } = createHarness();
        plugin._viewMode = "actress", plugin.nvJavDbUrl = "https://javdb.com", plugin.nvActressesCache = [{ starId: 'a\" onmouseover=\"alert(1)', name: '<img id="injected">', allName: ['Alias\" title=\"bad'], avatar: "javascript:alert(1)", newVideoList: [], lastPublishTime: '2026\" bad' }];
        plugin.getPendingNewVideoCount = () => 0, plugin.renderPagination = vi.fn();
        await plugin.renderActressCards();
        expect($("#injected")).toHaveLength(0);
        expect($(".actress-card-name").text()).toBe('<img id="injected">');
        expect($(".actress-card__profile").attr("href")).toContain("a%22%20onmouseover%3D%22alert(1)");
        expect($(".actress-card-avatar").attr("src")).toBe("https://c0.jdbstatic.com/images/actor_unknow.jpg");
    });

    it("keeps a saved actress edit successful when its invalidation event fails", async () => {
        const { plugin, $, actresses, storageManager } = createHarness();
        const dialog = { open: vi.fn(options => { $(plugin.document.body).append(options.content); }), close: vi.fn() };
        plugin.runtimeServices.dialog = dialog;
        plugin.utils.getDialogArea = () => ["400px", "auto"];
        storageManager.updateFavoriteActress = vi.fn(async () => true);
        plugin.events.emit = vi.fn(async () => { throw new Error("event channel closed"); });
        plugin.logger.warn.mockImplementation(() => deliverFeedback(() => { throw new Error("logger unavailable"); }));

        await plugin.editActress(actresses[0]);
        $("#edit-actress-name").val("Alice Updated");
        await dialog.open.mock.calls[0][0].btn2(1);

        expect(storageManager.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(plugin.events.emit).toHaveBeenCalledOnce();
        expect(plugin.notifications.error).not.toHaveBeenCalled();
        expect(plugin.notifications.ok).toHaveBeenCalledWith("已更新演员信息");
        expect(dialog.close).toHaveBeenCalledWith(1);
    });

    it("keeps the editor open and the original actress unchanged when persistence fails", async () => {
        const { plugin, $, actresses, storageManager } = createHarness();
        const dialog = { open: vi.fn(options => { $(plugin.document.body).append(options.content); }), close: vi.fn() };
        plugin.runtimeServices.dialog = dialog;
        plugin.utils.getDialogArea = () => ["400px", "auto"];
        storageManager.updateFavoriteActress = vi.fn(async () => { throw new Error("IndexedDB unavailable"); });
        plugin.events.emit = vi.fn();

        await plugin.editActress(actresses[0]);
        $("#edit-actress-name").val("Alice Updated");
        await dialog.open.mock.calls[0][0].btn2(1);

        expect(actresses[0].name).toBe("Alice");
        expect(plugin.notifications.error).toHaveBeenCalledWith("演员信息保存失败，请重试");
        expect(plugin.events.emit).not.toHaveBeenCalled();
        expect(dialog.close).not.toHaveBeenCalled();
    });

    it("does not claim an edit succeeded after another tab removed the actress", async () => {
        const { plugin, $, actresses, storageManager } = createHarness();
        const dialog = { open: vi.fn(options => { $(plugin.document.body).append(options.content); }), close: vi.fn() };
        plugin.runtimeServices.dialog = dialog;
        plugin.utils.getDialogArea = () => ["400px", "auto"];
        storageManager.updateFavoriteActress = vi.fn(async () => false);
        plugin.events.emit = vi.fn();

        await plugin.editActress(actresses[0]);
        $("#edit-actress-name").val("Alice Updated");
        await dialog.open.mock.calls[0][0].btn2(1);

        expect(actresses[0].name).toBe("Alice");
        expect(plugin.notifications.error).toHaveBeenCalledWith("演员信息保存失败，请重试");
        expect(plugin.events.emit).not.toHaveBeenCalled();
        expect(dialog.close).not.toHaveBeenCalled();
    });

    it("closes the editor after a durable edit even when the success toast fails", async () => {
        const { plugin, $, actresses, storageManager } = createHarness();
        const dialog = { open: vi.fn(options => { $(plugin.document.body).append(options.content); }), close: vi.fn() };
        plugin.runtimeServices.dialog = dialog;
        plugin.utils.getDialogArea = () => ["400px", "auto"];
        storageManager.updateFavoriteActress = vi.fn(async () => true);
        plugin.events.emit = vi.fn(async () => {});
        plugin.notifications.ok.mockImplementation(() => deliverFeedback(() => { throw new Error("toast unavailable"); }));

        await plugin.editActress(actresses[0]);
        $("#edit-actress-name").val("Alice Updated");
        await dialog.open.mock.calls[0][0].btn2(1);

        expect(storageManager.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(plugin.notifications.error).not.toHaveBeenCalled();
        expect(plugin.notifications.ok).toHaveBeenCalledExactlyOnceWith("已更新演员信息");
        expect(dialog.close).toHaveBeenCalledWith(1);
    });

    it("does not retry a completed actress uncollect when workspace invalidation fails", async () => {
        const { plugin, $, actresses, storageManager, runtimeServices } = createHarness();
        plugin._viewMode = "actress", plugin.nvJavDbUrl = "https://javdb.com", plugin.nvActressesCache = actresses;
        plugin.getPendingNewVideoCount = () => 0, plugin.renderPagination = vi.fn();
        plugin.document.head.append($("<meta name='csrf-token' content='synthetic-token'>")[0]);
        runtimeServices.actressInfo.uncollect = vi.fn(async () => ({ success: true }));
        storageManager.removeFavoriteActress = vi.fn(async () => true);
        plugin.events.emit = vi.fn(async () => { throw new Error("event channel closed"); });
        let confirmation;
        plugin.utils.q = vi.fn((_event, _message, callback) => { confirmation = callback(); });

        await plugin.renderActressCards();
        $(".btn-delete-actress").first().trigger("click");
        await expect(confirmation).resolves.toBeUndefined();
        expect(runtimeServices.actressInfo.uncollect).toHaveBeenCalledOnce();
        expect(storageManager.removeFavoriteActress).toHaveBeenCalledOnce();
        expect(plugin.events.emit).toHaveBeenCalledOnce();
    });
});

function installOwnedDialogs(harness, prepare = false) {
    const { plugin, $ } = harness, dialogs = new Map(); let nextId = 0;
    const dialog = {
        open: vi.fn(raw => {
            const options = prepare ? prepareDialogOptions(raw) : raw;
            // Real Layer 1.0.9 treats object content as a jQuery value and calls parents().
            if (typeof options.content === "object") {
                if (!options.content.parents("body").length) throw new TypeError("Layer requires mounted jQuery content");
                options.content.show();
            }
            const id = ++nextId, root = $('<div class="layui-layer"></div>').attr("id", `layui-layer${id}`).append(options.content).appendTo(plugin.document.body);
            dialogs.set(id, { options, root }); options.success?.(root, id); return id;
        }),
        close: vi.fn(id => { const item = dialogs.get(id); if (!item) return; dialogs.delete(id); item.root.remove(); item.options.end?.(); }),
    };
    plugin.runtimeServices.dialog = dialog;
    plugin.utils.getDialogArea = () => ["600px", "500px"];
    plugin.utils.getResponsiveArea = value => value;
    plugin.utils.setupEscClose = vi.fn(); plugin.utils.releaseEscClose = vi.fn();
    plugin.utils.debounce = fn => Object.assign(fn, { cancel: vi.fn() });
    return { dialog, dialogs };
}

describe("new video interaction ownership", () => {
    it("hydrates missing covers using the dialog scope with synchronous Feature scope injection", async () => {
        const harness = createHarness(), { plugin, runtimeServices, $, dom } = harness;
        const { dialog } = installOwnedDialogs(harness);
        $("body > .newVideoToolBox").remove();
        runtimeServices.storage.getLocal.mockImplementation(key => key === "jhs_newVideoViewMode" ? "list" : null);
        runtimeServices.actressInfo.movies.mockResolvedValue([{ carNum: "ABC-001", coverUrl: "https://img.example/cover.jpg" }]);
        const id = await plugin.openDialog();
        await vi.waitFor(() => expect($('.nv-card[data-car="ABC-001"] .nv-cover-img').attr("src")).toBe("https://img.example/cover.jpg"));
        expect(runtimeServices.actressInfo.movies).toHaveBeenCalledOnce();
        const scope = runtimeServices.actressInfo.movies.mock.calls[0][2].scope;
        expect(scope).toBe(plugin.nvDialogScope);
        expect(scope).not.toBe(plugin.getRuntimeService("scope")());
        dialog.close(id);
        expect(scope.disposed).toBe(true);
        dom.window.close();
    });

    it("cancels active cover consumers and skips queued actors after dialog close", async () => {
        const { plugin, runtimeServices, dom } = createHarness();
        const pending = [], release = vi.fn();
        runtimeServices.actressInfo.movies.mockImplementation((_site, { actorId }, { scope }) => {
            scope.ownRequestConsumer({ release });
            return new Promise(resolve => pending.push(() => resolve([{ carNum: actorId, coverUrl: "https://img.example/late.jpg" }])));
        });
        const run = plugin.hydrateVisibleCovers(["ABC-101", "ABC-102", "ABC-103", "ABC-104"].map(carNum => ({ starId: carNum, carNum })), plugin.nvRenderGeneration);
        expect(pending).toHaveLength(3);
        plugin.nvDialogScope.dispose();
        expect(release).toHaveBeenCalledTimes(3);
        pending.forEach(resolve => resolve());
        await run;
        expect(runtimeServices.actressInfo.movies).toHaveBeenCalledTimes(3);
        expect(plugin.nvCoverCache.size).toBe(0);
        expect(plugin.nvActorCoverRequests.size).toBe(0);
        dom.window.close();
    });

    it("closes the stale editor after a rebind so untouched fields cannot overwrite the merge", async () => {
        const harness = createHarness(), { plugin, actresses, stateService, dom } = harness, { dialogs } = installOwnedDialogs(harness);
        plugin.notifyCommittedNewVideoChange = vi.fn(async () => {});
        await plugin.editActress(actresses[0]);
        expect(plugin.editor).not.toBeNull();
        stateService.rebindFavoriteActress.mockResolvedValueOnce({ ok: true, merged: true, actress: { ...actresses[0], starId: "alice-2", name: "Merged" } });

        await plugin.applyActorRebind(actresses[0], { starId: "alice-2", name: "Merged" });

        expect(plugin.editor).toBeNull();
        expect(dialogs.size).toBe(0);
        dom.window.close();
    });

    it("closes rebind dialogs when the workspace is cleaned up", async () => {
        const harness = createHarness(), { plugin, actresses, dom } = harness, { dialogs } = installOwnedDialogs(harness);
        const rebindId = await plugin.openRebindActorDialog(actresses[0]);
        expect(dialogs.has(rebindId)).toBe(true);

        plugin.cleanupNewVideoWorkspace();

        expect(dialogs.has(rebindId)).toBe(false);
        dom.window.close();
    });

    it("omits stale actressProfile when saving editActress and closes editor-owned rebind dialogs on editor close", async () => {
        const harness = createHarness(), { plugin, actresses, storageManager, dom } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        storageManager.updateFavoriteActress = vi.fn(async () => true);
        plugin.events.emit = vi.fn(async () => {});
        const recordWithProfile = {
            ...actresses[0],
            actressProfile: { url: "https://ja.wikipedia.org/wiki/Alice", height: "160cm", braSize: "D", matchedName: "Alice" },
        };
        await plugin.editActress(recordWithProfile);
        plugin.editor.root.find("#edit-remark").val("updated note");
        await dialog.open.mock.calls[0][0].btn2(plugin.editor.id);
        expect(storageManager.updateFavoriteActress).toHaveBeenCalledOnce();
        const savedPayload = storageManager.updateFavoriteActress.mock.calls[0][0];
        expect(Object.hasOwn(savedPayload, "actressProfile")).toBe(false);
        expect(savedPayload.remark).toBe("updated note");

        await plugin.editActress({ ...actresses[0], actressProfile: null });
        plugin.editor.root.find("#rebind-actor-id-btn").trigger("click");
        await vi.waitFor(() => expect(dialogs.size).toBe(2));
        plugin.closeActressEditor();
        expect(dialogs.size).toBe(0);
        dom.window.close();
    });

    it("uses labels for all seven editor fields and opens one editor for a repeated actor action", async () => {
        const harness = createHarness(), { plugin, actresses, dom } = harness, { dialog } = installOwnedDialogs(harness);
        await plugin.editActress(actresses[0]); await plugin.editActress(actresses[0]);
        expect(dialog.open).toHaveBeenCalledOnce();
        const controls = plugin.editor.root.find("input,textarea,select").get();
        expect(controls).toHaveLength(7);
        for (const control of controls) expect(control.labels.length, control.id).toBe(1);
        plugin.dispose(); dom.window.close();
    });
    it("cancels the editor request consumer and loading surface on close, ignoring a late result", async () => {
        const harness = createHarness(), { plugin, actresses, runtimeServices, context, dom } = harness, { dialog } = installOwnedDialogs(harness);
        let resolveSearch, requestScope; const release = vi.fn(), closeLoading = vi.fn();
        context.loading.mockReturnValue({ close: closeLoading }); plugin.avatarSources = [{ id: "fixture", name: "Fixture" }];
        runtimeServices.actressInfo.searchAvatars = vi.fn((_names, _source, { scope }) => { requestScope = scope; scope.ownRequestConsumer({ release }); return new Promise(resolve => resolveSearch = resolve); });
        await plugin.editActress(actresses[0]);
        const pending = plugin.searchAvatar(); await plugin.searchAvatar();
        expect(runtimeServices.actressInfo.searchAvatars).toHaveBeenCalledOnce();
        dialog.close(plugin.editor.id);
        expect(requestScope.disposed).toBe(true); expect(release).toHaveBeenCalledOnce(); expect(closeLoading).toHaveBeenCalledOnce();
        resolveSearch(["https://img.example/late.jpg"]); await pending;
        expect(dialog.open).toHaveBeenCalledOnce(); expect(plugin.notifications.error).not.toHaveBeenCalled();
        expect(plugin._editActressRoot).toBeNull(); dom.window.close();
    });
    it("allows a replacement search after editing the name and rejects the older response", async () => {
        const harness = createHarness(), { plugin, actresses, runtimeServices, dom } = harness, { dialog } = installOwnedDialogs(harness);
        const completions = []; plugin.avatarSources = [{ id: "fixture", name: "Fixture" }];
        runtimeServices.actressInfo.searchAvatars = vi.fn((_names, _source, { scope }) => new Promise(resolve => completions.push({ resolve, scope })));
        await plugin.editActress(actresses[0]); const first = plugin.searchAvatar();
        plugin.editor.root.find("#edit-actress-name").val("Replacement").trigger("input");
        expect(completions[0].scope.disposed).toBe(true);
        const second = plugin.searchAvatar(); completions[1].resolve(["https://img.example/new.jpg"]); await second;
        expect(dialog.open).toHaveBeenCalledTimes(2);
        expect(dom.window.document.querySelector('.gfriends-selectable-img').getAttribute('src')).toBe("https://img.example/new.jpg");
        completions[0].resolve(["https://img.example/old.jpg"]); await first;
        expect(dialog.open).toHaveBeenCalledTimes(2);
        plugin.dispose(); dom.window.close();
    });
    it("releases an orphaned editor and normalizes every native child content node for real Layer", async () => {
        const harness = createHarness(), { plugin, actresses, runtimeServices, dom } = harness, { dialog, dialogs } = installOwnedDialogs(harness, true);
        let finishSearch, requestScope; plugin.avatarSources = [{ id: "fixture", name: "Fixture" }];
        runtimeServices.actressInfo.searchAvatars = vi.fn((_names, _source, { scope }) => { requestScope = scope; return new Promise(resolve => finishSearch = resolve); });
        await plugin.editActress(actresses[0]); const editor = plugin.editor;
        const content = dom.window.document.createElement("div"); content.textContent = "Child content";
        const child = plugin.openEditorChild(editor, { type: 1, content, title: "Child" });
        expect(dialog.open.mock.calls.at(-1)[0].content.jquery).toBeDefined();
        dialogs.get(child.id).root.remove(); await Promise.resolve();
        expect(child.scope.disposed).toBe(true); expect(plugin.editor).toBe(editor);
        const pending = plugin.searchAvatar(); dialogs.get(editor.id).root.remove(); await Promise.resolve();
        expect(requestScope.disposed).toBe(true); expect(plugin.editor).toBeNull();
        finishSearch(["https://img.example/late.jpg"]); await pending;
        expect(dialog.open).toHaveBeenCalledTimes(2); expect(plugin.notifications.error).not.toHaveBeenCalled(); dom.window.close();
    });
    it("owns candidate image events and the selection close timer with the editor", async () => {
        vi.useFakeTimers();
        const harness = createHarness(), { plugin, actresses, runtimeServices, dom, $ } = harness, { dialog, dialogs } = installOwnedDialogs(harness);
        plugin.avatarSources = [{ id: "fixture", name: "Fixture" }];
        runtimeServices.actressInfo.searchAvatars = vi.fn(async () => ["https://img.example/chosen.jpg"]);
        await plugin.editActress(actresses[0]); const editor = plugin.editor; await plugin.searchAvatar();
        const candidate = $(dom.window.document.querySelector(".gfriends-image-item-wrapper")), image = candidate.find("img");
        expect(candidate[0].tagName).toBe("BUTTON");
        expect(candidate.attr("aria-pressed")).toBe("false");
        candidate.trigger("click"); expect(editor.root.find("#edit-actress-avatar").val()).toBe("https://img.example/chosen.jpg");
        expect(candidate.attr("aria-pressed")).toBe("true");
        expect(vi.getTimerCount()).toBe(1);
        dialog.close(editor.id);
        expect(dialogs.size).toBe(0); expect(vi.getTimerCount()).toBe(0);
        await plugin.editActress({ starId: "replacement", name: "Replacement" });
        const replacement = plugin.editor;
        candidate.trigger("click");
        expect(replacement.root.find("#edit-actress-avatar").val()).toBe("");
        image.trigger("error"); expect(plugin.notifications.error).not.toHaveBeenCalled();
        await vi.runAllTimersAsync(); expect(plugin.editor).toBe(replacement);
        plugin.dispose(); dom.window.close();
    });
    it("closes CDN selection and candidates when its owning Feature scope is disposed", async () => {
        const harness = createHarness(), { plugin, actresses, dom } = harness, { dialogs } = installOwnedDialogs(harness);
        const featureScope = new LifecycleScope("fixture-new-video"); plugin.runtimeServices.scope = () => featureScope;
        plugin.avatarSources = [{ id: "fixture", name: "Fixture" }];
        await plugin.editActress(actresses[0]); plugin.editor.root.find("#select-cdn-btn").trigger("click");
        expect(dialogs.size).toBe(2); featureScope.dispose();
        expect(dialogs.size).toBe(0); expect(plugin.editor).toBeNull(); dom.window.close();
    });
    it("prevents concurrent saves and never closes a newer editor when an older save completes", async () => {
        const harness = createHarness(), { plugin, actresses, storageManager, dom } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        let finishSave; storageManager.updateFavoriteActress = vi.fn(() => new Promise(resolve => finishSave = resolve)); plugin.events.emit = vi.fn(async () => {});
        await plugin.editActress(actresses[0]); const old = plugin.editor, oldOptions = dialogs.get(old.id).options;
        old.root.find("#edit-actress-name").val("Old write"); const pending = oldOptions.btn2(old.id); await oldOptions.btn2(old.id);
        expect(storageManager.updateFavoriteActress).toHaveBeenCalledOnce(); dialog.close(old.id);
        await plugin.editActress({ starId: "new", name: "New editor" }); const current = plugin.editor;
        finishSave(true); await pending;
        expect(plugin.editor).toBe(current); expect(dialogs.has(current.id)).toBe(true);
        expect(plugin.notifications.ok).not.toHaveBeenCalled(); expect(plugin.events.emit).toHaveBeenCalledOnce();
        plugin.dispose(); dom.window.close();
    });
    it("releases editor work immediately but retains Layer object content until its animated end", async () => {
        vi.useFakeTimers();
        const harness = createHarness(), { plugin, actresses, dom } = harness, { dialog, dialogs } = installOwnedDialogs(harness);
        dialog.close.mockImplementation(id => {
            const item = dialogs.get(id);
            if (!item) return;
            setTimeout(() => {
                expect(item.options.content[0].isConnected).toBe(true);
                dialogs.delete(id); item.root.remove(); item.options.end?.();
            }, 200);
        });
        await plugin.editActress(actresses[0]); const editor = plugin.editor;
        const content = dom.window.document.createElement("div"), child = plugin.openEditorChild(editor, { type: 1, content, title: "Candidate" });
        plugin.closeActressEditor();
        expect(editor.scope.disposed).toBe(true); expect(child.scope.disposed).toBe(true);
        expect(content.isConnected).toBe(true); expect(editor.root[0].isConnected).toBe(true);
        await vi.advanceTimersByTimeAsync(200);
        expect(content.isConnected).toBe(false); expect(editor.root[0].isConnected).toBe(false);
        expect(dialogs.size).toBe(0); dom.window.close();
    });
    it("withdraws actor batch actions during reload, across a failed tab switch and until retry succeeds", async () => {
        const harness = createHarness(), { plugin, actresses, dom, $ } = harness;
        installOwnedDialogs(harness);
        $("body > .newVideoToolBox").remove();
        actresses.push({ name: "Other", starId: "other", newVideoList: ["ABC-003"] });
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));
        plugin.hydrateVisibleCovers = vi.fn();
        const run = vi.fn(async () => ({ changed: [] }));
        plugin.featureNewVideoBatchController = { run };
        await plugin.openDialog();
        await vi.waitFor(() => expect($("[data-nv-actor-id=other]")).toHaveLength(1));
        plugin.nvSelected = new Set(["ABC-001", "ABC-002"]);
        $("[data-nv-actor-id=other]").trigger("click");
        await vi.waitFor(() => expect($(".nv-card")).toHaveLength(1));
        $("#nvSelectFiltered").trigger("click");
        expect([...plugin.nvSelected]).toEqual(["ABC-003"]);
        const oldButton = $("#batchMarkFavorite")[0];
        expect(oldButton).toBeTruthy();
        let fail;
        vi.spyOn(plugin.featureNewVideoWorkspaceController, "loadWorkspace").mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        const pending = plugin.reloadNewVideoWorkspaceData();
        expect($("#new-video-list-footer button")).toHaveLength(0);
        $("#nvViewList").trigger("click");
        fail(new Error("synthetic workspace error"));
        await pending;
        expect($("#new-video-list-container").text()).toContain("加载失败");
        expect([...plugin.nvSelected]).toEqual(["ABC-001", "ABC-002"]);
        plugin.renderBatchBar();
        expect($("#new-video-list-footer button")).toHaveLength(0);
        plugin.executeBatchAction(oldButton.id, { currentTarget: oldButton });
        expect(run).not.toHaveBeenCalled();
        $("#new-video-list-container button").trigger("click");
        await vi.waitFor(() => expect($("#new-video-list-footer").text()).toContain("已选 2 项"));
        $("#batchMarkFavorite").trigger("click");
        expect(run).toHaveBeenCalledOnce();
        expect(run.mock.calls[0][1].map(row => row.carNum)).toEqual(["ABC-001", "ABC-002"]);
        plugin.dispose();
        dom.window.close();
    });

    it("opens the exact actor's pending works and returns to the same page, search, selection and scroll", async () => {
        const harness = createHarness(), { plugin, runtimeServices, stateService, actresses, dom, $ } = harness;
        installOwnedDialogs(harness);
        $("body > .newVideoToolBox").remove();
        actresses.unshift({ name: "Alice", starId: "other", newVideoList: ["ABC-001", "ABC-003", "ABC-004"] });
        actresses[1].newVideoList.push({ carNum: "ABC-001" }, { carNum: "ABC-005" });
        stateService.getNewVideoDecisions.mockResolvedValue({ "ABC-005": { action: "ignored" } });
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));
        plugin.pageSize = 1;
        plugin.hydrateVisibleCovers = vi.fn();
        await plugin.openDialog();
        await vi.waitFor(() => expect($("[data-nv-actor-id=other]")).toHaveLength(1));
        $("#nvSearch").val("Ali");
        $("#nvDecisionFilter").val("ignored");
        plugin.currentPage = 2;
        await plugin.renderActressCards();
        plugin.nvSelected.add("ABC-003");
        const grid = $("#actress-card-container");
        grid.scrollTop(107);
        $(".newVideoToolBox").scrollTop(12);
        expect($("[data-nv-actor-id=alice]").text()).toBe("2 新");
        $("[data-nv-actor-id=alice]").trigger("click");
        await vi.waitFor(() => expect($(".nv-card")).toHaveLength(2));
        expect(plugin.nvFlatListCache.map(item => item.carNum).sort()).toEqual(["ABC-001", "ABC-002"]);
        expect($("#nvReturnToActor").prop("hidden")).toBe(false);
        expect($("#nv-filter-panel").prop("hidden")).toBe(true);
        expect(plugin.nvSelected.size).toBe(0);
        $("#nvSelectFiltered").trigger("click");
        expect([...plugin.nvSelected].sort()).toEqual(["ABC-001", "ABC-002"]);
        $("#nvReturnToActor").trigger("click");
        expect(plugin.currentPage).toBe(2);
        expect(grid.scrollTop()).toBe(107);
        expect($(".newVideoToolBox").scrollTop()).toBe(12);
        expect($("#nvSearch").val()).toBe("Ali");
        expect($("#nvDecisionFilter").val()).toBe("ignored");
        expect([...plugin.nvSelected]).toEqual(["ABC-003"]);
        expect(dom.window.document.activeElement).toBe($("[data-nv-actor-id=alice]")[0]);
        expect(runtimeServices.storage.setLocal).not.toHaveBeenCalled();
        expect(stateService.getFavoriteActressList).toHaveBeenCalledTimes(1);
        plugin.dispose();
        dom.window.close();
    });
    it("keeps filters and commands on the same controls through profile and view changes", async () => {
        const harness = createHarness(), { plugin, runtimeServices, dom, $ } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        let profile = "compact"; runtimeServices.profile.current = () => profile;
        $("body > .newVideoToolBox").remove();
        $("body > .newVideoToolBox").remove();
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" })); plugin.reloadNewVideoWorkspaceData = vi.fn(async () => {}); plugin.renderCurrentView = vi.fn();
        await plugin.openDialog(); const root = plugin.nvWorkspaceRoot;
        expect(root.find(".newVideoToolBox").attr("data-jhs-compact")).toBe("true");
        expect(root.find("#nv-filter-panel").prop("hidden")).toBe(true); expect(root.find("#jhs-task-status-list").prop("hidden")).toBe(true);
        const filter = root.find("#nvDecisionFilter")[0]; root.find("#nvDecisionFilter").val("ignored");
        plugin.setViewMode("list");
        expect(root.find(".jhs-new-video-toolbar__actions #checkNewVideo")).toHaveLength(1);
        expect(root.find(".jhs-new-video-more__menu #checkFavoriteActress")).toHaveLength(1);
        const workBackfill = root.find(".jhs-new-video-more__menu #nvBackfillWorkIndex");
        const scope = plugin.nvDialogScope;
        plugin.nvJavDbUrl = "https://javdb.com";
        plugin.runtimeServices.settings.snapshot = () => ({ checkRequestSleep: 1200, checkConcurrencyCount: 1 });
        plugin.requestWorkBackfill = vi.fn(async () => {});
        workBackfill.trigger("click");
        expect(plugin.requestWorkBackfill).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "https://javdb.com", scope, concurrency: 1, delayMs: 1200 }));
        await vi.waitFor(() => expect(workBackfill.prop("disabled")).toBe(false));
        root.find("#nvFilterToggle").trigger("click"); expect(root.find("#nv-filter-panel").prop("hidden")).toBe(false);
        expect(root.find("#nvFilterToggle").attr("aria-label")).toContain("决策：已忽略");
        profile = "wide"; runtimeServices.profile.dispatchEvent(new dom.window.Event("profile.changed"));
        expect(root.find(".jhs-new-video-toolbar__actions button")).toHaveLength(6);
        expect(root.find(".jhs-new-video-toolbar__actions #nvBackfillProfiles")).toHaveLength(1);
        expect(root.find(".jhs-new-video-toolbar__actions #nvBackfillWorkIndex")[0]).toBe(workBackfill[0]);
        profile = "compact"; runtimeServices.profile.dispatchEvent(new dom.window.Event("profile.changed"));
        expect(root.find("#nvDecisionFilter")[0]).toBe(filter); expect($(filter).val()).toBe("ignored");
        expect(root.find("#nv-filter-panel").prop("hidden")).toBe(false);
        const persisted = runtimeServices.storage.setLocal.mock.calls.map(call => call[0]); expect(persisted).toEqual(["jhs_newVideoViewMode"]);
        dialog.close(plugin.nvDialogId); expect(dialogs.size).toBe(0); expect(scope.signal.aborted).toBe(true); dom.window.close();
    });
    it("renders unavailable actor sources in a full-width panel separate from task cards", async () => {
        const harness = createHarness(), { plugin, runtimeServices, dom, $ } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        plugin.runtimeServices.sourceHealth = {
            list: vi.fn(() => [
                { starId: "a1", name: "Actor One", retryAt: 1794800000000 },
                { starId: "a2", name: "Actor Two", retryAt: 1794800001000 },
                { starId: "a3", name: "Actor Three", retryAt: 1794800002000 },
            ])
        };
        $("body > .newVideoToolBox").remove();
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" })); plugin.reloadNewVideoWorkspaceData = vi.fn(async () => {}); plugin.renderCurrentView = vi.fn();
        await plugin.openDialog();
        const statusList = plugin.nvWorkspaceRoot.find("#jhs-task-status-list");
        expect(statusList.find(".jhs-task-status")).toHaveLength(3);
        const panel = statusList.find("section.jhs-source-health-panel");
        expect(panel).toHaveLength(1);
        expect(panel.attr("aria-label")).toBe("来源不可用的演员");
        expect(panel.text()).toContain("来源不可用：3 位演员");
        expect(panel.find("details.jhs-source-health-details").prop("open")).toBe(true);
        expect(panel.find(".jhs-source-health-item")).toHaveLength(3);
        expect(panel.find(".jhs-setting-row")).toHaveLength(0);
        expect(panel.find("button.jhs-btn.jhs-btn--secondary[data-source-retry]")).toHaveLength(3);
        expect(panel.find('a.jhs-btn[href="https://javdb.com/actors/a1?t=d"]')).toHaveLength(1);
        expect(panel.find("button.jhs-btn[data-source-rebind]")).toHaveLength(3);
        expect(panel.find("button.jhs-btn[data-source-remove]")).toHaveLength(3);
        dialog.close(plugin.nvDialogId); expect(dialogs.size).toBe(0); dom.window.close();
    });

    it("supports actor source rebind search/manual selection and 404 local removal", async () => {
        const harness = createHarness(), { plugin, actresses, stateService, runtimeServices, dom, $ } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        const clear = vi.fn();
        plugin.runtimeServices.sourceHealth = { list: vi.fn(() => [{ starId: "alice", name: "Alice", retryAt: 1794800000000 }]), clear };
        plugin.notifyCommittedNewVideoChange = vi.fn(async () => {});
        runtimeServices.actressInfo.searchActors.mockResolvedValueOnce({
            state: "valid",
            actors: [{ starId: "alice-new", name: "Alice Merged", allName: ["Alice Merged", "Alias"], avatar: "https://img.example/new.jpg", actressType: "censored" }],
        });
        stateService.rebindFavoriteActress.mockResolvedValueOnce({ ok: true, merged: false, actress: { ...actresses[0], starId: "alice-new", name: "Alice Merged" } });
        $("body > .newVideoToolBox").remove();
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));
        plugin.reloadNewVideoWorkspaceData = vi.fn(async () => {});
        plugin.renderCurrentView = vi.fn();

        await plugin.openDialog();
        plugin.nvActressesCache = [...actresses];
        plugin.renderTaskStatuses();
        plugin.nvWorkspaceRoot.find('[data-source-rebind="alice"]').trigger("click");
        await vi.waitFor(() => expect(dialogs.size).toBe(2));
        const rebindDialog = [...dialogs.values()][1];
        await vi.waitFor(() => expect(rebindDialog.root.find('[data-candidate-id="alice-new"]')).toHaveLength(1));
        rebindDialog.root.find('[data-candidate-id="alice-new"]').trigger("click");
        await vi.waitFor(() => expect(stateService.rebindFavoriteActress).toHaveBeenCalledWith({
            fromStarId: "alice", toStarId: "alice-new", name: "Alice Merged", allName: ["Alice Merged", "Alias"], avatar: "https://img.example/new.jpg", actressType: "censored",
        }));
        expect(clear).toHaveBeenCalledWith("https://javdb.com", "alice");
        expect(clear).toHaveBeenCalledWith("https://javdb.com", "alice-new");
        expect(harness.beans.TaskPlugin.checkOneNewVideo).toHaveBeenCalledWith(expect.objectContaining({ starId: "alice-new" }));

        await plugin.editActress(actresses[0]);
        expect(plugin.editor.root.find("#edit-actress-starid").val()).toBe("alice");
        expect(plugin.editor.root.find("#rebind-actor-id-btn")).toHaveLength(1);
        plugin.closeActressEditor();

        plugin.nvJavDbUrl = "https://javdb.com";
        plugin.nvCarMapCache = new Map();
        plugin.renderActressCards();
        expect($("#actress-card-container .jhs-badge--danger").text()).toContain("来源不可用");
        plugin.utils.q = vi.fn((_ev, _msg, onConfirm) => onConfirm());
        const remove = $("#actress-card-container button").filter((_index, item) => item.textContent === "移除");
        expect(remove.hasClass("jhs-icon-btn")).toBe(false);
        expect(remove.hasClass("btn-delete-actress")).toBe(false);
        remove.trigger("click");
        await vi.waitFor(() => expect(stateService.removeFavoriteActress).toHaveBeenCalledWith("alice"));
        expect(runtimeServices.actressInfo.uncollect).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(plugin.notifications.ok).toHaveBeenCalledWith("已移除「Alice」"));

        dialog.close(plugin.nvDialogId); expect(dialogs.size).toBe(0); dom.window.close();
    });

    it("filters both actress and list views by body measurements, falls back to alias map when starIds missing, renders body row safely, and cancels debounce on cleanup", async () => {
        const harness = createHarness(), { plugin, $, actresses, dom, context } = harness;
        context.renderStateView = (container, options) => {
            container.empty().append($("<div></div>").text(options.title || ""));
            if (options.actionLabel && options.onAction) {
                container.append($('<button type="button"></button>').text(options.actionLabel).on("click", options.onAction));
            }
            return container;
        };
        actresses[0].actressProfileVerifiedUrl = "https://ja.wikipedia.org/wiki/Alice";
        actresses[0].actressProfile = {
            url: "https://ja.wikipedia.org/wiki/Alice",
            birthday: "1996年1月1日", age: "30岁", height: "162cm", weight: "",
            threeSizeText: "88 - 58 - 86", braSize: "E", matchedName: "Alice",
        };
        actresses.push({
            name: "Bella", allName: ["Bella Alias"], starId: "bella", actressType: "uncensored",
            actressProfileVerifiedUrl: "https://ja.wikipedia.org/wiki/Bella",
            actressProfile: {
                url: "https://ja.wikipedia.org/wiki/Bella",
                birthday: "2000年1月1日", age: "26岁", height: "152cm", weight: "",
                threeSizeText: "95 - 58 - 88", braSize: "I", matchedName: "Bella",
            },
            newVideoList: [{ carNum: "BEL-001", title: "Bella Work", publishTime: "2026-08-03" }],
        });
        plugin.hydrateVisibleCovers = vi.fn();
        plugin.nvWorkspaceRoot = $(".newVideoToolBox");
        plugin.bindClick();
        const cancelSpy = vi.spyOn(plugin.nvBodyFilterDebounced, "cancel");
        await plugin.reloadNewVideoWorkspaceData();

        // List view: height >= 160 matches Alice's 2 works
        $("#nvHeightMin").val("160").trigger("input");
        await vi.waitFor(() => expect($("#nv-grid .nv-card")).toHaveLength(2));
        expect($("#nvBodyReset").prop("hidden")).toBe(false);

        // List view: alias fallback when item.starIds missing
        const legacyItem = { carNum: "LEGACY-1", actressName: "Bella Alias", actresses: ["Bella Alias"], starIds: [], flags: {}, decisionState: "pending", categories: ["uncensored"], publishTime: "2026-08-04" };
        plugin.nvAllItemsMap.set("LEGACY-1", legacyItem);
        $("#nvHeightMin").val("");
        $(".jhs-nv-cup-checkbox[value='H+']").prop("checked", true).trigger("change");
        const flat = await plugin.getNewVideoFlatList();
        expect(flat.map(item => item.carNum)).toEqual(["LEGACY-1", "BEL-001"]);

        // Empty state + reset button clears body filter
        $("#nvAgeMax").val("18").trigger("input");
        await vi.waitFor(() => expect($("#new-video-list-container").text()).toContain("暂无符合筛选的影片"));
        $("#new-video-list-container button").trigger("click");
        expect($(".jhs-nv-cup-checkbox:checked")).toHaveLength(0);
        expect($("#nvAgeMax").val()).toBe("");
        await vi.waitFor(() => expect($("#nv-grid .nv-card")).toHaveLength(4));

        // Actress view: displays 身材 row safely & filters by cup/height
        plugin.setViewMode("actress");
        await vi.waitFor(() => expect($(".actress-card")).toHaveLength(2));
        expect($(".actress-card[data-starId='alice']").text()).toContain("162cm · E杯 · 88 - 58 - 86 · 30岁");
        $("#nvHeightMin").val("160").trigger("input");
        await vi.waitFor(() => expect($(".actress-card")).toHaveLength(1));
        $("#nvBodyReset").trigger("click");
        await vi.waitFor(() => expect($(".actress-card")).toHaveLength(2));

        // Cleanup cancels body filter debouncer & clears pre-parsed caches
        plugin.cleanupNewVideoWorkspace();
        expect(cancelSpy).toHaveBeenCalled();
        expect(plugin.nvMeasurementsByStarId.size).toBe(0);
        expect(plugin.nvMeasurementsByName.size).toBe(0);
        dom.window.close();
    });

    it("exits uncollect early with error notice when csrfToken is missing", async () => {
        const { plugin, $, actresses, runtimeServices, dom } = createHarness();
        plugin._viewMode = "actress";
        plugin.nvJavDbUrl = "https://javdb.com";
        plugin.nvActressesCache = actresses;
        plugin.getPendingNewVideoCount = () => 0;
        plugin.renderPagination = vi.fn();
        plugin.utils.q = vi.fn((_ev, _msg, onConfirm) => onConfirm());
        await plugin.renderActressCards();
        await $(".btn-delete-actress").first().trigger("click");
        await vi.waitFor(() => expect(plugin.notifications.error).toHaveBeenCalledWith("缺少站方请求令牌，请刷新 JavDB 页面后重试"));
        expect(runtimeServices.actressInfo.uncollect).not.toHaveBeenCalled();
        dom.window.close();
    });

    it("resolves unavailable actor retry while initial workspace load is pending and preserves task panel", async () => {
        const harness = createHarness(), { plugin, stateService, dom, $ } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        const clear = vi.fn();
        plugin.runtimeServices.sourceHealth = { list: vi.fn(() => [{ starId: "alice", name: "Alice", retryAt: 1794800000000 }]), clear };
        const checkOneNewVideo = vi.fn(async actress => { clear("https://javdb.com", actress.starId); });
        harness.beans.TaskPlugin.singleTaskKey = "jhs-single-task";
        harness.beans.TaskPlugin.checkOneNewVideo = checkOneNewVideo;
        Object.defineProperty(dom.window.navigator, "locks", {
            configurable: true,
            value: { request: (_name, _opts, fn) => Promise.resolve(fn({ name: _name })) },
        });
        let releaseLoad;
        stateService.getCarMap.mockImplementationOnce(() => new Promise(resolve => { releaseLoad = () => resolve(new Map()); }));
        $("body > .newVideoToolBox").remove();
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));
        const renderStatusesSpy = vi.spyOn(plugin, "renderTaskStatuses");

        await plugin.openDialog();
        expect(plugin.nvWorkspaceLoading).toBe(true);
        expect(renderStatusesSpy).toHaveBeenCalledTimes(1);
        const initialButton = plugin.nvWorkspaceRoot.find('[data-source-retry="alice"]')[0];
        expect(initialButton).toBeTruthy();

        // Retry clicked before loadWorkspace finishes should still resolve Alice from StateService
        $(initialButton).trigger("click");
        await vi.waitFor(() => expect(checkOneNewVideo).toHaveBeenCalledWith(expect.objectContaining({ starId: "alice" })));

        releaseLoad();
        await vi.waitFor(() => expect(plugin.nvWorkspaceLoading).toBe(false));
        // Initial load completion skips redundant task-status re-render (called once on open + once by runManualTask finally)
        expect(renderStatusesSpy).toHaveBeenCalledTimes(2);
        dialog.close(plugin.nvDialogId); expect(dialogs.size).toBe(0); dom.window.close();
    });

    it("handles resolveActress failures cleanly and guards duplicate retry clicks while pending", async () => {
        const harness = createHarness(), { plugin, stateService, dom, $ } = harness, { dialogs, dialog } = installOwnedDialogs(harness);
        plugin.runtimeServices.sourceHealth = { list: vi.fn(() => [{ starId: "alice", name: "Alice", retryAt: 1794800000000 }]), clear: vi.fn() };
        const checkOneNewVideo = vi.fn(async () => {});
        harness.beans.TaskPlugin.singleTaskKey = "jhs-single-task";
        harness.beans.TaskPlugin.checkOneNewVideo = checkOneNewVideo;
        Object.defineProperty(dom.window.navigator, "locks", {
            configurable: true,
            value: { request: (_name, _opts, fn) => Promise.resolve(fn({ name: _name })) },
        });
        let releaseLoad;
        stateService.getCarMap.mockImplementationOnce(() => new Promise(resolve => { releaseLoad = () => resolve(new Map()); }));
        $("body > .newVideoToolBox").remove();
        plugin.getTaskButtonTips = vi.fn(async () => ({ favorite: "", newVideo: "" }));

        await plugin.openDialog();
        stateService.getFavoriteActressList
            .mockRejectedValueOnce(new Error("idb read fail on rebind"))
            .mockRejectedValueOnce(new Error("idb read fail on retry"));

        $(plugin.nvWorkspaceRoot.find('[data-source-rebind="alice"]')[0]).trigger("click");
        await vi.waitFor(() => expect(plugin.notifications.error).toHaveBeenCalledWith("读取演员信息失败，请重试"));
        expect(plugin.logger.error).toHaveBeenCalledWith("读取收藏演员失败", expect.any(Error));

        plugin.notifications.error.mockClear();
        plugin.logger.error.mockClear();
        const retryBtn = $(plugin.nvWorkspaceRoot.find('[data-source-retry="alice"]')[0]);
        retryBtn.trigger("click");
        await vi.waitFor(() => expect(plugin.notifications.error).toHaveBeenCalledWith("读取演员信息失败，请重试"));
        expect(plugin.logger.error).toHaveBeenCalledWith("读取收藏演员失败", expect.any(Error));

        // Double click while first resolveActress is still pending executes checkOneNewVideo only once
        let releaseFirst;
        stateService.getFavoriteActressList
            .mockImplementationOnce(() => new Promise(resolve => { releaseFirst = () => resolve([{ starId: "alice", name: "Alice" }]); }))
            .mockResolvedValueOnce([{ starId: "alice", name: "Alice" }]);
        let releaseTask;
        checkOneNewVideo.mockImplementationOnce(() => new Promise(resolve => { releaseTask = resolve; }));
        retryBtn.trigger("click");
        retryBtn.trigger("click");
        releaseFirst();
        await vi.waitFor(() => expect(checkOneNewVideo).toHaveBeenCalledTimes(1));
        releaseTask();
        await vi.waitFor(() => expect(retryBtn.attr("aria-busy")).toBeUndefined());

        // Double click on rebind while resolveActress is pending queries storage once and opens a single rebind dialog
        let releaseRebind;
        stateService.getFavoriteActressList.mockClear();
        stateService.getFavoriteActressList
            .mockImplementationOnce(() => new Promise(resolve => { releaseRebind = () => resolve([{ starId: "alice", name: "Alice" }]); }))
            .mockResolvedValueOnce([{ starId: "alice", name: "Alice" }]);
        const rebindBtn = $(plugin.nvWorkspaceRoot.find('[data-source-rebind="alice"]')[0]);
        rebindBtn.trigger("click");
        rebindBtn.trigger("click");
        expect(rebindBtn.attr("aria-busy")).toBe("true");
        expect(rebindBtn.prop("disabled")).toBe(true);
        releaseRebind();
        await vi.waitFor(() => expect(dialogs.size).toBe(2));
        expect(stateService.getFavoriteActressList).toHaveBeenCalledTimes(1);
        expect(rebindBtn.attr("aria-busy")).toBeUndefined();
        expect(rebindBtn.prop("disabled")).toBe(false);
        const rebindDialogId = [...dialogs.keys()][1];
        dialog.close(rebindDialogId);
        await vi.waitFor(() => expect(dialogs.size).toBe(1));

        releaseLoad();
        await vi.waitFor(() => expect(plugin.nvWorkspaceLoading).toBe(false));
        dialog.close(plugin.nvDialogId); expect(dialogs.size).toBe(0); dom.window.close();
    });

    it("guards requestActressWorkBackfill with the shared JavDB pause state and forwards guard hooks", async () => {
        const { plugin, runtimeServices, dom, beans } = createHarness();
        const requestWorkBackfill = vi.fn(async () => ({ total: 1, completed: 1, blocked: false }));
        plugin.requestWorkBackfill = requestWorkBackfill;
        plugin.nvDialogScope = new LifecycleScope("nv-dialog-backfill-guard");
        plugin.nvJavDbUrl = "https://javdb.com";

        // When paused via local storage, requestWorkBackfill must not be called.
        runtimeServices.storage.getLocal = vi.fn(key => key === "jhs_javdb_scan_pause_until" ? String(Date.now() + 600_000) : null);
        const blocked = await plugin.requestActressWorkBackfill();
        expect(blocked).toEqual({ total: 0, completed: 0, blocked: true });
        expect(requestWorkBackfill).not.toHaveBeenCalled();

        // When allowed, assertScanAllowed and rememberRestriction are forwarded.
        runtimeServices.storage.getLocal = vi.fn(() => null);
        const rememberRestriction = vi.fn();
        const assertScanAllowed = vi.fn();
        beans.TaskPlugin = { ...beans.TaskPlugin, rememberRestriction, assertScanAllowed };
        await plugin.requestActressWorkBackfill();
        expect(assertScanAllowed).toHaveBeenCalledOnce();
        expect(requestWorkBackfill).toHaveBeenCalledWith(expect.objectContaining({
            baseUrl: "https://javdb.com",
            assertScanAllowed: expect.any(Function),
            rememberRestriction: expect.any(Function),
        }));
        const forwarded = requestWorkBackfill.mock.calls[0][0];
        const err = Object.assign(new Error("auth"), { code: "AUTH_REQUIRED" });
        forwarded.rememberRestriction(err);
        expect(rememberRestriction).toHaveBeenCalledWith(err);
        plugin.nvDialogScope.dispose();
        dom.window.close();
    });
});
