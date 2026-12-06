// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import jquery from "jquery";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { FavoriteActressesController } from "../src/features/library/favorite-actresses-controller.js";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { BrowserStyleAdapter } from "../src/platform/browser/browser-style-adapter.js";

afterEach(() => {
    vi.unstubAllGlobals();
});

function createController({ html, url, actresses = [], add = vi.fn(async () => 1), remove = vi.fn(async () => true), detail = false, actressInfo, notifications, events }) {
    document.body.innerHTML = html;
    const scope = new LifecycleScope("library.favorite-actresses"), settings = new EventTarget();
    settings.value = { enableFavoriteActresses: "yes" };
    settings.snapshot = () => settings.value;
    const state = {
        getFavoriteActressList: vi.fn(async () => actresses),
        addFavoriteActressList: add,
        removeFavoriteActress: remove,
    };
    const $ = jquery;
    const controller = new FavoriteActressesController({
        document, location: new URL(url), hostAdapter: new JavDbHostAdapter(document, new URL(url)), jquery: $, state, settings, scope,
        diagnostics: { recordError: vi.fn() }, isDetailPage: detail,
        styles: new BrowserStyleAdapter(document), actressInfo, notifications, events,
    });
    return { controller, scope, settings, state, add, remove, $ };
}

describe("Library Feature favorite actresses", () => {
    const cast = '<a id="actress" title="Original" href="/actors/a">演员甲</a><i class="female"></i><a class="actor-male" href="/actors/b">演员乙</a>';
    const url = "https://javdb.com/v/test";

    it("collects and uncollects the linked actress, using the page token and updating the toggle in place", async () => {
        const actressInfo = { collect: vi.fn(async () => ({ success: true })), uncollect: vi.fn(async () => ({ success: true })) };
        const events = { emit: vi.fn() };
        const loaded = createController({ html: `<meta name="csrf-token" content="token">${cast}`, url, detail: true, actressInfo, events });
        await loaded.controller.highlightActress();
        expect(document.querySelectorAll(".jhs-actor-collect-btn")).toHaveLength(1);
        const button = document.querySelector(".jhs-actor-collect-btn"), anchor = document.querySelector("#actress");
        expect(button.getAttribute("aria-label")).toBe("收藏 演员甲");
        expect(button.getAttribute("aria-pressed")).toBe("false");
        button.click();
        await vi.waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("true"));
        expect(actressInfo.collect).toHaveBeenCalledWith("javdb", { actorId: "a", baseUrl: "https://javdb.com", csrfToken: "token" }, { scope: expect.any(LifecycleScope) });
        expect(loaded.add).toHaveBeenCalledWith([{ starId: "a", name: "演员甲" }]);
        expect(anchor.classList.contains("highlighted")).toBe(true);
        button.click();
        await vi.waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("false"));
        expect(actressInfo.uncollect).toHaveBeenCalledOnce();
        expect(loaded.remove).toHaveBeenCalledWith("a");
        expect(anchor.title).toBe("Original");
        expect(events.emit.mock.calls).toEqual([["actress-changed", { starId: "a" }], ["actress-changed", { starId: "a" }]]);
        loaded.controller.dispose();
        expect(button.isConnected).toBe(false);
    });

    it.each(["disable", "dispose"])("cleans up inline actions and discards late replies on %s", async action => {
        let finish;
        const actressInfo = { collect: vi.fn(() => new Promise(resolve => { finish = resolve; })) };
        const loaded = createController({ html: `<meta name="csrf-token" content="token">${cast}`, url, detail: true, actressInfo });
        await loaded.controller.highlightActress();
        const button = document.querySelector(".jhs-actor-collect-btn");
        button.click();
        if (action === "disable") {
            loaded.settings.value.enableFavoriteActresses = "no";
            await loaded.controller.highlightActress();
        } else loaded.controller.dispose();
        expect(button.isConnected).toBe(false);
        expect(actressInfo.collect.mock.lastCall[2].scope.signal.aborted).toBe(true);
        finish({ success: true });
        await Promise.resolve();
        button.click();
        expect(loaded.add).not.toHaveBeenCalled();
        expect(actressInfo.collect).toHaveBeenCalledOnce();
        loaded.controller.dispose();
    });

    it("asks the user to log in when the page token or the server session is missing", async () => {
        const actressInfo = { collect: vi.fn(async () => { throw Object.assign(new Error(), { code: "AUTH_REQUIRED" }); }) };
        const notifications = { error: vi.fn() };
        const loaded = createController({ html: cast, url, detail: true, actressInfo, notifications });
        await loaded.controller.highlightActress();
        const button = document.querySelector(".jhs-actor-collect-btn");
        button.click();
        expect(actressInfo.collect).not.toHaveBeenCalled();
        expect(notifications.error).toHaveBeenCalledWith("请先登录 JavDB 网页");
        document.body.insertAdjacentHTML("afterbegin", '<meta name="csrf-token" content="token">');
        button.click();
        await vi.waitFor(() => expect(notifications.error).toHaveBeenCalledTimes(2));
        expect(button.getAttribute("aria-pressed")).toBe("false");
        expect(loaded.add).not.toHaveBeenCalled();
        loaded.controller.dispose();
    });
    it("owns visible borders, updates committed settings and releases styles on disable and disposal", async () => {
        vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
        const loaded = createController({ html: '<a id="actor" class="actor-female" title="Original" href="/actors/a">演员甲</a><a class="highlighted" id="other">Other</a>', url: "https://javdb.com/v/test", actresses: [{ starId: "a" }], detail: true });
        loaded.controller.start();
        loaded.settings.value = { enableFavoriteActresses: "yes", highlightedTagNumber: 2, highlightedTagColor: "#ce2222" };
        await loaded.controller.highlightActress();
        const actor = document.querySelector("#actor");
        expect(getComputedStyle(actor).borderTopWidth).toBe("2px");
        expect(getComputedStyle(actor).borderTopStyle).toBe("solid");
        expect(getComputedStyle(document.querySelector("#other")).borderTopWidth).toBe("");
        loaded.settings.value = { enableFavoriteActresses: "yes", highlightedTagNumber: 3, highlightedTagColor: "#123456" };
        loaded.settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: ["highlightedTagNumber", "highlightedTagColor"] } }));
        await vi.waitFor(() => expect(getComputedStyle(actor).borderTopWidth).toBe("3px"));
        expect(getComputedStyle(actor).borderTopColor).toBe("rgb(18, 52, 86)");
        loaded.settings.value.enableFavoriteActresses = "no";
        await loaded.controller.highlightActress();
        expect(document.querySelector("#jhs-favorite-actresses-feature")).toBeNull();
        expect(actor.title).toBe("Original");
        expect(actor.classList.contains("jhs-favorite-actress-highlight")).toBe(false);
        loaded.settings.value.enableFavoriteActresses = "yes";
        await loaded.controller.highlightActress();
        expect(actor.classList.contains("highlighted")).toBe(true);
        loaded.scope.dispose();
        expect(document.querySelector("#jhs-favorite-actresses-feature")).toBeNull();
        expect(actor.title).toBe("Original");
    });

    it.each(["disable", "dispose", "refresh"])("rejects late favorite reads after %s", async (action) => {
        const loaded = createController({ html: '<a class="actor-female" href="/actors/a">演员甲</a>', url: "https://javdb.com/v/test", detail: true });
        let resolve;
        loaded.state.getFavoriteActressList.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        const pending = loaded.controller.highlightActress();
        if (action === "dispose") loaded.controller.dispose();
        else {
            if (action === "disable") loaded.settings.value.enableFavoriteActresses = "no";
            await loaded.controller.highlightActress();
        }
        resolve([{ starId: "a" }]);
        await pending;
        expect(document.querySelector(".jhs-favorite-actress-highlight")).toBeNull();
        loaded.controller.dispose();
    });

    it("highlights canonical modern actresses only and restores their original title", async () => {
        const loaded = createController({
            html: '<div class="panel-block"><strong>演员:</strong><a id="female" class="actor-female" title="Original" href="/actors/a/?locale=zh">演员甲</a><a id="male" class="actor-male" href="/actors/a">演员乙</a><a id="unknown" href="/actors/a">未知</a></div>',
            url: "https://javdb.com/v/test", actresses: [{ starId: "a" }], detail: true,
        });
        await loaded.controller.highlightActress();
        expect([...document.querySelectorAll(".highlighted")].map((node) => node.id)).toEqual(["female"]);
        loaded.controller.dispose();
        expect(document.querySelector("#female").getAttribute("title")).toBe("Original");
    });
    it("highlights saved actors and immediately clears its decoration when the setting changes", async () => {
        vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
        vi.stubGlobal("cancelIdleCallback", vi.fn());
        const loaded = createController({
            html: '<div><a id="actor" href="/actors/actor1">演员甲</a><i class="female"></i></div>',
            url: "https://javdb.com/v/fixture", actresses: [{ starId: "actor1" }], detail: true,
        });
        loaded.controller.start();
        await loaded.controller.highlightActress();
        expect(document.querySelector("#actor").classList.contains("highlighted")).toBe(true);
        expect(document.querySelector("#actor").getAttribute("title")).toContain("已收藏演员，前往设置调整高亮");

        loaded.settings.value = { enableFavoriteActresses: "no" };
        loaded.settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: ["enableFavoriteActresses"] } }));
        await vi.waitFor(() => expect(document.querySelector("#actor").classList.contains("highlighted")).toBe(false));
        expect(document.querySelector("#actor").hasAttribute("title")).toBe(false);
        loaded.scope.dispose();
    });

    it("adds and removes a JavDB actor using the injected state service and legacy event semantics", async () => {
        vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
        vi.stubGlobal("cancelIdleCallback", vi.fn());
        const loaded = createController({
            html: '<div class="actor-section-name">演员甲, Actor A</div><div class="section-meta">演员乙</div><span class="avatar" style="background-image:url(https://img.example/avatar.jpg)"></span><a id="button-collect-actor" href="/actors/actor1/collect">收藏</a><a id="button-uncollect-actor" href="/actors/actor1/uncollect">取消</a>',
            url: "https://javdb.com/actors/actor1",
        });
        loaded.controller.start();
        const changes = [];
        document.addEventListener("actress-state-changed", (event) => changes.push(event.detail.starId));

        document.querySelector("#button-collect-actor").dispatchEvent(new Event("click", { bubbles: true }));
        await vi.waitFor(() => expect(loaded.add).toHaveBeenCalledOnce());
        expect(loaded.add).toHaveBeenCalledWith([expect.objectContaining({
            starId: "actor1", name: "演员甲", allName: ["演员甲", "Actor A", "演员乙"],
            avatar: "https://img.example/avatar.jpg",
            actressType: "censored",
        })]);
        expect(changes).toEqual(["actor1"]);

        const uncollect = document.querySelector("#button-uncollect-actor");
        uncollect.dispatchEvent(new Event("click", { bubbles: true }));
        expect(loaded.remove).not.toHaveBeenCalled();
        uncollect.dispatchEvent(new CustomEvent("confirm:complete", { bubbles: true, detail: [false] }));
        expect(loaded.remove).not.toHaveBeenCalled();
        uncollect.dispatchEvent(new CustomEvent("confirm:complete", { bubbles: true, detail: [true] }));
        await vi.waitFor(() => expect(loaded.remove).toHaveBeenCalledWith("actor1"));
        expect(changes).toEqual(["actor1", "actor1"]);
        loaded.scope.dispose();
    });

    it("handles confirmed uncollect through delegated jQuery events and releases the listener", async () => {
        vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
        vi.stubGlobal("cancelIdleCallback", vi.fn());
        const loaded = createController({
            html: '<a id="button-uncollect-actor" href="/actors/actor2/uncollect">取消</a>',
            url: "https://javdb.com/actors/actor2",
        });
        loaded.controller.start();
        loaded.$("#button-uncollect-actor").trigger(loaded.$.Event("confirm:complete", { detail: [true] }));
        await vi.waitFor(() => expect(loaded.remove).toHaveBeenCalledOnce());
        loaded.scope.dispose();
        loaded.$("#button-uncollect-actor").trigger(loaded.$.Event("confirm:complete", { detail: [true] }));
        await Promise.resolve();
        expect(loaded.remove).toHaveBeenCalledOnce();
    });

    it("restores a replaced avatar and removes its owned placeholder on disposal", async () => {
        vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
        vi.stubGlobal("cancelIdleCallback", vi.fn());
        const loaded = createController({
            html: '<div class="section-columns"></div>',
            url: "https://javdb.com/actors/actor3",
            actresses: [{ starId: "actor3", avatar: "https://img.example/saved.jpg" }],
        });
        loaded.controller.start();
        await loaded.controller.replaceActressAvatar();
        const avatar = document.querySelector(".section-columns .avatar");
        expect(avatar.style.backgroundImage).toContain("saved.jpg");
        expect(document.querySelector(".jhs-favorite-actress-avatar")).not.toBeNull();
        loaded.scope.dispose();
        expect(document.querySelector(".jhs-favorite-actress-avatar")).toBeNull();
    });

    it.each(["host avatar", "created avatar"])("restores the %s immediately after uncollecting", async kind => {
        const html = kind === "host avatar" ? '<span class="avatar"></span>' : '<div class="section-columns"></div>';
        const loaded = createController({ html, url: "https://javdb.com/actors/actor3", actresses: [{ starId: "actor3", avatar: "https://img.example/favorite.jpg" }] });
        const nativeAvatar = document.querySelector(".avatar");
        if (nativeAvatar) nativeAvatar.style.backgroundImage = 'url("https://img.example/original.jpg")';
        await loaded.controller.replaceActressAvatar();
        expect(document.querySelector(".avatar").style.backgroundImage).toContain("favorite.jpg");
        loaded.state.getFavoriteActressList.mockResolvedValue([]);
        await loaded.controller.removeActorFromStorage("actor3");
        if (nativeAvatar) expect(nativeAvatar.style.backgroundImage).toContain("original.jpg");
        else expect(document.querySelector(".avatar")).toBeNull();
        expect(loaded.controller.avatarStyles.size).toBe(0);
        loaded.controller.dispose();
    });

    it("strips JHS badges and non-name meta tokens when collecting an actor via hostAdapter or fallback", async () => {
        const loaded = createController({
            html: '<div class="actor-section-name">演员甲(無碼)<span class="jhs-actress-state-container"><span class="jhs-badge">已收藏</span></span></div><div class="section-meta">10 影片</div><div class="section-meta">女優, 160cm, 别名乙</div><a id="button-collect-actor" href="/actors/actor9/collect">收藏</a>',
            url: "https://javdb.com/actors/actor9",
        });
        await loaded.controller.collectActor(document.querySelector("#button-collect-actor"));
        expect(loaded.add).toHaveBeenCalledWith([expect.objectContaining({
            starId: "actor9",
            name: "演员甲",
            allName: ["演员甲", "别名乙"],
            actressType: "uncensored",
        })]);

        loaded.add.mockClear();
        loaded.controller.hostAdapter = null;
        await loaded.controller.collectActor(document.querySelector("#button-collect-actor"));
        expect(loaded.add).toHaveBeenCalledWith([expect.objectContaining({
            starId: "actor9",
            name: "演员甲",
            allName: ["演员甲", "女優", "160cm", "别名乙"],
            actressType: "uncensored",
        })]);
        loaded.scope.dispose();
    });
});
