import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { describe, expect, it, vi, afterEach } from "vitest";
import { HistoryDialogController } from "../src/features/library/history-dialog-controller.js";

afterEach(() => vi.unstubAllGlobals());

function loadHistory() {
    const dom = new JSDOM("<body></body>", { url: "https://javdb.com/users/collection_codes" }), $ = jqueryFactory(dom.window), patch = vi.fn().mockResolvedValue(), toggle = vi.fn().mockResolvedValue(), close = vi.fn(), confirm = vi.fn((event, message, callback) => callback());
    vi.stubGlobal("document", dom.window.document);
    const layer = { open: vi.fn(), close }, stateService = { patch, toggle }, runtimeServices = { dialog: { open: layer.open, close: layer.close }, state: stateService };
    const repository = { patch, toggle, remove: vi.fn(), list: vi.fn(async () => []), activity: vi.fn(), offline: vi.fn() };
    const plugin = new HistoryDialogController({
        document: dom.window.document, window: dom.window, jquery: $,
        domUi: { confirm, getDialogArea: () => [], enhanceSelect: vi.fn(), loading: () => ({ close: vi.fn() }) },
        dialog: { open: layer.open, close: layer.close, confirm: (message, options, accept) => { queueMicrotask(() => confirm(null, message, () => accept(12), options)); return 12; } }, notifications: { ok: vi.fn(), info: vi.fn(), error: vi.fn() },
        logger: { error: vi.fn() }, clipboard: { copyText: vi.fn() }, movie: {}, settings: { snapshot: () => ({}) },
        storage: {}, state: stateService, repository, site: "javdb",
    });
    plugin.tableObj = { setData: vi.fn() };
    return { plugin, $, patch, toggle, layer, confirm, runtimeServices, dom };
}

async function openAndSubmit(state, next) {
    const loaded = loadHistory();
    await loaded.plugin.editRecord({ carNum: "ABC-1", names: "A", url: "/v/a", remark: "R", stateFlags: state });
    const options = loaded.layer.open.mock.calls[0][0];
    const layerRoot = loaded.$('<div class="layui-layer"></div>').append(options.content).appendTo("body");
    options.success(layerRoot, 9);
    for (const [flag, value] of Object.entries(next)) loaded.$(`#edit-${flag}`).prop("checked", value);
    await options.btn2(9);
    await vi.waitFor(() => expect(loaded.patch).toHaveBeenCalledOnce());
    return loaded;
}

