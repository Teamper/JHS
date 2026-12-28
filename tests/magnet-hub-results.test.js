import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MagnetHubController } from "../src/features/external-bridge/magnet-hub-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

const windows = [];
const scopes = [];
afterEach(() => { scopes.splice(0).forEach(scope => scope.dispose()); windows.splice(0).forEach(window => window.close()); vi.useRealTimers(); vi.unstubAllGlobals(); });
const magnet = (title = "FC2-1234567 sample", hash = "1".repeat(40)) => ({ title, magnet: `magnet:?xt=urn:btih:${hash}`, source: "sukebei", seeders: 3 });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function setup(searches, { remembered, filters = [] } = {}) {
    const dom = new JSDOM('<main id="movie"></main>', { url: "https://javdb.com/" });
    windows.push(dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
    const $ = jqueryFactory(dom.window), setLocal = vi.fn(), clipboard = { copyText: vi.fn(async () => true) };
    const sources = Object.entries(searches).map(([id]) => ({ id, name: id === "sukebei" ? "Sukebei" : id.toUpperCase(), enabled: true, baseUrl: `https://${id}.example` }));
    const scope = new LifecycleScope("magnet-test");
    scopes.push(scope);
    const controller = new MagnetHubController({
        storage: { getLocal: () => remembered, setLocal }, http: {}, scope, site: "other", jquery: $, clipboard,
        resourceSettings: { getBuiltInSources: async () => [], getMagnetSources: async () => [], getMagnetTagRules: async () => [], getMagnetFilterRules: async () => filters },
        magnet: { getBuiltInSources: () => sources, searchSource: (id, keyword) => searches[id](keyword), getSourceTargetUrl: (id, keyword) => `https://${id}.example/?q=${keyword}` },
        diagnostics: { recordError: vi.fn() }, document: dom.window.document, window: dom.window,
    });
    const root = $("#movie");
    const open = async (options = {}) => {
        const hub = await controller.createMagnetHub({ movieContext: { carNum: "FC2-1234567" }, root }, options);
        root.append(hub);
        return hub;
    };
    return { $, root, controller, open, setLocal, clipboard };
}
const settled = hub => vi.waitFor(() => expect(hub.find(".magnet-results").data("jhsMagnetPanel").pending).toBe(false));

describe("magnet source results and recovery", () => {
    it("keeps successful results, names failures and retries only failed sources", async () => {
        const success = vi.fn(async () => [magnet()]), failed = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([magnet("duplicate"), magnet("second", "2".repeat(40))]);
        const { open } = setup({ u9a9: success, sukebei: failed });
        const hub = await open(); await settled(hub);
        expect(hub.find(".magnet-result")).toHaveLength(1);
        expect(hub.text()).toContain("查询失败：Sukebei");
        hub.find('[data-jhs-action="retry-magnets"]').trigger("click");
        await settled(hub);
        expect(success).toHaveBeenCalledOnce(); expect(failed).toHaveBeenCalledTimes(2);
        expect(hub.find(".magnet-result")).toHaveLength(2);
        expect(hub.find(".magnet-error")).toHaveLength(0);
    });
    it("distinguishes complete failure from partial failure with no results", async () => {
        const failed = async () => { throw new Error("offline"); };
        const complete = await setup({ sukebei: failed, u9a9: failed }).open(); await settled(complete);
        expect(complete.text()).toContain("磁力查询失败"); expect(complete.text()).not.toContain("未找到相关资源");
        const partial = await setup({ sukebei: failed, u9a9: async () => [] }).open(); await settled(partial);
        expect(partial.text()).toContain("部分来源查询失败");
    });
    it("shows successful empty and rule-filtered states separately", async () => {
        const empty = await setup({ sukebei: async () => [] }).open(); await settled(empty);
        expect(empty.text()).toContain("未找到相关资源"); expect(empty.find(".magnet-error")).toHaveLength(0);
        const filtered = await setup({ sukebei: async () => [magnet()] }, { filters: [{ enabled: true, pattern: "sample", action: "hide", target: "title" }] }).open();
        await settled(filtered); expect(filtered.text()).toContain("相关资源已被当前过滤规则隐藏");
    });
    it("retries a single source and retains the source preference", async () => {
        const search = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([magnet()]);
        const { open, setLocal } = setup({ sukebei: search }, { remembered: "sukebei" });
        const hub = await open(); await settled(hub);
        expect(hub.find('[data-jhs-action="retry-magnets"]').text()).toBe("重试");
        hub.find('[data-jhs-action="retry-magnets"]').trigger("click"); await settled(hub);
        expect(hub.find(".magnet-result")).toHaveLength(1); expect(setLocal).not.toHaveBeenCalled();
    });
    it("opens all sources from the shortcut without saving a new preference or repeating a pending query", async () => {
        const wait = deferred(), search = vi.fn(() => wait.promise);
        const { open, setLocal } = setup({ sukebei: search }, { remembered: "sukebei" });
        const hub = await open({ initialEngineId: "all", requireExternal: true });
        hub.data("jhsOpenExternalMagnets")(); hub.data("jhsOpenExternalMagnets")();
        expect(hub.find('.magnet-tab[aria-selected="true"]').data("engine")).toBe("all");
        expect(search).toHaveBeenCalledOnce(); expect(setLocal).not.toHaveBeenCalled();
        wait.resolve([]); await settled(hub);
    });
    it("reports disabled external sources without requesting native-only results", async () => {
        const native = vi.fn(async () => []), { open } = setup({ "native-test": native });
        const hub = await open({ initialEngineId: "all", requireExternal: true });
        expect(hub.text()).toContain("第三方磁力来源未启用"); expect(native).not.toHaveBeenCalled();
    });
    it("shows disabled-source guidance even when a native-only all panel was already opened", async () => {
        const native = vi.fn(async () => []), { open } = setup({ "native-test": native });
        const hub = await open(); await settled(hub);
        hub.data("jhsOpenExternalMagnets")();
        expect(hub.text()).toContain("第三方磁力来源未启用"); expect(native).toHaveBeenCalledOnce();
    });
    it("does not duplicate a failed-source retry while it is pending", async () => {
        const wait = deferred(), search = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(() => wait.promise);
        const { open } = setup({ sukebei: search });
        const hub = await open(); await settled(hub);
        const retry = hub.find('[data-jhs-action="retry-magnets"]');
        retry.trigger("click"); retry.trigger("click");
        expect(search).toHaveBeenCalledTimes(2); wait.resolve([magnet()]); await settled(hub);
        expect(hub.find(".magnet-result")).toHaveLength(1);
    });
    it("ignores responses after selection changes and after the owner closes", async () => {
        const old = deferred(), { open } = setup({ sukebei: () => old.promise, u9a9: async () => [magnet("new selection")] }, { remembered: "sukebei" });
        const hub = await open(); hub.find('[data-engine="u9a9"]').trigger("click"); await settled(hub);
        old.resolve([magnet("stale selection")]); await Promise.resolve(); await Promise.resolve();
        expect(hub.text()).toContain("new selection"); expect(hub.text()).not.toContain("stale selection");
        const late = deferred(); let active = true;
        const closing = await setup({ sukebei: () => late.promise }).open({ isActive: () => active });
        const before = closing.html(); active = false; late.resolve([magnet("closed")]);
        await vi.waitFor(() => expect(closing.html()).toBe(before));
        await new Promise(done => setTimeout(done, 10)); expect(closing.html()).toBe(before);
    });
    it("replaces old results and keeps sorting and filters across sources and refreshes", async () => {
        const search = vi.fn(async () => [magnet("4K Sample")]);
        const { open } = setup({ sukebei: search, u9a9: async () => [] }, { remembered: "sukebei" });
        const hub = await open();
        await settled(hub);
        hub.find('[data-sort="date"]').trigger("click");
        hub.find('.jhs-magnet-view input[value="4k"]').prop("checked", true).trigger("change");
        hub.find('[data-engine="u9a9"]').trigger("click");
        await settled(hub);
        expect(hub.find(".jhs-magnet-view")).toHaveLength(0);
        hub.find('[data-engine="sukebei"]').trigger("click");
        await settled(hub);
        expect(hub.find(".jhs-magnet-view")).toHaveLength(1);
        expect(hub.find('[data-sort="date"]').attr("aria-pressed")).toBe("true");
        expect(hub.find('.jhs-magnet-view input[value="4k"]').prop("checked")).toBe(true);
    });
    it("keeps independent reports for multiple panels", async () => {
        const first = deferred(), second = deferred(), search = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
        const { open } = setup({ sukebei: search });
        const a = await open(), b = await open();
        second.resolve([magnet("second panel")]); await settled(b);
        first.resolve([]); await settled(a);
        expect(a.text()).toContain("未找到相关资源"); expect(b.text()).toContain("second panel");
    });
    it("binds copy actions once across repeated result renders", async () => {
        vi.useFakeTimers();
        const { $, root, controller, clipboard } = setup({ sukebei: async () => [] });
        const panel = $("<div></div>").appendTo(root);
        for (let i = 0; i < 3; i++) await controller.displayResults(panel, [magnet()], "Sukebei");
        const button = panel.find(".copy-btn"), label = button.text();
        button.trigger("click"); await Promise.resolve();
        expect(clipboard.copyText).toHaveBeenCalledOnce();
        expect(button.text()).toBe("已复制");
        await vi.advanceTimersByTimeAsync(1000);
        button.trigger("click"); await Promise.resolve();
        expect(clipboard.copyText).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1100);
        expect(button.text()).toBe("已复制");
        await vi.advanceTimersByTimeAsync(1000);
        expect(button.text()).toBe(label);
        button.trigger("click"); await Promise.resolve();
        controller.scope.dispose();
        expect(vi.getTimerCount()).toBe(0);
    });
});


