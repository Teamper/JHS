// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../src/app/command-registry.js";
import { DependencyContainer } from "../src/app/dependency-container.js";
import { FeatureRuntime } from "../src/app/feature-runtime.js";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import settingsEntry from "../src/features/settings/manifest.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import { CommandPalette } from "../src/ui/common/command-palette.js";

const cleanups = [];
afterEach(() => {
    while (cleanups.length) cleanups.pop()();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

function pressCtrlK(options = {}, target = document.body) {
    const event = new window.KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
    });
    target.dispatchEvent(event);
    return event;
}

describe("CommandPalette", () => {
    it("opens on Ctrl/Cmd+K, filters bilingual queries, navigates with keyboard and restores focus on Escape", async () => {
        const scope = new LifecycleScope("command-palette-test");
        cleanups.push(() => scope.dispose());
        const trigger = document.createElement("button");
        trigger.textContent = "Trigger";
        document.body.append(trigger);
        trigger.focus();

        const runSettings = vi.fn();
        const runTheme = vi.fn();
        const runHidden = vi.fn();
        const palette = new CommandPalette({
            document,
            scope,
            getCommands: () => [
                { id: "settings", label: "打开完整设置", group: "设置", keywords: ["settings", "preferences"], run: runSettings },
                { id: "theme", label: "切换为深色主题", group: "设置", keywords: ["theme", "dark", "mode"], run: runTheme },
                { id: "hidden", label: "隐藏命令", group: "隐藏", available: () => false, run: runHidden },
            ],
        });
        palette.bindShortcut();

        expect(pressCtrlK().defaultPrevented).toBe(true);
        expect(palette.isOpen()).toBe(true);
        expect(document.activeElement).toBe(palette.input);
        expect(palette.list.querySelectorAll("[data-command-index]")).toHaveLength(2);
        expect(palette.list.textContent).not.toContain("隐藏命令");

        palette.input.value = "dark";
        palette.input.dispatchEvent(new window.Event("input", { bubbles: true }));
        expect(palette.list.querySelectorAll("[data-command-index]")).toHaveLength(1);
        expect(palette.list.textContent).toContain("切换为深色主题");

        palette.input.value = "";
        palette.input.dispatchEvent(new window.Event("input", { bubbles: true }));
        palette.dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        expect(palette.activeIndex).toBe(1);

        palette.dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        expect(palette.isOpen()).toBe(false);
        expect(document.activeElement).toBe(trigger);

        pressCtrlK({ ctrlKey: false, metaKey: true });
        expect(palette.isOpen()).toBe(true);
        palette.dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        palette.dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        expect(palette.isOpen()).toBe(false);
        await vi.waitFor(() => expect(runTheme).toHaveBeenCalledOnce());
        expect(runSettings).not.toHaveBeenCalled();
    });

    it("does not intercept Ctrl/Cmd+K when editable controls or top-level overlays are active", () => {
        const scope = new LifecycleScope("command-palette-guards");
        cleanups.push(() => scope.dispose());
        const palette = new CommandPalette({
            document,
            scope,
            getCommands: () => [{ id: "a", label: "A", group: "G", run: vi.fn() }],
        });
        palette.bindShortcut();

        for (const html of ['<input>', '<textarea></textarea>', '<select><option>x</option></select>', '<div contenteditable="true" tabindex="0"></div>']) {
            document.body.insertAdjacentHTML("beforeend", html);
            const field = document.body.lastElementChild;
            field.focus();
            expect(pressCtrlK({}, field).defaultPrevented).toBe(false);
            expect(palette.isOpen()).toBe(false);
            field.remove();
        }

        const modal = document.createElement("div");
        modal.className = "layui-layer";
        document.body.append(modal);
        expect(pressCtrlK().defaultPrevented).toBe(false);
        expect(palette.isOpen()).toBe(false);
        modal.remove();

        expect(pressCtrlK().defaultPrevented).toBe(true);
        expect(palette.isOpen()).toBe(true);
    });

    it("wires settings-entry commands for settings, theme, history, stats, javdb-app, privacy, logger and issue report", async () => {
        vi.stubGlobal("document", document);
        const executeHandlers = new Map();
        const commands = new CommandRegistry();
        for (const [cmd, ownerId] of [
            ["settings.open", "settings"],
            ["library.history.open", "library"],
            ["stats.open", "stats"],
            ["javdb-app.open", "javdb-app"],
            ["privacy.toggle", "privacy"],
        ]) {
            commands.registerOwner(cmd, ownerId);
            const fn = vi.fn(async () => {});
            commands.registerHandler(cmd, fn, ownerId);
            executeHandlers.set(cmd, fn);
        }
        const settingsState = { themeMode: "light", enableJavDbApp: "yes" };
        const settings = {
            snapshot: () => ({ ...settingsState }),
            set: vi.fn(async (key, value) => { settingsState[key] = value; }),
        };
        const clog = { lowZIndex: vi.fn(), error: vi.fn(), openDialog: vi.fn() };
        const clipboard = { copyIssueReport: vi.fn(async () => true) };
        const runtime = new FeatureRuntime({
            container: new DependencyContainer()
                .register(PORT.style, { register: vi.fn(() => () => {}) })
                .register(PORT.host, { document })
                .register(SERVICE.profile, { current: () => "compact" })
                .register(SERVICE.settingsTools, { webdav: {}, cache: {}, resourceSettings: {}, settingsRegistry: {}, backup: {} })
                .register(SERVICE.dialog, {})
                .register(SERVICE.storage, {})
                .register(SERVICE.settings, settings)
                .register(SERVICE.http, {})
                .register(SERVICE.offline, { api: {} })
                .register(SERVICE.magnet, {})
                .register(SERVICE.movie, {})
                .register(SERVICE.state, {})
                .register(SERVICE.translation, {})
                .register(SERVICE.mediaLibrary, {})
                .register(SERVICE.busImageLayout, {})
                .register(SERVICE.clipboard, clipboard)
                .register(SERVICE.keywordRules, {})
                .register(SERVICE.events, {})
                .register(SERVICE.domUi, { jquery })
                .register(SERVICE.clog, clog)
                .register(SERVICE.notifications, { error: vi.fn() }),
            commands,
            diagnostics: new DiagnosticsService(),
            disabled: [],
            site: "javdb",
            route: "list",
        });
        runtime.register(settingsEntry);
        await runtime.start();
        const activation = await runtime.activate("settings-entry");
        cleanups.push(() => activation.dispose());

        pressCtrlK();
        const dialog = document.querySelector("dialog.jhs-command-palette");
        expect(dialog?.hasAttribute("open")).toBe(true);
        const items = [...dialog.querySelectorAll("[data-command-index]")].map(el => el.textContent);
        expect(items.some(t => t.includes("打开完整设置"))).toBe(true);
        expect(items.some(t => t.includes("切换为深色主题"))).toBe(true);
        expect(items.some(t => t.includes("打开鉴定记录"))).toBe(true);
        expect(items.some(t => t.includes("打开统计面板"))).toBe(true);
        expect(items.some(t => t.includes("打开 JavDB App 片库"))).toBe(true);
        expect(items.some(t => t.includes("切换隐私遮罩"))).toBe(true);
        expect(items.some(t => t.includes("查看运行日志"))).toBe(true);
        expect(items.some(t => t.includes("复制 Issue 诊断报告"))).toBe(true);

        const clickByText = (text) => {
            const btn = [...document.querySelectorAll("dialog.jhs-command-palette [data-command-index]")].find(el => el.textContent.includes(text));
            btn.click();
        };
        clickByText("切换为深色主题");
        await vi.waitFor(() => expect(settings.set).toHaveBeenCalledWith("themeMode", "dark"));

        pressCtrlK();
        clickByText("查看运行日志");
        await vi.waitFor(() => expect(clog.openDialog).toHaveBeenCalledOnce());

        pressCtrlK();
        clickByText("复制 Issue 诊断报告");
        await vi.waitFor(() => expect(clipboard.copyIssueReport).toHaveBeenCalledOnce());

        pressCtrlK();
        clickByText("打开完整设置");
        await vi.waitFor(() => expect(executeHandlers.get("settings.open")).toHaveBeenCalledOnce());
    });
});
