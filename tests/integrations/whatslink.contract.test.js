import { expect, it, vi } from "vitest";
import { createWhatsLinkAdapter } from "../../src/integrations/whatslink/manifest.js";
import { parseMagnetInspection } from "../../src/integrations/whatslink/parser.js";
import data from "../fixtures/integrations/whatslink/inspection.json";

it("inspects anonymously and bounds immutable preview data", async () => {
    const request = vi.fn(async () => ({ data }));
    const url = "magnet:?xt=urn:btih:" + "A".repeat(40);
    const result = await createWhatsLinkAdapter({ request }).inspect(url);
    expect(result).toEqual({ name: "Sample", type: "magnet", fileType: "video", count: 1, sizeBytes: 1000000, screenshots: ["https://example.test/image.jpg"] });
    expect(Object.isFrozen(result) && Object.isFrozen(result.screenshots)).toBe(true);
    expect(request.mock.calls[0][0]).toMatchObject({ url: "https://whatslink.info/api/v1/link?url=" + encodeURIComponent(url), retryCount: 0, manualRedirects: true, requestOptions: { anonymous: true } });
    const many = parseMagnetInspection({ ...data, name: "a".repeat(301), screenshots: Array(20).fill(data.screenshots[0]) });
    expect(many.name).toHaveLength(300);
    expect(many.screenshots).toHaveLength(12);
    expect(parseMagnetInspection({ ...data, screenshots: [] }).screenshots).toEqual([]);
});
