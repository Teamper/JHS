import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { describe, expect, it, vi } from "vitest";
import { HistoryRepository } from "../src/features/library/history-repository.js";
import { HistoryDialogController } from "../src/features/library/history-dialog-controller.js";

function createRecords(count = 120) {
    return Array.from({ length: count }, ((_, index) => ({
        carNum: `ABC-${String(index + 1).padStart(3, "0")}`,
        names: index % 2 ? "Alice" : "Bob",
        updateDate: String(index + 1).padStart(3, "0"),
        stateFlags: {}
    })));
}

function loadHistory(records = createRecords()) {
    const dom = new JSDOM(`<body>
        <div id="history">
            <div id="filterBox">
                <select id="dataType">
                    <option value="all" selected>所有</option>
                    <option value="waitCheck">待鉴定</option>
                    <option value="filter">屏蔽</option>
                    <option value="favorite">收藏</option>
                    <option value="hasDown">下载</option>
                    <option value="hasWatch">观看</option>
                </select>
                <input id="searchCarNum">
            </div>
            <div id="allSelectBox" style="display:none">
                <span id="historySelectionSummary"></span>
                <button class="multiple-history-favoriteBtn">收藏</button>
                <button class="multiple-history-deleteBtn">移除</button>
            </div>
        </div>
    </body>`, { url: "https://javdb.com/users/collection_codes" });
    const $ = jqueryFactory(dom.window), getCarList = vi.fn().mockImplementation((async () => records.map((item => ({ ...item }))))),
        patch = vi.fn().mockResolvedValue({ changed: records.map((item => item.carNum)) }), remove = vi.fn().mockResolvedValue({ changed: [] }),
        confirmation = vi.fn(((event, message, callback) => callback())), close = vi.fn(), layer = { open: vi.fn(), close }, show = {
            ok: vi.fn(),
            info: vi.fn(),
            error: vi.fn()
        };
    const stateService = { patch, remove, toggle: vi.fn(), getCarList, getPersonalRatings: async () => Object.fromEntries(records.filter(item => item.personalRating != null).map(item => [item.carNum, { rating: item.personalRating }])) };
    const plugin = new HistoryDialogController({
        document: dom.window.document, window: dom.window, jquery: $,
        domUi: { confirm: confirmation, getDialogArea: () => [], enhanceSelect: vi.fn(), loading: () => ({ close }) },
        dialog: { open: layer.open, close: layer.close, confirm: (message, options, accept) => { queueMicrotask(() => confirmation(null, message, () => accept(12), options)); return 12; } }, notifications: show, logger: { error: vi.fn() },
        clipboard: { copyText: vi.fn() }, movie: {}, settings: { snapshot: () => ({}) },
        state: stateService, repository: new HistoryRepository({ state: stateService }), site: "javdb",
    }), root = $("#history");
    const table = {
        currentData: records.slice(0, 50),
        selectedData: [],
        deselectRow: vi.fn((() => {
            table.selectedData = [];
        })),
        selectRow: vi.fn((ids => {
            const selected = new Set(ids);
            table.selectedData = table.currentData.filter((item => selected.has(item.carNum)));
        })),
        getData: vi.fn((() => table.currentData)),
        getSelectedData: vi.fn((() => table.selectedData)),
        getPage: vi.fn(() => 3),
        setPage: vi.fn().mockResolvedValue()
    };
    return plugin.historyRoot = root, plugin.tableObj = table, {
        plugin,
        root,
        table,
        patch,
        remove,
        confirmation,
        show,
        getCarList, layer, $, document: dom.window.document, records
    };
}

