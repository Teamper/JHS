import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { ListActionsController } from "../src/features/list/list-actions-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { readListItem } from "../src/core/list-item-reader.js";
import { ListNavigationController } from "../src/features/list/list-navigation-controller.js";
import { createPageDialogs } from "../src/platform/browser/page-dialogs.js";
import { DialogEscController } from "../src/core/dialog-esc-controller.js";

function loadListActions() {
    const dom = new JSDOM('<div class="movie-list"></div>', { url: "https://javdb.com/" }), $ = jqueryFactory(dom.window), notifications = { info: vi.fn(), error: vi.fn() };
    const list = { findCarNumAndHref: readListItem, openMovieDetail: vi.fn(async () => {}) };
    const plugin = new ListActionsController({
        hostAdapter: { site: "javdb", location: dom.window.location, detectRoute: () => "list", getListSelectors: () => ({ itemSelector: ".movie-list .item" }) },
        list, settings: { snapshot: () => ({ waitCheckCount: 5, autoPage: "no", sortMethod: "default" }) },
        storage: { get: vi.fn(async () => []) }, ui: { jquery: $, loading: () => ({ close() {} }) }, notifications,
        scope: new LifecycleScope("test:list-actions"), sortController: {}, document: dom.window.document, window: dom.window,
    });
    return { dom, $, plugin, list, notifications };
}

describe("start identification workflow", () => {
    it("scans the full page and ignores hidden, stateful, and hard-hidden cards", async () => {
        const { dom, $, plugin, list } = loadListActions();
        dom.window.document.querySelector(".movie-list").innerHTML = `
            <div class="item" style="display:none" data-jhs-flags='{}' data-jhs-visibility='{}'></div>
            <div id="pending" class="item" data-jhs-flags='{}' data-jhs-visibility='{}'><a href="/v/one"><span class="video-title"><strong>ABC-001</strong></span></a></div>
            <div class="item" data-jhs-flags='{"favorite":true}' data-jhs-visibility='{}'></div>
            <div class="item" data-jhs-flags='{}' data-jhs-visibility='{"keyword":true}'></div>
            <div class="item" data-jhs-flags='{}' data-jhs-visibility='{"actorBlacklist":true}'></div>`;
        await plugin.openWaitCheck();
        expect(list.openMovieDetail).toHaveBeenCalledOnce();
        expect(list.openMovieDetail.mock.calls[0][0][0]).toBe($("#pending")[0]);
        plugin.dispose();
        dom.window.close();
    });

    it("does not charge FC2, duplicate, rejected or no-longer-pending cards against the limit", async () => {
        const { dom, $, plugin, list } = loadListActions();
        plugin.settings.snapshot = () => ({ waitCheckCount: 2 });
        fillCards($, ["FC2-PPV-123456", "ABC-001", "abc_001", "ABC-002", "ABC-003", "ABC-004"]);
        list.openMovieDetail.mockResolvedValueOnce(false);
        await plugin.openWaitCheck();
        expect(list.openMovieDetail.mock.calls.map(([item]) => readListItem(item).carNum)).toEqual(["ABC-001", "ABC-002"]);
        const step = list.openMovieDetail.mock.calls.at(-1)[1].step;
        expect(step).toMatchObject({ position: 1, total: 2 });
        $(".item").eq(4).attr("data-jhs-flags", '{"favorite":true}');
        await step.onEnd("next");
        expect(readListItem(list.openMovieDetail.mock.calls.at(-1)[0]).carNum).toBe("ABC-004");
        plugin.dispose();
        expect(step.signal.aborted).toBe(true);
        dom.window.close();
    });

    it("keeps unowned links out of the frame and renders the identifier as text", async () => {
        const { dom, $, plugin, layers } = reviewHarness();
        $(".item a").eq(0).attr("href", "https://other.example/v/one");
        $(".item a").eq(1).attr("href", "data:text/plain,invalid");
        $(".item strong").eq(2).text("ABC-003<B>");
        await plugin.openWaitCheck();
        expect(layers).toHaveLength(1);
        expect(layers[0].title).toBe("1 / 1　ABC-003&lt;B&gt;");
        plugin.dispose();
        dom.window.close();
    });

    it("advances one owned frame after a committed change, supports back and skip, and ends on Escape", async () => {
        const { dom, $, plugin, list, layers, dialogs, esc } = reviewHarness();
        await plugin.openWaitCheck();
        await plugin.openWaitCheck();
        expect(layers).toHaveLength(1);
        expect(layers[0].title).toContain("1 / 3");
        expect(layers[0].title).toContain("ABC-001");
        expect($(".layui-layer-btn0").attr("aria-disabled")).toBe("true");
        const child = $("iframe")[0].contentWindow;
        dom.window.utils = dialogs;
        const childDialogs = createPageDialogs({ window: child, dialog: {}, settings: plugin.settings });
        expect(await childDialogs.closePage()).toBe(true);
        await vi.waitFor(() => expect(layers).toHaveLength(2));
        expect(layers[1].title).toContain("ABC-002");
        expect(list.refreshCarNums).toHaveBeenCalledWith(["ABC-001"]);
        layers[1].yes();
        await vi.waitFor(() => expect(layers).toHaveLength(3));
        expect(layers[2].title).toContain("ABC-001");
        layers[2].btn3();
        await vi.waitFor(() => expect(layers).toHaveLength(4));
        expect(layers[3].title).toContain("1 / 2");
        expect(layers[3].title).toContain("ABC-002");
        expect($("iframe")).toHaveLength(1);
        $(dom.window.document).trigger($.Event("keydown", { key: "Escape" }));
        await vi.waitFor(() => expect(plugin.reviewScope).toBeNull());
        expect(dom.window.document.activeElement.id).toBe("waitCheckBtn");
        expect(esc.layerIndexStack).toEqual([]);
        expect(layers).toHaveLength(4);
        expect($("iframe")).toHaveLength(0);
        plugin.dispose();
        dom.window.close();
    });

    it("respects manual close preference, ends on × and cancels the active frame when disposed", async () => {
        const { dom, $, plugin, layers, dialogs, dialog } = reviewHarness();
        plugin.settings.snapshot = () => ({ needClosePage: "no" });
        await plugin.openWaitCheck();
        expect(await dialogs.closePage({ layerIndex: 1 })).toBe(false);
        expect(layers).toHaveLength(1);
        layers[0].btn2();
        await vi.waitFor(() => expect(layers).toHaveLength(2));
        dialog.close(2);
        await vi.waitFor(() => expect(plugin.reviewScope).toBeNull());
        expect(layers).toHaveLength(2);
        await plugin.openWaitCheck();
        plugin.dispose();
        layers[2].btn2();
        await Promise.resolve();
        expect(layers).toHaveLength(3);
        expect($("iframe")).toHaveLength(0);
        dom.window.close();
    });
});

