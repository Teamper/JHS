// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { ActressInfoController } from "../src/features/identity/actress-info-controller.js";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";

afterEach(() => vi.unstubAllGlobals());

function createController({ html, url, Host = JavDbHostAdapter, setting = "yes", lookup = vi.fn(async () => null), lookupAny = undefined, profileUrl = vi.fn(() => "https://profiles.example/actor"), state = undefined, logger }) {
    document.body.innerHTML = html;
    if (typeof globalThis.requestIdleCallback !== "function") vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    if (typeof globalThis.cancelIdleCallback !== "function") vi.stubGlobal("cancelIdleCallback", vi.fn());
    const settings = new EventTarget();
    settings.value = { enableLoadActressInfo: setting };
    settings.snapshot = () => settings.value;
    const scope = new LifecycleScope("identity.actress-info");
    const service = lookupAny ? { lookup, lookupAny, profileUrl } : { lookup, profileUrl };
    const diagnostics = { recordError: vi.fn() };
    const controller = new ActressInfoController({ document, location: new URL(url), hostAdapter: new Host(document, new URL(url)), service, settings, state, scope, diagnostics, logger });
    return { controller, scope, settings, service, diagnostics, lookup, lookupAny, profileUrl };
}

function changeSetting(settings, value) {
    settings.value = { enableLoadActressInfo: value };
    settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: ["enableLoadActressInfo"] } }));
}

