// @vitest-environment jsdom
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createJavDbAdapter } from "../../src/integrations/javdb/manifest.js";
import { createIntegrationRequestFacade } from "../../src/app/integration-registry.js";
import javdbManifest from "../../src/integrations/javdb/manifest.js";
import { JavDbHostAdapter } from "../../src/platform/hosts/javdb-host-adapter.js";
import { UserscriptHttpAdapter } from "../../src/platform/userscript/userscript-http-adapter.js";
import { HttpService } from "../../src/services/http-service.js";
import { ExternalUrlPolicy } from "../../src/services/external-url-policy.js";

it("normalizes JavDB actor contracts", () => {
    const html = '<div id="actors"><div class="actor-box"><a href="/actors/a1" title="Actor"><span class="info">有码</span></a></div></div>';
    expect(new JavDbHostAdapter().parseActorCollection(html, "https://javdb.com")).toMatchObject({ state: "valid", actors: [{ starId: "a1", name: "Actor" }] });
});

it("owns JavDB list roots and creates host-compatible JHS list surfaces", () => {
    document.body.innerHTML = '<section><div class="container"><div class="movie-list"><article class="item"></article></div></div></section>';
    const host = new JavDbHostAdapter(document, window.location), owned = host.createOwnedListRoot(["jhs-owned-list"]);
    expect(host.locateListItems()).toHaveLength(1);
    expect(host.getListContainer()).toBe(document.querySelector(".container"));
    expect(host.getListLayoutContainer()).toBe(document.querySelector("section .container"));
    expect(owned.classList.contains("movie-list")).toBe(true);
    expect(owned.classList.contains("jhs-owned-list")).toBe(true);
});

it("restores the original JavDB list, pagination and sibling order when the 123AV catalog unmounts", () => {
    const dom = new JSDOM('<section><div class="container"><h2 class="section-title">FC2</h2><div class="box">host tools</div><div class="tool-box">host filters</div><div class="movie-list"><article class="item">host result</article></div><nav class="pagination">host pages</nav><div id="after-list">host footer</div></div></section>', { url: "https://javdb.com/tags/fc2?c10=1&jhs_source=123av" });
    const host = new JavDbHostAdapter(dom.window.document, dom.window.location), root = host.createOwnedListRoot(["jhs-123av-list"]);
    const container = dom.window.document.querySelector(".container"), originalChildren = [...container.children];
    host.mountExternalFc2Catalog(root);
    expect(dom.window.document.querySelectorAll(".movie-list")).toHaveLength(1);
    expect(dom.window.document.querySelector(".box")).toBeNull();
    expect(host.unmountExternalFc2Catalog(root)).toBe(true);
    expect(dom.window.document.querySelector(".movie-list .item").textContent).toBe("host result");
    expect(dom.window.document.querySelector(".box").textContent).toBe("host tools");
    expect(dom.window.document.querySelector(".tool-box").textContent).toBe("host filters");
    expect(dom.window.document.querySelector("nav.pagination").textContent).toBe("host pages");
    expect([...container.children]).toEqual(originalChildren);
    expect([...container.childNodes].filter((node) => node.nodeType === 8)).toHaveLength(0);
});

it.each([
    "/advanced_search?type=3", "/advanced_search?type=100", "/want_watch_videos", "/watched_videos",
])("detects DOM-backed JavDB list route %s", (path) => {
    const dom = new JSDOM('<div class="movie-list"><article class="item"></article></div>', { url: `https://javdb.com${path}` });
    expect(new JavDbHostAdapter(dom.window.document, dom.window.location).detectRoute()).toBe("list");
});

it("keeps explicit detail routes ahead of incidental list markup", () => {
    const dom = new JSDOM('<div class="movie-list"></div>', { url: "https://javdb.com/v/test-id" });
    expect(new JavDbHostAdapter(dom.window.document, dom.window.location).detectRoute()).toBe("detail");
});

