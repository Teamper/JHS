import { afterEach, describe, expect, it, vi } from "vitest";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { applyImageMode, applyLayoutFromSettings } from "../src/services/layout-settings-service.js";

afterEach(() => vi.unstubAllGlobals());

it("applies a JavDB cover proportion and restores the default on reset", async () => {
    const dom = new JSDOM("<main></main>", { url: "https://javdb.com/v/movie" });
    const root = dom.window.document.querySelector("main");
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("$", jqueryFactory(dom.window));
    const hostAdapter = { site: "javdb", locateDetailRoot: () => root };
    await applyLayoutFromSettings({ detailCoverRatio: "wide-cover" }, { hostAdapter });
    expect(root.style.getPropertyValue("--jhs-detail-cover-ratio")).toBe("1.5fr");
    expect(root.hasAttribute("data-jhs-detail-cover-ratio")).toBe(true);
    await applyLayoutFromSettings({ detailCoverRatio: "auto" }, { hostAdapter });
    expect(root.style.getPropertyValue("--jhs-detail-cover-ratio")).toBe("");
    expect(root.hasAttribute("data-jhs-detail-cover-ratio")).toBe(false);
    await applyLayoutFromSettings({ detailCoverRatio: "wide-info" }, { hostAdapter: { ...hostAdapter, site: "javbus" } });
    expect(root.hasAttribute("data-jhs-detail-cover-ratio")).toBe(false);
    dom.window.close();
});

describe("6.5.1 FC2 cover position", () => {
    it.each([
        ["https://javdb.com/tags/fc2?c10=1&jhs_source=123av", "50% 50% !important"],
        ["https://javdb.com/tags/fc2?c10=1", "100% 50% !important"],
        ["https://javdb.com/search_advanced?type=3", "100% 50% !important"],
    ])("uses the native category route to position vertical covers: %s", async (url, position) => {
        const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url });
        vi.stubGlobal("window", dom.window);
        vi.stubGlobal("$", jqueryFactory(dom.window));
        await applyImageMode(null, "yes");
        expect(dom.window.document.querySelector("#verticalImgStyle")?.textContent).toContain(`object-position: ${position};`);
        dom.window.close();
    });
});
