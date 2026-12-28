// @ts-check
import { ACTRESS_SCAN_LOCK } from "../../core/site-context.js";
import { debounce } from "../../core/timing.js";
import { bindStateUndo } from "./state-undo.js";

import { defineFeature } from "../../contracts/manifests.js";
import { PORT, SERVICE } from "../../contracts/tokens.js";

export default defineFeature({
    id: "library", kind: "feature", disableable: true, sites: ["javdb", "javbus"], routes: [], startup: "eager",
    requires: [PORT.host, PORT.style, SERVICE.http, SERVICE.storage, SERVICE.state, SERVICE.settings, SERVICE.movie, SERVICE.keywordRules, SERVICE.domUi, SERVICE.notifications, SERVICE.events, SERVICE.profile, SERVICE.dialog, SERVICE.clipboard, SERVICE.clog, SERVICE.offline, SERVICE.actressInfo],
    contributionAvailability: {
        "library.keyword-filter": { routes: ["list", "detail", "owned-detail"] },
        "library.state-actions": { sites: ["javdb"], routes: ["list"] },
        "library.blacklist": { routes: ["list"] },
    },
    contributes: ["library.history", "library.keyword-filter", "library.state-actions", "library.blacklist", "library.favorite-actresses"],
    providesCommands: ["library.history.open", "library.history.refresh", "library.blacklist.open", "library.blacklist.add", "library.blacklist.subject-info", "library.blacklist.parse", "library.blacklist.parse-and-save", "library.blacklist.scan-pages", "library.blacklist.reset-tooltip"],
    activate: async (/** @type {any} */ deps, /** @type {any} */ runtime) => {
        /** @param {string} id */ const needs = (id) => runtime.enabledContributions.includes(id);
        /** @type {any[]} */ const modules = await Promise.all([
            needs("library.history") ? import("./history-controller.js") : Promise.resolve(null),
            needs("library.history") ? import("./history-entry-controller.js") : Promise.resolve(null),
            needs("library.favorite-actresses") ? import("./favorite-actresses-controller.js") : Promise.resolve(null),
            needs("library.state-actions") ? import("./want-watch-import-controller.js") : Promise.resolve(null),
            needs("library.keyword-filter") ? import("./title-keyword-controller.js") : Promise.resolve(null),
            needs("library.blacklist") ? import("./blacklist-scan-controller.js") : Promise.resolve(null),
            needs("library.blacklist") ? import("./blacklist-workspace-controller.js") : Promise.resolve(null),
            needs("library.blacklist") ? import("./blacklist-entry-controller.js") : Promise.resolve(null),
            needs("library.blacklist") ? import("./blacklist-styles.js") : Promise.resolve(null),
        ]);
        const HistoryController = modules[0]?.HistoryController;
        const HistoryEntryController = modules[1]?.HistoryEntryController;
        const FavoriteActressesController = modules[2]?.FavoriteActressesController;
        const WantWatchImportController = modules[3]?.WantWatchImportController;
        const TitleKeywordController = modules[4]?.TitleKeywordController;
        const BlacklistScanController = modules[5]?.BlacklistScanController;
        const BlacklistWorkspaceController = modules[6]?.BlacklistWorkspaceController;
        const BlacklistEntryController = modules[7]?.BlacklistEntryController;
        const BLACKLIST_STYLES = modules[8]?.BLACKLIST_STYLES;
        const disposers = /** @type {Array<() => void>} */ ([]);
        /** @type {import("./history-dialog-controller.js").HistoryDialogController | null} */ let historyDialog = null;
        /** @type {Promise<import("./history-dialog-controller.js").HistoryDialogController | null> | null} */ let historyDialogPromise = null;
        /** @type {any} */ let historyController = null;
        /** @type {any} */ let blacklistWorkspace = null;
        /** @type {any} */ let blacklistEntry = null;
        let featureDisposed = false;
        const ensureHistoryDialog = () => {
            if (historyDialog) return Promise.resolve(historyDialog);
            if (historyDialogPromise) return historyDialogPromise;
            historyDialogPromise = Promise.all([
                import("./history-dialog-controller.js"), import("./history-styles.js"),
            ]).then(([{ HistoryDialogController }, { HISTORY_STYLES }]) => {
                if (featureDisposed || runtime.scope.disposed || !historyController) return null;
                const controller = new HistoryDialogController({
                    document, window, jquery: deps[SERVICE.domUi].jquery, domUi: deps[SERVICE.domUi],
                    dialog: deps[SERVICE.dialog], notifications: deps[SERVICE.notifications], logger: deps[SERVICE.clog],
                    clipboard: deps[SERVICE.clipboard], movie: deps[SERVICE.movie], settings: deps[SERVICE.settings],
                    state: deps[SERVICE.state], events: deps[SERVICE.events], repository: historyController.repository,
                    selectionModel: historyController.selectionModel, site: runtime.site,
                    getOfflineController: () => runtime.getCapability?.("external-bridge.offline"),
                    offlineTasks: deps[SERVICE.offline].tasks,
                    offlineService: deps[SERVICE.offline].api,
                    getListPage: () => runtime.getCapability?.("list.core"),
                    fc2WorkspaceAvailable: runtime.isContributionEnabled("fc2-workspace", "detail.fc2-owned", "Fc2Plugin"),
                    getFc2Workspace: () => runtime.executeCommand("detail.fc2.workspace"),
                    isAvailable: command => runtime.isCommandAvailable(command),
                    onRate: movies => runtime.executeCommand("library.rating.open", movies),
                    onLists: movies => runtime.executeCommand("library.lists.open", movies),
                });
                if (featureDisposed) {
                    controller.dispose();
                    return null;
                }
                try {
                    runtime.scope.addCleanup(deps[PORT.style].register("jhs-library-history-feature", HISTORY_STYLES));
                } catch (error) {
                    runtime.diagnostics.recordError({
                        source: "history-feature", featureId: "library", contributionId: "library.history",
                        message: error instanceof Error ? error.message : String(error),
                    });
                }
                historyDialog = controller;
                return controller;
            }).finally(() => { historyDialogPromise = null; });
            return historyDialogPromise;
        };
        if (runtime.enabledContributions.includes("library.history")) {
            bindStateUndo(deps[PORT.host].document, deps[SERVICE.events], deps[SERVICE.state], deps[SERVICE.notifications], runtime.scope);
            historyController = new HistoryController({ state: deps[SERVICE.state] });
            runtime.inspect?.("history", { repository: historyController.repository, get dialog() { return historyDialog; } });
            const historyLookup = runtime.registerCompatibilityBean?.("HistoryPlugin", {
                openHistory: () => runtime.executeCommand("library.history.open"),
                get controller() { return historyDialog; },
            });
            if (historyLookup) runtime.scope.addCleanup(historyLookup);
            const entry = new HistoryEntryController({
                document, window, jquery: /** @type {any} */ (globalThis).$, profile: deps[SERVICE.profile],
                site: runtime.site, openHistory: () => runtime.executeCommand("library.history.open"), scope: runtime.scope,
                onError: /** @type {(error: unknown) => void} */ ((error) => runtime.diagnostics.recordError({
                    source: "history-entry-feature", featureId: "library", contributionId: "library.history",
                    message: error instanceof Error ? error.message : String(error),
                })),
            });
            entry.start();
            runtime.scope.listen(document, "jhs-feature-availability-changed", () => historyDialog?.syncEnhancementAvailability());
            disposers.push(() => {
                featureDisposed = true;
                entry.dispose();
                historyDialog?.dispose();
                historyDialog = null;
                historyController?.dispose();
                historyController = null;
            });
        }
        if (runtime.enabledContributions.includes("library.state-actions")) {
            const controller = new WantWatchImportController({
                document, window, href: location.href, hostAdapter: deps[PORT.host], http: deps[SERVICE.http], state: deps[SERVICE.state],
                ui: deps[SERVICE.domUi], notifications: deps[SERVICE.notifications], diagnostics: runtime.diagnostics, scope: runtime.scope,
            });
            controller.start();
        }
        if (runtime.enabledContributions.includes("library.favorite-actresses")) {
            const controller = new FavoriteActressesController({
                document, location, hostAdapter: deps[PORT.host], jquery: /** @type {any} */ (globalThis).$,
                state: deps[SERVICE.state], settings: deps[SERVICE.settings],
                styles: deps[PORT.style], events: deps[SERVICE.events],
                actressInfo: deps[SERVICE.actressInfo], notifications: deps[SERVICE.notifications],
                scope: runtime.scope, diagnostics: runtime.diagnostics, logger: deps[SERVICE.clog], isDetailPage: runtime.route === "detail",
            });
            controller.start();
        }
        if (runtime.enabledContributions.includes("library.keyword-filter")) {
            const controller = new TitleKeywordController({
                document, window, host: deps[PORT.host], route: runtime.route,
                settings: deps[SERVICE.settings], saveKeyword: (/** @type {string} */ keyword) => deps[SERVICE.keywordRules].saveTitleKeywords(keyword),
                events: deps[SERVICE.events], ui: deps[SERVICE.domUi], notifications: deps[SERVICE.notifications], scope: runtime.scope, diagnostics: runtime.diagnostics,
            });
            if (controller.start()) disposers.push(() => controller.dispose());
        }
        const activeContributions = [...runtime.enabledContributions];
        if (runtime.enabledContributions.includes("library.blacklist")) {
            let stylesReady = true;
            try {
                runtime.scope.addCleanup(deps[PORT.style].register("jhs-library-blacklist-feature", BLACKLIST_STYLES));
            } catch (error) {
                activeContributions.splice(activeContributions.indexOf("library.blacklist"), 1);
                stylesReady = false;
                runtime.diagnostics.recordError({ source: "library-feature", featureId: "library", contributionId: "library.blacklist", message: error instanceof Error ? error.message : String(error) });
            }
            const task = runtime.isContributionEnabled?.("scheduler", "discovery.scheduler", "TaskPlugin") ? {
                singleTaskKey: ACTRESS_SCAN_LOCK,
                lastCheckBlacklistTimeKey: "jhs_time_checkBlacklist",
                activate: () => runtime.executeCommand("scheduler.service"),
                current: () => runtime.getCapability?.("discovery.scheduler"),
            } : null;
            if (stylesReady) {
                const jquery = deps[SERVICE.domUi].jquery;
                const getSubjectInfo = () => deps[PORT.host].getBlacklistSubjectInfo();
                const entryController = new BlacklistEntryController({
                    document, window, location: window.location, jquery, site: runtime.site, state: deps[SERVICE.state], http: deps[SERVICE.http],
                    ui: deps[SERVICE.domUi], notifications: deps[SERVICE.notifications], logger: deps[SERVICE.clog],
                    scope: runtime.scope, getSubjectInfo, settings: deps[SERVICE.settings], dialog: deps[SERVICE.dialog],
                    parsePage: /** @type {(page: any, name: string, starId: string, site: string) => any} */ ((page, name, starId, site) => deps[PORT.host].parseBlacklistFilterPage(page, name, starId, site)),
                });
                blacklistEntry = entryController;
                const controller = new BlacklistScanController({
                    backgroundWork: runtime.backgroundWork,
                    state: deps[SERVICE.state], http: deps[SERVICE.http], settings: deps[SERVICE.settings], movie: deps[SERVICE.movie], scope: runtime.scope,
                    parsePage: /** @type {(html: string, item: any, site: string) => any} */ ((html, item, site) => entryController.parseBlacklistFilterInfo(
                        item.name, item.starId, jquery(new window.DOMParser().parseFromString(html, "text/html")), site,
                    )),
                });
                runtime.provideCapability?.("library.blacklist-scan", controller);
                runtime.scope.addCleanup(() => controller.dispose());
                blacklistWorkspace = new BlacklistWorkspaceController({
                    document, window, jquery: deps[SERVICE.domUi].jquery, site: runtime.site,
                    state: deps[SERVICE.state], settings: deps[SERVICE.settings], storage: deps[SERVICE.storage],
                    events: deps[SERVICE.events], dialog: deps[SERVICE.dialog], ui: deps[SERVICE.domUi],
                    notifications: deps[SERVICE.notifications], logger: deps[SERVICE.clog], scope: runtime.scope,
                    debounce,
                    task, openSettings: () => runtime.executeCommand("settings.open", "task-panel"),
                });
                runtime.provideCapability?.("library.blacklist", blacklistWorkspace);
                const blacklistLookup = runtime.registerCompatibilityBean?.("BlacklistPlugin", {
                    openBlacklistDialog: () => runtime.executeCommand("library.blacklist.open"),
                    addBlacklist: (/** @type {Event} */ event) => runtime.executeCommand("library.blacklist.add", event),
                });
                if (blacklistLookup) runtime.scope.addCleanup(blacklistLookup);
                runtime.scope.addCleanup(() => {
                    blacklistWorkspace?.dispose();
                    blacklistEntry?.dispose();
                });
            }
        }
        return {
            activeContributions,
            commands: {
                "library.history.open": async (/** @type {string | {query: string}} */ filter) => (await ensureHistoryDialog())?.openHistory(filter),
                "library.history.refresh": () => historyDialog?.tableObj ? historyDialog.refresh() : undefined,
                "library.blacklist.open": () => blacklistWorkspace?.openBlacklistDialog() ?? undefined,
                /** @param {any} event */
                "library.blacklist.add": (event) => blacklistEntry?.addBlacklist(event),
                "library.blacklist.subject-info": () => deps[PORT.host].getBlacklistSubjectInfo(),
                /** @param {any} page @param {string} name @param {string} starId @param {string} site */
                "library.blacklist.parse": (page, name, starId, site) => deps[PORT.host].parseBlacklistFilterPage(page, name, starId, site),
                /** @param {any} page @param {string} name @param {string} starId @param {string} site */
                "library.blacklist.parse-and-save": async (page, name, starId, site) => {
                    const parsed = deps[PORT.host].parseBlacklistFilterPage(page, name, starId, site);
                    await deps[SERVICE.state].batchSaveBlacklistCarList(parsed.records);
                    return { nextPageLink: parsed.nextPageLink, lastPublishTime: parsed.lastPublishTime, recordCount: parsed.recordCount };
                },
                /** @param {string} name @param {string} starId @param {any} page @param {string} [site] */
                "library.blacklist.scan-pages": (name, starId, page, site) => blacklistEntry?.filterActorVideo(name, starId, page, site),
                "library.blacklist.reset-tooltip": () => blacklistWorkspace?.resetBtnTip(),
            },
            dispose: () => disposers.reverse().forEach((dispose) => dispose()),
        };
    },
});
