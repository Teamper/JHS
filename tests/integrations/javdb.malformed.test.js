// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createJavDbAdapter } from "../../src/integrations/javdb/manifest.js";
import { JavDbHostAdapter } from "../../src/platform/hosts/javdb-host-adapter.js";

it("classifies malformed JavDB actor pages", () => {
    expect(new JavDbHostAdapter().parseActorCollection("<main></main>", "https://javdb.com").state).toBe("invalid");
});

it("rejects JavDB actor challenge pages and classifies challenge/invalid actor searches", () => {
    const hostAdapter = new JavDbHostAdapter();
    expect(() => hostAdapter.parseActorMovies("<title>Just a moment...</title>", "https://javdb.com")).toThrowError(expect.objectContaining({ code: "CF_BLOCKED", message: expect.stringContaining("Cloudflare") }));
    expect(hostAdapter.parseActorSearch("<title>Just a moment...</title>", "https://javdb.com").state).toBe("challenge");
    expect(hostAdapter.parseActorSearch("<main></main>", "https://javdb.com").state).toBe("invalid");
});

it("rejects malformed JavDB API contracts", async () => {
    const adapter = createJavDbAdapter({ request: async () => ({ data: { data: {} } }) });
    await expect(adapter.listReviews({ movieId: "m1" })).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(adapter.listRelated({ movieId: "m1" })).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(adapter.getDetail({ movieId: "m1" })).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(adapter.listMagnets({ movieId: "m1" })).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(adapter.listRankings()).rejects.toMatchObject({ code: "PARSE_ERROR" });
});

it("only reports an empty related tab for an explicit empty message", async () => {
    const load = (data) => createJavDbAdapter({ request: async () => ({ data }) }).listRelated({ movieId: "m1" });
    await expect(load("<div>暂无相关清单</div>")).resolves.toHaveLength(0);
    await expect(load("<main>unknown</main>")).rejects.toMatchObject({ code: "PARSE_ERROR" });
    await expect(load('<a href="https://other.example/lists/stolen">foreign</a>')).rejects.toMatchObject({ code: "PARSE_ERROR" });
});

it.each([["/plans/monthly", ""], ["/v/m1", '<div class="need_vip"></div>'], ["/v/m1", '<main><a href="/plans">升级会员</a></main>']])("distinguishes VIP restrictions at %s", async (finalUrl, data) => {
    const adapter = createJavDbAdapter({ request: async () => ({ finalUrl, data }) });
    await expect(adapter.getDetail({ movieId: "m1" })).rejects.toMatchObject({ code: "VIP_REQUIRED" });
    await expect(adapter.listMagnets({ movieId: "m1" })).rejects.toMatchObject({ code: "VIP_REQUIRED" });
});

it("stops on an HTTP 200 suspension notice before reading any movie rows", async () => {
    const data = readFileSync(import.meta.dirname + "/../fixtures/integrations/javdb/actor-suspended.html", "utf8");
    const request = vi.fn(async () => ({ status: 200, data }));
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-12-23T01:00:00Z"));
        await expect(createJavDbAdapter({ request }).listActorMoviePage({ actorId: "actor" }))
            .rejects.toMatchObject({ code: "RATE_LIMITED", details: { resumeAt: Date.parse("2026-12-23T16:28:00Z") } });
        expect(request.mock.calls[0][0].retryCount).toBe(0);
    } finally { vi.useRealTimers(); }
});
