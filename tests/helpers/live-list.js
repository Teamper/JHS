import { ListController } from "../../src/features/list/list-controller.js";
import { ListPageService } from "../../src/features/list/list-page-service.js";
import { JavDbHostAdapter } from "../../src/platform/hosts/javdb-host-adapter.js";

export function createLiveList(window, jquery, scope, { settings = {}, carMap = new Map(), readTranslation } = {}) {
    const host = new JavDbHostAdapter(window.document, window.location), controllers = {};
    const settingsService = { snapshot: () => settings };
    const events = { on: () => () => {}, emit: async () => {} };
    const plugin = new ListPageService({ controllers, readTranslation, runtimeServices: { host, events, settings: settingsService } });
    const controller = new ListController({
        legacyPlugin: plugin, controllers, hostAdapter: host, scope, window, events, settings: settingsService, ui: { jquery },
        readFilterSources: async () => ({ settings, carMap, titleKeywords: [], activity: { entries: [] } }),
    });
    return { controller, plugin, host };
}
