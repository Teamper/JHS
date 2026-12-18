// @vitest-environment jsdom
import jquery from "jquery";
import { Fc2WorkspaceService } from "../src/features/detail/fc2-workspace-service.js";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../src/app/command-registry.js";
import { DependencyContainer } from "../src/app/dependency-container.js";
import { FeatureRuntime } from "../src/app/feature-runtime.js";
import { defineFeature } from "../src/contracts/manifests.js";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import fc2Workspace from "../src/features/detail/fc2-workspace-manifest.js";

describe("FC2 workspace Feature ownership", () => {
    it("resolves the FC2 service through its owner command during concurrent eager startup", async () => {
        const diagnostics = new DiagnosticsService();
        const styleRelease = vi.fn(), style = { register: vi.fn(() => styleRelease) };
        const movie = { id: "injected-movie-service" };
        const events = {};
        const logger = { warn: vi.fn(), error: vi.fn() };
        const container = new DependencyContainer()
            .register(PORT.style, style)
            .register(SERVICE.movie, movie)
            .register(SERVICE.magnet, {})
            .register(SERVICE.dialog, {})
            .register(SERVICE.account, {})
            .register(SERVICE.translation, {})
            .register(SERVICE.privacy, new EventTarget())
            .register(SERVICE.settings, {})
            .register(SERVICE.storage, {})
            .register(SERVICE.screenshot, {})
            .register(SERVICE.detailContent, { review: {}, related: {} })
            .register(SERVICE.keywordRules, {})
            .register(SERVICE.state, {})
            .register(SERVICE.events, events)
            .register(SERVICE.domUi, {})
            .register(SERVICE.clipboard, {})
            .register(SERVICE.notifications, {})
            .register(SERVICE.clog, logger);
        const commands = new CommandRegistry();
        const runtime = new FeatureRuntime({ container, commands, diagnostics, site: "javdb", route: "list" });

        /** @type {any} */ let consumedService = null;
        const consumer = defineFeature({
            id: "fc2-consumer-test", kind: "feature", disableable: true, sites: ["javdb"], routes: ["list"], startup: "eager",
            requires: [], contributes: [], providesCommands: ["test.fc2.consumer"],
            activate: async (_deps, api) => {
                consumedService = await api.executeCommand("detail.fc2.workspace");
                return { activeContributions: [], commands: { "test.fc2.consumer": () => consumedService } };
            },
        });
        runtime.register(fc2Workspace);
        runtime.register(consumer);

        await runtime.start();

        expect(consumedService).toBe(runtime.runtimeLookup.getBean("Fc2Plugin"));
        expect(consumedService.getRuntimeService("movie")).toBe(movie);
        expect(consumedService.getRuntimeService("events")).toBe(events);
        expect(consumedService.getRuntimeService("logger")).toBe(logger);
        expect(consumedService.managedByFeature).toBe(true);
        expect(style.register).toHaveBeenCalledOnce();
        expect(runtime.getActiveFeatureIds()).toEqual(["fc2-workspace", "fc2-consumer-test"]);

        expect(consumedService.runtimeServices.credential).toBeUndefined();

        const active = await runtime.activate("fc2-workspace");
        active.dispose();
        expect(styleRelease).toHaveBeenCalledOnce();
    });
});

it.each(["CF_BLOCKED", "NETWORK_ERROR", "AUTH_REQUIRED", "ABORTED"])("handles JavDB detail failure %s", async code => {
    vi.stubGlobal("$", jquery);
    const detail = vi.fn().mockRejectedValueOnce({ code }).mockResolvedValue({ title: "公开标题", stills: [] });
    const movie = { detail, images: vi.fn(), people: vi.fn() };
    const service = new Fc2WorkspaceService({ runtimeServices: { movie, logger: { error: vi.fn() } } });
    const render = vi.spyOn(service, "renderSummary").mockImplementation(() => {});
    const root = jquery('<main><div data-jhs-role="summary-content"></div></main>');
    const context = { root, carNum: "FC2-123", movieId: "9", isAlive: () => true, wantScope: { disposed: false } };
    try {
        await service.fetchAndRenderNativeDetail(context);
        if (code === "AUTH_REQUIRED" || code === "ABORTED") {
            expect(detail).toHaveBeenCalledOnce();
            expect(render).not.toHaveBeenCalled();
            if (code === "AUTH_REQUIRED") expect(root.text()).toContain("请先登录");
        } else {
            expect(detail.mock.calls.map(([ref]) => ref.providerId)).toEqual(["javdb", "fc2ppvdb"]);
            expect(render).toHaveBeenCalledWith(context, expect.objectContaining({ detailSource: "fc2ppvdb", detailFallbackReason: code }));
        }
    } finally {
        vi.unstubAllGlobals();
    }
});
