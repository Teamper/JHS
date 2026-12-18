// @ts-check

import { defineFeature } from "../../contracts/manifests.js";
import { PORT, SERVICE } from "../../contracts/tokens.js";
import { ONE115_RENAME_STYLES } from "../../ui/detail/one115-rename-preview.js";
import { ONE115_SCRAPE_STYLES } from "../../ui/detail/one115-scrape-dialog.js";

export default defineFeature({
    id: "one-one-five", kind: "feature", disableable: true, sites: ["javdb", "javbus"], routes: ["list", "detail", "owned-detail"], startup: "idle",
    requires: [PORT.host, PORT.style, SERVICE.dialog, SERVICE.settings, SERVICE.events, SERVICE.offline, SERVICE.notifications, SERVICE.domUi],
    optionalRequires: [SERVICE.movieNfo, SERVICE.movieArtwork],
    contributionRoutes: ["list", "detail", "owned-detail"],
    contributes: ["external-bridge.115-match"], providesCommands: [],
    activate: async (/** @type {any} */ deps, /** @type {any} */ runtime) => {
        const id = "external-bridge.115-match";
        if (!runtime.enabledContributions.includes(id)) return { activeContributions: [] };
        const { OneOneFiveMatchController } = await import("./one-one-five-match-controller.js");
        /** @type {InstanceType<typeof OneOneFiveMatchController> | null} */ let controller = null;
        let releaseCompatibilityBean = () => {};
        try {
            runtime.scope.addCleanup(deps[PORT.style].register("jhs-115-rename-preview", ONE115_RENAME_STYLES));
            runtime.scope.addCleanup(deps[PORT.style].register("jhs-115-scrape-dialog", ONE115_SCRAPE_STYLES));
            controller = new OneOneFiveMatchController({
                document, window, route: runtime.route, host: deps[PORT.host], offline: deps[SERVICE.offline].api, match: deps[SERVICE.offline].match,
                movieNfo: deps[SERVICE.movieNfo], movieArtwork: deps[SERVICE.movieArtwork],
                settings: deps[SERVICE.settings], events: deps[SERVICE.events], dialog: deps[SERVICE.dialog],
                ui: deps[SERVICE.domUi], notifications: deps[SERVICE.notifications], scope: runtime.scope,
                diagnostics: runtime.diagnostics,
            });
            if (!controller.start()) throw new Error("115 matching controller did not start");
            runtime.scope.addCleanup(() => controller?.dispose());
            const release = runtime.registerCompatibilityBean?.("OneOneFiveMatchPlugin", controller);
            if (typeof release === "function") releaseCompatibilityBean = release;
            runtime.scope.addCleanup(() => releaseCompatibilityBean());
            return { activeContributions: [id] };
        } catch (error) {
            releaseCompatibilityBean();
            controller?.dispose();
            runtime.diagnostics.recordError({ source: "one-one-five-feature", featureId: "one-one-five", contributionId: id, message: error instanceof Error ? error.message : String(error) });
            return { activeContributions: [] };
        }
    },
});