it("recognizes /users/collection_codes as owned-detail even when a movie-list exists", () => {
    const dom = new JSDOM('<div class="movie-list"></div>', { url: "https://javdb.com/users/collection_codes?movieId=1&carNum=FC2-123" });
    expect(new JavDbHostAdapter(dom.window.document, dom.window.location).detectRoute()).toBe("owned-detail");
});

it("normalizes JavDB host actor movies and uncollect mutations", async () => {
    const html = readFileSync(join(import.meta.dirname, "../fixtures/integrations/javdb/actor-movies.html"), "utf8");
    const hostAdapter = new JavDbHostAdapter();
    expect(hostAdapter.parseActorMovies(html, "https://javdb.com")).toEqual([{
        carNum: "ABC-123", title: "Sample title", coverUrl: "https://javdb.com/covers/a.jpg", url: "https://javdb.com/v/a", publishTime: "2026-08-24",
        score: 0, voteCount: 0, stateEligibility: {eligible:true,reason:null},
    }]);
    const request = vi.fn()
        .mockResolvedValueOnce({ data: html, finalUrl: "https://javdb.com/actors/a?t=d" })
        .mockResolvedValueOnce({ data: "removeClass", finalUrl: "https://javdb.com/actors/a/uncollect" });
    const adapter = createJavDbAdapter({ request }, hostAdapter);
    await expect(adapter.listActorMovies({ actorId: "a" }, { scope: "scope" })).resolves.toHaveLength(1);
    await expect(adapter.uncollectActor({ actorId: "a", csrfToken: "csrf" }, { scope: "scope" })).resolves.toEqual({ success: true });
    expect(request.mock.calls[0][0]).toMatchObject({ capability: "actor.movies", urlPolicy: { trustClass: "builtin-public", hosts: ["javdb.com"], expectedOrigin: "https://javdb.com" } });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "POST", capability: "actor.uncollect", headers: { "Content-Type": "application/json", "x-csrf-token": "csrf" } });
});

it("uses one same-origin actor read with the configured timeout, no GM replay and the shared breaker", async () => {
    vi.useFakeTimers();
    try {
        const gm = vi.fn(), fetch = vi.fn((_url, { signal }) => new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason));
        }));
        const cache = { generation: () => 0, set: vi.fn() };
        const http = new HttpService(new UserscriptHttpAdapter(gm, fetch), new ExternalUrlPolicy(), {
            cache,
            settings: { snapshot: () => ({ httpTimeout: 7300, httpRetryCount: 5, circuitBreakerThreshold: 1 }) },
        });
        const adapter = createJavDbAdapter(createIntegrationRequestFacade(http, javdbManifest), { location: new URL("https://javdb.com/list") });
        const read = () => adapter.listActorMoviePage({ actorId: "a" }, { ttlMs: 0 });
        const first = expect(read()).rejects.toMatchObject({ code: "TIMEOUT", details: { transport: "native-fetch" } });
        await vi.advanceTimersByTimeAsync(7299);
        expect(fetch).toHaveBeenCalledExactlyOnceWith("https://javdb.com/actors/a?t=d", expect.objectContaining({ credentials: "same-origin", cache: "no-store" }));
        expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await first;
        expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
        await expect(read()).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
        expect(http.domainStats.get("javdb.com")).toMatchObject({ count: 1, errors: 1 });
        expect(fetch).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(60000);
        fetch.mockResolvedValueOnce(new Response('<div class="empty-message">暫無內容</div>'));
        await expect(Promise.all([read(), read()])).resolves.toMatchObject([{ items: [] }, { items: [] }]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(http.circuitBreakers.get("javdb.com")).toMatchObject({ state: "closed", failCount: 0 });
        expect(cache.set).not.toHaveBeenCalled();
        expect(gm).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
});

