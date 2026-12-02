// @vitest-environment jsdom
import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { SettingPlugin } from "../src/features/settings/settings-controller.js";
import { SettingsRegistry } from "../src/app/settings-registry.js";
import { registerDefaultSettings } from "../src/app/settings-catalog.js";

const $ = jquery;
afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture(route, compact = false) {
    vi.stubGlobal("storageManager", {});
    document.body.innerHTML = route === "list"
        ? '<div class="container-fluid"><div class="masonry"></div></div>'
        : '<div class="container-fluid"><h3>影片详情</h3><div id="mag-submit-show"></div></div>';
    delete window.isListPage;
    delete window.isDetailPage;
    const scope = new LifecycleScope("settings-nav-test");
    const profile = new window.EventTarget();
    let mode = compact ? "compact" : "regular";
    profile.current = () => mode;
    const host = { locateListRoot: () => document.querySelector(".masonry"), locateDetailRoot: () => document.querySelector("#mag-submit-show") };
    const settings = new window.EventTarget(), settingsRegistry = new SettingsRegistry();
    let snapshot = {};
    settings.snapshot = () => snapshot;
    registerDefaultSettings(settingsRegistry);
    const plugin = new SettingPlugin({ site: "javbus", route, runtimeServices: { host, settings, settingsRegistry }, jquery: $, utilities: {}, notifications: {}, logger: { lowZIndex: vi.fn(), warn: vi.fn() }, document, window });
    plugin.activateFeatureSurface(scope, profile);
    return { plugin, scope, profile, change(value) { mode = value; profile.dispatchEvent(new window.Event("profile.changed")); },
        disable(ids) { snapshot = { disabledPlugins: JSON.stringify(ids) }; settings.dispatchEvent(new window.CustomEvent("settings.changed", { detail: { names: ["disabledPlugins"] } })); } };
}

describe("JavBus settings navigation", () => {
    it("mounts on a list without legacy page flags or an inspection button", () => {
        const test = fixture("list");
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(1);
        expect(document.querySelector("#top-right-box").nextElementSibling?.classList.contains("masonry")).toBe(true);
        test.plugin.mountDesktopSettingNav();
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(1);
        test.change("compact");
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(0);
        test.change("regular");
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(1);
        test.scope.dispose();
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(0);
    });

    it("mounts once before the detail heading", () => {
        const test = fixture("detail");
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(1);
        expect(document.querySelector("h3").previousElementSibling?.classList.contains("jhs-setting-detail-anchor")).toBe(true);
        test.plugin.mountDesktopSettingNav();
        expect(document.querySelectorAll("#setting-btn")).toHaveLength(1);
        test.scope.dispose();
    });

    it("rebuilds an already open quick settings form when a contribution is disabled and re-enabled", async () => {
        const test = fixture("detail");
        const [surface] = test.plugin._desktopQuickSurfaces.values();
        await surface.open();
        const selector = '[data-jhs-setting="translateTitle"]';
        expect(surface.host.querySelector(selector)).not.toBeNull();
        test.disable(["translation.title"]);
        await vi.waitFor(() => expect(surface.host.querySelector(selector)).toBeNull());
        expect(surface.opened).toBe(true);
        test.disable([]);
        await vi.waitFor(() => expect(surface.host.querySelector(selector)).not.toBeNull());
        test.scope.dispose();
    });
});
