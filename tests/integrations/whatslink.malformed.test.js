import { expect, it, vi } from "vitest";
import { createWhatsLinkAdapter } from "../../src/integrations/whatslink/manifest.js";
import malformed from "../fixtures/integrations/whatslink/malformed.json";

it.each([malformed, {}, null, { ...malformed, error: "", screenshots: {} }])("does not cache invalid inspections", async data => {
    const request = vi.fn(async () => ({ data }));
    await expect(createWhatsLinkAdapter({ request }).inspect("magnet:?xt=urn:btih:" + "A".repeat(40))).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request.mock.calls[0][0].cacheAccept({ data })).toBe(false);
});
