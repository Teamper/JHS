// @vitest-environment jsdom
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createJavDbAdapter } from "../../src/integrations/javdb/manifest.js";
import { HttpService } from "../../src/services/http-service.js";
import { CacheService } from "../../src/services/cache-service.js";
import { ExternalUrlPolicy } from "../../src/services/external-url-policy.js";
import { createIntegrationRequestFacade } from "../../src/app/integration-registry.js";
import javdbManifest from "../../src/integrations/javdb/manifest.js";
import { AccountService } from "../../src/services/account-service.js";
import { JavDbHostAdapter } from "../../src/platform/hosts/javdb-host-adapter.js";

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
    const adapter = createJavDbAdapter({ request }, () => "signature", hostAdapter);
    await expect(adapter.listActorMovies({ actorId: "a" }, { scope: "scope" })).resolves.toHaveLength(1);
    await expect(adapter.uncollectActor({ actorId: "a", csrfToken: "csrf" }, { scope: "scope" })).resolves.toEqual({ success: true });
    expect(request.mock.calls[0][0]).toMatchObject({ capability: "actor.movies", urlPolicy: { trustClass: "builtin-public", hosts: ["javdb.com"], expectedOrigin: "https://javdb.com" } });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "POST", capability: "actor.uncollect", headers: { "Content-Type": "application/json", "x-csrf-token": "csrf" } });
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
    const adapter = createJavDbAdapter({ request }, () => "signature", host);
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
    const adapter = createJavDbAdapter({ request }, () => "signature");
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
    const adapter = createJavDbAdapter({ request }, () => "signature", hostAdapter);
    await expect(adapter.searchActors({ keyword: "Merged", baseUrl: "https://javdb.com" })).resolves.toMatchObject({
        state: "valid", isEmpty: false, actors: [{ starId: "merged-1", name: "Merged", allName: ["Merged", "Old"], avatar: "https://javdb.com/avatars/m1.jpg", actressType: "censored" }]
    });
    expect(request.mock.calls[0][0]).toMatchObject({ capability: "actor.search", url: "https://javdb.com/search?q=Merged&f=actor" });
});

it("normalizes JavDB login without caching credentials", async () => {
    const request = vi.fn(async options => ({ data: { success: 1, data: { token: "token" } }, finalUrl: options.url }));
    const adapter = createJavDbAdapter({ request }, () => "signature");
    await expect(adapter.login({ username: "user", password: "secret" }, { scope: "scope" })).resolves.toEqual({ success: true, token: "token", message: "" });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "POST", capability: "account.login", urlPolicy: { trustClass: "builtin-public", hosts: ["jdforrepam.com"] } }), "scope");
    const login = vi.fn(async () => ({ success: true, token: "token" }));
    const service = new AccountService({ list: () => [{ id: "javdb" }], getAdapter: () => ({ login }) });
    await expect(service.login("javdb", { username: "user", password: "secret" })).resolves.toMatchObject({ success: true });
});

const shortReviews = readFileSync(join("tests/fixtures/integrations/javdb/web-short-reviews.html"), "utf8");
const withNext = shortReviews.replace("</nav>", '<a rel="next" href="?page=2">下一页</a></nav>');

it("reads both movie tabs without App credentials or shared caching", async () => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: shortReviews })
        .mockResolvedValueOnce({ data: readFileSync(join("tests/fixtures/integrations/javdb/web-related-lists.html"), "utf8") });
    const sign = vi.fn(() => "signature"), get = vi.fn(async () => "test-token");
    const adapter = createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest), sign,
        { location: new URL("https://javdb.com/v/m1") }, { get });
    const reviews = await adapter.listReviews({ movieId: "m1" });
    expect([...reviews]).toEqual([{ id: "review-item-17", author: "测试昵称", content: "示例\n第二行 <img>", score: 1, createdAt: "2026-12-14", likes: 2 }]);
    expect(reviews.hasNext).toBe(false);
    expect(get).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(request.mock.calls[0][0]).toMatchObject({ transport: "native-fetch", nativeFallback: false, cacheScope: "none",
        url: "https://javdb.com/v/m1/reviews/lastest?page=1", requestOptions: { redirect: "error", cache: "no-store" } });
    expect(request.mock.calls[0][0].headers).toEqual({ "X-Requested-With": "XMLHttpRequest" });
    const lists = await adapter.listRelated({ movieId: "m1" });
    expect([...lists]).toEqual([{ id: "abc7", name: "清单 <示例>" }]);
    expect(lists.hasNext).toBe(true);
    expect(request.mock.calls[1][0]).toMatchObject({ url: "https://javdb.com/v/m1/lists/related",
        transport: "native-fetch", nativeFallback: false, cacheScope: "none" });
    expect(get).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
});