function fillCards($, codes) {
    $(".movie-list").html(codes.map((code, index) => `<div class="item"><a href="/v/fixture${index}"><span class="video-title"><strong>${code}</strong></span></a></div>`).join(""));
}

function reviewHarness() {
    const harness = loadListActions(), { dom, $, plugin, list } = harness;
    fillCards($, ["ABC-001", "ABC-002", "ABC-003"]);
    $('<button id="waitCheckBtn"></button>').appendTo("body").trigger("focus");
    const layers = [];
    const dialog = {
        open(options) {
            const id = layers.push(options);
            const root = $(`<div class="layui-layer" id="layui-layer${id}"><iframe id="layui-layer-iframe${id}"></iframe><a class="layui-layer-btn0"></a></div>`).appendTo("body");
            options.success(root, id);
            return id;
        },
        close(id) { $("#layui-layer" + id).remove(); layers[id - 1].end(); },
    };
    plugin.settings.snapshot = () => ({ needClosePage: "yes" });
    const esc = new DialogEscController({ jquery: $, document: dom.window.document, close: dialog.close });
    const dialogs = createPageDialogs({ window: dom.window, dialog, settings: plugin.settings, esc, logger: console });
    const nav = new ListNavigationController({ hostAdapter: plugin.hostAdapter, list, ui: { jquery: $, ...dialogs } });
    list.openMovieDetail = nav.openMovieDetail.bind(nav);
    list.refreshCarNums = vi.fn();
    return { ...harness, dialog, layers, dialogs, esc };
}
