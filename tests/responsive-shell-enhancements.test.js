// @vitest-environment jsdom
import jqueryFactory from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { systemFeatureManifests } from "../src/features/system/catalog.js";

function findResponsiveShellManifest() {
    const manifest = systemFeatureManifests.find((item) => item.id === "responsive-shell");
    if (!manifest) throw new Error("responsive-shell manifest not found");
    return manifest;
}

function createShellDeps({ enableJavDbApp = "yes", selectedMovies = [], logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } } = {}) {
    const profile = Object.assign(new EventTarget(), { current: () => "desktop" });
    return {
        logger,
        deps: {
            [PORT.host]: {
                site: "javdb",
                detectRoute: () => "detail",
                locateDetailRoot: () => document.body,
            },
            [PORT.style]: { register: vi.fn(() => vi.fn()) },
            [SERVICE.clog]: logger,
            [SERVICE.domUi]: { jquery: jqueryFactory.fn ? jqueryFactory : jqueryFactory(window) },
            [SERVICE.notifications]: { ok: vi.fn(), info: vi.fn(), error: vi.fn() },
            [SERVICE.profile]: profile,
            [SERVICE.settings]: { snapshot: () => ({ enableJavDbApp, disabledPlugins: "[]" }) },
            [SERVICE.state]: { on: vi.fn(() => () => {}), getCarState: vi.fn(() => ({})) },
            [SERVICE.privacy]: { enabled: false },
            [SERVICE.movieSelection]: { values: () => selectedMovies },
        },
    };
}

afterEach(() => {
    document.body.innerHTML = "";
    delete window.isListPage;
});

describe("responsive-shell enhancement actions", () => {
    it("loads available enhancement actions without throwing or warning when list.get-page-actions is unavailable", async () => {
        document.body.innerHTML = `
            <div id="jhs-page-commandbar">
                <div class="jhs-commandbar__batch">
                    <div class="jhs-commandbar__menu"></div>
                </div>
                <div class="jhs-commandbar__right"></div>
            </div>
        `;
        const scope = new LifecycleScope("test:responsive-shell");
        const { deps, logger } = createShellDeps({ enableJavDbApp: "yes", selectedMovies: ["ABC-123"] });
        const availableCommands = new Set(["javdb-app.open", "selection.toggle", "library.rating.open"]);
        const executeCommand = vi.fn(async (command) => {
            if (command === "list.get-page-actions") {
                throw new Error("此功能已关闭或不适用于当前页面");
            }
            return [];
        });
        const runtime = {
            enabledContributions: ["responsive-shell.bottom-bar"],
            scope,
            diagnostics: { recordError: vi.fn() },
            getCapability: vi.fn(() => null),
            isCommandAvailable: vi.fn((command) => availableCommands.has(command)),
            isContributionEnabled: vi.fn(() => false),
            executeCommand,
        };

        const result = await findResponsiveShellManifest().activate(deps, runtime);
        expect(result.activeContributions).toEqual(["responsive-shell.bottom-bar"]);

        await vi.waitFor(() => {
            const buttons = [...document.querySelectorAll(".jhs-commandbar__batch [data-jhs-enhancement-action]")];
            expect(buttons.map((button) => ({ text: button.textContent, disabled: button.disabled }))).toEqual([
                { text: "JavDB App 片库", disabled: false },
                { text: "进入 / 退出选择", disabled: false },
                { text: "为所选影片评分", disabled: false },
            ]);
        });

        expect(executeCommand).not.toHaveBeenCalledWith("list.get-page-actions");
        expect(logger.warn).not.toHaveBeenCalled();
        expect(runtime.diagnostics.recordError).not.toHaveBeenCalled();

        result.dispose?.();
        scope.dispose();
    });

    it("preserves list.get-page-actions results without mutating them when the command is available", async () => {
        document.body.innerHTML = `
            <div id="jhs-page-commandbar">
                <div class="jhs-commandbar__batch">
                    <div class="jhs-commandbar__menu"></div>
                </div>
                <div class="jhs-commandbar__right"></div>
            </div>
        `;
        const scope = new LifecycleScope("test:responsive-shell-list");
        const { deps, logger } = createShellDeps({ enableJavDbApp: "no", selectedMovies: [] });
        const baseListActions = Object.freeze([{ id: "list-copy", label: "复制番号", group: "batch", enabled: true }]);
        const availableCommands = new Set(["list.get-page-actions", "selection.toggle", "translation.selection"]);
        const executeCommand = vi.fn(async (command) => {
            if (command === "list.get-page-actions") return baseListActions;
            return [];
        });
        const runtime = {
            enabledContributions: ["responsive-shell.bottom-bar"],
            scope,
            diagnostics: { recordError: vi.fn() },
            getCapability: vi.fn(() => null),
            isCommandAvailable: vi.fn((command) => availableCommands.has(command)),
            isContributionEnabled: vi.fn(() => false),
            executeCommand,
        };

        const result = await findResponsiveShellManifest().activate(deps, runtime);
        expect(result.activeContributions).toEqual(["responsive-shell.bottom-bar"]);

        await vi.waitFor(() => {
            const buttons = [...document.querySelectorAll(".jhs-commandbar__batch [data-jhs-enhancement-action]")];
            expect(buttons.map((button) => ({ text: button.textContent, disabled: button.disabled }))).toEqual([
                { text: "进入 / 退出选择", disabled: false },
                { text: "翻译所选影片", disabled: true },
            ]);
        });

        expect(executeCommand).toHaveBeenCalledWith("list.get-page-actions");
        expect(baseListActions).toHaveLength(1);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(runtime.diagnostics.recordError).not.toHaveBeenCalled();

        result.dispose?.();
        scope.dispose();
    });
});
