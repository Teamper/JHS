import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import jqueryFactory from "jquery";
import { CommandRegistry } from "../src/app/command-registry.js";
import { DependencyContainer } from "../src/app/dependency-container.js";
import { FeatureRuntime } from "../src/app/feature-runtime.js";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { HistoryDialogController } from "../src/features/library/history-dialog-controller.js";
import library from "../src/features/library/manifest.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";

afterEach(() => vi.unstubAllGlobals());

describe("Library Feature history ownership", () => {
    function createRuntime({ disabled = ["BlacklistPlugin", "WantAndWatchedVideosPlugin", "FavoriteActressesPlugin", "FilterTitleKeywordPlugin"] } = {}) {
        const storage = { get: vi.fn(async () => []) }, state = { getActivityLog: vi.fn(), getOfflineHistory: vi.fn() }, profile = new EventTarget();
        const styleRelease = vi.fn(), styleRegistration = vi.fn(() => styleRelease), jquery = /** @type {any} */ (globalThis).$;
        const dialog = { open: vi.fn(() => 51), close: vi.fn() };
        const domUi = { jquery, confirm: vi.fn(), getDialogArea: vi.fn(() => ["800px", "700px"]), enhanceSelect: vi.fn(), setSelectValue: vi.fn(), loading: vi.fn(() => ({ close: vi.fn() })) };
        const runtime = new FeatureRuntime({
            container: new DependencyContainer()
                .register(PORT.host, {})
                .register(PORT.style, { register: styleRegistration })
                .register(SERVICE.http, {})
                .register(SERVICE.notifications, { ok: vi.fn(), info: vi.fn(), error: vi.fn() })
                .register(SERVICE.storage, storage)
                .register(SERVICE.state, state)
                .register(SERVICE.settings, { snapshot: () => ({}) })
                .register(SERVICE.movie, {})
                .register(SERVICE.actressInfo, {})
                .register(SERVICE.keywordRules, {})

                .register(SERVICE.domUi, domUi)
                .register(SERVICE.events, { emit: vi.fn(), on: vi.fn(() => () => {}) })
                .register(SERVICE.profile, profile)
                .register(SERVICE.dialog, dialog)
                .register(SERVICE.offline, { tasks: {} })
                .register(SERVICE.clipboard, { copyText: vi.fn() })
                .register(SERVICE.clog, { error: vi.fn(), warn: vi.fn() }),
            commands: new CommandRegistry(), diagnostics: new DiagnosticsService(), disabled, site: "javdb", route: "list",
        });
        runtime.register(library);
        return { runtime, storage, state, styleRegistration, styleRelease, dialog };
    }

    it("owns the History dialog, entry points, repository and cleanup", async () => {
        const dom = new JSDOM('<body><div class="navbar-end"></div><div class="navbar-search"></div></body>', { url: "https://javdb.com/" });
        vi.stubGlobal("window", dom.window);
        vi.stubGlobal("document", dom.window.document);
        vi.stubGlobal("$", jqueryFactory(dom.window));
        const { runtime, styleRegistration, styleRelease, dialog } = createRuntime();
        const feature = await runtime.activate("library");

        expect(styleRegistration).not.toHaveBeenCalledWith("jhs-library-history-feature", expect.any(String));
        expect(dom.window.document.querySelector("#historyBtn")).not.toBeNull();
        expect(dialog.open).not.toHaveBeenCalled();
        dom.window.document.querySelector("#historyBtn").click();
        await vi.waitFor(() => expect(dialog.open).toHaveBeenCalledOnce());
        expect(styleRegistration).toHaveBeenCalledWith("jhs-library-history-feature", expect.stringContaining(".jhs-history-layout"));
        expect(dialog.open.mock.calls[0][0]).toMatchObject({ title: "鉴定记录", shadeClose: true });

        feature.dispose();
        expect(dialog.close).toHaveBeenCalledOnce();
        expect(dom.window.document.querySelector("#historyBtn")).toBeNull();
        expect(styleRelease).toHaveBeenCalledOnce();
        dom.window.close();
    });

    it("drops a pending lazy History dialog load when the Feature is disposed", async () => {
        const dom = new JSDOM('<body><div class="navbar-end"></div><div class="navbar-search"></div></body>', { url: "https://javdb.com/" });
        vi.stubGlobal("window", dom.window);
        vi.stubGlobal("document", dom.window.document);
        vi.stubGlobal("$", jqueryFactory(dom.window));
        const { runtime, dialog } = createRuntime();
        const feature = await runtime.activate("library");

        dom.window.document.querySelector("#historyBtn").click();
        feature.dispose();
        await Promise.resolve();
        await Promise.resolve();

        expect(dialog.open).not.toHaveBeenCalled();
        expect(dom.window.document.querySelector(".layui-layer")).toBeNull();
        dom.window.close();
    });

    it("does not create the History UI when the stable Contribution ID is disabled", async () => {
        const dom = new JSDOM("<body></body>", { url: "https://javdb.com/" });
        vi.stubGlobal("window", dom.window);
        vi.stubGlobal("document", dom.window.document);
        vi.stubGlobal("$", jqueryFactory(dom.window));
        const { runtime, styleRegistration } = createRuntime({ disabled: ["HistoryPlugin", "BlacklistPlugin", "WantAndWatchedVideosPlugin", "FavoriteActressesPlugin", "FilterTitleKeywordPlugin"] });

        await runtime.activate("library");
        expect(styleRegistration).not.toHaveBeenCalledWith("jhs-library-history-feature", expect.any(String));
        expect(dom.window.document.querySelector("#historyBtn")).toBeNull();
        dom.window.close();
    });

    it("uses narrow offline provider methods and checkPendingSubmissionsBatch without touching registry.providers", async () => {
        const dom = new JSDOM('<body></body>', { url: "https://javdb.com/" });
        const $ = jqueryFactory(dom.window);
        const openSpy = vi.spyOn(dom.window, "open").mockImplementation(() => null);
        const notifications = { ok: vi.fn(), info: vi.fn(), error: vi.fn() };
        const records = [
            { id: "rec-pending", carNum: "ABC-001", providerId: "115", resource: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111", status: "pending", submissionOutcome: "unknown", createdAt: Date.now() },
            { id: "rec-done", carNum: "ABC-002", providerId: "123", resource: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222", status: "success", submissionOutcome: "submitted", createdAt: Date.now() },
        ];
        const registryAccess = vi.fn(() => { throw new Error("registry.providers should not be accessed"); });
        const offline = {
            hasProvider: vi.fn((providerId) => providerId === "115"),
            canOpenProvider: vi.fn((providerId) => providerId === "115"),
            openProvider: vi.fn(async () => "https://115.com/?tab=offline"),
            checkPendingSubmissionsBatch: vi.fn(async () => ({ confirmed: 1, failures: 2 })),
            checkPendingSubmission: vi.fn(async () => ({ found: true })),
            get registry() { return registryAccess(); },
        };
        const cloudState = { pan115: { enabled: true }, pan123: { enabled: true } };
        const dialog = {
            open: vi.fn((options) => {
                const shell = dom.window.document.createElement("div");
                shell.innerHTML = options.content;
                dom.window.document.body.appendChild(shell);
                options.success?.(shell, 1);
                return 1;
            }),
            close: vi.fn(),
        };
        const controller = new HistoryDialogController({
            document: dom.window.document,
            window: dom.window,
            jquery: $,
            domUi: { enhanceSelect: vi.fn(), setSelectValue: vi.fn(), refreshSelect: vi.fn(), loading: () => ({ close: vi.fn() }) },
            dialog,
            notifications,
            logger: { error: vi.fn(), warn: vi.fn() },
            clipboard: { copyText: vi.fn() },
            movie: { matchesProviderUrl: () => false, externalSiteOrigin: () => "" },
            settings: { snapshot: () => ({}) },
            state: { clearFinishedOfflineHistory: vi.fn() },
            repository: /** @type {any} */ ({
                list: vi.fn(async () => []),
                activity: vi.fn(async () => ({ entries: [] })),
                offline: vi.fn(async () => records),
            }),
            site: "javdb",
            getOfflineController: () => offline,
            offlineTasks: { refresh: vi.fn(async () => cloudState) },
        });
        controller.loadTableData = vi.fn(async () => {});

        controller.openHistory();
        await vi.waitFor(() => expect(controller.historyRoot).toBeTruthy());
        await controller.renderOfflineHistory();

        expect(registryAccess).not.toHaveBeenCalled();
        expect(offline.hasProvider).toHaveBeenCalledWith("115");
        expect(offline.hasProvider).toHaveBeenCalledWith("123");
        expect(offline.canOpenProvider).toHaveBeenCalledWith("115");
        expect(offline.canOpenProvider).toHaveBeenCalledWith("123");

        // Only provider "115" should get retry and open buttons
        expect(controller.historyRoot.find('.jhs-retry-offline[data-id="rec-pending"]')).toHaveLength(1);
        expect(controller.historyRoot.find('.jhs-open-offline[data-id="rec-pending"]')).toHaveLength(1);
        expect(controller.historyRoot.find('.jhs-retry-offline[data-id="rec-done"]')).toHaveLength(0);
        expect(controller.historyRoot.find('.jhs-open-offline[data-id="rec-done"]')).toHaveLength(0);

        controller.historyRoot.find('.jhs-open-offline[data-id="rec-pending"]').trigger("click");
        await vi.waitFor(() => expect(offline.openProvider).toHaveBeenCalledWith("115"));
        await vi.waitFor(() => expect(openSpy).toHaveBeenCalledWith("https://115.com/?tab=offline", "_blank", "noopener,noreferrer"));
        expect(registryAccess).not.toHaveBeenCalled();

        const verifyBtn = /** @type {HTMLButtonElement} */ (controller.historyRoot.find(".jhs-verify-offline")[0]);
        await controller.verifyPendingOffline(verifyBtn);
        expect(offline.checkPendingSubmissionsBatch).toHaveBeenCalledOnce();
        expect(offline.checkPendingSubmissionsBatch.mock.calls[0][0]).toEqual([records[0]]);
        expect(offline.checkPendingSubmissionsBatch.mock.calls[0][2]).toEqual({ cloudState });
        expect(offline.checkPendingSubmission).not.toHaveBeenCalled();
        expect(notifications.info).toHaveBeenCalledWith("已核验确认 1 项，2 项暂时无法核验");
        expect(registryAccess).not.toHaveBeenCalled();

        controller.dispose();
        dom.window.close();
    });
});