it("fetches exactly one requested page and ignores malformed rows without losing valid reviews", async () => {
    const invalid = '<dt class="review-item"><div class="review-title"></div></dt>';
    const request = vi.fn().mockResolvedValueOnce({ data: withNext.replace("</dl>", invalid + "</dl>") })
        .mockResolvedValueOnce({ data: '<dl class="review-items">' + invalid + '</dl>' });
    const adapter = createJavDbAdapter({ request }, undefined, { location: new URL("https://www.javbus.com/test") });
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

it("resolves an exact normalized movie reference through the JavDB search contract", async () => {
    const request = vi.fn(async () => ({ data: { data: { movies: [{ id: 9, number: "ABC-123" }, { id: 10, number: "ABC-124" }] } } }));
    const adapter = createJavDbAdapter({ request }, () => "signature");
    await expect(adapter.resolveMovie({ carNum: "abc-123" })).resolves.toEqual({ carNum: "ABC-123", movieId: "9", providerId: "javdb" });
});

it("normalizes JavDB detail and magnet contracts", async () => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: { data: { movie: { id: 9, number: "ABC-123", title: "Display Title", origin_title: "Original Title", cover_url: "https://old/rhe951l4q/cover.jpg", actors: [{ id: 2, name: "Actor", gender: 0 }], preview_images: [{ large_url: "https://old/rhe951l4q/a.jpg" }], watched_count: 8 } } } })
        .mockResolvedValueOnce({ data: { data: { magnets: [{ hash: "abc", name: "Magnet", hd: true, cnsub: false, size: 2048, files_count: 2 }] } } });
    const adapter = createJavDbAdapter({ request }, () => "signature");
    await expect(adapter.getDetail({ movieId: "9" })).resolves.toMatchObject({ movieId: "9", carNum: "ABC-123", title: "Display Title", originalTitle: "Original Title", coverUrl: "https://c0.jdbstatic.com/cover.jpg", imageUrls: ["https://c0.jdbstatic.com/a.jpg"] });
    await expect(adapter.listMagnets({ movieId: "9" })).resolves.toEqual([{ hash: "abc", title: "Magnet", hasHdTag: true, hasSubtitleTag: false, createdAt: null, seeders: 0, sizeMb: 2048, fileCount: 2, providerId: "javdb" }]);
});

it("normalizes JavDB ranking contracts", async () => {
    const request = vi.fn(async () => ({ data: { data: { movies: [{ id: 9, number: "ABC-123", origin_title: "Title", cover_url: "https://old/rhe951l4q/a.jpg", has_cnsub: true, magnets_count: 2 }] } } }));
    await expect(createJavDbAdapter({ request }, () => "signature").listRankings({ period: "weekly" })).resolves.toEqual([
        { movieId: "9", carNum: "ABC-123", title: "Title", coverUrl: "https://c0.jdbstatic.com/a.jpg", releaseDate: null, hasSubtitle: true, magnetCount: 2, newMagnets: false, providerId: "javdb" },
    ]);
    expect(request.mock.calls[0][0].url).toContain("period=weekly");
});

it("uses the current encrypted account token and keeps login failures out of detail cache", async () => {
    let token = "";
    const credential = { get: vi.fn(async key => { expect(key).toBe("jhs_appAuthorization"); return token; }) };
    const request = vi.fn(async options => ({ status: 200, finalUrl: options.url,
        data: options.headers.authorization ? { success: 1, data: { movie: { id: "fixture-id", number: "FC2-4995326", title: "Fixture" } } } : { success: 0, message: "請登錄帳號", data: null },
    }));
    const cache = new CacheService();
    const http = new HttpService({ request }, new ExternalUrlPolicy(), { cache });
    const adapter = createJavDbAdapter(createIntegrationRequestFacade(http, javdbManifest), () => "signature", null, credential);
    await expect(adapter.getDetail({ movieId: "fixture-id" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    token = "fixture-account-one";
    await expect(adapter.getDetail({ movieId: "fixture-id" })).resolves.toMatchObject({ carNum: "FC2-4995326" });
    await adapter.getDetail({ movieId: "fixture-id" });
    expect(request).toHaveBeenCalledTimes(2);
    token = "fixture-account-two";
    await adapter.getDetail({ movieId: "fixture-id" });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1][0].headers.authorization).toBe("Bearer fixture-account-one");
    expect(request.mock.calls[2][0].headers.authorization).toBe("Bearer fixture-account-two");
    token = "";
    await expect(adapter.getDetail({ movieId: "fixture-id" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(request).toHaveBeenCalledTimes(4);
    expect(JSON.stringify([...cache.publicCache])).not.toContain("fixture-account-");
});

it("reports an expired saved login as authentication required without caching its response", async () => {
    const request = vi.fn(async () => ({ data: { success: 0, message: "請重新登入", data: null } }));
    const adapter = createJavDbAdapter({ request }, () => "signature", null, { get: async () => "expired-fixture-token" });
    await expect(adapter.getDetail({ movieId: "fixture-id" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(request.mock.calls[0][0].headers.authorization).toBe("Bearer expired-fixture-token");
    expect(request.mock.calls[0][0].cacheAccept({ data: { success: 0, message: "請重新登入" } })).toBe(false);
});

const fc2Html = readFileSync(join("tests/fixtures/integrations/javdb/fc2-detail.html"), "utf8");
const fc2Ref = { movieId: "fixture-id", carNum: "FC2-PPV-4995326" };
function fc2Adapter(request) {
    return createJavDbAdapter(createIntegrationRequestFacade({ request }, javdbManifest), vi.fn(),
        { location: new URL("https://javdb.com/tags/fc2") });
}

it("resolves FC2 exactly and shares one private web request for detail and magnets", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: '<div class="movie-list"><a href="/v/other"><strong>FC2-4995386</strong></a><a href="/v/fixture-id"><strong>FC2-4995326</strong></a></div>' })
        .mockResolvedValueOnce({ data: fc2Html });
    const adapter = fc2Adapter(request);
    const ref = await adapter.resolveMovie(fc2Ref);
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
