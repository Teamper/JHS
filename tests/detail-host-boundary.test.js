import { DetailWorkspaceController } from "../src/features/detail/detail-workspace-controller.js";
import { JhsSelect } from "../src/core/ui-primitives.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import jquery from "jquery";
import { join } from "node:path";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import javdbApp from "../src/features/library/javdb-app-manifest.js";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { UnifiedOfflineController } from "../src/features/external-bridge/unified-offline-controller.js";
import { parseCatalogDocument } from "../packages/shared-parsers/javdb.js";

afterEach(() => vi.unstubAllGlobals());

function createEventBus() {
    const handlers = new Map;
    return {
        on(type, handler) { const list = handlers.get(type) || []; list.push(handler), handlers.set(type, list); },
        async emit(type, payload, options) { for (const handler of handlers.get(type) || []) await handler(payload, options); }
    };
}

function createContext(html, { javdb = true } = {}) {
    const dom = new JSDOM(html, { url: javdb ? "https://javdb.com/v/test?hideNav=1" : "https://www.javbus.com/ABC-1" }), $ = jquery(dom.window), eventBus = createEventBus();
    dom.window.isDetailPage = true;
    for (const [key, value] of Object.entries({
        window: dom.window, document: dom.window.document, Node: dom.window.Node, Event: dom.window.Event,
        MutationObserver: dom.window.MutationObserver, $,
    })) vi.stubGlobal(key, value);
    const scope = new LifecycleScope("detail-test");
    const host = javdb ? new JavDbHostAdapter(dom.window.document, dom.window.location) : new JavBusHostAdapter(dom.window.document, dom.window.location);
    return { dom, $, eventBus, scope, host };
}

function createOfflineController(host, dom, $) {
    return new UnifiedOfflineController({
        document: dom.window.document, window: dom.window, route: "detail", site: host.site, hostAdapter: host,
        offline: {}, dialog: {}, state: {}, settings: { snapshot: () => ({}) }, styles: { register: vi.fn(() => () => {}) },
        events: { on: () => () => {} }, pan123Credential: { getStoredToken: async () => null },
        ui: { jquery: $ }, notifications: { ok: vi.fn(), error: vi.fn() }, diagnostics: { recordError: vi.fn() }, scope: new LifecycleScope("test:offline-detail"),
    });
}

const javdbFixture = `
<div class="video-detail">
  <h2>ABC-1</h2><div class="video-meta-panel"><div class="columns"><div class="column column-video-cover"></div><div class="column column-video-info"></div></div></div>
  <div class="columns preview"><div class="tile-images"></div></div>
  <div class="message-body" data-controller="magnet-sort">
    <div class="magnet-sort"><select data-action="change->magnet-sort#sort"><option value="default">默认</option><option value="date">日期</option></select></div>
    <div id="magnets-content" data-magnet-sort-target="list">
      <div class="item" data-rank="0" data-date="1"><div class="magnet-name"><a href="magnet:?xt=one"><span class="name">one</span></a></div><div class="buttons"><button class="copy-to-clipboard" data-clipboard-text="magnet:?xt=one">复制</button><a>下载</a></div></div>
      <div class="item" data-rank="1" data-date="2"><div class="magnet-name"><a href="magnet:?xt=two"><span class="name">two</span></a></div><div class="buttons"><button class="copy-to-clipboard" data-clipboard-text="magnet:?xt=two">复制</button><a>下载</a></div></div>
    </div>
  </div>
  <section class="host-similar">原生相似推荐</section>
</div>`;