describe("History cross-page selection", () => {
    it("filters and sorts personal ratings with unknown values last and preserves all-filtered exclusions", async () => {
        const rows = [{carNum:"ABC-001",personalRating:null},{carNum:"ABC-002",personalRating:2},{carNum:"ABC-003",personalRating:5}];
        const {plugin,root} = loadHistory(rows);
        root.find("#dataType").append('<option value="rated">已评分</option><option value="unrated">未评分</option>');
        expect((await plugin.getFilteredHistoryData([{field:"personalRating",dir:"desc"}])).map(item=>item.carNum)).toEqual(["ABC-003","ABC-002","ABC-001"]);
        expect((await plugin.getFilteredHistoryData([{field:"personalRating",dir:"asc"}])).map(item=>item.carNum)).toEqual(["ABC-002","ABC-003","ABC-001"]);
        root.find("#dataType").val("rated");
        plugin.historySelectionModel.selectAllFiltered();
        plugin.historySelectionModel.set(rows[1],false);
        expect((await plugin.getHistoryBatchSelection()).map(item=>item.carNum)).toEqual(["ABC-003"]);
        root.find("#dataType").val("unrated");
        expect((await plugin.getFilteredHistoryData()).map(item=>item.carNum)).toEqual(["ABC-001"]);
    });
    it("keeps saved checkbox edits local when the editor is canceled", async () => {
        const { plugin, layer, $, document, patch, records } = loadHistory();
        await plugin.editRecord(records[0]);
        const options = layer.open.mock.calls[0][0], editor = $(document.createElement("div")).append(options.content);
        document.body.append(editor[0]); options.success(editor, 7);
        expect(editor.find('input[type="checkbox"]')).toHaveLength(4);
        expect(editor.find('.mini-switch,[role="switch"]')).toHaveLength(0);
        editor.find("#edit-favorite").prop("checked", true).trigger("change");
        editor.find("#edit-watched").prop("checked", true).trigger("change");
        layer.close(7); editor.remove(); await Promise.resolve();
        expect(patch).not.toHaveBeenCalled();
        expect(records[0].stateFlags.favorite).toBeFalsy();
    });
    it("selects all 120 filtered records instead of only the first page", async () => {
        const { plugin } = loadHistory(), page = await plugin.getDataList(1, 50, []);
        expect(page.dataList).toHaveLength(50);
        expect(page.totalCount).toBe(120);

        plugin.historySelectionModel.selectAllFiltered();
        const selected = await plugin.getHistoryBatchSelection();
        expect(selected).toHaveLength(120);
        expect(selected.at(-1).carNum).toBe("ABC-120");
    });

    it("uses the native header checkbox to enter and leave full-result mode", async () => {
        const { plugin, table } = loadHistory();
        await plugin.getDataList(1, 50, []);
        const checkbox = plugin.createHistorySelectAllCheckbox();
        checkbox.checked = true;
        checkbox.dispatchEvent(new checkbox.ownerDocument.defaultView.Event("change"));
        expect(plugin.isHistoryAllFiltered()).toBe(true);
        expect(table.selectedData).toHaveLength(50);

        checkbox.checked = false;
        checkbox.dispatchEvent(new checkbox.ownerDocument.defaultView.Event("change"));
        expect(plugin.isHistoryAllFiltered()).toBe(false);
        expect(table.selectedData).toHaveLength(0);
    });

    it("restores visible selection after paging and honors exclusions", async () => {
        const { plugin, table } = loadHistory();
        await plugin.getDataList(1, 50, []);
        plugin.historySelectionModel.selectAllFiltered();
        plugin.historySelectionModel.excluded.add("ABC-052");
        plugin.historySelectionModel.excluded.add("ABC-053");
        table.currentData = createRecords().slice(50, 100);

        plugin.syncHistoryPageSelection();
        expect(table.selectedData).toHaveLength(48);
        expect(table.selectedData.map((item => item.carNum))).not.toContain("ABC-052");

        let selected = await plugin.getHistoryBatchSelection();
        expect(selected).toHaveLength(118);
        plugin.updateHistoryRowSelection({ getData: () => ({ carNum: "abc-052" }) }, true);
        selected = await plugin.getHistoryBatchSelection();
        expect(selected).toHaveLength(119);
    });

    it("keeps ordinary selection limited to selected rows on the current page", async () => {
        const { plugin, table } = loadHistory();
        table.selectedData = table.currentData.slice(0, 3);
        table.selectedData.forEach((item => plugin.historySelectionModel.set(item, true)));
        expect(await plugin.getHistoryBatchSelection()).toEqual(table.selectedData);
    });

    it("never batches an unchecked row retained in the explicit selection model", async () => {
        const { plugin, table } = loadHistory();
        plugin.historySelectionModel.set(table.currentData[0], true);
        expect(await plugin.getHistoryBatchSelection()).toEqual([]);
    });

    it("clears both explicit selection sources before a delayed page query settles", async () => {
        const { plugin, table, records } = loadHistory();
        table.selectedData = [records[0]]; plugin.historySelectionModel.set(records[0], true);
        let finish;
        plugin.historyRepository.list = () => new Promise(resolve => finish = resolve);
        const pending = plugin.getDataList(2, 50, []);
        expect(plugin.getHistorySelectionSummary().count).toBe(0);
        expect(table.getSelectedData()).toEqual([]);
        expect(await plugin.getHistoryBatchSelection()).toEqual([]);
        finish(records); await pending;
    });

    it("fetches the current page again after a row mutation", async () => {
        const { plugin, $, table } = loadHistory();
        const button = $('<button class="history-favoriteBtn"></button>')[0];
        plugin.handleRowAction({ currentTarget: button, preventDefault() {}, stopPropagation() {} }, { carNum: "ABC-101" });
        await vi.waitFor(() => expect(table.setPage).toHaveBeenCalledWith(3));
    });

    it.each([false, true])("refreshes only the originating view after a pending mutation (replaced=%s)", async replaced => {
        const { plugin, $, table } = loadHistory();
        let finish;
        plugin.historyRepository.toggle = vi.fn(() => new Promise(resolve => finish = resolve));
        plugin.handleRowAction({ currentTarget: $('<button class="history-favoriteBtn"></button>')[0], preventDefault() {}, stopPropagation() {} }, { carNum: "ABC-101" });
        table.getPage.mockReturnValue(2);
        const replacement = { setPage: vi.fn() };
        if (replaced) plugin.tableObj = replacement;
        finish(); await new Promise(resolve => setTimeout(resolve, 0));
        expect(replacement.setPage).not.toHaveBeenCalled();
        if (replaced) expect(table.setPage).not.toHaveBeenCalled();
        else expect(table.setPage).toHaveBeenCalledWith(2);
    });

    it("keeps the empty result on page one with an accurate zero count", async () => {
        const { plugin } = loadHistory([]);
        expect(await plugin.getDataList(1, 50, [])).toMatchObject({ maxPage: 1, dataList: [], totalCount: 0 });
    });

    it("clears selection for filtering but preserves it while sorting", async () => {
        const { plugin, root, table } = loadHistory();
        plugin.historySelectionModel.selectAllFiltered();
        plugin.historySelectionModel.excluded.add("ABC-002");
        await plugin.getDataList(1, 50, [ { field: "carNum", dir: "desc" } ]);
        expect(plugin.isHistoryAllFiltered()).toBe(true);
        expect(plugin.historySelectionModel.excluded.has("ABC-002")).toBe(true);

        root.find("#searchCarNum").val("ABC-1");
        await plugin.reloadTable();
        expect(plugin.isHistoryAllFiltered()).toBe(false);
        expect(plugin.historySelectionModel.excluded.size).toBe(0);
        expect(table.setPage).toHaveBeenCalledWith(1);
    });

    it("uses the same full selection for confirmation and batch mutation", async () => {
        const { plugin, root, patch, confirmation } = loadHistory();
        await plugin.getDataList(1, 50, []);
        plugin.historySelectionModel.selectAllFiltered();
        plugin.historySelectionModel.excluded.add("ABC-002");
        plugin.historySelectionModel.excluded.add("ABC-003");
        plugin.bindHistoryActions(root);
        root.find(".multiple-history-favoriteBtn").trigger("click");

        await vi.waitFor((() => expect(patch).toHaveBeenCalledOnce()));
        expect(patch.mock.calls[0][0]).toHaveLength(118);
        expect(confirmation.mock.calls[0][1]).toContain("已选择 118 条，排除 2 条");
        expect(plugin.isHistoryAllFiltered()).toBe(false);
    });

    it("retains the full selection when a batch mutation fails", async () => {
        const { plugin, root, patch, show } = loadHistory();
        await plugin.getDataList(1, 50, []);
        plugin.historySelectionModel.selectAllFiltered();
        plugin.historySelectionModel.excluded.add("ABC-002");
        const failure = new Error("write failed");
        patch.mockRejectedValueOnce(failure);
        plugin.bindHistoryActions(root);
        root.find(".multiple-history-favoriteBtn").trigger("click");

        await vi.waitFor((() => expect(show.error).toHaveBeenCalledWith("记录更新失败，请重试")));
        expect(plugin.logger.error).toHaveBeenCalledWith("记录更新失败，请重试", failure);
        expect(show.error.mock.calls.flat().join(" ")).not.toContain(failure.message);
        expect(plugin.isHistoryAllFiltered()).toBe(true);
        expect(plugin.historySelectionModel.excluded.has("ABC-002")).toBe(true);
    });

    it("retains selection when a delete resolves without changing records", async () => {
        const { plugin, root, remove, show } = loadHistory();
        await plugin.getDataList(1, 50, []);
        plugin.historySelectionModel.selectAllFiltered();
        plugin.bindHistoryActions(root);
        root.find(".multiple-history-deleteBtn").trigger("click");

        await vi.waitFor((() => expect(show.error).toHaveBeenCalledWith("所选记录已不存在")));
        expect(remove.mock.calls[0][0]).toHaveLength(120);
        expect(plugin.isHistoryAllFiltered()).toBe(true);
    });
});

