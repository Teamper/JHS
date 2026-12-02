import { afterEach, describe, expect, it, vi } from "vitest";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { ListPageService as ListPagePlugin } from "../src/features/list/list-page-service.js";
import { ExternalBridgeTranslationController } from "../src/features/translation/translation-controller.js";
import { TranslationToolsController } from "../src/features/translation/translation-tools-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { initializeRuntimeConstants } from "../src/core/constants.js";
import { installVisibleLayout } from "./helpers/visible-layout.js";

function flush() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function createListHarness() {
    const dom = new JSDOM(`<!DOCTYPE html><html><body>
        <div class="movie-list">
            <div class="item"><a href="/v/a"><div class="video-title"><strong>ABC-123</strong> 原題</div></a></div>
            <div class="item"><a href="/v/b"><div class="video-title"><strong>DEF-456</strong> 原題</div></a></div>
        </div>
    </body></html>`, { url: "https://javdb.com/" });
    const jq = jqueryFactory(dom.window);
    installVisibleLayout(dom.window);
    const translate = vi.fn(async () => "译文");
    const clog = { error: vi.fn(), warn: vi.fn(), log: vi.fn(), debug: vi.fn(), lowZIndex: vi.fn() };

    vi.stubGlobal("$", jq);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("isDetailPage", false);
    vi.stubGlobal("clog", clog);

    initializeRuntimeConstants(dom.window.location);

    const scope = new LifecycleScope("translation-list-test"), settings = new EventTarget();
    settings.snapshot = () => ({ translateTitle: "yes" });
    const controller = new ExternalBridgeTranslationController({
        document: dom.window.document, window: dom.window, jquery: jq, route: "list",
        hostAdapter: { site: "javdb", getListSelectors: () => ({ itemSelector: ".movie-list .item" }) },
        settings, translation: { translate }, diagnostics: { recordError: clog.error }, scope,
    });
    const listPage = new ListPagePlugin({ readTranslation: () => controller });
    return { dom, jq, listPage, translate, clog, settings, scope, controller };
}

describe("translation DOM/jQuery contract", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("translates raw DOM Element[] through ListPagePlugin.translateListItems", async () => {
        const { dom, listPage, translate, clog, scope } = createListHarness();
        const items = Array.from(dom.window.document.querySelectorAll(".movie-list .item"));

        await listPage.translateListItems(items);

        expect(translate).toHaveBeenCalledTimes(2);
        expect(dom.window.document.querySelector(".item").getAttribute("data-jhs-translation-key")).toBe("ABC-123");
        expect(dom.window.document.querySelector(".item").textContent).toContain("译文");
        expect(clog.error).not.toHaveBeenCalled();
        scope.dispose(); dom.window.close();
    });

    it("runs native translation through the real ListPagePlugin with DOM Element[]", async () => {
        const { dom, controller, translate, clog, scope } = createListHarness();
        dom.window.isListPage = true;
        controller.start();
        await vi.waitFor(() => expect(dom.window.document.querySelector(".item").getAttribute("data-jhs-translation-key")).toBe("ABC-123"));

        expect(translate).toHaveBeenCalledTimes(2);
        expect(dom.window.document.querySelector(".item").getAttribute("data-jhs-translation-key")).toBe("ABC-123");
        expect(clog.error).not.toHaveBeenCalled();
        scope.dispose(); dom.window.close();
    });

    it("translates the JavDB h1 title on detail routes", async () => {
        const dom = new JSDOM("<!DOCTYPE html><body><h1>ABC-123 Browser Fixture</h1></body>", { url: "https://javdb.com/v/test-id" });
        installVisibleLayout(dom.window);
        const translate = vi.fn(async () => "即时译文");
        const settings = new EventTarget();
        settings.snapshot = () => ({ translateTitle: "yes" });
        const scope = new LifecycleScope("translation-detail-test");
        const controller = new ExternalBridgeTranslationController({
            document: dom.window.document, window: dom.window, route: "detail",
            hostAdapter: { readMovieRef: () => ({ carNum: "ABC-123" }) }, settings, translation: { translate },
            styles: { register: () => () => {} }, diagnostics: { recordError: vi.fn() }, scope,
        });

        controller.start();
        await vi.waitFor(() => expect(dom.window.document.querySelector(".translated-title")?.textContent).toBe("即时译文"));

        expect(translate).toHaveBeenCalledWith("ABC-123 Browser Fixture", expect.objectContaining({ cacheAlias: "ABC-123", scope:expect.any(LifecycleScope),automatic:true }));
        scope.dispose();
    });

    it("treats missing translateTitle as enabled by default", async () => {
        const { dom, listPage, translate, settings, scope } = createListHarness();
        settings.snapshot = () => ({});
        const items = Array.from(dom.window.document.querySelectorAll(".movie-list .item"));

        await listPage.translateListItems(items);

        expect(translate).toHaveBeenCalledTimes(2);
        scope.dispose(); dom.window.close();
    });

    it("requires an explicit quick root and throws instead of guessing globally", async () => {
        const rootDom = new JSDOM("<!DOCTYPE html><body></body>", { url: "https://javdb.com/" });
        vi.stubGlobal("$", jqueryFactory(rootDom.window));
        const { initQuickSettingForm } = await import("../src/features/settings/setting-forms.js");
        await expect(initQuickSettingForm({ settingsRegistry: null, settings: {}, jquery: () => ({ length: 0 }) }, () => null, () => {}, null)).rejects.toThrow("Quick setting root is required");
    });
});