describe("host movie identity reads", () => {
    it("prefers native JavDB identity and marks contradictory iframe or DOM evidence ineligible", () => {
        const iframe = new JSDOM('<div class="video-detail"><div class="panel-block"><strong>番号:</strong><span class="value">PANEL-1</span></div><div class="video-title"><strong>TITLE-1</strong></div></div>', { url: "https://javdb.com/v/movie?hideNav=1&jhsCarNum=IPX001" });
        const iframeAdapter = new JavDbHostAdapter(iframe.window.document, iframe.window.location);
        expect(iframeAdapter.readMovieRef()).toMatchObject({carNum: "PANEL-1", stateEligibility: {eligible: false, reason: "conflicting"}});
        iframe.window.close();

        const clipboard = new JSDOM('<div class="video-detail"><div class="panel-block"><strong>番号:</strong><span class="value">PANEL-1</span></div><a title="複製番号" data-clipboard-text="ABF-142"></a></div>', { url: "https://javdb.com/v/movie" });
        const clipboardAdapter = new JavDbHostAdapter(clipboard.window.document, clipboard.window.location);
        expect(clipboardAdapter.readMovieRef()?.carNum).toBe("ABF-142");
        expect(clipboardAdapter.readMovieRef()?.stateEligibility.eligible).toBe(false);
        clipboard.window.close();

        const panel = new JSDOM('<div class="video-detail"><div class="panel-block"><strong>番号:</strong><span class="value">PANEL-1</span></div><div class="video-title"><strong>TITLE-1</strong></div></div>', { url: "https://javdb.com/v/movie" });
        const panelAdapter = new JavDbHostAdapter(panel.window.document, panel.window.location);
        expect(panelAdapter.readMovieRef()?.carNum).toBe("PANEL-1");
        expect(panelAdapter.readMovieRef()?.stateEligibility.eligible).toBe(false);
        panel.window.close();

        const fallback = new JSDOM('<div class="video-detail"><div class="video-title"><strong>TITLE-1</strong></div></div>', { url: "https://javdb.com/v/movie" });
        const fallbackAdapter = new JavDbHostAdapter(fallback.window.document, fallback.window.location);
        expect(fallbackAdapter.readMovieRef()?.carNum).toBe("TITLE-1");
        fallback.window.close();
    });

    it("does not treat an unlabeled first panel value as identity when the 6.5.1 resolver rejects it", () => {
        const dom = new JSDOM('<section class="movie-panel-info"><div class="panel-block first-block"><span class="value">ABC-123</span></div></section><div class="video-meta-panel column-video-info"><h1>ABC-123 Browser Fixture</h1></div>', { url: "https://javdb.com/v/test-id" });
        const adapter = new JavDbHostAdapter(dom.window.document, dom.window.location);
        expect(adapter.readMovieRef()).toBeNull();
        expect(parseCatalogDocument(dom.window.document, { type: "movie", id: "test-id" })).toMatchObject({
            carNum: null, stateEligibility: { eligible: false, reason: "missing" },
        });
        dom.window.close();
    });

    it("resolves a labeled native panel in both the detail adapter and shared catalog", () => {
        const url = "https://javdb.com/v/a2703?jhsCarNum=BLACKEDRAW";
        const dom = new JSDOM('<div class="video-detail"><h2 class="title">Western Fixture</h2></div><section class="movie-panel-info"><div class="panel-block first-block"><strong>番號:</strong><span class="value"><a data-clipboard-text="BLACKEDRAW">BLACKEDRAW</a></span></div></section>', { url });
        const adapter = new JavDbHostAdapter(dom.window.document, dom.window.location);
        const identity = { carNum: "JAVDB-A2703", displayCarNum: "BLACKEDRAW", stateEligibility: { eligible: true, reason: null } };
        expect(adapter.readMovieRef()).toMatchObject(identity);
        expect(parseCatalogDocument(dom.window.document, { type: "movie", id: "a2703" })).toMatchObject(identity);
        dom.window.close();
    });

    it("keeps JavBus detail path identity ahead of DOM fallback and strips the legacy date suffix", () => {
        const dom = new JSDOM('<div class="info"><p><span>DOM-1</span></p></div>', { url: "https://www.javbus.com/ABF-142_2026-09-20" });
        const adapter = new JavBusHostAdapter(dom.window.document, dom.window.location);
        expect(adapter.readMovieRef()?.carNum).toBe("ABF-142");
        dom.window.close();
    });
});

