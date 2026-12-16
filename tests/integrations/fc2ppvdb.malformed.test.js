// @vitest-environment jsdom
import { expect, it } from "vitest";
import { createFc2PpvDbAdapter } from "../../src/integrations/fc2ppvdb/manifest.js";
import { parseFc2PpvDbDetail } from "../../src/integrations/fc2ppvdb/parser.js";

it("rejects malformed FC2PPVDB HTML", () => {
    expect(() => parseFc2PpvDbDetail("<html></html>", "https://fc2cmadb.com/articles/12345")).toThrow(/malformed/);
});

it("rejects invalid identifiers before issuing a request", async () => {
    const adapter = createFc2PpvDbAdapter({ request: async () => { throw new Error("must not request"); } });
    await expect(adapter.getDetail({ carNum: "invalid" })).rejects.toThrow(/identifier/);
});

it.each(["{", "{}", '{"props":{"article":{"video_id":123,"title":"A","not_found":true}}}', '{"props":{"article":{"video_id":124,"title":"A"}}}', '{"props":{"article":{"video_id":123,"title":" "}}}'])("rejects invalid article %s", json => {
    expect(() => parseFc2PpvDbDetail('<script data-page="app">' + json + '</script>', "https://fc2cmadb.com/articles/123")).toThrow(TypeError);
});