describe("progressive magnet results", () => {
    it("renders a fast source before the slow source completes and retains focused actions", async () => {
        const slow = deferred();
        const { open } = setup({ u9a9: async () => [magnet("fast")], sukebei: () => slow.promise });
        const hub = await open();
        await vi.waitFor(() => expect(hub.find(".magnet-result")).toHaveLength(1));
        expect(hub.find(".magnet-results").data("jhsMagnetPanel").pending).toBe(true);
        expect(hub.find(".magnet-source-status").text()).toContain("Sukebei 查询中");
        const button = hub.find(".copy-btn")[0]; button.focus();
        slow.resolve([magnet("slow", "2".repeat(40))]); await settled(hub);
        expect(hub.find(".magnet-result")).toHaveLength(2);
        expect(hub.find(".copy-btn")[0]).toBe(button);
        expect(document.activeElement).toBe(button);
        expect(hub.find(".magnet-source-status").text()).toContain("Sukebei 成功");
    });
    it("preserves filters during progressive updates and retry", async () => {
        const slow = deferred();
        const { open } = setup({ u9a9: async () => [magnet("4K fast")], sukebei: () => slow.promise });
        const hub = await open();
        await vi.waitFor(() => expect(hub.find(".magnet-result")).toHaveLength(1));
        hub.find('input[value="4k"]').prop("checked", true).trigger("change");
        slow.resolve([magnet("1080p slow", "2".repeat(40))]); await settled(hub);
        expect(hub.find(".magnet-result")).toHaveLength(1);
        expect(hub.find('input[value="4k"]').prop("checked")).toBe(true);
    });
    it("aborts the previous query scope when changing sources", async () => {
        const slow = deferred(); const { controller, open } = setup({ sukebei: () => slow.promise, u9a9: async () => [] }, { remembered: "sukebei" });
        const hub = await open();
        const scope = hub.find(".magnet-results").data("jhsMagnetPanel").queryScope;
        hub.find('[data-engine="u9a9"]').trigger("click"); await settled(hub);
        expect(scope.disposed).toBe(true);
        slow.resolve([magnet("late")]); await new Promise(done => setTimeout(done, 10));
        expect(hub.text()).not.toContain("late");
    });
});