describe("native movie details", () => {
    it("keeps JavBus fields separate from JavDB panels and reads the full cover when the preview is missing", () => {
        const { dom, host } = createContext(`
            <div class="movie-panel-info"><div class="panel-block"><strong>片商:</strong><span class="value">无关片商</span></div></div>
            <div class="container"><h3>ABC-1</h3><div class="row movie">
                <a class="bigImage" href="/cover.jpg"></a><div class="info">
                    <p><span class="header">發行日期:</span> 2024-05-06</p>
                    <p><span class="header">長度:</span> 115 分鐘</p>
                    <p><span class="header">製作商:</span><a>示例片商</a></p>
                    <p><span class="header">系列:</span><a>系列甲</a></p>
                    <p><span class="header">類別:</span><a>剧情</a></p>
                </div>
            </div></div>`, { javdb: false });
        expect(host.readDetailMetadata()).toMatchObject({ title: "ABC-1", releaseDate: "2024-05-06", durationMinutes: 115,
            studio: "示例片商", series: "系列甲", genres: ["剧情"], coverSource: "/cover.jpg" });
        dom.window.close();
    });

    it("opens the App library with native entity links outside the JHS action slot and excludes unrelated links", () => {
        const { dom, host, scope, $ } = createContext(`
            <div class="video-detail" data-jhs-workspace-site="javdb">
                <div class="movie-panel-info">
                    <a href="/actors/a">演员甲</a><a href="/actors/a">重复</a>
                    <a href="/makers/b">片商乙</a><a href="/series/c">系列丙</a>
                    <a href="https://example.org/makers/b">外站</a><a href="http://javdb.com/actors/d">不安全</a>
                </div>
                <div data-jhs-slot="summary-actions"></div>
            </div><a href="/actors/x">其他演员</a>`);
        const settings = new dom.window.EventTarget();
        settings.snapshot = () => ({ enableJavDbApp: "yes" });
        javdbApp.activate({
            [PORT.host]: host, [PORT.style]: { register: () => () => {} }, [SERVICE.settings]: settings,
            [SERVICE.javdbApp]: { enabled: true, status: async () => ({ label: "test" }) },
            [SERVICE.dialog]: { open: () => 1, close: vi.fn() }, [SERVICE.domUi]: { jquery: $ },
        }, { scope });
        $('[data-jhs-slot] [role="menuitem"]')[0].click();
        const labels = $(".jhs-app-library .app-results button").toArray().map(button => button.textContent);
        expect(labels).toEqual(expect.arrayContaining(["演员甲", "片商乙", "系列丙"]));
        for (const label of ["重复", "外站", "不安全", "其他演员"]) expect(labels).not.toContain(label);
        scope.dispose();
        dom.window.close();
    });
});

