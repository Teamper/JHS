import { readFileSync } from "node:fs";
import jquery from "jquery";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createListEvaluationContext } from "../src/features/list/list-evaluator.js";
import { ListBatchController } from "../src/features/list/list-batch-controller.js";
import { isBatchRunActive } from "../src/features/list/batch-coordinator.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";

let dom;
let controller;

function makeUi() {
    return {
        confirm: vi.fn(async () => true),
        beginProgress: vi.fn(() => ({})),
        setProgress: vi.fn(),
        markWriting: vi.fn(),
        completeProgress: vi.fn(),
        failProgress: vi.fn(),
        removeProgress: vi.fn(),
        setButtonsDisabled: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        reportError: vi.fn(),
    };
}

function setup(html = '<div class="item"><a href="/v/ABC-123"><div class="video-title"><strong>ABC-123</strong> Sample title</div></a><div class="meta">2026-01-01</div></div>') {
    dom = new JSDOM(html, { url: "https://javdb.com/search?q=synthetic" });
    const $ = jquery(dom.window);
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("location", dom.window.location);
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    vi.stubGlobal("$", $);
    const ui = makeUi();
    const state = { patch: vi.fn(async (keys) => ({ changed: [...keys], transactionId: "tx-1" })) };
    const scope = { disposed: false };
    let activeFilter = "all";
    const createEvaluationContext = vi.fn(async () => createListEvaluationContext());
    const hostAdapter = {
        document: dom.window.document,
        location: dom.window.location,
        getPageContext: () => ({ kind: "search" }),
        getListSelectors: () => ({ requestDomItemSelector: ".item", nextPageSelector: ".pagination-next" }),
        resolveFirstPageUrl: (url) => url,
    };
    controller = new ListBatchController({ ui, getEvaluationContext: createEvaluationContext, getActiveFilter: () => activeFilter, hostAdapter, state, http: { request: vi.fn() }, scope });
    return { ui, state, scope, createEvaluationContext, setActiveFilter: (value) => { activeFilter = value; }, hostAdapter };
}

beforeEach(() => {});
afterEach(() => {
    controller?.dispose();
    controller = null;
    dom?.window.close();
    dom = null;
    vi.unstubAllGlobals();
});

