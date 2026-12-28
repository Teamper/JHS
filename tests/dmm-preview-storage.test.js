// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchDmmPreview, invalidateDmmPreview } from "../src/services/preview-service.js";
import jqueryFactory from "jquery";

afterEach(() => vi.unstubAllGlobals());

describe("DMM preview persistence boundary", () => {
    it.each(["read", "jhs_dmm_video", "jhs_other_site_dmm"])("keeps resolved sources when cache %s fails", async failed => {
        const values = new Map(), storage = {
            getLocal: vi.fn(key => {
                if (failed === "read") throw new DOMException("denied", "SecurityError");
                return values.get(key);
            }),
            setLocal: vi.fn((key, value) => {
                if (key === failed) throw new DOMException("full", "QuotaExceededError");
                values.set(key, value);
            }),
        };
        const sources = { hhb: "https://example.test/preview.mp4" };
        const movie = { preview: vi.fn(async () => ({ sources, pageUrl: "https://example.test/movie" })) };
        const logger = { error: vi.fn(), debug: vi.fn(), warn: vi.fn() };
        await expect(fetchDmmPreview("ABC-123", storage, movie, null, logger)).resolves.toEqual({ sources, error: null });
        expect(movie.preview).toHaveBeenCalledOnce();
        expect(logger.error).not.toHaveBeenCalled();
        if (failed === "read") expect(storage.setLocal).not.toHaveBeenCalled();
        else expect([...values.keys()]).toEqual([failed === "jhs_dmm_video" ? "jhs_other_site_dmm" : "jhs_dmm_video"]);
        values.set("jhs_dmm_video", JSON.stringify({ "ABC-123": sources }));
        expect(() => invalidateDmmPreview("ABC123", storage)).not.toThrow();
    });

    it("reads the legacy cache key through the declared StorageService", async () => {
        const sources = { mhb_w: "https://example.test/preview.mp4" }, storage = {
            getLocal: vi.fn((key) => key === "jhs_dmm_video" ? JSON.stringify({ "ABC-123": sources }) : null),
            setLocal: vi.fn(),
        };
        vi.stubGlobal("clog", { debug: vi.fn(), warn: vi.fn(), error: vi.fn() });
        await expect(fetchDmmPreview("ABC-123", storage)).resolves.toEqual({ sources, error: null });
        expect(storage.getLocal).toHaveBeenCalledWith("jhs_dmm_video");
        expect(storage.setLocal).not.toHaveBeenCalled();
    });

    it.each([true, false])("stores DMM result links without changing another view (found=%s)", async found => {
        document.body.innerHTML = `<a id="fanzaBtn" class="site-btn ${found ? "is-unavailable" : "is-available"}">DMM</a>`;
        const jquery = jqueryFactory.fn ? jqueryFactory : jqueryFactory(window);
        vi.stubGlobal("$", jquery);
        vi.stubGlobal("clog", { debug: vi.fn(), warn: vi.fn(), error: vi.fn() });
        const sources = found ? { mhb_w: "https://example.test/preview.mp4" } : null;
        const movie = { preview: vi.fn(async () => ({ sources, matchType: "single", pageUrl: "https://example.test/detail", searchUrl: "https://example.test/search" })) };
        const storage = { getLocal: vi.fn(() => null), setLocal: vi.fn() };
        const result = await fetchDmmPreview("ABC-123", storage, movie);
        const button = document.querySelector("#fanzaBtn");
        expect(result.sources).toEqual(sources);
        expect(result.error).toBeNull();
        expect(button.getAttribute("href")).toBeNull();
        expect(button.classList.contains(found ? "is-unavailable" : "is-available")).toBe(true);
        if (found) expect(storage.setLocal).toHaveBeenCalledWith("jhs_other_site_dmm", expect.stringContaining('"url":"https://example.test/detail"'));
        expect(button.style.backgroundColor).toBe("");
    });
});

import { Z } from "../src/services/preview-service.js";
import { ProviderError } from "../src/core/cache-policy.js";

it("falls back on empty web results and excludes cache timestamps", async () => {
    const values = new Map(), storage = { getLocal: key => values.get(key), setLocal: (k,v) => values.set(k,v) };
    const sources = { hhb: "https://example.test/hhb.mp4" };
    const preview = vi.fn(async (_, ref, { source }) => ({ sources: source === "web" ? {} : sources }));
    for (let i = 0; i < 2; i++) expect((await fetchDmmPreview("ABC-123", storage, { preview })).sources).toEqual(sources);
    expect(preview.mock.calls.map(call => call[2].source)).toEqual(["web", "graphql"]);
    expect(Z(["time", "unknown"], "time")).toBe("unknown");
});

it("does not repeat region-blocked player requests", async () => {
    const error = new ProviderError("dmm", "REGION_BLOCKED", "blocked");
    const preview = vi.fn().mockRejectedValue(error);
    const result = await fetchDmmPreview("ABC-123", { getLocal: vi.fn() }, { preview }, null, { error: vi.fn() });
    expect(result.error).toBe(error);
    expect(preview).toHaveBeenCalledOnce();
});