describe("host detail resource boundaries", () => {
    it.each([
        [true, javdbFixture, ".video-meta-panel", ".preview"],
        [false, '<div class="container"><h3>Title</h3><div class="row movie"><div class="info"></div></div><div><div id="sample-waterfall"></div></div></div>', ".info", "#sample-waterfall"],
    ])("uses adapter regions and releases host marks on shutdown (JavDB %s)", (javdb, html, info, gallery) => {
        const { $, dom, scope, host, eventBus } = createContext(html, { javdb });
        const button = $('<button class="native">看過</button>').appendTo(info);
        const own = $('<button class="jhs-btn">下载</button>').appendTo(info);
        const workspace = new DetailWorkspaceController({ hostAdapter: host, scope, eventBus, styles: { register: () => () => {} },
            ui: { jquery: $, enhanceSelect: vi.fn(), refreshSelect: vi.fn() } }).start();
        const root = host.locateDetailRoot();
        expect($(info).closest('[data-jhs-host-region="summary"]').next()[0]).toBe(workspace.getSlot("summary-actions")[0]);
        expect($(gallery).closest('[data-jhs-host-region="gallery"]')).toHaveLength(1);
        expect(button.hasClass("jhs-detail-host-action")).toBe(true);
        expect(own.hasClass("jhs-detail-host-action")).toBe(false);
        scope.dispose();
        expect(root.hasAttribute("data-jhs-workspace-site")).toBe(false);
        expect(root.querySelector("[data-jhs-host-region]")).toBeNull();
        expect(button.attr("class")).toBe("native");
        expect(button[0].isConnected).toBe(true);
        dom.window.close();
    });

    it("follows a replaced summary using only the adapter's anchor and keeps the same slot", async () => {
        const { $, dom, scope, host, eventBus } = createContext('<div class="video-detail"><article></article><aside></aside></div>');
        host.locateDetailRegions = root => ({ summary: root.querySelector("article"), headings: [], galleries: [], actions: [] });
        const workspace = new DetailWorkspaceController({ hostAdapter: host, scope, eventBus, styles: { register: () => () => {} },
            ui: { jquery: $, enhanceSelect: vi.fn(), refreshSelect: vi.fn() } }).start();
        const old = $("article")[0], slot = workspace.getSlot("summary-actions")[0];
        expect(old.nextElementSibling).toBe(slot);
        old.remove();
        const replacement = $("<article>").insertAfter("aside")[0];
        await Promise.resolve();
        expect(replacement.nextElementSibling).toBe(slot);
        expect(replacement.getAttribute("data-jhs-host-region")).toBe("summary");
        expect(old.hasAttribute("data-jhs-host-region")).toBe(false);
        expect($('[data-jhs-slot="summary-actions"]')).toHaveLength(1);
        scope.dispose();
        dom.window.close();
    });

    it("keeps mounted slots and their focus in place on subsequent reads", async () => {
        const { $, dom, scope, host, eventBus } = createContext(javdbFixture);
        const workspace = new DetailWorkspaceController({ hostAdapter: host, scope, eventBus, styles: { register: () => () => {} },
            ui: { jquery: $, enhanceSelect: vi.fn(), refreshSelect: vi.fn() } });
        const root = workspace.ensureWorkspace(), slot = workspace.getSlot("summary-actions");
        const button = $("<button>操作</button>").appendTo(slot)[0];
        button.focus();
        const read = vi.spyOn(workspace, "ensureWorkspace");
        const changes = vi.fn(), observer = new dom.window.MutationObserver(changes);
        observer.observe(root[0], { childList: true, subtree: true });
        expect(workspace.getSlot("summary-actions")[0]).toBe(slot[0]);
        expect(read).not.toHaveBeenCalled();
        workspace.placeOwnedSlots();
        await Promise.resolve();
        expect(changes).not.toHaveBeenCalled();
        expect(dom.window.document.activeElement).toBe(button);
        observer.disconnect();
        scope.dispose();
        dom.window.close();
    });
    it("registers workspace styles and releases its observers with the Feature scope", () => {
        const { $, dom, eventBus, host } = createContext(javdbFixture), scope = new LifecycleScope("detail-workspace-feature:test");
        const releaseStyle = vi.fn(), styles = { register: vi.fn(() => releaseStyle) }, ui = { jquery: value => $(value), enhanceSelect: vi.fn(), refreshSelect: vi.fn() };
        vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
        const workspace = new DetailWorkspaceController({ hostAdapter: host, scope, styles, eventBus, ui });
        workspace.start();
        expect(styles.register).toHaveBeenCalledOnce();
        expect(styles.register.mock.calls[0][0]).toBe("jhs-detail-workspace-feature");
        expect(styles.register.mock.calls[0][1]).toContain(".jhs-detail-host-workspace");
        expect($(".video-detail").attr("data-jhs-workspace-ready")).toBe("true");
        expect(scope.snapshot().observers).toBe(1);
        workspace.dispose();
        scope.dispose();
        expect(releaseStyle).toHaveBeenCalledOnce();
        expect(scope.snapshot().observers).toBe(0);
        vi.unstubAllGlobals();
        dom.window.close();
    });

    it("routes JavDB ED2K to 115 in ask mode and clears stale buttons when disabled", async () => {
        const { $, dom, host, scope } = createContext(javdbFixture);
        const offline = createOfflineController(host, dom, $);
        const settings = { enable115Offline: true, enable123Offline: true, offlineProviderMode: "ask" };
        offline.settings.snapshot = () => settings;
        offline.start();
        const row = $("#magnets-content .item").first();
        const link = "ed2k://|file|fixture.mkv|12345678|0123456789ABCDEF0123456789ABCDEF|/";
        row.find(".copy-to-clipboard").attr("data-clipboard-text", link);
        offline.injectNativeButtons();
        expect(row.find(".jhs-offline-btn").attr("data-resource")).toBe(link);
        row.find(".copy-to-clipboard").removeAttr("data-clipboard-text");
        row.find(".magnet-name a").attr("href", link);
        offline.injectNativeButtons();
        expect(row.find(".jhs-offline-btn")).toHaveLength(1);
        expect(row.find(".jhs-offline-btn").attr("data-resource")).toBe(link);
        const candidates = await offline.registry.getCandidates(link);
        expect((await offline.chooseCandidate(null, candidates)).provider.id).toBe("115");
        settings.enable115Offline = false;
        offline.injectNativeButtons();
        expect(row.find(".jhs-offline-btn")).toHaveLength(0);
        expect($("#magnets-content .item").last().find(".jhs-offline-btn")).toHaveLength(1);
        offline.scope.dispose();
        scope.dispose();
        dom.window.close();
    });

    it("preserves the JavDB controller target and reinjects one rightmost action after native redraws", async () => {
        const { $, dom, eventBus, scope, host } = createContext(javdbFixture), controller = $('[data-controller="magnet-sort"]')[0], list = $("#magnets-content")[0];
        let nativeCount = 0, jqueryCount = 0;
        const render = value => {
            const order = "date" === value ? [ [ "two", 2, 1 ], [ "one", 1, 0 ] ] : [ [ "one", 1, 0 ], [ "two", 2, 1 ] ];
            $("#magnets-content").html(order.map(([name, date, rank]) => `<div class="item" data-rank="${rank}" data-date="${date}"><div class="magnet-name"><a href="magnet:?xt=${name}"><span class="name">${name}</span></a></div><div class="buttons"><button class="copy-to-clipboard" data-clipboard-text="magnet:?xt=${name}">复制</button><a>下载</a></div></div>`).join(""));
        };
        const select = $("select[data-action]")[0];
        select.addEventListener("change", (() => { nativeCount++, render(select.value); })), $(select).on("change.test", (() => jqueryCount++));
        const workspace = new DetailWorkspaceController({ hostAdapter: host, scope, styles: { register: vi.fn(() => () => {}) }, eventBus, ui: { jquery: value => $(value), enhanceSelect: vi.fn(), refreshSelect: vi.fn() } }), offline = createOfflineController(host, dom, $);
        workspace.ensureWorkspace(), eventBus.on("magnet-items-updated", (() => offline.injectNativeButtons())), offline.injectNativeButtons();
        const resourceRegion = $(controller).closest(".video-detail > *")[0], postResource = $('[data-jhs-slot-group="post-resource"]')[0], reviews = $('[data-jhs-slot="reviews"]')[0], related = $('[data-jhs-slot="related"]')[0], similar = $(".host-similar")[0];
        expect($(".video-detail").css("display")).not.toBe("flex");
        expect(resourceRegion.nextElementSibling).toBe(postResource);
        expect(postResource.children[0]).toBe(reviews), expect(postResource.children[1]).toBe(related);
        expect($(postResource).children().index(reviews)).toBeLessThan($(postResource).children().index(related));
        expect($(".video-detail").children().index(postResource)).toBeLessThan($(".video-detail").children().index(similar));
        expect(list.parentElement).toBe(controller);
        expect($("#magnets-content")).toHaveLength(1);
        expect($("#magnets-content > .item").toArray().every(row => $(row).find(".buttons").children().last().hasClass("jhs-offline-btn"))).toBe(true);
        expect($(".one23-offline-btn,.one115-offline-btn")).toHaveLength(0);

        JhsSelect.setValue(select, "date", true);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(nativeCount).toBe(1), expect(jqueryCount).toBe(1);
        expect($("#magnets-content > .item .name").first().text()).toBe("two");
        expect($("#magnets-content > .item").toArray().every(row => $(row).find(".jhs-offline-btn").length === 1 && $(row).find(".buttons").children().last().hasClass("jhs-offline-btn"))).toBe(true);

        JhsSelect.setValue(select, "default", true);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(nativeCount).toBe(2), expect(jqueryCount).toBe(2);
        expect($("#magnets-content > .item .name").first().text()).toBe("one");
        expect($("#magnets-content")).toHaveLength(1), expect($("#magnets-content")[0].parentElement).toBe(controller);

        const replacement = list.cloneNode(true);
        list.replaceWith(replacement);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect($("#magnets-content")).toHaveLength(1);
        expect($("#magnets-content .item").toArray().every(row => $(row).find(".jhs-offline-btn").length === 1)).toBe(true);
        expect(resourceRegion.nextElementSibling).toBe(postResource);
    });

    it("does not emit magnet lifecycle events for review, related, or native sibling changes", async () => {
        const { $, eventBus, scope, host } = createContext(javdbFixture), workspace = new DetailWorkspaceController({ hostAdapter: host, scope, styles: { register: vi.fn(() => () => {}) }, eventBus, ui: { jquery: value => $(value), enhanceSelect: vi.fn(), refreshSelect: vi.fn() } });
        let events = 0;
        eventBus.on("magnet-items-updated", (() => events++)), workspace.ensureWorkspace();
        await new Promise(resolve => setTimeout(resolve, 20));
        events = 0;
        $('[data-jhs-slot="reviews"]').append("<p>review</p>"), $('[data-jhs-slot="related"]').append("<p>related</p>"), $(".host-similar").append("<p>native</p>");
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(events).toBe(0);
        $("#magnets-content").append('<div class="item"><div class="buttons"></div></div>');
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(events).toBe(1);
    });

    it("keeps the JavBus table schema and owns actions inside the resource cell", () => {
        const fixture = `<div class="container"><div class="movie"><table id="magnet-table"><tbody><tr><td>磁力名称</td><td>大小</td><td>日期</td></tr><tr><td><a href="magnet:?xt=bus">ABC-1</a></td><td>1GB</td><td>2026</td></tr></tbody></table></div></div><section class="jhs-review-panel"><a href="magnet:?xt=review">评论资源</a><button class="jhs-offline-btn">离线</button></section>`;
        const { $, dom, host } = createContext(fixture, { javdb: false }), row = $("#magnet-table tr").eq(1), cells = row.children("td").length, offline = createOfflineController(host, dom, $);
        offline.injectNativeButtons(), offline.injectNativeButtons();
        expect(row.children("td")).toHaveLength(cells);
        expect(row.children("td").first().children(".jhs-offline-actions")).toHaveLength(1);
        expect(row.find(".jhs-offline-btn")).toHaveLength(1);
        expect($(".jhs-review-panel .jhs-offline-btn")).toHaveLength(1);
        expect($(".one23-offline-btn,.one115-offline-btn")).toHaveLength(0);
    });
});