it.each([
    ["https://javdb.com", "https://javdb.com", true],
    ["https://javdb123.com", "https://javdb123.com", true],
    ["https://javdb.com", "https://www.javdb.com", false],
    ["https://javdb.com:8443", "https://javdb.com", false],
    ["https://www.javbus.com", "https://javdb.com", false],
    ["https://other.example", "https://other.example", false],
])("limits the actor page session on %s to the exact JavDB origin %s", async (origin, baseUrl, native) => {
    const request = vi.fn(async () => ({ data: '<div class="empty-message">暫無內容</div>' }));
    const adapter = createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest), { location: new URL(origin) });
    await adapter.listActorMoviePage({ baseUrl, actorId: "a" }, { ttlMs: 0 });
    const [options] = request.mock.calls[0];
    expect(options).toMatchObject({ url: baseUrl + "/actors/a?t=d", retryCount: 0, urlPolicy: { expectedOrigin: baseUrl } });
    expect(options.transport).toBe(native ? "native-fetch" : undefined);
    if (native) expect(options.nativeFallback).toBe(false);
});

it("normalizes JavDB host actor collections with absolute URLs", () => {
    const hostAdapter = new JavDbHostAdapter(), parsed = hostAdapter.parseActorCollection(`
        <div id="actors"><div class="actor-box"><a title="Actor, Alias" href="/actors/a"><img src="/avatars/a.jpg"><span class="info">無碼</span></a></div></div>
        <a class="pagination-next" href="?page=2"></a>
    `, "https://javdb.com/users/collection_actors");
    expect(parsed).toMatchObject({ state: "valid", isEmpty: false, nextUrl: "https://javdb.com/users/collection_actors?page=2", actors: [{
        starId: "a", name: "Actor", allName: ["Actor", "Alias"], avatar: "https://javdb.com/avatars/a.jpg", actressType: "uncensored",
    }] });
});

it("resolves actor movie pages and rejects a next link for a different actor or origin", async () => {
    const html = readFileSync(join(import.meta.dirname, "../fixtures/integrations/javdb/actor-movies-paginated.html"), "utf8");
    const host = new JavDbHostAdapter(), current = "https://javdb.com/actors/a?t=d&page=2";
    expect(host.parseActorMoviePage(html, current)).toMatchObject({ items: [{ carNum: "ABC-321" }], nextUrl: "https://javdb.com/actors/a?t=d&page=3" });
    for (const url of ["https://other.example/actors/a?page=3", "/actors/b?page=3", "?t=d&amp;page=2"]) {
        expect(() => host.parseActorMoviePage(html.replace("?t=d&amp;page=3", url), current)).toThrowError(expect.objectContaining({ code: "PARSE_ERROR" }));
    }
    const request = vi.fn(async () => ({ data: html, finalUrl: current }));
    const adapter = createJavDbAdapter({ request }, host);
    await expect(adapter.listActorMoviePage({}, { actorId: "a", page: 2 })).resolves.toMatchObject({ nextUrl: "https://javdb.com/actors/a?t=d&page=3" });
    expect(request.mock.lastCall[0].url).toBe(current);
    await expect(adapter.listActorMoviePage({ actorId: "a" }, { pageUrl: "?t=d&page=2" })).resolves.toMatchObject({ items: [{ carNum: "ABC-321" }] });
    expect(request.mock.lastCall[0].url).toBe(current);
    await expect(adapter.listActorMoviePage({ actorId: "a" }, { pageUrl: "https://javdb.com/actors/b?t=d&page=2" })).rejects.toMatchObject({ code: "INVALID_URL" });
    expect(request).toHaveBeenCalledTimes(2);
});