it("toggles offline actions in existing magnet rows without refreshing results or filters", async () => {
    const source = vi.fn(async () => [magnet()]), { controller, open } = setup({ sukebei: source });
    const owner = new LifecycleScope("magnet-dialog"), settings = new EventTarget();
    scopes.push(owner);
    controller.settings = settings;
    const cloud = { enable123Offline: false, enable115Offline: false };
    controller.resourceSettings.getCloudSettings = () => cloud;
    const send = key => settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: [key] } }));
    const hub = await open({ scope: owner });
    await settled(hub);
    const button = hub.find(".jhs-offline-btn")[0];
    expect(button.hidden).toBe(true);
    cloud.enable115Offline = true;
    send("enable115Offline");
    expect(button.hidden).toBe(false);
    expect(hub.find(".jhs-offline-folder-btn").length).toBe(1);
    cloud.enable123Offline = true;
    cloud.enable115Offline = false;
    send("enable123Offline");
    expect(button.hidden).toBe(false);
    expect(hub.find(".jhs-offline-folder-btn").length).toBe(0);
    cloud.enable123Offline = false;
    send("enable123Offline");
    expect(button.hidden).toBe(true);
    owner.dispose();
    cloud.enable115Offline = true;
    send("enable115Offline");
    expect(button.hidden).toBe(true);
    expect(source).toHaveBeenCalledOnce();
});