describe("History multi-state editor", () => {
    it("finds exact codes on initial and repeated command opens, then restores ordinary text search", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        plugin.domUi.setSelectValue = (control, value) => control.val(value);
        plugin.loadTableData = vi.fn(async () => {});
        plugin.historyRepository.list.mockResolvedValue(["ABC-001", "ABC-0012", "ABC-002"].map(carNum => ({ carNum, stateFlags: {} })));
        let ready;
        layer.open.mockImplementation(options => {
            ready = options.success($("<div></div>").append(options.content).appendTo("body"));
            return 1;
        });
        plugin.openHistory({ query: "ABC-001" });
        await ready;
        const rows = async () => (await plugin.getFilteredHistoryData()).map(record => record.carNum);
        expect(await rows()).toEqual(["ABC-001"]);
        plugin.historyRoot.find('[data-history-flag="favorite"]').val("yes");
        plugin.openHistory({ query: "ABC-002" });
        expect(await rows()).toEqual(["ABC-002"]);
        plugin.historyRoot.find("#searchCarNum").val("ABC-00").trigger("focusout");
        expect(await rows()).toHaveLength(3);
        expect(layer.open).toHaveBeenCalledOnce();
    });

    it("clears a repeated exact search on blur even when the new text equals the initial query", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        plugin.domUi.setSelectValue = (field, value) => field.val(value);
        plugin.loadTableData = vi.fn(async () => {});
        plugin.reloadTable = vi.fn(async () => {});
        layer.open.mockReturnValue(1);
        plugin.openHistory();
        const options = layer.open.mock.calls[0][0];
        await options.success($("<div></div>").append(options.content).appendTo("body"));
        plugin.openHistory({ query: "ABC-001" });
        plugin.historyRoot.find("#searchCarNum").val("").trigger("focusout");
        expect(plugin.reloadTable).toHaveBeenCalledOnce();
        expect(plugin.exactHistoryCode).toBe("");
        plugin.dispose();
    });

    it("keeps exact command matches when reapplying a saved preset before batch selection", async () => {
        const { plugin, $, layer } = loadHistory();
        const settings = {};
        plugin.settings = { snapshot: () => settings, update: async change => change(settings) };
        plugin.tableObj = null;
        plugin.domUi.setSelectValue = (control, value) => control.val(value);
        plugin.loadTableData = vi.fn(async () => {});
        plugin.historyRepository.list.mockResolvedValue(["ABC-001", "ABC-0012", "ABC-002"].map(carNum => ({ carNum, stateFlags: {}, remark: "ABC-001" })));
        plugin.openHistory({ query: "ABC-001" });
        const options = layer.open.mock.calls[0][0];
        const root = $("<div></div>").append(options.content).appendTo("body");
        await options.success(root);
        root.find("#historyPresetName").val("指定作品");
        root.find("[data-history-save]").trigger("click");
        await vi.waitFor(() => expect(root.find("#historyPreset option")).toHaveLength(2));
        root.find("#clearSearchbtn").trigger("click");
        expect(await plugin.getFilteredHistoryData()).toHaveLength(3);
        root.find("#historyPreset").val("指定作品").trigger("change");
        plugin.historySelectionModel.selectAllFiltered();
        expect((await plugin.getHistoryBatchSelection()).map(row => row.carNum)).toEqual(["ABC-001"]);
        delete settings.historyFilterPresets[0].exact;
        root.find("#historyPreset").trigger("change");
        expect(await plugin.getFilteredHistoryData()).toHaveLength(3);
    });

    it("saves local intersecting flags, query, task and sort without freezing results or changing initial filters", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        const settings = { untouched: true };
        plugin.settings = { snapshot: () => settings, update: async change => change(settings) };
        plugin.domUi.setSelectValue = (control, value) => control.val(value);
        plugin.loadTableData = vi.fn(async () => {});
        plugin.openHistory();
        const options = layer.open.mock.calls[0][0];
        const root = $("<div></div>").append(options.content).appendTo("body");
        await options.success(root);
        const rows = Array.from({ length: 107 }, (_, i) => ({ carNum: "ABC-" + (100 + i), names: "Alice", stateFlags: { favorite: i >= 105, watched: i === 106 } }));
        plugin.historyRepository.list.mockResolvedValue(rows);
        expect(await plugin.getFilteredHistoryData()).toHaveLength(107);
        root.find("#dataType").val("favoriteMissing");
        root.find('[data-history-flag="watched"]').val("no");
        root.find("#searchCarNum").val("alice");
        root.find("#historySort").val("carNum:desc").trigger("change");
        root.find("#historyPresetName").val("<b>待办</b>");
        root.find("[data-history-save]").trigger("click");
        await vi.waitFor(() => expect(root.find("#historyPreset option")).toHaveLength(2));
        expect(root.find("#historyPreset b")).toHaveLength(0);
        expect(settings).toEqual({ untouched: true, historyFilterPresets: [
            { name: "<b>待办</b>", filter: "favoriteMissing", query: "alice", flags: { watched: false }, sort: "carNum:desc" },
        ] });
        root.find("#clearSearchbtn").trigger("click");
        expect(await plugin.getFilteredHistoryData()).toHaveLength(107);
        root.find("#historyPreset").val("<b>待办</b>").trigger("change");
        plugin.historySelectionModel.selectAllFiltered();
        expect((await plugin.getHistoryBatchSelection()).map(row => row.carNum)).toEqual(["ABC-205"]);
        rows[105].stateFlags.downloaded = true;
        expect(await plugin.getFilteredHistoryData()).toEqual([]);
        root.find("[data-history-forget]").trigger("click");
        await vi.waitFor(() => expect(settings.historyFilterPresets).toEqual([]));
    });

    it("uses only recent committed favorite transitions, respecting undo and current status", async () => {
        const { plugin, $ } = loadHistory();
        plugin.historyRoot = $('<div><select id="dataType"><option value="recentFavorite" selected></option></select></div>').appendTo("body");
        plugin.historyRepository.list.mockResolvedValue([1,2,3,4,5].map(i => ({ carNum: "ABC-" + i, stateFlags: { favorite: i !== 3 }, updateDate: Date.now() })));
        const change = i => ({ carNum: "ABC-" + i, fields: ["stateFlags.favorite"], after: { stateFlags: { favorite: true } } });
        plugin.state.getListActivity = async () => ({ entries: [
            { commitState: "committed", createdAt: new Date().toISOString(), changes: [change(1), { ...change(2), undoState: "reverted" }, change(3)] },
            { commitState: "pending", createdAt: new Date().toISOString(), changes: [change(4)] },
            { commitState: "committed", createdAt: new Date(Date.now() - 8 * 864e5).toISOString(), changes: [change(5)] },
        ] });
        expect((await plugin.getFilteredHistoryData()).map(row => row.carNum)).toEqual(["ABC-1"]);
    });
    it("evaluates each dynamic task across the library before pagination and handles disabled ratings", async () => {
        const { plugin, $ } = loadHistory();
        plugin.tableObj = null;
        plugin.domUi.setSelectValue = (node, value) => node.val(value);
        const root = plugin.historyRoot = $('<div><select id="dataType"><option value="all">所有</option></select><select id="historySort"></select></div>').appendTo("body");
        plugin.syncEnhancementAvailability();
        plugin.historyRepository.list.mockResolvedValue([
            { carNum: "ABC-1", stateFlags: { favorite: true, watched: true } },
            { carNum: "ABC-2", stateFlags: { favorite: true, downloaded: true }, remark: "first" },
            { carNum: "ABC-3", stateFlags: { watched: true }, remark: "keep", personalRating: 4 },
            { carNum: "ABC-4", stateFlags: { favorite: true }, remark: " " },
        ]);
        for (const [key, codes] of Object.entries({ favoriteMissing: [1,4], favoriteUnwatched: [2,4],
            unwatched: [2], watchedUnrated: [1], remarkMissing: [3] })) {
            root.find("#dataType").val(key);
            expect((await plugin.getFilteredHistoryData()).map(row => row.carNum)).toEqual(codes.map(code => "ABC-" + code));
            expect(root.find("#dataType option:selected").text()).toContain(`（${codes.length}）`);
        }
        root.find("#dataType").val("watchedUnrated");
        plugin.isAvailable = () => false;
        plugin.syncEnhancementAvailability();
        expect(root.find("#dataType").val()).toBe("all");
        expect(root.find('option[value="watchedUnrated"]')).toHaveLength(0);
    });
    it("does not reload submitted search results when the input loses focus", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        plugin.loadTableData = vi.fn(async () => {});
        plugin.openHistory();
        const options = layer.open.mock.calls[0][0];
        const root = $("<div></div>").append(options.content).appendTo("body");
        await options.success(root);
        const setPage = vi.fn(async () => {});
        plugin.tableObj = { setPage, deselectRow: vi.fn() };

        const search = root.find("#searchCarNum");
        search.val("备注").trigger($.Event("keydown", { key: "Enter" }));
        expect(setPage).toHaveBeenCalledExactlyOnceWith(1);
        search.trigger("focusout");
        expect(setPage).toHaveBeenCalledOnce();
        search.val("演员").trigger("focusout");
        expect(setPage).toHaveBeenCalledTimes(2);
    });

    it("refreshes only the active record tab, coalesces events, and reads string offline IDs", async () => {
        const { plugin, $, layer } = loadHistory();
        const handlers = new Map();
        plugin.events = { on: (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name); } };
        plugin.tableObj = null;
        plugin.loadTableData = vi.fn(async () => {});
        plugin.refresh = vi.fn(async () => {});
        const resource = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789";
        plugin.historyRepository.offline.mockResolvedValue([{ id: "1159", providerId: "115", status: "failed", resource }]);
        plugin.historyRepository.activity.mockResolvedValue({ entries: [] });
        plugin.historyRepository.removeOffline = vi.fn(async () => {});
        let ready;
        layer.open.mockImplementation(options => {
            const root = $("<div></div>").append(options.content).appendTo("body");
            ready = options.success(root);
            return 1;
        });
        plugin.openHistory();
        await ready;
        handlers.get("car-state-changed")();
        handlers.get("car-state-changed")();
        handlers.get("activity-log-changed")();
        await Promise.resolve();
        expect(plugin.refresh).toHaveBeenCalledOnce();
        expect(plugin.historyRepository.activity).not.toHaveBeenCalled();

        plugin.historyRoot.find('[data-history-view="offline"]').trigger("click");
        await vi.waitFor(() => expect(plugin.historyRoot.find(".jhs-delete-offline")).toHaveLength(1));
        plugin.historyRepository.offline.mockClear();
        handlers.get("offline-history-changed")();
        handlers.get("offline-history-changed")();
        await vi.waitFor(() => expect(plugin.historyRepository.offline).toHaveBeenCalledOnce());
        plugin.historyRoot.find(".jhs-delete-offline").trigger("click");
        expect(plugin.historyRepository.removeOffline).toHaveBeenCalledWith("1159");
        handlers.get("offline-history-changed")();
        plugin.dispose();
        expect(handlers.size).toBe(0);
    });

    it("verifies old ambiguous failures for their own provider and cancels an open verification on disposal", async () => {
        const { plugin, $ } = loadHistory();
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><button class="jhs-verify-offline"></button><div id="table-container"></div></div>');
        const resource = "magnet:fixture", verify = vi.fn(async () => ({ found: true }));
        plugin.getOfflineController = () => ({ checkPendingSubmission: verify });
        plugin.offlineTasks = { refresh: vi.fn(async () => ({ one115: { enabled: true }, pan123: { enabled: true } })) };
        plugin.historyRepository.offline.mockResolvedValue([
            { id: "legacy", providerId: "123", status: "failed", errorCode: "NETWORK_ERROR", resource, resourceId: "42" },
            { id: "other", providerId: "other", status: "pending", resource },
            { id: "definite", providerId: "115", status: "failed", submissionOutcome: "failed", errorCode: "NETWORK_ERROR", resource },
        ]);
        await plugin.verifyPendingOffline(plugin.historyRoot.find("button")[0]);
        expect(verify).toHaveBeenCalledExactlyOnceWith(resource, expect.any(Object), "legacy", { providerId: "123", resolutionId: "42" });
        let finish;
        plugin.offlineTasks.refresh.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const checking = plugin.verifyPendingOffline(plugin.historyRoot.find(".jhs-verify-offline")[0]);
        const checkScope = plugin.offlineCheck;
        plugin.dispose();
        expect(checkScope.disposed).toBe(true);
        finish({});
        await checking;
        expect(verify).toHaveBeenCalledOnce();
    });

    it("keeps the rating editor reachable when the score column collapses on mobile", async () => {
        const {plugin,dom} = loadHistory();
        const element = dom.window.document.createElement("div");
        element.innerHTML = '<div class="tabulator-responsive-collapse"></div>';
        const record = {carNum:"ABC-123",personalRating:4};
        plugin.onRate = vi.fn();
        plugin.renderHistoryDetails({getElement:()=>element,getData:()=>record,getTable:()=>({getColumn:field=>({isVisible:()=>field !== "personalRating"})})});
        const button = element.querySelector('[aria-label="设置 ABC-123 的个人评分"]');
        expect(button.textContent).toBe("4 星");
        button.click();
        expect(plugin.onRate).toHaveBeenCalledWith([record]);
    });
    it("clears explicit page selection before Tabulator replaces rows", async () => {
        const { plugin, $, dom } = loadHistory(), handlers = new Map();
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        dom.window.Tabulator = class {
            on(name, handler) { handlers.set(name, handler); }
            deselectRow() {}
        };
        await plugin.loadTableData();
        plugin.historySelectionModel.set({ carNum: "ABC-001" }, true);
        handlers.get("dataProcessing")();
        handlers.get("dataProcessed")();
        expect(plugin.getHistorySelectionSummary().count).toBe(0);
        expect(plugin.historySelectionSyncing).toBe(false);
    });

    it.each(["same", "clamped", "newer", "failed", "closed", "clamp-new-sort", "clamp-new-size", "clamp-followed-by-request"])("restores only the refreshed history holder (%s)", async scenario => {
        const { plugin, $, dom } = loadHistory(), handlers = new Map();
        plugin.historyRoot = $('<div><select id="dataType"><option value="all">所有</option></select><div id="table-container"><div class="tabulator-tableholder"></div></div></div>').appendTo("body");
        const holder = plugin.historyRoot.find(".tabulator-tableholder")[0];
        Object.defineProperties(holder, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
        holder.scrollTop = 450; holder.scrollLeft = 10;
        let options, finish;
        dom.window.Tabulator = class {
            constructor(_target, config) { options = config; }
            on(name, handler) { handlers.set(name, handler); }
            getPage = () => 3;
            getRows = () => [];
            deselectRow() {}
            setPage = vi.fn(page => options.ajaxRequestFunc(null, null, { page, size: 50, sort: [] }));
        };
        await plugin.loadTableData();
        expect(options.paginationOutOfRange).toBe("last");
        plugin.historyRepository.list.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
        const pending = plugin.reloadTable(true, { preservePage: true });
        expect(plugin.tableObj.setPage).toHaveBeenCalledWith(3);
        const rows = Array.from({ length: scenario.startsWith("clamp-") ? 49 : scenario === "clamped" ? 100 : 120 }, (_, i) => ({ carNum: `ABC-${i}`, stateFlags: {} }));
        if (scenario === "newer") { plugin.historyRepository.list.mockResolvedValue(rows); await plugin.getDataList(1, 50, []); }
        if (scenario === "closed") plugin.historyRoot = null;
        finish(rows); await pending;
        if (scenario === "clamped") { plugin.historyRepository.list.mockResolvedValue(rows); await plugin.getDataList(2, 50, []); }
        if (scenario.startsWith("clamp-")) {
            let finishClamp, clamping;
            if (scenario === "clamp-followed-by-request") {
                plugin.historyRepository.list.mockImplementationOnce(() => new Promise(resolve => finishClamp = resolve));
                clamping = plugin.getDataList(1, 50, []);
            }
            plugin.historyRepository.list.mockResolvedValue(rows);
            await plugin.getDataList(1, scenario === "clamp-new-size" ? 100 : 50, scenario === "clamp-new-sort" ? [{ field: "carNum", dir: "asc" }] : []);
            if (clamping) { finishClamp(rows); await clamping; }
        }
        if (scenario === "failed") handlers.get("dataLoadError")();
        holder.scrollTop = 0; holder.scrollLeft = 0;
        handlers.get("renderComplete")();
        expect(holder.scrollTop).toBe(["same", "clamped"].includes(scenario) ? 450 : 0);
        expect(holder.scrollLeft).toBe(["same", "clamped"].includes(scenario) ? 10 : 0);
    });

    it("ignores events and queries from a table destroyed by a view switch", async () => {
        const { plugin, $, dom } = loadHistory(), handlers = new Map();
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        let tableOptions;
        dom.window.Tabulator = class {
            constructor(_target, options) { tableOptions = options; }
            on(name, handler) { handlers.set(name, handler); }
            destroy = vi.fn();
            deselectRow = vi.fn();
            getRows = vi.fn(() => []);
        };
        await plugin.showHistoryView("state");
        const oldTable = plugin.tableObj;
        plugin.historyRepository.offline.mockResolvedValue([]);
        await plugin.showHistoryView("offline");
        expect(oldTable.destroy).toHaveBeenCalledOnce();
        for (const name of ["renderComplete", "dataProcessing", "dataProcessed", "rowSelected", "rowDeselected", "rowSelectionChanged", "rowDblClick"]) {
            expect(() => handlers.get(name)()).not.toThrow();
        }
        await expect(tableOptions.ajaxRequestFunc(null, null, { page: 1, size: 50, sort: [] })).resolves.toMatchObject({ dataList: [], totalCount: 0 });
        expect(plugin.historyRepository.list).not.toHaveBeenCalled();
        expect(oldTable.getRows).not.toHaveBeenCalled();
        expect(plugin.historySelectionSyncing).toBe(false);
        expect(plugin.historyRoot.text()).toBe("暂无离线任务");
    });

    it("keeps the reopened history instance when an earlier end callback repeats", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        plugin.loadTableData = vi.fn(async () => {});
        layer.open.mockImplementation(() => layer.open.mock.calls.length);
        plugin.openHistory();
        const first = layer.open.mock.calls[0][0], firstRoot = $('<div></div>').append(first.content).appendTo("body");
        await first.success(firstRoot);
        first.end(); firstRoot.remove();
        plugin.openHistory();
        const second = layer.open.mock.calls[1][0], secondRoot = $('<div></div>').append(second.content).appendTo("body");
        await second.success(secondRoot);
        first.end();
        expect(plugin.dialogId).toBe(2);
        expect(plugin.historyRoot[0]).toBe(secondRoot[0]);
        second.end(); secondRoot.remove();
        expect(plugin.historyRoot).toBeNull();
    });

    it.each(["switch", "reopen", "dispose"])("drops a pending state query after %s", async action => {
        const { plugin, $ } = loadHistory();
        let finish;
        plugin.tableObj = null;
        plugin.historyFilteredCount = 42;
        plugin.historyRoot = $('<div><select id="dataType"><option value="all">原筛选</option></select><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository.list.mockImplementation(() => new Promise(resolve => finish = resolve));
        const loading = plugin.getDataList(1, 50, []);
        if (action === "switch") {
            plugin.historyRepository.offline.mockResolvedValue([]);
            await plugin.showHistoryView("offline");
        } else if (action === "reopen") {
            plugin.historyRoot.remove();
            plugin.historyRoot = $('<div><select id="dataType"><option value="all">新筛选</option></select><div id="table-container">新弹窗</div></div>').appendTo("body");
        } else plugin.dispose();
        finish([{ carNum: "ABC-1", stateFlags: { favorite: true } }]);
        await expect(loading).resolves.toMatchObject({ dataList: [], totalCount: 0 });
        expect(plugin.historyFilteredCount).toBe(42);
        if (action === "switch") expect(plugin.historyRoot.find("#table-container").text()).toBe("暂无离线任务");
        if (action === "reopen") expect(plugin.historyRoot.find("option").text()).toBe("新筛选");
    });

    it("keeps counts and select-all from the latest filter when recent favorites finishes last", async () => {
        const { plugin, $ } = loadHistory();
        plugin.tableObj = null;
        const root = plugin.historyRoot = $('<div><select id="dataType"><option value="recentFavorite">最近</option><option value="all">所有</option></select></div>').appendTo("body");
        const rows = ["ABC-001", "ABC-002", "ABC-003"].map(carNum => ({ carNum, stateFlags: {} }));
        plugin.historyRepository.list.mockResolvedValue(rows);
        let finish;
        plugin.state.getListActivity = vi.fn(() => new Promise(resolve => { finish = resolve; }));
        const old = plugin.getDataList(1, 50, []);
        await vi.waitFor(() => expect(finish).toBeDefined());
        root.find("#dataType").val("all");
        expect((await plugin.getDataList(1, 50, [])).totalCount).toBe(3);
        finish({ entries: [] });
        await old;
        expect(root.find('option[value="recentFavorite"]').text()).toBe("最近 7 天收藏");
        expect(plugin.historyFilteredCount).toBe(3);
        const all = plugin.createHistorySelectAllCheckbox();
        root.append(all);
        all.click();
        expect(plugin.getHistorySelectionSummary().count).toBe(3);
        expect(await plugin.getHistoryBatchSelection()).toEqual(rows);
    });

    it("sends the displayed import members to undo and refreshes a changed batch", async () => {
        const { plugin, $, layer } = loadHistory();
        plugin.tableObj = null;
        plugin.loadTableData = vi.fn(async () => {});
        const entry = { id: "123", importBatchId: "batch", batchMembers: ["123", "456"], commitState: "committed", changes: [{ carNum: "ABC-123" }] };
        plugin.historyRepository.activity.mockResolvedValueOnce({ entries: [entry] }).mockResolvedValue({ entries: [] });
        plugin.historyRepository.undo = vi.fn().mockRejectedValue({ code: "ACTIVITY_BATCH_CHANGED" });
        plugin.openHistory();
        const options = layer.open.mock.calls[0][0];
        const root = $("<div></div>").append(options.content).appendTo("body");
        await options.success(root);
        await plugin.showHistoryView("activity");
        root.find(".jhs-undo-activity").trigger("click");
        await vi.waitFor(() => expect(root.find(".jhs-undo-activity")).toHaveLength(0));
        expect(plugin.historyRepository.undo).toHaveBeenCalledExactlyOnceWith("123", ["123", "456"]);
        expect(plugin.notifications.info).toHaveBeenCalledWith(expect.stringContaining("批次已变化"));
        plugin.dispose();
    });

    it("keeps the latest view when an earlier activity request finishes last", async () => {
        const { plugin, $ } = loadHistory();
        let finishActivity;
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository.activity.mockImplementation(() => new Promise(resolve => finishActivity = resolve));
        plugin.historyRepository.offline.mockResolvedValue([]);
        const loading = plugin.showHistoryView("activity");
        await plugin.showHistoryView("offline");
        expect(plugin.historyRoot.text()).toBe("暂无离线任务");
        finishActivity({ entries: [] });
        await loading;
        expect(plugin.historyRoot.text()).toBe("暂无离线任务");
    });

    it.each(["activity", "offline"])("drops a pending %s result after close and reopen", async view => {
        const { plugin, $ } = loadHistory();
        let finish;
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository[view].mockImplementation(() => new Promise(resolve => finish = resolve));
        const loading = plugin.showHistoryView(view);
        const replacement = $('<div><div id="table-container">新弹窗</div></div>').appendTo("body");
        plugin.historyRoot.remove(); plugin.historyRoot = replacement;
        finish(view === "activity" ? { entries: [] } : []);
        await expect(loading).resolves.toBeUndefined();
        expect(replacement.text()).toBe("新弹窗");
    });

    it.each(["activity", "offline"])("settles a pending %s render after disposal", async view => {
        const { plugin, $ } = loadHistory();
        let finish;
        plugin.tableObj = null;
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository[view].mockImplementation(() => new Promise(resolve => finish = resolve));
        const loading = plugin.showHistoryView(view);
        plugin.dispose();
        finish(view === "activity" ? { entries: [] } : []);
        await expect(loading).resolves.toBeUndefined();
        expect(plugin.historyRoot).toBeNull();
    });

    it("renders product labels without exposing internal activity types or offline exceptions", async () => {
        const { plugin, $ } = loadHistory();
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository.activity.mockResolvedValue({ entries: [{ id: "internal-transaction", type: "internal-debug-kind", createdAt: "2026-10-04", commitState: "committed", changes: [{ carNum: "ABC-1" }] }] });
        await plugin.renderActivityHistory();
        expect(plugin.historyRoot.text()).toContain("更新影片状态");
        expect(plugin.historyRoot.text()).not.toContain("internal-debug-kind");
        const offline = { id: "internal-offline-id", providerId: "115", status: "failed", carNum: "ABC-1", createdAt: "2026-10-04", errorMessage: "https://private.example/?token=secret", retryOf: "internal-transaction", resource: "magnet:?xt=urn:btih:123" };
        plugin.historyRepository.offline.mockResolvedValue([offline]);
        await plugin.renderOfflineHistory();
        expect(plugin.historyRoot.text()).toContain("115 · 提交失败");
        expect(plugin.historyRoot.text()).toContain("检查授权后重试");
        expect(plugin.historyRoot.text()).not.toContain("secret");
        expect(plugin.historyRoot.text()).not.toContain("internal-transaction");
        expect(offline.errorMessage).toContain("secret");
    });
    it("persists only changed flags including explicit false values", async () => {
        const loaded = await openAndSubmit(
            { favorite: true, downloaded: true, watched: false, blocked: false },
            { favorite: false, downloaded: true, watched: true, blocked: false }
        );
        expect(loaded.patch.mock.calls[0][1]).toEqual({ favorite: false, watched: true });
    });

    it("renders new and legacy uncertain offline attempts without calling them failed", async () => {
        const { plugin, $ } = loadHistory();
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository.offline.mockResolvedValue([
            { id: "new", providerId: "115", status: "pending", submissionOutcome: "unknown", createdAt: "2026-10-20", errorCode: "TIMEOUT" },
            { id: "old", providerId: "123", status: "failed", createdAt: "2026-10-19", errorCode: "NETWORK_ERROR" },
            { id: "exists", providerId: "115", status: "submitted", submissionOutcome: "exists", createdAt: "2026-10-20" },
        ]);
        await plugin.renderOfflineHistory();
        expect(plugin.historyRoot.text().match(/提交结果待确认/g)).toHaveLength(2);
        expect(plugin.historyRoot.text()).toContain("云端任务已存在");
        expect(plugin.historyRoot.text()).not.toContain("提交失败");
    });

    it("keeps a recorded pre-dispatch network failure distinct from an uncertain legacy failure", async () => {
        const { plugin, $ } = loadHistory();
        plugin.historyRoot = $('<div><div id="table-container"></div></div>').appendTo("body");
        plugin.historyRepository.offline.mockResolvedValue([{ id: "pre", status: "failed", submissionOutcome: "failed", errorCode: "NETWORK_ERROR" }]);
        await plugin.renderOfflineHistory();
        expect(plugin.historyRoot.text()).toContain("提交失败");
        expect(plugin.historyRoot.text()).not.toContain("提交结果待确认");
    });

    it("confirms blocked false-to-true exactly once", async () => {
        const loaded = await openAndSubmit(
            { favorite: false, downloaded: false, watched: false, blocked: false },
            { favorite: false, downloaded: false, watched: false, blocked: true }
        );
        expect(loaded.confirm).toHaveBeenCalledOnce();
    });

    it.each([
        [ "history-favoriteBtn", "favorite" ],
        [ "history-hasDownBtn", "downloaded" ],
        [ "history-hasWatchBtn", "watched" ]
    ])("toggles a single-row %s action", async (buttonClass, flag) => {
        const loaded = loadHistory(), root = loaded.$(`<div><div class="action-btns" data-car-num="ABC-1" data-href="/v/a"><button class="${buttonClass}"></button></div></div>`);
        loaded.plugin.tableObj = { getRow: () => ({ getData: () => ({ stateFlags: {} }) }), deselectRow: vi.fn(), setPage: vi.fn() };
        loaded.plugin.historyRoot = root.appendTo("body");
        loaded.plugin.bindHistoryActions(root);
        root.find("button")[0].click();
        await vi.waitFor((() => expect(loaded.toggle).toHaveBeenCalledWith("ABC-1", flag, expect.any(Object))));
    });

    it("only confirms blocking and directly toggles unblocking", async () => {
        const loaded = loadHistory(), root = loaded.$('<div><div class="action-btns" data-car-num="ABC-1"><button class="history-filterBtn"></button></div></div>');
        loaded.plugin.tableObj = { getRow: () => ({ getData: () => ({ stateFlags: { blocked: true } }) }), deselectRow: vi.fn(), setPage: vi.fn() };
        loaded.plugin.historyRoot = root.appendTo("body");
        loaded.plugin.bindHistoryActions(root);
        root.find("button")[0].click();
        await vi.waitFor((() => expect(loaded.toggle).toHaveBeenCalledWith("ABC-1", "blocked", expect.any(Object))));
        expect(loaded.confirm).not.toHaveBeenCalled();
    });

    it("closes a row confirmation with its view and rejects its late acceptance", async () => {
        const { plugin, $, layer } = loadHistory();
        const root = $('<div><div id="table-container"></div><div class="action-btns" data-car-num="ABC-1"><button class="history-deleteBtn"></button></div></div>').appendTo("body");
        plugin.historyRoot = root;
        let accept;
        plugin.dialog.confirm = vi.fn((_message, _options, yes) => { accept = yes; return 12; });
        plugin.bindHistoryActions(root);
        root.find(".history-deleteBtn")[0].click();
        expect(plugin.dialog.confirm).toHaveBeenCalledWith(expect.stringContaining("ABC-1"), expect.objectContaining({ tone: "danger" }), expect.any(Function));
        plugin.historyRepository.activity.mockResolvedValue({ entries: [] });
        plugin.tableObj = null;
        await plugin.showHistoryView("activity");
        expect(layer.close).toHaveBeenCalledWith(12);
        accept(12);
        expect(plugin.historyRepository.remove).not.toHaveBeenCalled();
    });

    it("labels a configured 123AV mirror through the provider matcher", () => {
        const loaded = loadHistory();
        loaded.plugin.movie = {
            matchesProviderUrl: (providerId, value) => providerId === "av123" && new URL(value).hostname === "mirror.example",
            externalSiteOrigin: () => "https://unused.example",
        };
        loaded.plugin.settings = { snapshot: () => ({ av123Url: "https://mirror.example" }) };
        expect(loaded.plugin.getSourceLabel("https://mirror.example/cn/v/ABC-123")).toBe("123AV");
    });
});
