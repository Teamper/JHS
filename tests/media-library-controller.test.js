// @vitest-environment jsdom
import jquery from "jquery";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MediaLibraryController } from "../src/features/library/media-library-controller.js";
import { MediaLibraryService } from "../src/services/media-library-service.js";
import { ExternalUrlPolicy } from "../src/services/external-url-policy.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

let controller, scope, service, observers, settings;
beforeEach(async () => {
    document.body.innerHTML = '<main><div class="movie-list"><div class="item" data-jhs-flags=\'{"favorite":true}\'><a href="/v/a" title="ABC-123 标题"><div class="video-title"><strong>ABC-123</strong> 标题</div></a></div><div class="item"><a href="/v/b"><div class="video-title"><strong>ABC-124</strong> 相邻影片</div></a></div></div></main>';
    scope = new LifecycleScope("test:media");
    observers = [];
    window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; this.nodes = new Set(); observers.push(this); }
        observe(node) { this.nodes.add(node); }
        unobserve(node) { this.nodes.delete(node); }
        disconnect() { this.nodes.clear(); }
        intersect(node) { this.callback([{ target: node, isIntersecting: true }]); }
    };
    service = Object.assign(new EventTarget(), {
        initialize: vi.fn(async () => {}), enabled: () => true, listConnections: () => [],
        peek: () => ({ status: "unknown", hits: [], servers: [] }), invalidate: () => service.dispatchEvent(new Event("media.changed")),
        queryMovie: vi.fn(async (movie, options) => {
            const result = { status: movie.carNum === "ABC-123" ? "present" : "absent", hits: [], servers: [] };
            options.onUpdate(result);
            return result;
        }),
    });
    settings = new EventTarget();
    const host = { document, getListSelectors: () => ({ itemSelector: ".movie-list .item" }), locateListRoot: () => document.querySelector(".movie-list"), readMovieRef: () => null, locateMediaLibraryDetailRoot: () => null };
    controller = new MediaLibraryController({ host, service, scope, settings, dialog: {}, ui: { jquery } });
    await controller.start();
});
afterEach(() => scope.dispose());
it("queues cards only when they become visible", async () => {
    expect(service.queryMovie).not.toHaveBeenCalled();
    observers[0].intersect(document.querySelector(".item"));
    await vi.waitFor(() => expect(service.queryMovie).toHaveBeenCalledOnce());
    expect(service.queryMovie.mock.calls[0][0].carNum).toBe("ABC-123");
    expect(document.querySelector(".jhs-media-badge").textContent).toContain("已入库");
});
it("shows Emby and Jellyfin pills and opens only the selected server's versions", async () => {
    const connections = [
        { id: "emby", name: "客厅", type: "emby", enabled: true },
        { id: "jellyfin", name: "书房", type: "jellyfin", enabled: true },
        { id: "disabled", name: "停用", type: "emby", enabled: false },
    ];
    service.listConnections = () => connections;
    controller.reconfigure();
    const host = document.querySelector(".item");
    const badge = host.querySelector(".jhs-media-badge");
    expect(badge.dataset.mediaVariant).toBe("compact");
    expect([...badge.querySelectorAll(".jhs-media-pill")].map(pill => pill.textContent)).toEqual(["Emby 待查询", "Jellyfin 待查询"]);
    const hits = connections.slice(0, 2).flatMap(({ id, name }) => (id === "emby" ? ["a", "b"] : ["c"]).map(itemId => ({
        serverId: id, serverName: name, itemId, name: "ABC-123", url: `https://${id}.example/details?id=${itemId}`, path: `/${itemId}.mp4`,
    })));
    const servers = connections.slice(0, 2).map(connection => ({ ...connection, status: "present" }));
    service.queryMovie.mockResolvedValue({ status: "present", servers, hits });
    controller.dialog = { open: vi.fn(() => 1), close: vi.fn() };
    observers.at(-1).intersect(host);
    await vi.waitFor(() => expect(badge.querySelectorAll('button.jhs-media-pill[data-media-status="present"]')).toHaveLength(2));
    const emby = badge.querySelector('button[data-media-brand="emby"]');
    const jellyfin = badge.querySelector('button[data-media-brand="jellyfin"]');
    expect(emby.textContent).toBe("Emby 已入库 · 2");
    expect(jellyfin.textContent).toBe("Jellyfin 已入库");
    expect(emby.querySelector('svg[data-media-brand="emby"]')).not.toBeNull();
    expect(jellyfin.querySelector('svg[data-media-brand="jellyfin"]')).not.toBeNull();
    expect(jellyfin.getAttribute("aria-label")).toContain("书房");
    expect(badge.querySelector("button:last-child").className).toBe("jhs-media-refresh");
    const cardClick = vi.fn();
    host.addEventListener("click", cardClick);
    jellyfin.click();
    expect(cardClick).not.toHaveBeenCalled();
    expect([...document.querySelectorAll(".jhs-media-details a")].map(link => link.href)).toEqual([hits[2].url]);
});
it("prioritizes results and errors in compact cards and shows every server in the FC2 workspace", async () => {
    const hits = [{ serverId: "emby", itemId: "a", url: "https://emby.example/details?id=a" }];
    const servers = [
        { id: "a", name: "服务器 A", type: "emby", status: "absent" },
        { id: "b", name: "服务器 B", type: "jellyfin", status: "absent" },
        { id: "c", name: "服务器 C", type: "jellyfin", status: "absent" },
        { id: "d", name: "<img src=x>", type: "jellyfin", status: "error", error: "<b>连接超时</b>" },
        { id: "emby", name: "客厅", type: "emby", status: "present" },
    ];
    service.queryMovie.mockResolvedValue({ status: "present", servers, hits });
    const host = document.querySelector(".item");
    observers[0].intersect(host);
    const badge = host.querySelector(".jhs-media-badge");
    await vi.waitFor(() => expect(badge.querySelectorAll(".jhs-media-pill")).toHaveLength(4));
    const pills = [...badge.querySelectorAll(".jhs-media-pill")];
    expect(pills.map(pill => pill.dataset.mediaStatus)).toEqual(["error", "present", "absent", undefined]);
    expect(pills[0].tagName).toBe("BUTTON");
    expect(pills[0].textContent).toBe("<img src=x> 查询失败 · 重试");
    expect(pills[0].title).toBe("<img src=x> · <b>连接超时</b>，仅重试此服务器");
    expect(pills[0].querySelector("img, b")).toBeNull();
    expect(pills[3].textContent).toBe("+2 未入库");
    expect(pills[3].title).toBe("服务器 B · 未入库\n服务器 C · 未入库");
    pills[0].click();
    expect(service.queryMovie).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ retryServer: "d" }));

    const workspace = document.createElement("div");
    workspace.dataset.jhsMovieCode = "FC2-1234567";
    workspace.innerHTML = '<div class="jhs-fc2-toolbar"></div>';
    document.body.append(workspace);
    await vi.waitFor(() => expect(workspace.querySelectorAll(".jhs-fc2-toolbar .jhs-media-pill")).toHaveLength(5));
    expect(workspace.querySelector(".jhs-media-badge").dataset.mediaVariant).toBe("detail");
});
it("mounts outside anchor cards and keeps the sibling badge filtered and owned", async () => {
    const anchor = document.createElement("a");
    anchor.href = "/v/abc-125";
    anchor.className = "item";
    anchor.innerHTML = '<div class="video-title"><strong>ABC-125</strong></div>';
    document.querySelector(".movie-list").append(anchor);
    await vi.waitFor(() => expect(anchor.nextElementSibling?.classList.contains("jhs-media-badge")).toBe(true));
    const badge = anchor.nextElementSibling;
    expect(anchor.querySelector("button, a")).toBeNull();
    expect(badge.querySelector("button.jhs-media-refresh")).not.toBeNull();
    [...document.querySelectorAll(".jhs-media-filter button")].find(button => button.textContent === "已入库").click();
    expect(anchor.hasAttribute("data-jhs-media-filtered")).toBe(true);
    expect(badge.hasAttribute("data-jhs-media-filtered")).toBe(true);
    anchor.remove();
    await vi.waitFor(() => expect(badge.isConnected).toBe(false));
});
it("filters independently of state flags and keeps unqueried results unknown", async () => {
    observers[0].intersect(document.querySelector(".item"));
    await Promise.resolve();
    const filter = document.querySelector(".jhs-media-filter");
    [...filter.querySelectorAll("button")].find(node => node.textContent === "结果未知").click();
    const cards = [...document.querySelectorAll(".item")];
    expect(cards[0].hasAttribute("data-jhs-media-filtered")).toBe(true);
    expect(cards[1].hasAttribute("data-jhs-media-filtered")).toBe(false);
    expect(JSON.parse(cards[0].getAttribute("data-jhs-flags"))).toEqual({ favorite: true });
});
it("refreshes previously queried cards even when the current filter hides unknown results", async () => {
    observers[0].intersect(document.querySelector(".item"));
    await vi.waitFor(() => expect(service.queryMovie).toHaveBeenCalledOnce());
    [...document.querySelectorAll(".jhs-media-filter button")].find(node => node.textContent === "已入库").click();
    document.querySelector(".jhs-media-badge button:last-child").click();
    await vi.waitFor(() => expect(service.queryMovie).toHaveBeenCalledTimes(2));
    expect(controller.filter).toBe("present");
    expect(document.querySelector(".item").hasAttribute("data-jhs-media-filtered")).toBe(false);
});
it("owns added cards, removed consumers and disabled-feature cleanup", async () => {
    const node = document.querySelector(".item").cloneNode(true);
    node.querySelector(".jhs-media-badge").remove();
    document.querySelector(".movie-list").append(node);
    await vi.waitFor(() => expect(controller.cards.size).toBe(3));
    observers[0].intersect(node);
    const entry = controller.cards.get(node);
    node.remove();
    await vi.waitFor(() => expect(entry.scope.disposed).toBe(true));
    service.enabled = () => false;
    service.dispatchEvent(new Event("media.changed"));
    await vi.waitFor(() => expect(document.querySelector(".jhs-media-badge")).toBeNull());
    expect(observers[0].nodes.size).toBe(0);
    expect(document.querySelector(".jhs-media-filter")).toBeNull();
});
it("updates both mounted copies when another card completes a server retry", async () => {
    const [first, neighbor] = document.querySelectorAll(".item");
    const second = document.createElement("div");
    second.dataset.jhsMovieCode = "ABC-123";
    document.body.append(second);
    observers[0].intersect(first);
    await vi.waitFor(() => expect(controller.cards.get(second)?.result.status).toBe("present"));
    const result = { status: "absent", servers: [{ id: "a", name: "媒体库", status: "absent" }], hits: [] };
    service.dispatchEvent(new CustomEvent("media.result", { detail: { carNum: "ABC-123", retryServer: "a", result } }));
    for (const node of [first, second]) expect(node.querySelector(".jhs-media-badge").textContent).toContain("未入库");
    expect(controller.cards.get(neighbor).result.status).toBe("unknown");
});
it.each([["one", "two"], ["two", "one"]])("settles both copies after overlapping retry and first query (%s first)", async (early, late) => {
    const host = controller.host;
    scope.dispose();
    scope = new LifecycleScope("media:overlap");
    const connections = ["one", "two"].map((id, i) => ({ id, name: id, type: i ? "emby" : "jellyfin",
        enabled: true, address: "https://" + id + ".example", apiKey: "fixture", userId: "" }));
    const credential = Object.assign(new EventTarget(), { readEntry: async () => ({ value: JSON.stringify(connections) }) });
    settings.snapshot = () => ({ enableMediaLibrary: true });
    const finish = {};
    let retry = false;
    const adapter = {
        serverInfo: async ({ id }) => {
            if (!retry) throw new Error("offline");
            return new Promise(resolve => { finish[id] = () => resolve({ id }); });
        },
        readPage: async () => ({ total: 1, items: [{ Id: "m", Name: "ABC-123" }] }),
    };
    service = new MediaLibraryService({ integrations: { getAdapter: () => adapter }, credential, settings,
        storage: { listenValue() {}, unlistenValue() {} }, urlPolicy: new ExternalUrlPolicy() });
    scope.addCleanup(() => service.dispose());
    const [first, second] = document.querySelectorAll(".item");
    second.querySelector("strong").textContent = "ABC-123";
    controller = new MediaLibraryController({ host, service, scope, dialog: {}, ui: { jquery } });
    await controller.start();
    const observer = observers.at(-1);
    observer.intersect(first);
    await vi.waitFor(() => expect(first.querySelectorAll('[data-media-status="error"]')).toHaveLength(2));
    retry = true;
    first.querySelector('button[data-media-brand="jellyfin"]').click();
    await vi.waitFor(() => expect(finish.one).toBeDefined());
    observer.intersect(second);
    await vi.waitFor(() => expect(finish.two).toBeDefined());
    finish[early]();
    await vi.waitFor(() => expect(service.peek("ABC-123").hits).toHaveLength(1));
    finish[late]();
    await vi.waitFor(() => expect(service.queries.size).toBe(0));
    for (const node of [first, second]) {
        expect(node.querySelectorAll('[data-media-status="present"]')).toHaveLength(2);
        expect(node.querySelector(".jhs-media-refresh").disabled).toBe(false);
    }
    scope.dispose();
    expect(controller.activeByCode.size).toBe(0);
});
it("ignores late results after the card owner closes", async () => {
    let update;
    service.queryMovie.mockImplementation(async (_movie, options) => { update = options.onUpdate; return new Promise(() => {}); });
    const node = document.querySelector(".item");
    observers[0].intersect(node);
    const card = controller.cards.get(node);
    card.scope.dispose();
    update({ status: "present", servers: [], hits: [] });
    expect(card.view.root.isConnected).toBe(false);
});
it("uses the same movie query for an owned FC2 workspace and cancels its consumer on close", async () => {
    const root = document.createElement("div");
    root.dataset.jhsMovieCode = "FC2-1234567";
    root.innerHTML = '<div class="jhs-fc2-toolbar"></div>';
    document.body.append(root);
    await vi.waitFor(() => expect(service.queryMovie).toHaveBeenCalledWith({ carNum: "FC2-1234567" }, expect.objectContaining({ scope: expect.any(LifecycleScope) })));
    expect(root.querySelector(".jhs-fc2-toolbar .jhs-media-badge")).not.toBeNull();
    const scope = controller.cards.get(root).scope;
    root.remove();
    await vi.waitFor(() => expect(scope.disposed).toBe(true));
});
it("releases dialog ownership without re-entering an already completed close", () => {
    let options;
    controller.dialog = { open: vi.fn(value => { options = value; return 1; }), close: vi.fn(() => options.end()) };
    controller.openHits({ hits: [{ url: "https://media.example/web/#/details?id=a", serverName: "家庭媒体库", name: "ABC-123", path: "/ABC-123.mp4" }] });
    controller.dialog.close(1);
    expect(controller.dialog.close).toHaveBeenCalledOnce();
    expect(document.querySelector(".jhs-media-connections")).toBeNull();
});
it("allows media version details to reopen after a dialog mounting failure", () => {
    controller.dialog = { open: vi.fn(() => { throw new Error("mount failed"); }), close: vi.fn() };
    const result = { hits: [{ url: "https://media.example/details", serverName: "家庭媒体库", name: "ABC-123", path: "/ABC-123.mp4" }] };
    expect(() => controller.openHits(result)).toThrow("mount failed");
    expect(document.querySelector(".jhs-media-connections")).toBeNull();
    controller.dialog.open.mockReturnValue(1);
    controller.openHits(result);
    expect(document.querySelector(".jhs-media-connections")).not.toBeNull();
});