it("clears the header checkbox when the last matching record is excluded", async () => {
    const { plugin, root, records, document } = loadHistory(createRecords(1));
    const checkbox = plugin.createHistorySelectAllCheckbox();
    root.append(checkbox);
    await plugin.getDataList(1, 50, []);
    checkbox.click();
    expect(checkbox.checked).toBe(true);
    expect(plugin.isHistoryAllFiltered()).toBe(true);
    plugin.updateHistoryRowSelection({ getData: () => records[0] }, false);
    expect(checkbox.checked).toBe(false);
    expect(checkbox.indeterminate).toBe(false);
    expect(plugin.isHistoryAllFiltered()).toBe(false);
    plugin.historyFilteredCount = 0;
    checkbox.checked = true;
    checkbox.dispatchEvent(new document.defaultView.Event("change"));
    expect(checkbox.checked).toBe(false);
    expect(plugin.isHistoryAllFiltered()).toBe(false);
});

it("closes an edit-record block confirmation with its history view and discards late acceptance", async () => {
    const { plugin, layer, $, document, patch, records } = loadHistory();
    vi.stubGlobal("document", document);
    plugin.dialog.confirm = vi.fn(() => 12);
    await plugin.editRecord(records[0]);
    const options = layer.open.mock.calls[0][0], editor = $(document.createElement("div")).append(options.content);
    document.body.append(editor[0]); options.success(editor, 7);
    editor.find("#edit-blocked").prop("checked", true);
    await options.btn2(7);
    await options.btn2(7);
    expect(plugin.dialog.confirm).toHaveBeenCalledOnce();
    expect(plugin.confirmations.has(12)).toBe(true);
    plugin.tableObj.destroy = vi.fn();
    plugin.dispose();
    expect(layer.close).toHaveBeenCalledWith(12);
    plugin.dialog.confirm.mock.calls[0][2](12);
    expect(patch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
});

describe("History editRecord diff patch (#3)", () => {
    it("patches only changed fields without replaceMetadata when editing remark", async () => {
        const record = {
            carNum: "ABC-001",
            names: "Alice",
            url: "https://javdb.com/v/1",
            remark: "old",
            publishTime: "2026-01-01",
            stateFlags: { favorite: true, downloaded: false, watched: false, blocked: false },
            personalRating: 4,
        };
        const { plugin, layer, $, document, patch } = loadHistory([record]);
        plugin.state.setPersonalRating = vi.fn();
        await plugin.editRecord(record);
        const options = layer.open.mock.calls[0][0];
        const editor = $(document.createElement("div")).append(options.content);
        document.body.append(editor[0]);
        options.success(editor, 7);

        editor.find("#edit-remark").val("updated remark");
        await options.btn2(7);

        expect(patch).toHaveBeenCalledOnce();
        expect(patch).toHaveBeenCalledWith("ABC-001", {}, {
            type: "history-edit",
            record: { carNum: "ABC-001", remark: "updated remark" },
        });
        expect(patch.mock.calls[0][2].replaceMetadata).toBeUndefined();
        expect(plugin.state.setPersonalRating).not.toHaveBeenCalled();
        editor.remove();
    });

    it("passes replaceMetadata only for explicitly cleared fields and keeps untouched fields out", async () => {
        const record = {
            carNum: "ABC-001",
            names: "Alice",
            url: "https://javdb.com/v/1",
            remark: "remove me",
            publishTime: "2026-01-01",
            stateFlags: { favorite: false, downloaded: true, watched: false, blocked: false },
        };
        const { plugin, layer, $, document, patch } = loadHistory([record]);
        await plugin.editRecord(record);
        const options = layer.open.mock.calls[0][0];
        const editor = $(document.createElement("div")).append(options.content);
        document.body.append(editor[0]);
        options.success(editor, 7);

        editor.find("#edit-remark").val("");
        editor.find("#edit-favorite").prop("checked", true);
        await options.btn2(7);

        expect(patch).toHaveBeenCalledOnce();
        expect(patch).toHaveBeenCalledWith("ABC-001", { favorite: true }, {
            type: "history-edit",
            replaceMetadata: true,
            record: { carNum: "ABC-001", remark: "" },
        });
        editor.remove();
    });

    it("closes without patching or refreshing when no fields changed", async () => {
        const record = {
            carNum: "ABC-001",
            names: " Alice ",
            url: "https://javdb.com/v/1",
            remark: "same",
            publishTime: "2026/01/01",
            stateFlags: { favorite: false, downloaded: false, watched: false, blocked: false },
        };
        const { plugin, layer, $, document, patch, table, show } = loadHistory([record]);
        await plugin.editRecord(record);
        const options = layer.open.mock.calls[0][0];
        const editor = $(document.createElement("div")).append(options.content);
        document.body.append(editor[0]);
        options.success(editor, 7);

        await options.btn2(7);

        expect(patch).not.toHaveBeenCalled();
        expect(table.setPage).not.toHaveBeenCalled();
        expect(layer.close).toHaveBeenCalledWith(7);
        expect(show.info).toHaveBeenCalledWith("无变更");
        editor.remove();
    });
});

describe("History ordinary selection across passive refresh (#6)", () => {
    it("preserves ordinary checked rows still present after passive refresh and drops missing ones", async () => {
        const records = createRecords(5);
        const { plugin, table } = loadHistory(records);
        table.currentData = records.slice();
        table.selectedData = [records[0], records[2], records[4]];
        for (const item of table.selectedData) plugin.historySelectionModel.set(item, true);

        table.setPage.mockImplementation(async (page) => {
            // Simulate Tabulator clearing selection during dataProcessing -> dataProcessed.
            await plugin.getDataList(page, 50, []);
            plugin.historySelectionSyncing = true;
            table.selectedData = [];
            table.currentData = [records[0], records[1], records[2], records[3]];
            plugin.historySelectionSyncing = false;
            plugin.syncHistoryPageSelection();
        });

        await plugin.refresh();

        expect(table.selectedData.map(item => item.carNum)).toEqual(["ABC-001", "ABC-003"]);
        expect([...plugin.historySelectionModel.selected]).toEqual(["ABC-001", "ABC-003"]);
        expect(plugin.historyPendingSelection).toBeNull();
    });

    it("protects ordinary selection during passive refresh even when table mock skips dataProcessed", async () => {
        const records = createRecords(4);
        const { plugin, table } = loadHistory(records);
        table.currentData = records.slice();
        plugin.historySelectionModel.set(records[1], true);
        plugin.historySelectionModel.set(records[3], true);
        table.setPage.mockImplementation(async (page) => {
            await plugin.getDataList(page, 50, []);
            table.currentData = [records[0], records[1], records[2]];
        });

        await plugin.refresh();

        expect(table.selectRow).toHaveBeenCalledWith(["ABC-002"]);
        expect(table.selectedData.map(item => item.carNum)).toEqual(["ABC-002"]);
        expect([...plugin.historySelectionModel.selected]).toEqual(["ABC-002"]);
    });

    it("preserves ordinary selection across Tabulator page clamping during passive refresh", async () => {
        const records = createRecords(60);
        const { plugin, table } = loadHistory(records);
        table.currentData = records.slice(50, 60);
        table.getPage.mockReturnValue(2);
        plugin.historySelectionModel.set(records[40], true);
        plugin.historySelectionModel.set(records[42], true);

        table.setPage.mockImplementation(async () => {
            // Simulate shrinking dataset causing page 2 -> clamped page 1.
            records.length = 45;
            await plugin.getDataList(2, 50, []);
            plugin.syncHistoryPageSelection();
            expect(plugin.historyPendingSelection).not.toBeNull();
            await plugin.getDataList(1, 50, []);
            table.currentData = records.slice(0, 45);
            plugin.syncHistoryPageSelection();
        });

        await plugin.refresh();

        expect(table.selectedData.map(item => item.carNum)).toEqual(["ABC-041", "ABC-043"]);
        expect(plugin.historyPendingSelection).toBeNull();
    });

    it("still clears ordinary selection on explicit user reset/reloadTable(true)", async () => {
        const records = createRecords(5);
        const { plugin, table } = loadHistory(records);
        table.selectedData = [records[0], records[1]];
        plugin.historySelectionModel.set(records[0], true);
        plugin.historySelectionModel.set(records[1], true);

        await plugin.reloadTable(true);

        expect(plugin.historySelectionModel.selected.size).toBe(0);
        expect(table.selectedData).toEqual([]);
        expect(plugin.historyPendingSelection).toBeNull();
    });
});