describe("ListBatchController", () => {
    it("uses the displayed JavBus masonry grid and ignores duplicate waterfall strips, nested cards and actors", async () => {
        const page = readFileSync(new URL("./browser/fixtures/javbus-list.html", import.meta.url), "utf8");
        const { state } = setup(page);
        controller.location = new URL("https://www.javbus.com/search/test");
        controller.hostAdapter = new JavBusHostAdapter(dom.window.document, controller.location);
        document.querySelector(".row").insertAdjacentHTML("afterend", '<a id="next" href="/search/test/2">Next</a>');
        const card = code => `<div class="item"><a href="/${code}"><date>${code}</date></a></div>`;
        controller.http.request.mockResolvedValue({ data: `
            <div id="waterfall">${card("XYZ-987")}<a id="next" href="/star/xyz/2">Next actor</a></div>
            <div id="waterfall" class="masonry">
              <aside>${card("XYZ-988")}</aside>
              <div class="item"><a class="avatar-box" href="/star/xyz"><date>XYZ-989</date></a></div>
              ${card("ABC-124")}
            </div>` });
        await expect(controller.run({ kind: "search" }, "favorite")).resolves.toMatchObject({ matched: 2, updated: 2 });
        expect(state.patch.mock.calls[0][0]).toEqual(["ABC-123", "ABC-124"]);
        expect(controller.http.request).toHaveBeenCalledOnce();
    });

    it.each([
        ["login", '<form action="/login">Login</form>', false],
        ["login with a waterfall shell", '<title>登入</title><div id="waterfall"></div><form action="/login"></form>', false],
        ["login with a masonry shell", '<div class="masonry" id="waterfall"></div><form><input type="password"></form>', false],
        ["ambiguous masonry grids", '<div class="masonry"></div><div class="masonry"></div>', false],
        ["ambiguous fallback grids", '<div id="waterfall"></div><div id="waterfall"></div>', false],
        ["empty fallback grid", '<div id="waterfall"></div>', false],
        ["maintenance", "<title>Maintenance</title>", false],
        ["explicit empty result", '<div class="alert-info">搜尋沒有結果</div>', true],
    ])("validates JavBus pagination before writing when page two is %s", async (_, data, valid) => {
        const { state, ui } = setup('<div id="waterfall"><div class="item"><a href="/ABC-123"><date>ABC-123</date></a></div></div><a id="next" href="/search/test/2">Next</a>');
        controller.location = new URL("https://www.javbus.com/search/test");
        controller.hostAdapter = new JavBusHostAdapter(dom.window.document, controller.location);
        controller.http.request.mockResolvedValue({ data });
        const run = controller.run({ kind: "search" }, "favorite");
        if (valid) {
            await expect(run).resolves.toMatchObject({ matched: 1, updated: 1 });
            expect(state.patch.mock.calls[0][0]).toEqual(["ABC-123"]);
        } else {
            await expect(run).rejects.toThrow("不是有效的影片列表");
            expect(state.patch).not.toHaveBeenCalled();
            expect(ui.failProgress).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("未写入任何记录"));
        }
        expect(controller.http.request).toHaveBeenCalledOnce();
        expect(ui.confirm).toHaveBeenCalledOnce();
    });

    it("counts missing native numbers alongside prefix-only rows exactly once before writing", async () => {
        const { state, ui } = setup('<div class="item"><a href="/v/good"><div class="video-title"><strong>ABC-123</strong> Good</div></a></div><div class="item"><a href="/v/missing"><div class="video-title">Title without native number</div></a></div><div class="item"><a href="/v/prefix"><div class="video-title"><strong>FC2</strong> Prefix only</div></a></div>');
        expect(await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" })).toEqual({ matched: 1, updated: 1, skipped: 2 });
        expect(state.patch.mock.calls.flatMap(([keys]) => keys)).toEqual(["ABC-123"]);
        expect(ui.setProgress).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("跳过 2 项"));
    });
    it("filters unreliable identities before any batch write and reports skipped rows", async () => {
        const rows = Array.from({ length: 76 }, (_, index) => `<div class="item"><a href="/v/${index}"><div class="video-title"><strong>ABC-${100 + index}</strong> Good</div></a></div>`).join("");
        const { state, ui } = setup(rows + '<div class="item"><a href="/v/unknown"><div class="video-title"><strong>FC2</strong> Unknown</div></a></div>');
        const result = await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        expect(result).toEqual({ matched: 76, updated: 76, skipped: 1 });
        expect(state.patch.mock.calls.map(([keys]) => keys.length)).toEqual([75, 1]);
        expect(state.patch.mock.calls.flatMap(([keys]) => keys)).toEqual(Array.from({ length: 76 }, (_, index) => `ABC-${100 + index}`));
        expect(state.patch.mock.calls.flatMap(([, , options]) => options.records).every((record) => record.stateEligibility?.eligible === true)).toBe(true);
        expect(ui.setProgress).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("跳过 1 项"));
    });

    it("rechecks every scanned source before the first write when scanning another page changes a card", async () => {
        const { state } = setup('<div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong> Good</div></a></div><a class="pagination-next" href="https://javdb.com/search?q=synthetic&page=2">Next</a>');
        controller.http.request.mockImplementation(async () => {
            dom.window.document.querySelector(".video-title strong").textContent = "FC2";
            return { data: '<div class="item"><a href="/v/b"><div class="video-title"><strong>ABC-124</strong> Good</div></a></div>' };
        });
        expect(await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" })).toEqual({ matched: 1, updated: 1, skipped: 1 });
        expect(state.patch.mock.calls.flatMap(([keys]) => keys)).toEqual(["ABC-124"]);
    });
    it("takes the default batch filter from the injected List Feature capability", async () => {
        const { state, setActiveFilter, createEvaluationContext } = setup();
        setActiveFilter("favorite");
        createEvaluationContext.mockResolvedValueOnce(createListEvaluationContext({ carMap: new Map([["ABC-123", { stateFlags: { favorite: true } }]]) }));

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false })).resolves.toEqual({ matched: 1, updated: 1 });

        expect(state.patch).toHaveBeenCalledOnce();
    });

    it("asks for filter-aware confirmation before scanning or writing", async () => {
        const { ui, state, createEvaluationContext } = setup();
        ui.confirm.mockResolvedValue(false);
        await controller.run({ kind: "search" }, "favorite", { filter: "all" });
        await controller.run({ kind: "search" }, "favorite", { filter: "favorite" });
        expect(ui.confirm.mock.calls.map(([message]) => message)).toEqual([
            "将处理当前搜索全部分页中符合「全部」筛选的影片。",
            expect.stringMatching(/^将处理当前搜索全部分页中符合「.+」筛选的影片。$/),
        ]);
        expect(createEvaluationContext).not.toHaveBeenCalled();
        expect(state.patch).not.toHaveBeenCalled();
    });

    it("scans the frozen filter and writes matching records through the injected StateService", async () => {
        const { ui, state } = setup();

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" })).resolves.toEqual({ matched: 1, updated: 1 });

        expect(state.patch).toHaveBeenCalledWith(["ABC-123"], { favorite: true }, {
            type: "actor-page-batch-state",
            records: [{ carNum: "ABC-123", url: "/v/ABC-123", names: "", publishTime: "2026-01-01", fc2Source: "fc2", stateEligibility: { eligible: true, reason: null } }],
        });
        expect(ui.setButtonsDisabled.mock.calls).toEqual([[true], [false]]);
        expect(ui.markWriting).toHaveBeenCalledOnce();
        expect(isBatchRunActive()).toBe(false);
    });

    it("preserves the blacklist transaction type and actor metadata in the shared batch runner", async () => {
        const { state } = setup();

        await expect(controller.run({ kind: "actor", displayName: "Actor", recordName: "Actor" }, "filter", { confirm: false, filter: "all" }))
            .resolves.toEqual({ matched: 1, updated: 1 });

        expect(state.patch).toHaveBeenCalledWith(["ABC-123"], { blocked: true }, {
            type: "actor-page-block",
            records: [{ carNum: "ABC-123", url: "/v/ABC-123", names: "Actor", publishTime: "2026-01-01", fc2Source: "fc2", stateEligibility: { eligible: true, reason: null } }],
        });
    });

    it("keeps search-page batch work single-flight and releases the run after completion", async () => {
        const { ui, createEvaluationContext } = setup("");
        let resolveContext;
        createEvaluationContext.mockImplementation(() => new Promise((resolve) => { resolveContext = resolve; }));

        const first = controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        const busy = await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        expect(busy).toEqual({ cancelled: true, busy: true });
        expect(ui.error).toHaveBeenCalledWith("已有批量任务正在执行");
        resolveContext(createListEvaluationContext());
        await expect(first).resolves.toEqual({ matched: 0, updated: 0 });
        expect(isBatchRunActive()).toBe(false);
    });

    it("releases single-flight after evaluation fails and treats disposal as cancellation", async () => {
        const { ui, createEvaluationContext } = setup("");
        createEvaluationContext.mockRejectedValueOnce(new Error("context failed"));

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false })).rejects.toThrow("context failed");
        expect(ui.reportError).toHaveBeenCalledOnce();
        expect(ui.setButtonsDisabled).toHaveBeenLastCalledWith(false);
        expect(isBatchRunActive()).toBe(false);

        let resolveContext;
        createEvaluationContext.mockImplementationOnce(() => new Promise((resolve) => { resolveContext = resolve; }));
        const pending = controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        controller.dispose();
        resolveContext(createListEvaluationContext());
        await expect(pending).resolves.toEqual({ cancelled: true });
        expect(isBatchRunActive()).toBe(false);
    });

    it("releases batch ownership when progress initialization fails so the next run can proceed", async () => {
        const { ui, state } = setup();
        ui.beginProgress.mockImplementationOnce(() => { throw new Error("progress failed"); });

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" }))
            .rejects.toThrow("progress failed");
        expect(isBatchRunActive()).toBe(false);
        expect(ui.setButtonsDisabled).toHaveBeenLastCalledWith(false);
        expect(state.patch).not.toHaveBeenCalled();

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" }))
            .resolves.toEqual({ matched: 1, updated: 1 });
        expect(state.patch).toHaveBeenCalledOnce();
        expect(isBatchRunActive()).toBe(false);
    });

    it("does not start a batch when the Feature is disposed as confirmation returns", async () => {
        const { ui, scope, state } = setup("");
        let resolveConfirmation;
        ui.confirm.mockImplementation(() => new Promise((resolve) => { resolveConfirmation = resolve; }));
        const pending = controller.run({ kind: "search" }, "favorite");

        scope.disposed = true;
        controller.dispose();
        resolveConfirmation(true);

        await expect(pending).resolves.toEqual({ cancelled: true });
        expect(ui.beginProgress).not.toHaveBeenCalled();
        expect(state.patch).not.toHaveBeenCalled();
        expect(isBatchRunActive()).toBe(false);
    });

    it("limits TOP250 batch writes to the visible cards when subtitle filtering is active", async () => {
        const { ui, state, hostAdapter } = setup(
            '<div class="item"><a href="/v/with"><div class="video-title"><strong>ABC-123</strong> Subtitled</div></a></div>' +
            '<div class="item jhs-top250-subtitle-hidden"><a href="/v/without"><div class="video-title"><strong>ABC-124</strong> No subtitles</div></a></div>'
        );
        dom.reconfigure({ url: "https://javdb.com/rankings/top?jhs_subtitle=with" });
        hostAdapter.getPageContext = () => ({ kind: "top250-ranking" });
        ui.confirm.mockResolvedValueOnce(false);

        await expect(controller.run({ kind: "search" }, "favorite", { filter: "all" })).resolves.toEqual({ cancelled: true });
        expect(ui.confirm).toHaveBeenCalledWith("将处理当前榜单页内符合「全部」筛选的可见影片。", { confirmText: "收藏" });
        expect(state.patch).not.toHaveBeenCalled();

        await expect(controller.run({ kind: "search" }, "favorite", { filter: "all" })).resolves.toEqual({ matched: 1, updated: 1 });
        expect(state.patch.mock.calls.flatMap(([keys]) => keys)).toEqual(["ABC-123"]);
        expect(controller.http.request).not.toHaveBeenCalled();
    });

    it("surfaces pagination loop truncation instead of silently reporting complete", async () => {
        const { ui, state } = setup(
            '<div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong> One</div></a></div>' +
            '<a class="pagination-next" href="https://javdb.com/search?q=synthetic&page=2">Next</a>'
        );
        controller.http.request.mockResolvedValue({
            data: '<div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong> One</div></a></div>' +
                '<a class="pagination-next" href="https://javdb.com/search?q=synthetic&page=3">Next</a>',
        });

        const result = await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        expect(result).toEqual({
            matched: 1,
            updated: 1,
            truncated: true,
            reason: "no-progress",
            pagesScanned: 2,
            nextUrl: "https://javdb.com/search?q=synthetic&page=3",
        });
        expect(controller.http.request).toHaveBeenCalledTimes(1);
        expect(ui.error).toHaveBeenCalledWith(expect.stringContaining("重复页内容无进展"));
        expect(ui.setProgress).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("仅扫描前 2 页"));
        expect(state.patch).toHaveBeenCalledOnce();
        expect(ui.confirm).toHaveBeenCalledWith(expect.stringContaining("仅扫描前 2 页"), expect.objectContaining({ confirmText: "仅处理这 1 项" }));
        expect(ui.confirm).toHaveBeenCalledBefore(state.patch);
    });

    it("allows refusing a truncated write even after approving the original full range", async () => {
        const { ui, state } = setup(
            '<div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong></div></a></div>' +
            '<a class="pagination-next" href="https://javdb.com/search?q=synthetic">Next</a>'
        );
        ui.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await expect(controller.run({ kind: "search" }, "favorite")).resolves.toEqual({ cancelled: true });
        expect(ui.confirm).toHaveBeenCalledTimes(2);
        expect(ui.confirm.mock.calls[1][0]).toContain("匹配「全部」1 项，跳过 0 项");
        expect(ui.markWriting).not.toHaveBeenCalled();
        expect(state.patch).not.toHaveBeenCalled();
        expect(ui.removeProgress).toHaveBeenCalledOnce();
        expect(isBatchRunActive()).toBe(false);
    });

    it("reports true changed counts from state.patch and clearly notes zero actual updates", async () => {
        const { ui, state } = setup(
            '<div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong> One</div></a></div>' +
            '<div class="item"><a href="/v/b"><div class="video-title"><strong>ABC-124</strong> Two</div></a></div>'
        );
        state.patch.mockResolvedValueOnce({ changed: [], transactionId: null });

        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" }))
            .resolves.toEqual({ matched: 2, updated: 0 });
        expect(ui.setProgress).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("无需更新（实际更新 0 项）"));

        state.patch.mockResolvedValueOnce({ changed: ["ABC-123"], transactionId: "tx-2" });
        await expect(controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" }))
            .resolves.toEqual({ matched: 2, updated: 1 });
        expect(ui.setProgress).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("已更新 1 项"));
    });

    it("stops dispatching subsequent write chunks when disposed during a batch commit", async () => {
        const rows = Array.from({ length: 160 }, (_, index) => `<div class="item"><a href="/v/${index}"><div class="video-title"><strong>ABC-${100 + index}</strong> Row</div></a></div>`).join("");
        const { ui, state } = setup(rows);
        state.patch.mockImplementationOnce(async (keys) => {
            controller.dispose();
            return { changed: keys.slice(0, 10), transactionId: "tx-partial" };
        });

        const result = await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "all" });
        expect(state.patch).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ cancelled: true, matched: 160, updated: 10 });
        expect(ui.removeProgress).toHaveBeenCalled();
        expect(isBatchRunActive()).toBe(false);
    });

    it("matches collected actresses from card links without a local work index (#8)", async () => {
        const html = [
            '<div class="item"><a href="/v/hit"><div class="video-title"><strong>ABC-501</strong> Hit</div></a><div class="tags"><a href="/actors/star-1">Alice</a></div></div>',
            '<div class="item"><a href="/v/miss"><div class="video-title"><strong>ABC-502</strong> Miss</div></a><div class="tags"><a href="/actors/star-2">Carol</a></div></div>',
        ].join("");
        const { state, createEvaluationContext, hostAdapter } = setup(html);
        createEvaluationContext.mockResolvedValue(createListEvaluationContext({
            favoriteActresses: [{ starId: "star-1", name: "Alice Alias", allName: ["Alice Alias"] }],
            settings: { enableFavoriteActresses: "yes" },
        }));

        // Cross-page batch path
        expect(await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "favoriteActress" }))
            .toEqual({ matched: 1, updated: 1 });
        expect(state.patch.mock.calls.at(-1)[0]).toEqual(["ABC-501"]);

        // Current-page batch path (ranking page scoped)
        hostAdapter.getPageContext = () => ({ kind: "movie-ranking" });
        expect(await controller.run({ kind: "search" }, "favorite", { confirm: false, filter: "favoriteActress" }))
            .toEqual({ matched: 1, updated: 1 });
        expect(state.patch.mock.calls.at(-1)[0]).toEqual(["ABC-501"]);
    });
});
