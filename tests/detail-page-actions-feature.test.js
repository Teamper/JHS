// @vitest-environment jsdom
import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { DetailPageActionsController } from "../src/features/detail/detail-page-actions-controller.js";
import { prepareDialogOptions } from "../src/core/dialog-shell.js";
import { MagnetDialog } from "../src/ui/detail/magnet-dialog.js";

const $ = jquery;
afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

function createFixture({ carNum = "ABC123", mount = true, subtitleResults = [] } = {}) {
    document.body.innerHTML = '<div id="detail"></div><div id="preview-video"></div>';
    let stateChanged = null;
    const scope = new LifecycleScope("test:detail-page-actions");
    let magnetHub;
    const loadingClose = vi.fn();
    const stateActions = {
        stateController: {}, bind: vi.fn(() => ({})), showStatus: vi.fn(), getStateRecord: vi.fn(() => ({ carNum })),
        getStateBinding: vi.fn(() => ({})), favoriteOne: vi.fn(), hasDownOne: vi.fn(), hasWatchOne: vi.fn(), filterOne: vi.fn(),
    };
    const ui = {
        jquery: $, confirm: vi.fn(), closePage: vi.fn(), loading: vi.fn(() => ({ close: loadingClose })),
        getResponsiveArea: vi.fn((area) => area), setupEscClose: vi.fn(), download: vi.fn(),
    };
    const notifications = { error: vi.fn(), info: vi.fn() };
    const diagnostics = { recordError: vi.fn() };
    const dialog = { open: vi.fn(() => 7), close: vi.fn() };
    const controller = new DetailPageActionsController({
        hostAdapter: {
            document, location: { href: "https://javdb.example/v/test" },
            readMovieInfo: () => ({ carNum, url: "https://javdb.example/v/test", actress: "actress", actors: "actor", publishTime: "2026-01-01" }),
            mountDetailActions: (row) => { if (!mount) return false; document.querySelector("#detail").append(row); return true; },
        },
        route: "detail", scope, readMagnetHub: () => magnetHub, settings: { snapshot: () => ({ enableMagnetsFilter: "no" }) },
        dialog, subtitle: { search: vi.fn(async () => subtitleResults), download: vi.fn() },
        ui, notifications, events: { on: vi.fn((_name, listener) => { stateChanged = listener; return () => { stateChanged = null; }; }) }, diagnostics,
    });
    controller.getFeatureStateActionsAdapter().attach(stateActions);
    return { controller, scope, setMagnetHub(value) { magnetHub = value; controller.closeMagnetDialog(); }, stateActions, ui, notifications, diagnostics, dialog, loadingClose, get stateChanged() { return stateChanged; } };
}