it("posts an explicit actor collection change and requires a valid web session", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: "addClass" })
        .mockResolvedValueOnce({ data: "<form></form>", finalUrl: "https://javdb.com/login" });
    const adapter = createJavDbAdapter({ request });
    const ref = { actorId: "a", csrfToken: "token" };
    await expect(adapter.collectActor(ref, { scope: "scope" })).resolves.toEqual({ success: true });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
        url: "https://javdb.com/actors/a/collect", method: "POST", capability: "actor.collect", headers: { "Content-Type": "application/json", "x-csrf-token": "token" },
    }), "scope");
    await expect(adapter.collectActor(ref)).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await expect(adapter.collectActor({ ...ref, csrfToken: "" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(request).toHaveBeenCalledTimes(2);
});

it("normalizes JavDB actor search results including empty search results", async () => {
    const hostAdapter = new JavDbHostAdapter();
    const empty = hostAdapter.parseActorSearch('<div class="empty-message">沒有找到相關演員</div>', "https://javdb.com/search?q=missing&f=actor");
    expect(empty).toMatchObject({ state: "valid", isEmpty: true, actors: [] });
    const request = vi.fn(async () => ({
        data: '<div id="actors"><div class="actor-box"><a title="Merged, Old" href="/actors/merged-1"><img src="/avatars/m1.jpg"><span class="info">有碼</span></a></div></div>',
        finalUrl: "https://javdb.com/search?q=Merged&f=actor"
    }));
    const adapter = createJavDbAdapter({ request }, hostAdapter);
    await expect(adapter.searchActors({ keyword: "Merged", baseUrl: "https://javdb.com" })).resolves.toMatchObject({
        state: "valid", isEmpty: false, actors: [{ starId: "merged-1", name: "Merged", allName: ["Merged", "Old"], avatar: "https://javdb.com/avatars/m1.jpg", actressType: "censored" }]
    });
    expect(request.mock.calls[0][0]).toMatchObject({ capability: "actor.search", url: "https://javdb.com/search?q=Merged&f=actor" });
});

const shortReviews = readFileSync(join("tests/fixtures/integrations/javdb/web-short-reviews.html"), "utf8");
const withNext = shortReviews.replace("</nav>", '<a rel="next" href="?page=2">下一页</a></nav>');

it("reads both movie tabs without App credentials or shared caching", async () => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: shortReviews })
        .mockResolvedValueOnce({ data: readFileSync(join("tests/fixtures/integrations/javdb/web-related-lists.html"), "utf8") });
    const adapter = createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest),
        { location: new URL("https://javdb.com/v/m1") });
    const reviews = await adapter.listReviews({ movieId: "m1" });
    expect([...reviews]).toEqual([{ id: "review-item-17", author: "测试昵称", content: "示例\n第二行 <img>", score: 1, createdAt: "2026-12-14", likes: 2 }]);
    expect(reviews.hasNext).toBe(false);
    expect(request.mock.calls[0][0]).toMatchObject({ transport: "native-fetch", nativeFallback: false, cacheScope: "none",
        url: "https://javdb.com/v/m1/reviews/lastest?page=1", requestOptions: { redirect: "follow", cache: "no-store" } });
    expect(request.mock.calls[0][0].headers).toEqual({ "X-Requested-With": "XMLHttpRequest" });
    const lists = await adapter.listRelated({ movieId: "m1" });
    expect([...lists]).toEqual([{ id: "abc7", name: "清单 <示例>" }]);
    expect(lists.hasNext).toBe(true);
    expect(request.mock.calls[1][0]).toMatchObject({ url: "https://javdb.com/v/m1/lists/related",
        transport: "native-fetch", nativeFallback: false, cacheScope: "none" });
});

it("fetches exactly one requested page and ignores malformed rows without losing valid reviews", async () => {
    const invalid = '<dt class="review-item"><div class="review-title"></div></dt>';
    const request = vi.fn().mockResolvedValueOnce({ data: withNext.replace("</dl>", invalid + "</dl>") })
        .mockResolvedValueOnce({ data: '<dl class="review-items">' + invalid + '</dl>' });
    const adapter = createJavDbAdapter({ request }, { location: new URL("https://www.javbus.com/test") });
    const reviews = await adapter.listReviews({ movieId: "m1" }, { page: 2 });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0].url).toBe("https://javdb.com/v/m1/reviews/lastest?page=2");
    expect(reviews.map(row => row.id)).toEqual(["review-item-17"]);
    expect(reviews.hasNext).toBe(true);
    await expect(adapter.listReviews({ movieId: "m1" }, { page: 3 })).rejects.toMatchObject({ code: "PARSE_ERROR" });
});

