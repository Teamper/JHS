// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createFc2PpvDbAdapter } from "../../src/integrations/fc2ppvdb/manifest.js";
import { parseFc2PpvDbDetail, parseFc2PpvDbPeople } from "../../src/integrations/fc2ppvdb/parser.js";

const fixture = readFileSync(join(import.meta.dirname, "../fixtures/integrations/fc2ppvdb/detail.html"), "utf8");

it("normalizes an FC2PPVDB detail", () => {
    expect(parseFc2PpvDbDetail(fixture, "https://fc2cmadb.com/articles/12345")).toMatchObject({ carNum: "FC2-12345", title: "Fixture FC2 title", durationMinutes: 63, studio: "Seller S", releaseDate: "2025-02-12", tags: ["Tag"], coverUrl: "https://images.example.test/main.jpg", providerId: "fc2ppvdb" });
});

it("normalizes FC2PPVDB actress and seller links", () => {
    expect(parseFc2PpvDbPeople(fixture, "https://fc2cmadb.com/articles/12345")).toEqual({
        actors: [{ name: "Actress A", url: "https://fc2cmadb.com/actresses/42" }],
        seller: { name: "Seller S", url: "https://fc2cmadb.com/writers/seller-s" },
    });
});

it("loads details through the declared HTTP boundary", async () => {
    const request = vi.fn(async options => ({ status: 200, data: fixture, finalUrl: options.url }));
    const adapter = createFc2PpvDbAdapter({ request });
    expect(adapter.detailUrl({ carNum: "FC2-12345", url: "https://fc2ppvdb.com/articles/12345" })).toBe("https://fc2cmadb.com/articles/12345");
    await expect(adapter.getDetail({ carNum: "FC2-12345" })).resolves.toMatchObject({ carNum: "FC2-12345" });
    await expect(adapter.getPeople({ carNum: "FC2-12345" })).resolves.toMatchObject({ actors: [{ name: "Actress A" }] });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ providerId: "fc2ppvdb", capability: "movie.detail" }), undefined);
});

it("uses a text-only model and rounds short clips up", () => {
    const html = fixture.replace('"actresses"', '"unused"').replace("1:02:03", "00:15");
    const url = "https://fc2cmadb.com/articles/12345";
    expect(parseFc2PpvDbPeople(html, url).actors).toEqual([{ name: "Model A", url: null }]);
    expect(parseFc2PpvDbDetail(html, url).durationMinutes).toBe(1);
});
