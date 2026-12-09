// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import jquery from "jquery";
import { describe, expect, it, vi } from "vitest";
import manifest, { createJavBusAdapter } from "../../src/integrations/javbus/manifest.js";
import { createIntegrationRequestFacade } from "../../src/app/integration-registry.js";
import { parseJavBusMovieDetail, parseJavBusMovieRef } from "../../src/integrations/javbus/parser.js";
import { CacheService } from "../../src/services/cache-service.js";
import { ExternalUrlPolicy } from "../../src/services/external-url-policy.js";
import { HttpService } from "../../src/services/http-service.js";
import { JavBusHostAdapter } from "../../src/platform/hosts/javbus-host-adapter.js";

const fixture = readFileSync(join(import.meta.dirname, "../fixtures/integrations/javbus/detail.html"), "utf8");

it.each([
    ['<main class="container-fluid"><div class="row" id="layout"><div id="waterfall" class="masonry"></div></div></main>'],
    ['<main id="layout" class="container"><div class="row"><div class="masonry"></div></div></main>'],
])("finds the outer layout container around a JavBus list", (markup) => {
    document.body.innerHTML = '<nav class="container"></nav>' + markup;
    expect(new JavBusHostAdapter().getListLayoutContainer()).toBe(document.querySelector("#layout"));
});

describe("javbus normalized contract", () => {
    it("returns a MovieRef from the fixture", () => {
        document.documentElement.innerHTML = fixture;
        expect(parseJavBusMovieRef(jquery(window), "https://www.javbus.com/ABC-123")).toEqual({ carNum: "ABC-123", url: "https://www.javbus.com/ABC-123" });
    });

    it("normalizes remote detail and cover contracts", () => {
        expect(parseJavBusMovieDetail(fixture, "https://www.javbus.com/ABC-123")).toMatchObject({
            carNum: "ABC-123", title: "ABC-123 Fixture title", coverUrl: "https://www.javbus.com/covers/abc-123.jpg", providerId: "javbus",
            stills: [{ url: "https://image.mgstage.com/images/sample.jpg", thumbnail: "https://www.javbus.com/thumbs/sample.jpg" }],
        });
    });

    it("deduplicates concurrent detail and image consumers", async () => {
        const request = vi.fn(async options => ({ status: 200, data: fixture, finalUrl: options.url }));
        const http = new HttpService({ request }, new ExternalUrlPolicy(), { cache: new CacheService() });
        const adapter = createJavBusAdapter(createIntegrationRequestFacade(http, manifest));
        const [detail, images] = await Promise.all([
            adapter.getDetail({ carNum: "ABC-123" }), adapter.getImages({ carNum: "ABC-123" }),
        ]);
        expect(detail.title).toBe("ABC-123 Fixture title");
        expect(images).toEqual([{ url: "https://www.javbus.com/covers/abc-123.jpg", providerId: "javbus" }]);
        expect(request).toHaveBeenCalledOnce();
    });
});