it("retranslates the actual original title on provider changes and recovers from a title redraw", async () => {
    const dom = new JSDOM('<main><section id="summary"><h1><span class="origin-title" hidden>原文标题</span><span class="current-title">当前展示</span></h1></section></main>', { url: "https://javdb.com/v/abc" });
    const { document } = dom.window, scope = new LifecycleScope("inline-translation");
    const summary = document.querySelector("#summary");
    const host = { document, readMovieRef: () => ({ carNum: "ABC-123", stateEligibility: { eligible: true } }),
        detectRoute: () => "detail", locateDetailSlots: () => ({ summary }) };
    const service = Object.assign(new EventTarget(), {
        translateDetailed: vi.fn().mockResolvedValueOnce({ text: "旧译文" }).mockResolvedValueOnce({ text: "新译文" }),
    });
    const controller = new TranslationToolsController({ host, service, scope, ui: { notifications: { error: vi.fn() } } });
    vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
    try {
        controller.start();
        const button = summary.querySelector(".jhs-translation-entry");
        button.click();
        await vi.waitFor(() => expect(summary.querySelector(".translated-title").textContent).toBe("旧译文"));
        expect(service.translateDetailed.mock.calls[0][0]).toBe("原文标题");
        service.dispatchEvent(new Event("translation.changed"));
        expect(button.textContent.trim()).toBe("翻译");
        button.click();
        await vi.waitFor(() => expect(summary.querySelector(".translated-title").textContent).toBe("新译文"));
        service.dispatchEvent(new Event("translation.changed"));
        let resolve;
        service.translateDetailed.mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValueOnce({ text: "重绘后的译文" });
        button.click();
        expect(button.textContent.trim()).toBe("翻译中…");
        summary.querySelector("h1").outerHTML = '<h1 class="current-title">重绘后的原文</h1>';
        resolve({ text: "迟到译文" });
        await vi.waitFor(() => expect(button.textContent.trim()).toBe("翻译"));
        button.click();
        await vi.waitFor(() => expect(summary.querySelector(".translated-title").textContent).toBe("重绘后的译文"));
        expect(summary.querySelectorAll(".translated-title")).toHaveLength(1);
    } finally { scope.dispose(); dom.window.close(); vi.unstubAllGlobals(); }
});

it("retries failed automatic detail translation with the current generation", async () => {
    const dom = new JSDOM('<main><h1>原文标题</h1></main>', { url: "https://javdb.com/v/abc" });
    const { document } = dom.window, scope = new LifecycleScope("auto-translation-retry");
    installVisibleLayout(dom.window);
    const settings = Object.assign(new EventTarget(), { snapshot: () => ({ translateTitle: "yes" }) });
    const translate = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("重试译文");
    const controller = new ExternalBridgeTranslationController({ document, window: dom.window, jquery: jqueryFactory(dom.window), route: "detail",
        hostAdapter: { readMovieRef: () => ({ carNum: "ABC-123" }) }, settings, translation: { translate }, scope, diagnostics: { recordError: vi.fn() } });
    try {
        await controller.translateDetail(controller.generation);
        const retry = document.querySelector(".translated-title button");
        expect(retry.textContent).toBe("重试");
        controller.generation++;
        retry.click();
        await vi.waitFor(() => expect(document.querySelector(".translated-title").textContent).toBe("重试译文"));
        expect(translate).toHaveBeenCalledTimes(2);
    } finally { scope.dispose(); dom.window.close(); }
});