it("distinguishes an empty page, a login prompt and a cancelled page", async () => {
    const controller = new AbortController();
    const request = vi.fn().mockResolvedValueOnce({ data: '<article class="message video-panel"><div class="message-body">暂无内容, 标记「看过」即可对影片进行短评</div></article><nav class="pagination"></nav>' })
        .mockResolvedValueOnce({ data: "window.openAuthModal ? window.openAuthModal('signin') : window.location.href='/login';" })
        .mockImplementationOnce(async () => { controller.abort(); return { data: withNext }; });
    const adapter = createJavDbAdapter({ request });
    await expect(adapter.listReviews({ movieId: "m1" })).resolves.toHaveLength(0);
    await expect(adapter.listReviews({ movieId: "m1" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await expect(adapter.listReviews({ movieId: "m1" }, { scope: { signal: controller.signal } })).rejects.toMatchObject({ name: "AbortError" });
    await expect(adapter.listReviews({ movieId: "../" })).rejects.toMatchObject({ code: "INVALID_URL" });
    expect(request).toHaveBeenCalledTimes(3);
});

const fc2Html = readFileSync(join("tests/fixtures/integrations/javdb/fc2-detail.html"), "utf8");
const fc2Ref = { movieId: "fixture-id", carNum: "FC2-PPV-4995326" };
function fc2Adapter(request) {
    return createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest),
        { location: new URL("https://javdb.com/tags/fc2") });
}

it("resolves FC2 exactly and shares one private web request for detail and magnets", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: '<div class="movie-list"><a href="/v/other"><strong>FC2-4995386</strong></a><a href="/v/fixture-id"><strong>FC2-4995326</strong></a></div>' })
        .mockResolvedValueOnce({ data: fc2Html });
    const adapter = fc2Adapter(request);
    const ref = await adapter.resolveMovie({ carNum: fc2Ref.carNum });
    expect(ref).toMatchObject({ movieId: "fixture-id", carNum: "FC2-4995326" });
    const scope = {};
    const [detail, magnets] = await Promise.all([adapter.getDetail(ref, { scope }), adapter.listMagnets(ref, { scope })]);
    expect(detail).toMatchObject({ title: "FC2 网页详情", duration: 120, releaseDate: "2026-10-22", imageUrls: ["https://images.example.test/gallery.svg"] });
    expect(magnets).toMatchObject([{ hash: "0123456789ABCDEF0123456789ABCDEF01234567", sizeMb: 6016, fileCount: 2, hasHdTag: true, hasSubtitleTag: true }]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toMatchObject({ url: "https://javdb.com/v/fixture-id", transport: "native-fetch", cacheScope: "none", nativeFallback: false });
});

it("rejects another FC2 number, login pages and malformed magnet rows without caching failures", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: fc2Html.replaceAll("4995326", "4995327") })
        .mockResolvedValueOnce({ finalUrl: "https://javdb.com/login", data: "" })
        .mockResolvedValueOnce({ data: fc2Html.replace("urn:btih:", "bad:") })
        .mockResolvedValueOnce({ data: fc2Html });
    const adapter = fc2Adapter(request), scope = {};
    await expect(adapter.listMagnets(fc2Ref, { scope })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(adapter.getDetail(fc2Ref, { scope })).rejects.toMatchObject({ code: "AUTH_REQUIRED", source: "javdb-web" });
    await expect(adapter.listMagnets(fc2Ref, { scope })).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(adapter.listMagnets(fc2Ref, { scope })).resolves.toHaveLength(1);
});

