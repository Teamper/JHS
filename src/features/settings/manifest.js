// @ts-check
import { defineFeature } from "../../contracts/manifests.js";
import { PORT, SERVICE } from "../../contracts/tokens.js";
import { CommandPalette } from "../../ui/common/command-palette.js";
import { SettingsEntryController } from "./settings-entry-controller.js";
import { movieCommands } from "./movie-commands.js";

export default defineFeature({
        id: "settings-entry", kind: "system", disableable: false, sites: ["javdb", "javbus"], routes: [], startup: "eager", optionalRequires: [SERVICE.taskExecution, SERVICE.privacy],
        requires: [PORT.style, PORT.host, SERVICE.profile, SERVICE.dialog, SERVICE.storage, SERVICE.settings, SERVICE.settingsTools, SERVICE.keywordRules, SERVICE.http, SERVICE.offline, SERVICE.magnet, SERVICE.movie, SERVICE.state, SERVICE.translation, SERVICE.mediaLibrary, SERVICE.busImageLayout, SERVICE.events, SERVICE.domUi, SERVICE.clog, SERVICE.notifications, SERVICE.clipboard], contributes: ["settings.core"], providesCommands: ["command-palette.open"],
        activate: async (/** @type {any} */ deps, /** @type {any} */ runtime) => {
            const pageDocument = deps[PORT.host].document;
            const pageWindow = pageDocument.defaultView;
            const { SettingPlugin } = await import("./settings-controller.js");
            const adapter = new SettingPlugin({
                runtimeServices: {
                    ...deps[SERVICE.settingsTools], host: deps[PORT.host], diagnostics: runtime.diagnostics, profile: deps[SERVICE.profile],
                    dialog: deps[SERVICE.dialog], storage: deps[SERVICE.storage], settings: deps[SERVICE.settings], keywordRules: deps[SERVICE.keywordRules],
                    http: deps[SERVICE.http], offline: deps[SERVICE.offline].api, magnet: deps[SERVICE.magnet], movie: deps[SERVICE.movie],
                    state: deps[SERVICE.state], translation: deps[SERVICE.translation], mediaLibrary: deps[SERVICE.mediaLibrary], busImageLayout: deps[SERVICE.busImageLayout],
                    clipboard: deps[SERVICE.clipboard], scope: () => runtime.scope,
                },
                readListPage: () => runtime.getCapability?.("list.core"),
                readNewVideo: () => runtime.getCapability?.("discovery.new-video"),
                readTask: () => deps[SERVICE.taskExecution] ?? runtime.getCapability?.("discovery.scheduler"),
                readCoverButtons: () => runtime.getCapability?.("detail.cover-state-actions"),
                readExternalSites: () => runtime.getCapability?.("detail.external-sites"),
                readBlacklist: () => runtime.getCapability?.("library.blacklist"),
                jquery: deps[SERVICE.domUi].jquery, utilities: deps[SERVICE.domUi], notifications: deps[SERVICE.notifications],
                logger: deps[SERVICE.clog], events: deps[SERVICE.events], domUi: deps[SERVICE.domUi],
                document: pageDocument, window: pageWindow, site: runtime.site, route: runtime.route,
            });
            runtime.onCapabilityChanged("discovery.scheduler", () => adapter.renderTaskStatuses());
            runtime.provideCapability?.("settings.core", adapter);
            const release = runtime.registerCompatibilityBean?.("SettingPlugin", adapter);
            if (release) runtime.scope.addCleanup(release);
            try {
                const css = adapter.initEntryCss();
                if (css) runtime.scope.addCleanup(deps[PORT.style].register("jhs-settings-feature", css));
            } catch (error) {
                runtime.diagnostics.recordError({ source: "settings-entry", message: error instanceof Error ? error.message : String(error) });
                deps[SERVICE.clog].error?.("设置界面样式加载失败", error);
            }
            let fullStylesPromise = /** @type {Promise<void> | null} */ (null);
            adapter.fullSettingsStyleLoader = () => fullStylesPromise ??= (async () => {
                const css = adapter.initCss();
                runtime.scope.assertActive();
                if (css) runtime.scope.addCleanup(deps[PORT.style].register("jhs-full-settings-feature", css));
            })().catch(error => { fullStylesPromise = null; throw error; });
            const commandPalette = new CommandPalette({
                document: pageDocument,
                scope: runtime.scope,
                privacy: deps[SERVICE.privacy],
                lookup: query => movieCommands(query, {
                    site: runtime.site, origin: pageDocument.location.origin, state: deps[SERVICE.state],
                    open: url => deps[SERVICE.domUi].navigation.open(url, { newTab: true }),
                    history: runtime.isCommandAvailable("library.history.open")
                        ? code => runtime.executeCommand("library.history.open", { query: code }) : undefined,
                    active: () => !runtime.scope.disposed && !deps[SERVICE.privacy]?.masked,
                }),
                onError: (error) => {
                    runtime.diagnostics.recordError({ source: "command-palette", message: error instanceof Error ? error.message : String(error) });
                    deps[SERVICE.clog].error?.("命令执行失败", error);
                    deps[SERVICE.notifications].error?.("命令执行失败");
                },
                getCommands: () => {
                    const snapshot = deps[SERVICE.settings]?.snapshot?.() || {};
                    const isDark = snapshot.themeMode === "dark"
                        || (snapshot.themeMode === "auto" && pageDocument.documentElement?.getAttribute("data-jhs-theme") === "dark");
                    return [
                        {
                            id: "settings.open",
                            label: "打开完整设置",
                            group: "设置与外观",
                            hint: "完整配置中心",
                            keywords: ["设置", "settings", "preferences", "config", "完整设置"],
                            available: () => runtime.isCommandAvailable("settings.open"),
                            run: () => runtime.executeCommand("settings.open"),
                        },
                        {
                            id: "theme.toggle",
                            label: isDark ? "切换为浅色主题" : "切换为深色主题",
                            group: "设置与外观",
                            hint: isDark ? "当前：深色" : "当前：浅色",
                            keywords: ["主题", "浅色", "深色", "暗黑", "theme", "light", "dark", "toggle"],
                            available: () => typeof deps[SERVICE.settings]?.set === "function",
                            run: () => deps[SERVICE.settings].set("themeMode", isDark ? "light" : "dark"),
                        },
                        {
                            id: "library.history.open",
                            label: "打开鉴定记录",
                            group: "资料与统计",
                            hint: "记录与离线任务",
                            keywords: ["鉴定记录", "历史", "离线任务", "history", "records", "offline"],
                            available: () => runtime.isCommandAvailable("library.history.open"),
                            run: () => runtime.executeCommand("library.history.open"),
                        },
                        {
                            id: "stats.open",
                            label: "打开统计面板",
                            group: "资料与统计",
                            hint: "数据概览",
                            keywords: ["统计", "仪表盘", "stats", "statistics", "dashboard"],
                            available: () => runtime.isCommandAvailable("stats.open"),
                            run: () => runtime.executeCommand("stats.open"),
                        },
                        {
                            id: "javdb-app.open",
                            label: "打开 JavDB App 片库",
                            group: "浏览与隐私",
                            hint: "App 片库",
                            keywords: ["javdb", "app", "片库", "library", "javdb-app"],
                            available: () => runtime.isCommandAvailable("javdb-app.open") && snapshot.enableJavDbApp === "yes",
                            run: () => runtime.executeCommand("javdb-app.open"),
                        },
                        {
                            id: "privacy.toggle",
                            label: "切换隐私遮罩",
                            group: "浏览与隐私",
                            hint: "遮罩开关",
                            keywords: ["隐私", "遮罩", "模糊", "privacy", "mask", "blur", "toggle"],
                            available: () => runtime.isCommandAvailable("privacy.toggle"),
                            run: () => runtime.executeCommand("privacy.toggle"),
                        },
                        {
                            id: "logger.open",
                            label: "查看运行日志",
                            group: "诊断与调试",
                            hint: "控制台面板",
                            keywords: ["日志", "运行日志", "控制台", "log", "logger", "console"],
                            available: () => typeof deps[SERVICE.clog]?.openDialog === "function" || typeof deps[SERVICE.clog]?.show === "function",
                            run: () => (deps[SERVICE.clog].openDialog ? deps[SERVICE.clog].openDialog() : deps[SERVICE.clog].show?.()),
                        },
                        {
                            id: "diagnostics.copy-report",
                            label: "复制 Issue 诊断报告",
                            group: "诊断与调试",
                            hint: "Markdown 报告",
                            keywords: ["诊断", "报告", "issue", "diagnostics", "report", "copy", "复制"],
                            available: () => typeof deps[SERVICE.clipboard]?.copyIssueReport === "function",
                            run: () => deps[SERVICE.clipboard].copyIssueReport(),
                        },
                    ];
                },
            });
            commandPalette.bindShortcut();
            const controller = new SettingsEntryController({
                document: pageDocument, scope: runtime.scope,
                initializeSurface: () => adapter.activateFeatureSurface(runtime.scope, deps[SERVICE.profile]),
                executeCommand: (command) => runtime.executeCommand(command),
                closeQuickSettings: () => adapter.disposeQuickSettings(),
                lowZIndex: () => deps[SERVICE.clog].lowZIndex?.(),
                openCommandPalette: () => commandPalette.open(),
                onError: (error) => {
                    runtime.diagnostics.recordError({ source: "settings-entry", message: error instanceof Error ? error.message : String(error) });
                    deps[SERVICE.clog].error?.("设置中心打开失败", error);
                    deps[SERVICE.notifications].error?.("设置中心打开失败");
                },
            });
            controller.start();
            return {
                activeContributions: ["settings.core"],
                commands: { "command-palette.open": () => commandPalette.open() },
            };
        },
    });
