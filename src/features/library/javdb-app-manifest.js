// @ts-check
import { defineFeature } from "../../contracts/manifests.js";
import { PORT, SERVICE } from "../../contracts/tokens.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { observeDocumentElements } from "../../core/document-element-observer.js";
import { readOwnedMovieContext } from "../../core/movie-context.js";
import { mountEnhancementAction } from "../../ui/detail/enhancement-actions.js";
import { openAppLibrary, appLibraryStyles } from "./javdb-app-library.js";

export default defineFeature({
    id: "javdb-app", kind: "feature", disableable: false, sites: ["javdb", "javbus"], routes: [], startup: "eager",
    requires: [PORT.host, PORT.style, SERVICE.settings, SERVICE.movie, SERVICE.javdbApp, SERVICE.dialog, SERVICE.domUi],
    contributes: [], providesCommands: ["javdb-app.open"],
    activate(/** @type {any} */ deps, /** @type {any} */ runtime) {
        const host = deps[PORT.host], doc = /** @type {Document} */ (host.document);
        const service = deps[SERVICE.javdbApp], settings = deps[SERVICE.settings];
        const scope = /** @type {LifecycleScope} */ (runtime.scope);
        /** @type {LifecycleScope | undefined} */
        let entries;
        /** @type {LifecycleScope | undefined} */
        let dialogScope;
        /** @param {any} [initial] */
        const open = initial => {
            if (dialogScope && !dialogScope.disposed) return;
            dialogScope = openAppLibrary({ doc, service, owner: scope, dialog: deps[SERVICE.dialog],
                jquery: deps[SERVICE.domUi].jquery, movie: deps[SERVICE.movie], initial: Array.isArray(initial) ? null : initial });
        };
        scope.addCleanup(deps[PORT.style].register("jhs-app-library", appLibraryStyles));
        const configure = () => {
            entries?.dispose();
            if (!service.enabled) { dialogScope?.dispose(); return; }
            const active = entries = new LifecycleScope("javdb-app:entries");
            const release = scope.addCleanup(() => active.dispose());
            active.addCleanup(release);
            active.listen(doc, "click", event => {
                const id = /** @type {Element} */ (event.target)?.closest?.(".jhs-related-item [data-jhs-app-list]")?.getAttribute("data-jhs-app-list");
                if (id) open({ kind: "list", id });
            });
            /** @type {Map<Element, {button:HTMLButtonElement, child:LifecycleScope}>} */
            const mounted = new Map();
            const scan = () => {
                const targets = new Set(doc.querySelectorAll("[data-jhs-movie-code]"));
                if (host.detectRoute?.() === "detail") {
                    const slot = host.locateDetailSlots?.()?.summary || host.locateDetailRoot?.();
                    if (slot) targets.add(slot);
                }
                for (const [node, entry] of mounted) {
                    if (!targets.has(node) || !entry.button.isConnected) { entry.child.dispose(); mounted.delete(node); }
                }
                for (const node of targets) {
                    if (mounted.has(node)) continue;
                    const child = new LifecycleScope("javdb-app:action"), button = doc.createElement("button");
                    child.addCleanup(active.addCleanup(() => child.dispose()));
                    button.type = "button";
                    button.textContent = "App 片库";
                    button.className = "jhs-btn jhs-btn--secondary";
                    child.listen(button, "click", () => {
                        const context = readOwnedMovieContext(node);
                        const movieId = context ? context.movieId : doc.location.pathname.match(/^\/v\/([\w-]+)/)?.[1];
                        const carNum = context?.carNum || host.readMovieRef?.()?.carNum;
                        open({ kind: "home", movieId, carNum, root: node.closest("main") || node });
                    });
                    mountEnhancementAction(node, button, child);
                    mounted.set(node, { child, button });
                }
            };
            scan();
            observeDocumentElements(active, doc.body, scan);
        };
        scope.listen(settings, "settings.changed", event => {
            if (/** @type {CustomEvent} */ (event).detail?.names?.includes("enableJavDbApp")) configure();
        });
        configure();
        return { commands: { "javdb-app.open": open } };
    },
});