describe("Detail page actions Feature controller", () => {
    it("uses a release code for lookup while preserving the JavDB state identity", () => {
        const { controller, scope } = createFixture();
        const movie = { carNum: "JAVDB-TEST", displayCarNum: "BLACKEDRAW", title: "BlackedRaw_20_6_3 Some title" };
        controller.hostAdapter.readMovieInfo = () => movie;
        expect(controller.getPageInfo()).toMatchObject({ carNum: "JAVDB-TEST", searchKeyword: "BLACKEDRAW.2020.06.03" });
        movie.title = "Some title";
        expect(controller.getPageInfo().searchKeyword).toBe("Some title");
        movie.title = "";
        expect(controller.getPageInfo().searchKeyword).toBe("BLACKEDRAW");
        scope.dispose();
    });

    it("mounts host controls, binds state, forwards state changes, and cleans up on disposal", () => {
        const fixture = createFixture();

        expect(fixture.controller.start()).toBe(true);
        expect(document.querySelectorAll("[data-jhs-detail-actions]")).toHaveLength(1);
        expect(document.querySelector("#favoriteBtn")).not.toBeNull();
        expect(fixture.stateActions.bind).toHaveBeenCalledWith({ root: document, carNum: "ABC-123" });
        fixture.stateChanged({ carNums: ["ABC-123"] });
        expect(fixture.stateActions.showStatus).toHaveBeenCalledWith("ABC-123");

        fixture.scope.dispose();
        expect(document.querySelector("[data-jhs-detail-actions]")).toBeNull();
        expect(fixture.stateChanged).toBeNull();
    });

    it("does not report the contribution active when the host has no mount point", () => {
        const fixture = createFixture({ mount: false });

        expect(fixture.controller.start()).toBe(false);
        expect(document.querySelector("[data-jhs-detail-actions]")).toBeNull();
        fixture.scope.dispose();
    });

    it("disables identity-dependent actions and closes the loading indicator after an empty subtitle search", async () => {
        const fixture = createFixture({ carNum: null });
        fixture.controller.start();
        expect(document.querySelector("#favoriteBtn").disabled).toBe(true);
        expect(fixture.diagnostics.recordError).toHaveBeenCalledWith(expect.objectContaining({ contributionId: "detail.page-state-actions" }));

        await fixture.controller.searchXunLeiSubtitle("");
        expect(fixture.notifications.error).toHaveBeenCalledWith("未找到该番号的迅雷字幕");
        expect(fixture.loadingClose).toHaveBeenCalledOnce();
        fixture.scope.dispose();
    });

    it("waits for magnet content, prevents duplicate dialogs and discards late results", async () => {
        const fixture = createFixture();
        let resolveHub;
        const createMagnetHub = vi.fn(() => new Promise(resolve => { resolveHub = resolve; }));
        fixture.setMagnetHub({ createMagnetHub });
        fixture.controller.start();
        $("#magnetSearchBtn").trigger("click").trigger("click");
        expect(fixture.dialog.open).toHaveBeenCalledOnce();
        const options = fixture.dialog.open.mock.calls[0][0];
        expect(typeof options.content).toBe("string");
        const root = $("<div class='layui-layer'></div>").append(options.content).appendTo(document.body);
        options.success(root);
        const content = root.find(".jhs-magnet-dialog");
        expect(content.text()).toBe("加载中…");
        expect(content.attr("aria-busy")).toBe("true");
        await vi.waitFor(() => expect(createMagnetHub).toHaveBeenCalledOnce());
        resolveHub($("<div>磁力结果</div>"));
        await vi.waitFor(() => expect(content.text()).toContain("磁力结果"));
        expect(content.attr("aria-busy")).toBe("false");
        options.end();
        $("#magnetSearchBtn").trigger("click");
        const later = fixture.dialog.open.mock.calls[1][0];
        const laterRoot = $("<div class='layui-layer'></div>").append(later.content).appendTo(document.body);
        later.success(laterRoot);
        await vi.waitFor(() => expect(createMagnetHub).toHaveBeenCalledTimes(2));
        later.end();
        expect(laterRoot.find(".jhs-magnet-dialog").attr("aria-busy")).toBe("false");
        resolveHub($("<div>迟到的结果</div>"));
        await Promise.resolve();
        expect(laterRoot.text()).not.toContain("迟到的结果");
        fixture.scope.dispose();
    });

    it("releases card resource consumers on DOM removal and ignores late results and end events", async () => {
        const fixture = createFixture(), release = vi.fn();
        let finish;
        const hub = { createMagnetHub: vi.fn((_, operation) => {
            operation.scope.ownRequestConsumer({ release });
            return new Promise(resolve => { finish = resolve; });
        }) };
        const dialog = new MagnetDialog({ ...fixture, document, jquery: $, readMagnetHub: () => hub });
        const opener = $("<button>查资源</button>").appendTo(document.body)[0];
        opener.focus();
        dialog.open("ABC-123", undefined, {}, "list-item");
        const options = prepareDialogOptions(fixture.dialog.open.mock.calls[0][0]);
        const root = $('<div class="layui-layer"></div>').append(options.content).appendTo(document.body);
        options.success(root, 7);
        const operation = hub.createMagnetHub.mock.calls[0][1];
        expect(operation.isActive()).toBe(true);
        root[0].remove();
        await Promise.resolve();
        expect(operation.isActive()).toBe(false);
        expect(release).toHaveBeenCalledOnce();
        expect(dialog.magnetDialog).toBeNull();
        expect(document.activeElement).toBe(opener);
        dialog.open("DEF-456", undefined, {}, "list-item");
        finish($("<div>迟到结果</div>"));
        await Promise.resolve();
        options.end();
        expect(root.text()).not.toContain("迟到结果");
        expect(release).toHaveBeenCalledOnce();
        expect(dialog.magnetDialog.open).toBe(true);
        fixture.scope.dispose();
    });

    it("shows a retry after magnet initialization fails and closes on feature detach", async () => {
        const fixture = createFixture();
        const adapter = { createMagnetHub: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue($("<div>磁力结果</div>")) };
        fixture.setMagnetHub(adapter);
        fixture.controller.start();
        $("#magnetSearchBtn").trigger("click");
        const options = fixture.dialog.open.mock.calls[0][0];
        const root = $("<div class='layui-layer'></div>").append(options.content).appendTo(document.body);
        options.success(root);
        const content = root.find(".jhs-magnet-dialog");
        await vi.waitFor(() => expect(content.find("button").text()).toBe("重试"));
        content.find("button").trigger("click");
        await vi.waitFor(() => expect(content.text()).toContain("磁力结果"));
        fixture.setMagnetHub(null);
        expect(fixture.dialog.close).toHaveBeenCalledExactlyOnceWith(7);
        fixture.scope.dispose();
    });
});