it("renders an inspect button per row and runs magnet inspection in a hub-owned LifecycleScope separate from queryScope", async () => {
    const dom = new JSDOM('<main id="movie"></main>', { url: "https://javdb.com/" });
    windows.push(dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
    const $ = jqueryFactory(dom.window);
    const scope = new LifecycleScope("magnet-inspect-owner");
    const hubOwner = new LifecycleScope("hub-dialog-owner");
    scopes.push(scope, hubOwner);

    const dialogs = new Map();
    let nextDialogId = 0;
    const dialog = {
        open: vi.fn((options) => {
            const id = ++nextDialogId;
            const root = dom.window.document.createElement("section");
            root.className = "layui-layer";
            root.id = `layui-layer${id}`;
            root.innerHTML = '<div class="layui-layer-content"></div>';
            const content = options.content?.jquery ? options.content[0] : options.content;
            if (content) root.querySelector(".layui-layer-content").append(content);
            dom.window.document.body.append(root);
            dialogs.set(id, { root, options });
            options.success?.(root, id);
            return id;
        }),
        close: vi.fn((id) => {
            const item = dialogs.get(id);
            if (!item) return;
            dialogs.delete(id);
            item.root.remove();
            item.options.end?.();
        }),
    };

    const inspectWait = deferred();
    const inspect = vi.fn(() => inspectWait.promise);
    const controller = new MagnetHubController({
        storage: { getLocal: () => null, setLocal: vi.fn() },
        http: {},
        scope,
        site: "other",
        jquery: $,
        clipboard: { copyText: vi.fn(async () => true) },
        dialog,
        ui: { jquery: $, openImageViewer: vi.fn(), setupEscClose: vi.fn() },
        notifications: { error: vi.fn() },
        resourceSettings: { getBuiltInSources: async () => [], getMagnetSources: async () => [], getMagnetTagRules: async () => [], getMagnetFilterRules: async () => [] },
        magnet: {
            getBuiltInSources: () => [
                { id: "sukebei", name: "Sukebei", enabled: true, baseUrl: "https://sukebei.example" },
                { id: "u9a9", name: "U9A9", enabled: true, baseUrl: "https://u9a9.example" },
            ],
            searchSource: async (id) => id === "sukebei" ? [magnet("Sample Video")] : [],
            getSourceTargetUrl: (id, keyword) => `https://${id}.example/?q=${keyword}`,
            inspect,
        },
        diagnostics: { recordError: vi.fn() },
        document: dom.window.document,
        window: dom.window,
    });

    const root = $("#movie");
    const hub = await controller.createMagnetHub({ movieContext: { carNum: "FC2-1234567" }, root, scope: hubOwner });
    root.append(hub);
    await settled(hub);

    const inspectBtn = hub.find("[data-jhs-magnet-inspect]");
    expect(inspectBtn).toHaveLength(1);
    expect(inspectBtn.text()).toBe("验车");
    expect(inspectBtn.attr("data-magnet")).toBe(magnet().magnet);

    inspectBtn.trigger("click");
    expect(inspect).toHaveBeenCalledOnce();
    const [calledMagnet, calledOpts] = inspect.mock.calls[0];
    expect(calledMagnet).toBe(magnet().magnet);
    const queryScope = hub.find(".magnet-results").data("jhsMagnetPanel").queryScope;
    expect(calledOpts.scope).toBeInstanceOf(LifecycleScope);
    expect(calledOpts.scope).not.toBe(queryScope);
    expect(controller.activeInspectionScope).not.toBe(queryScope);

    // Switching tabs disposes queryScope but must not abort the active inspection dialog.
    hub.find('[data-engine="u9a9"]').trigger("click");
    await settled(hub);
    expect(controller.activeInspectionScope.disposed).toBe(false);

    inspectWait.resolve({
        name: "Sample Video.mp4",
        type: "video",
        fileType: "mp4",
        sizeBytes: 1024 * 1024,
        count: 1,
        screenshots: [],
    });
    await vi.waitFor(() => expect(dialogs.get(1).root.textContent).toContain("Sample Video.mp4"));

    // Closing the hub owner disposes the inspection scope and closes the inspection dialog.
    hubOwner.dispose();
    expect(dialogs.size).toBe(0);
    expect(controller.activeInspectionScope).toBeNull();
});

it("renders inline cached inspection summary pill and opens inspection dialog when clicked", async () => {
    const dom = new JSDOM('<main id="movie"></main>', { url: "https://javdb.com/" });
    windows.push(dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("MutationObserver", dom.window.MutationObserver);
    const $ = jqueryFactory(dom.window);
    const scope = new LifecycleScope("magnet-cached-pill");
    scopes.push(scope);

    const cachedMagnet = magnet("Cached Resource", "a".repeat(40));
    const freshMagnet = magnet("Fresh Resource", "b".repeat(40));
    const getCachedInspection = vi.fn((url) => url === cachedMagnet.magnet ? {
        sizeBytes: Math.round(2.4 * 1024 ** 3),
        count: 3,
        screenshots: ["https://img.example/1.jpg", "https://img.example/2.jpg", "https://img.example/3.jpg", "https://img.example/4.jpg", "https://img.example/5.jpg", "https://img.example/6.jpg", "https://img.example/7.jpg", "https://img.example/8.jpg"],
    } : null);
    const inspect = vi.fn(async () => ({
        sizeBytes: Math.round(1.5 * 1024 ** 3),
        count: 2,
        screenshots: ["https://img.example/a.jpg"],
    }));
    const layer = {
        open: vi.fn((options) => {
            const node = dom.window.document.createElement("section");
            node.className = "layui-layer";
            node.innerHTML = '<div class="layui-layer-content"></div>';
            node.querySelector(".layui-layer-content").append(options.content);
            dom.window.document.body.append(node);
            options.success?.(node, 1);
            return 1;
        }),
        close: vi.fn(),
    };

    const controller = new MagnetHubController({
        storage: { getLocal: () => "sukebei", setLocal: vi.fn() },
        http: {},
        scope,
        site: "other",
        jquery: $,
        clipboard: { copyText: vi.fn(async () => true) },
        dialog: layer,
        ui: { jquery: $, setupEscClose: vi.fn(), openImageViewer: vi.fn() },
        resourceSettings: { getBuiltInSources: async () => [], getMagnetSources: async () => [], getMagnetTagRules: async () => [], getMagnetFilterRules: async () => [] },
        magnet: {
            getBuiltInSources: () => [{ id: "sukebei", name: "Sukebei", enabled: true, baseUrl: "https://sukebei.example" }],
            searchSource: async () => [cachedMagnet, freshMagnet],
            getSourceTargetUrl: (_id, keyword) => `https://sukebei.example/?q=${keyword}`,
            getCachedInspection,
            inspect,
        },
        diagnostics: { recordError: vi.fn() },
        document: dom.window.document,
        window: dom.window,
    });

    const root = $("#movie");
    const hub = await controller.createMagnetHub({ movieContext: { carNum: "FC2-1234567" }, root, scope });
    root.append(hub);
    await settled(hub);

    const pills = hub.find(".jhs-magnet-inspection-pill");
    expect(pills).toHaveLength(1);
    expect(pills.text()).toBe("2.40 GB · 3 文件 · 8 图");

    pills.trigger("click");
    expect(inspect).toHaveBeenCalledWith(cachedMagnet.magnet, expect.objectContaining({ scope: expect.any(LifecycleScope) }));

    // Fresh row updates with inline pill once inspect resolves.
    const freshRow = hub.find(".magnet-result").filter((_, el) => $(el).text().includes("Fresh Resource"));
    expect(freshRow.find(".jhs-magnet-inspection-pill")).toHaveLength(0);
    freshRow.find(".jhs-magnet-inspect-btn").trigger("click");
    await vi.waitFor(() => expect(freshRow.find(".jhs-magnet-inspection-pill")).toHaveLength(1));
    expect(freshRow.find(".jhs-magnet-inspection-pill").text()).toBe("1.50 GB · 2 文件 · 1 图");
});