const cards = readFileSync(join("tests/browser/fixtures/javdb-native-rankings.html"), "utf8");
it.each(["https://javdb.com", "https://www.javbus.com", "chrome-extension://test"])("uses only web URLs for ordinary movies from %s", async origin => {
    const request = vi.fn().mockResolvedValueOnce({ data: cards })
        .mockResolvedValueOnce({ data: fc2Html.replaceAll("FC2-4995326", "ABC-001") })
        .mockResolvedValueOnce({ data: cards });
    const adapter = createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest), { location: new URL(origin) });
    const scope = new AbortController();
    const movie = await adapter.resolveMovie({ carNum: "abc-001" });
    expect(movie).toEqual({ carNum: "ABC-001", movieId: "native-first", providerId: "javdb" });
    expect(await adapter.resolveMovie(movie)).toEqual(movie);
    const [detail, links] = await Promise.all([adapter.getDetail(movie, { scope }), adapter.listMagnets(movie, { scope })]);
    expect(detail.carNum).toBe("ABC-001");
    expect(links).toHaveLength(1);
    const ranks = await adapter.listRankings({ period: "weekly", filter: "all" });
    expect(ranks[0]).toMatchObject({ title: "First", carNum: "ABC-001", hasSubtitle: true, releaseDate: "2026-01-01" });
    expect(request.mock.calls.map(([opts]) => opts.url)).toEqual([
        "https://javdb.com/search?q=ABC-001&f=all", "https://javdb.com/v/native-first", "https://javdb.com/rankings/playback?p=weekly&t=all",
    ]);
    for (const [opts] of request.mock.calls) {
        expect(opts.cacheScope).toBe("none");
        expect(opts.transport).toBe(origin === "https://javdb.com" ? "native-fetch" : undefined);
        expect(opts.headers?.authorization).toBeUndefined();
    }
});

it("never sends a second request on web failures, cancellation or an unexpected redirect", async () => {
    const request = vi.fn().mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "NETWORK_ERROR" }))
        .mockResolvedValueOnce({ data: fc2Html, finalUrl: "https://javdb.com/v/other" })
        .mockResolvedValueOnce({ data: fc2Html, finalUrl: "https://example.org/v/fixture-id" });
    const adapter = fc2Adapter(request);
    await expect(adapter.getDetail(fc2Ref)).rejects.toThrow("offline");
    await expect(adapter.listMagnets(fc2Ref)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(adapter.getDetail(fc2Ref)).rejects.toMatchObject({ code: "INVALID_URL" });
    const scope = new AbortController();
    scope.abort();
    await expect(adapter.getDetail(fc2Ref, { scope })).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(3);
});

it("does not share page responses between two independent views", async () => {
    const request = vi.fn().mockResolvedValue({ data: fc2Html });
    const adapter = fc2Adapter(request);
    await Promise.all([adapter.getDetail(fc2Ref, { scope: {} }), adapter.listMagnets(fc2Ref, { scope: {} })]);
    expect(request).toHaveBeenCalledTimes(2);
});

it("ignores VIP promotions on a valid movie page", async () => {
    const adapter = fc2Adapter(async () => ({ data: fc2Html + '<main class="need_vip"><a href="/plans">VIP</a></main>' }));
    await expect(adapter.getDetail(fc2Ref)).resolves.toMatchObject({ duration: 120 });
});

it("parses actor pages, collections and searches without a host adapter", async () => {
    const movie = '<div class="movie-list"><div class="item"><a href="/v/m1"><div class="video-title"><strong>ABC-123</strong> Title</div></a></div></div>';
    const collection = '<div id="actors"><div class="actor-box"><a href="/actors/a1" title="Actor"></a></div></div>';
    const request = vi.fn(async ({ capability }) => ({
        data: capability === "actor.movies" ? movie : capability === "actor.collection" ? collection : "<main>No result</main>",
    }));
    const adapter = createJavDbAdapter({ request }, null);
    const page = await adapter.listActorMoviePage({ actorId: "a1" });
    expect(page).toMatchObject({ state: "success", confirmedEmpty: false, nextUrl: null, items: [{ title: "Title", url: "https://javdb.com/v/m1" }] });
    await expect(adapter.listActorMovies({ actorId: "a1" })).resolves.toEqual(page.items);
    await expect(adapter.listActorCollection({})).resolves.toMatchObject({ state: "valid", actors: [{ starId: "a1", name: "Actor" }] });
    await expect(adapter.searchActors({ keyword: "missing" })).resolves.toMatchObject({ state: "valid", isEmpty: true, actors: [] });
});

it("keeps shared JavDB parsing independent of platform adapters", () => {
    const source = readFileSync(join(process.cwd(), "packages/shared-parsers/javdb.js"), "utf8");
    expect(source).not.toMatch(/javdb-host-adapter|src\/platform\//);
});
