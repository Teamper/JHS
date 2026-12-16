// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import jquery from "jquery";
import { afterEach, expect, it, vi } from "vitest";
import { createFc2PpvDbAdapter } from "../src/integrations/fc2ppvdb/manifest.js";
import { parseFc2PpvDbPeople } from "../src/integrations/fc2ppvdb/parser.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { Fc2WorkspaceService } from "../src/features/detail/fc2-workspace-service.js";

const fixture = readFileSync(import.meta.dirname + "/fixtures/integrations/fc2ppvdb/actress.html", "utf8");
const articleUrl = "https://fc2cmadb.com/articles/123";
const html = props => '<script data-page="app">' + JSON.stringify({ props }) + '</script>';
afterEach(() => vi.unstubAllGlobals());

it("keeps distinct actor IDs and excludes seller and relationship IDs", () => {
    const article = { video_id: 123, writer: { id: 7 }, actresses: [{ id: 42 }, { id: 8, actress_id: 43, name: "B" }, { id: 0 }] };
    expect(parseFc2PpvDbPeople(html({ article, actresses: [{ id: "42", name: "A" }] }), articleUrl).actors)
        .toEqual([{ name: "A", url: "https://fc2cmadb.com/actresses/42" }, { name: "B", url: "https://fc2cmadb.com/actresses/43" }]);
});

it("limits fallback links to same-site article content", () => {
    const page = html({ article: { video_id: 123 } }) + '<article><a href="/actresses/42">A</a><a href="https://invalid.test/actresses/8">B</a></article><a href="/actresses/9">C</a>';
    expect(parseFc2PpvDbPeople(page, articleUrl).actors).toEqual([{ name: "A", url: "https://fc2cmadb.com/actresses/42" }]);
});

it("loads a legacy Inertia page through the scoped catalog and validates identity", async () => {
    const request = vi.fn(async () => ({ data: fixture })), scope = {};
    const adapter = createFc2PpvDbAdapter({ request });
    await expect(adapter.listCatalog({ actressId: "42", page: 2 }, { scope })).resolves.toMatchObject({
        maxPage: 2, items: [{ carNum: "FC2-12345", url: articleUrl + "45" }],
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ capability: "movie.catalog", url: "https://fc2cmadb.com/actresses/42?page=2" }), scope);
    await expect(adapter.listCatalog({ actressId: "../" })).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    await expect(adapter.listCatalog({ actressId: "43", page: 2 })).rejects.toThrow();
    await expect(adapter.listCatalog({ actressId: "42", page: 1 })).rejects.toThrow();
});

it.each([[403, "AUTH_REQUIRED"], [404, "NOT_FOUND"], [500, "INVALID_RESPONSE"]])("distinguishes error %s from empty", async (status, code) => {
    const adapter = createFc2PpvDbAdapter({ request: async () => ({ data: html({ status, articles: { data: [], last_page: 1 } }) }) });
    await expect(adapter.listCatalog({ actressId: "42" })).rejects.toMatchObject({ code });
});

it("paginates, keeps original links, and drops late results after collapse or disposal", async () => {
    vi.stubGlobal("$", jquery);
    const people = vi.fn(async () => ({ actors: [{ name: "A", url: "https://fc2cmadb.com/actresses/42" }, { name: "Model", url: null }] }));
    let finish;
    const catalog = vi.fn().mockResolvedValueOnce({ items: [{ carNum: "FC2-123", url: articleUrl }], maxPage: 2 })
        .mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const service = new Fc2WorkspaceService({ runtimeServices: { movie: { people, catalog } } });
    const owner = new LifecycleScope("test"), host = jquery("<div></div>");
    service.mountActressCatalog({ isAlive: () => true, carNum: "FC2-123" }, host, owner);
    const toggle = host.find("button");
    toggle.trigger("click");
    await vi.waitFor(() => expect(host.find("a")).toHaveLength(1));
    expect(host.find("button")).toHaveLength(2);
    host.find("button").last().trigger("click");
    await vi.waitFor(() => expect(host.find("a").last().attr("href")).toBe(articleUrl));
    host.find("button").last().trigger("click");
    expect(catalog.mock.calls[1][1]).toEqual({ actressId: "42", page: 2 });
    toggle.trigger("click");
    expect(catalog.mock.calls[1][2].scope.disposed).toBe(true);
    finish({ items: [], maxPage: 2 });
    await Promise.resolve();
    expect(host.text()).not.toContain("暂无作品");
    toggle.trigger("click");
    owner.dispose();
    await Promise.resolve();
    expect(host.find("a")).toHaveLength(0);
});
