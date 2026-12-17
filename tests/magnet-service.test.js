import { describe, expect, it, vi } from "vitest";
import { MagnetService } from "../src/services/magnet-service.js";

describe("MagnetService", () => {
    it("loads native magnets only from the selected Integration", async () => {
        const listMagnets = vi.fn(async () => [{ hash: "abc", providerId: "javdb" }]);
        const integrations = { list: vi.fn(() => [{ id: "javdb" }]), getAdapter: vi.fn(() => ({ listMagnets })) };
        await expect(new MagnetService(integrations).listNative({ movieId: "9", providerId: "javdb" }, { scope: "scope" })).resolves.toEqual([{ hash: "abc", providerId: "javdb" }]);
        expect(listMagnets).toHaveBeenCalledWith({ movieId: "9", providerId: "javdb" }, { scope: "scope" });
    });

    it("routes built-in source discovery and search through the magnet Integration", async () => {
        const sources = [{ id: "u9a9", baseUrl: "https://u9a9.com" }], search = vi.fn(async () => [{ source: "u9a9" }]), targetUrl = vi.fn(() => "https://u9a9.com/?search=ABC");
        const adapter = { getSources: vi.fn(() => sources), search, targetUrl };
        const integrations = { list: vi.fn(() => [{ id: "torrent-sources" }]), getAdapter: vi.fn(() => adapter) };
        const service = new MagnetService(integrations);

        expect(service.getBuiltInSources()).toEqual(sources);
        await expect(service.searchSource("u9a9", "ABC", { scope: "scope" })).resolves.toEqual([{ source: "u9a9" }]);
        expect(search).toHaveBeenCalledWith("u9a9", "ABC", { scope: "scope" });
        expect(service.getSourceTargetUrl("u9a9", "ABC")).toBe("https://u9a9.com/?search=ABC");
        expect(targetUrl).toHaveBeenCalledWith("u9a9", "ABC", {});
    });
});

import { JhsError } from "../src/core/jhs-error.js";

it("canonicalizes base32 before dispatch and cools down 429s for 30 seconds", async () => {
    vi.useFakeTimers();
    try {
        const inspect = vi.fn().mockRejectedValueOnce(new JhsError("RATE_LIMITED", "429")).mockResolvedValue({});
        const service = new MagnetService({ getAdapter: () => ({ inspect }) });
        await expect(service.inspect("magnet:?xt=bad")).rejects.toMatchObject({ code: "INVALID_MAGNET" });
        const url = "magnet:?xt=urn:btih:" + "A".repeat(32) + "&dn=private&tr=private";
        await expect(service.inspect(url)).rejects.toMatchObject({ code: "RATE_LIMITED" });
        expect(inspect.mock.calls[0][0]).toBe("magnet:?xt=urn:btih:" + "0".repeat(40));
        await expect(service.inspect(url)).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
        vi.advanceTimersByTime(30000);
        expect(service.getCachedInspection(url)).toBeNull();
        const result = await service.inspect(url);
        expect(service.getCachedInspection(inspect.mock.calls[0][0])).toBe(result);
        vi.advanceTimersByTime(86400000);
        expect(service.getCachedInspection(url)).toBeNull();
        expect(inspect).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
});
