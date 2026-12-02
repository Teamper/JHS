import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import jquery from "jquery";
import { ExternalBridgeTranslationController } from "../src/features/translation/translation-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { JavDbPreviewController as PreviewVideoPlugin } from "../src/features/detail/javdb-preview-controller.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";
import { initializeRuntimeConstants } from "../src/core/constants.js";
import { isBatchRunActive } from "../src/features/list/batch-coordinator.js";
import { saveSettingForm } from "../src/features/settings/setting-forms.js";
import { ListPageService } from "../src/features/list/list-page-service.js";

let dom;
function setup(html, url = "https://www.javbus.com/search/1234567/3") {
    dom = new JSDOM(html, { url });
    const $ = jquery(dom.window);
    for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, $, clog: { error() {}, debug() {} }, show: { error() {} } })) vi.stubGlobal(key, value);
    initializeRuntimeConstants(dom.window.location);
    return $;
}
afterEach(() => { dom?.window.close(); vi.unstubAllGlobals(); });
describe("reviewed UI regressions", () => {
    it("does not submit a stale password when only the username was edited", async () => {
        const $ = setup('<div id="form"><input id="webDavUsername" value="new-user"><input id="webDavPassword" value="stale-password"></div>');
        const root = $("#form").data("jhsDirtyManualKeys", new Set(["webDavUsername"]));
        const saveProfile = vi.fn(async (_, update) => update({}));
        await saveSettingForm({
            settings: { snapshot: () => ({}), update: async fn => fn({}) }, webdav: { saveProfile },
            jquery: $, document: dom.window.document, utilities: {}, events: {}, logger: {},
        }, root);
        expect(saveProfile).toHaveBeenCalledWith({ username: "new-user" }, expect.any(Function));
    });
    it("restores JavBus text without losing the host link", async () => {
        const $ = setup('<div class="masonry"><div class="item" data-jhs-translation-key="ABC-123" data-jhs-original-title="原題"><a href="/ABC-123"><img data-title="原題"><div class="video-title" title="译文">翻译标题</div></a></div></div>');
        const scope = new LifecycleScope("translation:restore");
        const controller = new ExternalBridgeTranslationController({
            document: dom.window.document, window: dom.window, jquery: $, route: "list", scope,
            hostAdapter: new JavBusHostAdapter(dom.window.document, dom.window.location),
        });
        controller.revertListTranslations();
        expect($(".video-title").text().trim()).toBe("原題");
        expect($("a").attr("href")).toBe("/ABC-123");
        scope.dispose();
    });
    it("keeps native preview actions when DMM is disabled", async () => {
        const $ = setup('<div class="fancybox-content"><video id="preview-video"></video></div>', "https://javdb.com/v/abc");
        vi.stubGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
        vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
        dom.window.HTMLMediaElement.prototype.play = vi.fn(async () => {});
        const plugin = Object.create(PreviewVideoPlugin.prototype), favoriteOne = vi.fn();
        plugin.getRuntimeService = () => ({ snapshot: () => ({ enablePreviewVideo: "yes", enableLoadPreviewVideo: "no" }) });
        plugin.getOptionalDependency = () => ({ favoriteOne });
        plugin.previewGeneration = 0;
        await plugin.handleVideo();
        $("#video-favoriteBtn").trigger("click");
        expect(favoriteOne).toHaveBeenCalledOnce();
        plugin.unmountDmmPlayer();
        expect($("#video-favoriteBtn")).toHaveLength(1);
        const { scope } = plugin.previewSession;
        vi.stubGlobal("$", undefined);
        dom.window.HTMLMediaElement.prototype.pause = vi.fn();
        plugin.disposePreviewSession();
        expect(scope.disposed).toBe(true);
        expect($("#video-bottom-toolbar")).toHaveLength(0);
    });
    it("drops a DMM lookup that resolves after the preview has closed", async () => {
        const $ = setup('<div class="fancybox-content"><video id="preview-video"></video></div>', "https://javdb.com/v/abc");
        vi.stubGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
        vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
        dom.window.HTMLMediaElement.prototype.pause = vi.fn();
        const plugin = new PreviewVideoPlugin({ settings: { snapshot: () => ({ enablePreviewVideo: "yes", enableLoadPreviewVideo: "yes" }) } });
        let completeLookup;
        plugin.getDmmPreview = () => new Promise(resolve => { completeLookup = resolve; });

        const preview = plugin.handleVideo();
        expect(completeLookup).toBeTypeOf("function");
        const { scope } = plugin.previewSession;
        plugin.disposePreviewSession();
        completeLookup({ sources: { "720": "https://example.test/late.mp4" }, error: null });
        await preview;

        expect(scope.disposed).toBe(true);
        expect(plugin.previewSession).toBeNull();
        expect($("#video-bottom-toolbar,#jhs-preview-video,.jhs-native-preview-hidden")).toHaveLength(0);
    });
    it("routes the legacy batch API through its Feature-owned controller", async () => {
        setup('<button id="favoriteAllVideo"></button>');
        const plugin = new ListPageService(), batchController = { run: vi.fn(async () => ({ matched: 2, updated: 2 })) };
        plugin.listBatchController = batchController;
        await expect(plugin.batchSaveAllVideos({ kind: "search" }, "favorite", { confirm: false })).resolves.toEqual({ matched: 2, updated: 2 });
        expect(batchController.run).toHaveBeenCalledWith({ kind: "search" }, "favorite", { confirm: false });
        expect(isBatchRunActive()).toBe(false);
    });
    it.each(["search", "star", "genre"])("keeps numeric %s ids when resolving page one", prefix => {
        const host = new JavBusHostAdapter(null, null);
        expect(host.resolveFirstPageUrl(`https://www.javbus.com/en/${prefix}/1234567/3`)).toBe(`https://www.javbus.com/en/${prefix}/1234567`);
        expect(host.resolveFirstPageUrl(`https://www.javbus.com/${prefix}/1234567`)).toBe(`https://www.javbus.com/${prefix}/1234567`);
    });
});
