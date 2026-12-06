import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it } from "vitest";
import { readListItem } from "../src/core/list-item-reader.js";
import { ListHostMarkupController } from "../src/features/list/list-host-markup-controller.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";

afterEach(() => { delete globalThis.$; });

function card(html) {
    const dom = new JSDOM(html), $ = jqueryFactory(dom.window);
    globalThis.$ = $;
    return $(dom.window.document.body).children().first();
}

describe("list item reader", () => {
    it("reads native recommendation links and rejects conflicting native numbers", () => {
        expect(readListItem(card('<a class="tile-item" href="/v/a"><span class="video-number">ABC-123</span><span class="video-title">标题</span></a>'))).toMatchObject({carNum:"ABC-123",url:"/v/a",stateEligibility:{eligible:true}});
        expect(readListItem(card('<a class="tile-item" href="/v/a"><span class="video-number">ABC-123</span><span class="video-number">ABC-124</span></a>')).stateEligibility.eligible).toBe(false);
    });
    it("reads JavDB-style cards and preserves explicit FC2 source", () => {
        const item = card('<div data-jhs-fc2-source="123av"><a href="/v/a" title="标题"><div class="video-title"><strong>fc2-123</strong> fallback</div><div class="meta">2026-08-24</div></a></div>');
        expect(readListItem(item)).toMatchObject({ carNum: "FC2-123", url: "/v/a", title: "标题", publishTime: "2026-08-24", fc2Source: "123av" });
    });
    it("requires both a JavDB work URL and consistent native card labels", () => {
        const label = href => readListItem(card(`<a href="${href}"><div class="video-title"><strong>BLACKEDRAW</strong> title</div></a>`));
        expect(label("/v/a2703")).toMatchObject({ carNum: "JAVDB-A2703", displayCarNum: "BLACKEDRAW", stateEligibility: { eligible: true } });
        for (const href of ["/search?q=BLACKEDRAW", "https://www.javbus.com/v/a2703"]) {
            expect(label(href)).toMatchObject({ carNum: "BLACKEDRAW", stateEligibility: { eligible: false, reason: "label-only" } });
        }
        const conflict = card('<a class="tile-item" href="/v/a2703"><span class="video-number">BLACKEDRAW</span><div class="video-title"><strong>VIXEN</strong> title</div></a>');
        expect(readListItem(conflict).stateEligibility).toEqual({ eligible: false, reason: "conflicting" });
    });

    it("reads JavBus-style date nodes", () => {
        const item = card('<div><a href="/ABC-123"><img title="Bus title"></a><date>ABC-123</date><date>2026-8-4</date></div>');
        expect(readListItem(item)).toMatchObject({ carNum: "ABC-123", title: "Bus title", publishTime: "2026-8-4", fc2Source: "fc2" });
    });

    it("keeps the real JavBus card identity readable after safe title normalization", () => {
        const dom = new JSDOM('<div class="item"><a class="movie-box" href="/REBD-1068"><img title="Fixture title"></a><div class="photo-info"><span>Fixture title<br><div class="item-tag">昨日新種</div><date>REBD-1068</date> / <date>2026-09-24</date></span></div></div>');
        const $ = jqueryFactory(dom.window);
        globalThis.$ = $;
        const item = $(dom.window.document.querySelector(".item"));
        new ListHostMarkupController({ hostAdapter: new JavBusHostAdapter(dom.window.document, dom.window.location) }).normalizeCards([item[0]]);

        expect(readListItem(item)).toMatchObject({ carNum: "REBD-1068", url: "/REBD-1068", publishTime: "2026-09-24" });
        expect(item.find(".item-tag").text()).toBe("昨日新種");
        dom.window.close();
    });

    it("preserves cards without an identity as ineligible references", () => expect(readListItem(card("<div></div>"))).toMatchObject({carNum:"",stateEligibility:{eligible:false,reason:"missing"}}));
});
