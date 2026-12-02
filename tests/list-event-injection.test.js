import { afterEach, describe, expect, it, vi } from "vitest";
import { ListPageService } from "../src/features/list/list-page-service.js";
import { ListController } from "../src/features/list/list-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

describe("List Feature event ownership", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("starts list refresh listeners using the injected event service without a global bus", async () => {
        vi.stubGlobal("window", { isListPage: true });
        const cleanup = [], scope = { addCleanup: vi.fn(fn => cleanup.push(fn)) };
        const settings = { snapshot: () => ({ hoverBigImg: "no" }), addEventListener: vi.fn(), removeEventListener: vi.fn() };
        const events = { on: vi.fn(() => () => {}) };
        const list = new ListPageService({ runtimeServices: { scope: () => scope, settings, events } });

        await list.handle({ scope, featureOwnsStartup: true });

        expect(events.on.mock.calls.map(([name]) => name)).toEqual([
            "legacy-refresh", "blacklist-rules-changed", "filter-rules-changed", "settings-changed", "new-video-changed", "actress-changed", "car-state-changed",
        ]);
        expect(scope.addCleanup).toHaveBeenCalled();
    });

    it("reports a failed quick-filter refresh through the injected logger without a global logger", async () => {
        vi.stubGlobal("clog", undefined);
        const logger = { error: vi.fn() };
        const list = new ListPageService({ runtimeServices: { logger } });
        const failure = new Error("refresh failed");
        const scope = new LifecycleScope("list:refresh-error");
        const controller = new ListController({ legacyPlugin: list, controllers: list.controllers, hostAdapter: {}, scope, logger });
        vi.spyOn(controller.listRefreshController, "request").mockRejectedValue(failure);
        list.recordListPhase = vi.fn();

        list.setQuickFilter("favorite", { syncUi: false });
        await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith("列表筛选刷新失败", failure));
        scope.dispose();
    });
});