describe("Actress info Feature", () => {
    it("renders modern actress links once and excludes male and unknown performers", async () => {
        const loaded = createController({
            html: '<div id="cast" class="panel-block"><strong>演員：</strong><a class="actor-female" href="/actors/a">演员甲</a><a class="actor-female" href="/actors/a">演员甲</a><a class="actor-male" href="/actors/b">演员乙</a><a href="/actors/c">未知</a></div>',
            url: "https://javdb.com/v/test",
        });
        await loaded.controller.mount();
        expect(document.querySelectorAll("#cast + .actress-info")).toHaveLength(1);
        expect(document.querySelector(".actress-info")?.textContent).toBe("演员甲：无此相关演员信息");
        expect(document.querySelector(".actress-info a")).toBeNull();
        loaded.controller.dispose();
    });

    it("renders a paginated JavBus actor by name when a JavDB starId matches", async () => {
        const { controller, lookup } = createController({
            Host: JavBusHostAdapter,
            html: '<div class="avatar-box"><div class="photo-info"><span class="pb10">演员甲</span></div></div><div class="masonry"></div>',
            url: "https://www.javbus.com/uncensored/star/a1/2",
            lookup: vi.fn(async () => ({ height: "160cm", url: "https://profiles.example/actor" })),
            state: {
                getFavoriteActressList: async () => [{
                    starId: "a1", name: "JavDB actor",
                    actressProfileVerifiedUrl: "https://ja.wikipedia.org/wiki/Other_actor",
                    actressProfile: { url: "https://ja.wikipedia.org/wiki/Other_actor", height: "172cm" },
                }],
                getBlacklist: async () => [{ starId: "a1", name: "Unrelated alias" }],
            },
        });
        expect(controller.hostAdapter.readActorProfile().starId).toBe("a1");
        await controller.mount();
        expect(lookup).toHaveBeenCalledExactlyOnceWith("演员甲", { scope: expect.any(LifecycleScope) });
        expect(document.querySelector(".photo-info .actress-info").textContent).toContain("160cm");
        controller.dispose();
    });

    it("bounds parallel JavBus detail lookups and stops when the cast panel is detached", async () => {
        const pending = [];
        const { controller, lookup } = createController({
            Host: JavBusHostAdapter,
            html: '<div class="row movie"><div class="info">' + [1, 2, 3, 4, 5].map(i => `<a href="/star/a${i}">出演者${i}</a>`).join("") + '</div></div><table id="magnet-table"></table>',
            url: "https://www.javbus.com/ABC-123",
            lookup: vi.fn(() => new Promise(resolve => pending.push(resolve))),
        });
        const mounting = controller.mount();
        await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(3));
        document.querySelector(".info").remove();
        pending.forEach(resolve => resolve(null));
        await mounting;
        expect(lookup).toHaveBeenCalledTimes(3);
        expect(controller.ownedNodes.size).toBe(0);
        controller.dispose();
    });
    it("renders detail tags as text and uses the existing actress panel position", async () => {
        const lookup = vi.fn(async () => ({
            url: "https://profiles.example/actor", birthday: "<img src=x>", age: "30", height: "160", weight: "45", threeSizeText: "B", braSize: "B70",
        }));
        const loaded = createController({
            html: '<div class="panel-block"><span>演员甲</span><i class="female"></i></div><div id="actor-heading"><strong>演员</strong></div>',
            url: "https://javdb.com/v/test", lookup,
        });
        loaded.controller.start();
        await vi.waitFor(() => expect(document.querySelector(".actress-info")).not.toBeNull());
        const block = document.querySelector("#actor-heading + .actress-info");
        expect(block?.classList.contains("panel-block")).toBe(true);
        expect(block?.querySelector("strong")?.textContent).toBe("演员甲：");
        expect(block?.querySelectorAll(".info-tag")).toHaveLength(3);
        expect(block?.querySelector(".info-tag")?.textContent).toBe("<img src=x> 30");
        expect(block?.querySelector("img")).toBeNull();
        expect(lookup).toHaveBeenCalledWith("演员甲", { scope: expect.any(LifecycleScope) });
        loaded.scope.dispose();
        expect(document.querySelector(".actress-info")).toBeNull();
    });

    it("renders the no-match state on an actor page without creating an unsafe link", async () => {
        const loaded = createController({
            html: '<div class="actor-section-name">演员甲, Actor A</div><div class="section-meta">演员乙</div>',
            url: "https://javdb.com/actors/actor1", lookup: vi.fn(async () => null),
        });
        await loaded.controller.mount();
        const info = document.querySelector(".actress-info");
        expect(info?.tagName).toBe("DIV");
        expect(info?.textContent).toBe("无此相关演员信息");
        expect(loaded.lookup).toHaveBeenCalledTimes(3);
        expect(loaded.profileUrl).not.toHaveBeenCalled();
        loaded.controller.dispose();
    });

    it("shows the actor-page empty state when a matched profile contains only blank fields", async () => {
        const loaded = createController({
            html: '<div class="actor-section-name">演员甲</div>',
            url: "https://javdb.com/actors/actor1",
            lookup: vi.fn(async () => ({ url: "https://profiles.example/actor", birthday: "", weight: "  " })),
        });
        await loaded.controller.mount();
        const info = document.querySelector(".actress-info");
        expect(info?.tagName).toBe("DIV");
        expect(info?.textContent).toBe("无此相关演员信息");
        loaded.controller.dispose();
    });

    it("cancels late lookups on OFF and remounts once when switched back ON", async () => {
        let resolveInfo;
        const pending = new Promise((resolve) => { resolveInfo = resolve; });
        const lookup = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({ url: "https://profiles.example/actor", birthday: "1990", age: "36", height: "160", weight: "45", threeSizeText: "B", braSize: "B70" });
        const loaded = createController({
            html: '<div class="panel-block"><span>演员甲</span><i class="female"></i></div><div><strong>演员</strong></div>',
            url: "https://javdb.com/v/test", lookup,
        });
        loaded.controller.start();
        await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce());
        const requestScope = lookup.mock.calls[0][1].scope;
        changeSetting(loaded.settings, "no");
        expect(requestScope.disposed).toBe(true);
        resolveInfo({ url: "https://profiles.example/actor", birthday: "1990", age: "36", height: "160", weight: "45", threeSizeText: "B", braSize: "B70" });
        await Promise.resolve();
        await Promise.resolve();
        expect(document.querySelector(".actress-info")).toBeNull();

        changeSetting(loaded.settings, "yes");
        await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(document.querySelector(".actress-info")).not.toBeNull());
        expect(lookup.mock.calls[1][1].scope).not.toBe(requestScope);
        loaded.scope.dispose();
    });

    it("starts only after its owning idle Feature activates and cleans its request on disposal", async () => {
        vi.stubGlobal("requestIdleCallback", undefined);
        const loaded = createController({ html: "", url: "https://javdb.com/" });
        loaded.controller.start();
        await vi.waitFor(() => expect(loaded.controller.mountScope).not.toBeNull());
        expect(loaded.lookup).not.toHaveBeenCalled();
        loaded.scope.dispose();
        expect(loaded.controller.mountScope).toBeNull();
    });

    it("prefers stored favorite actressProfile before querying lookupAny and rejects unsafe URLs", async () => {
        const lookupAny = vi.fn(async () => null);
        const state = {
            getFavoriteActressList: vi.fn(async () => [{
                starId: "a1",
                name: "Stored Fav",
                actressProfileVerifiedUrl: "https://ja.wikipedia.org/wiki/Stored_Fav",
                actressProfile: {
                    url: "https://ja.wikipedia.org/wiki/Stored_Fav",
                    birthday: "1995年1月2日",
                    age: "31岁",
                    height: "162cm",
                    weight: "46kg",
                    threeSizeText: "85 - 58 - 86",
                    braSize: "D",
                    matchedName: "Stored Fav",
                },
            }]),
            getBlacklist: vi.fn(async () => []),
        };
        const loaded = createController({
            html: '<div class="panel-block"><a class="actor-female" href="/actors/a1">DOM Name</a></div><div id="actor-heading"><strong>演员</strong></div>',
            url: "https://javdb.com/v/stored",
            lookupAny,
            state,
        });
        await loaded.controller.mount();
        expect(lookupAny).not.toHaveBeenCalled();
        const link = document.querySelector("#actor-heading + .actress-info a");
        expect(link?.getAttribute("href")).toBe("https://ja.wikipedia.org/wiki/Stored_Fav");
        expect(link?.textContent).toContain("162cm");
        loaded.controller.dispose();
    });

    it("queries lookupAny in [favorite, dom, blacklist] order, strips actor-page badges, and filters abort/not-found noise logs", async () => {
        const clogError = vi.fn();
        const lookupAny = vi.fn(async () => ({
            info: { url: "javascript:alert(1)", birthday: "1996年3月4日", age: "30岁", height: "160cm", weight: "", threeSizeText: "", braSize: "C" },
            matchedName: "Fav Name",
        }));
        const state = {
            getFavoriteActressList: vi.fn(async () => [{ starId: "actor1", name: "Fav Name", allName: ["Fav Alias"] }]),
            getBlacklist: vi.fn(async () => [{ starId: "actor1", name: "Black Name", allName: ["Black Alias"] }]),
        };
        const loaded = createController({
            html: '<div class="actor-section-name">DOM Name(無碼)<span class="jhs-badge">收藏</span></div><div class="section-meta">12 影片</div><div class="section-meta">女優, 160cm, DOM Alias</div>',
            url: "https://javdb.com/actors/actor1",
            lookupAny,
            state,
            logger: { error: clogError },
        });
        await loaded.controller.mount();
        expect(lookupAny).toHaveBeenCalledWith(["Fav Name", "Fav Alias", "DOM Name", "DOM Alias", "Black Name", "Black Alias"], { scope: expect.any(LifecycleScope) });
        const card = document.querySelector(".actress-info");
        expect(card?.getAttribute("href")).toBe("#");

        loaded.controller.logLookupError("x", { code: "NOT_FOUND" });
        loaded.controller.logLookupError("x", { name: "AbortError" });
        expect(clogError).not.toHaveBeenCalled();
        loaded.controller.logLookupError("x", new Error("unexpected parse error"));
        expect(clogError).toHaveBeenCalledOnce();
        loaded.controller.dispose();
    });
});
