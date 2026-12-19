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
        let styleRegistered = false;
        /** @param {any} [initial] */
        const open = initial => {
            if (scope.disposed || (dialogScope && !dialogScope.disposed)) return;
            if (!styleRegistered) {
                const releaseStyle = deps[PORT.style].register("jhs-app-library", appLibraryStyles);
                scope.addCleanup(() => { styleRegistered = false; releaseStyle(); });
                styleRegistered = true;
            }
            dialogScope = openAppLibrary({ doc, service, owner: scope, dialog: deps[SERVICE.dialog],
                jquery: deps[SERVICE.domUi].jquery, movie: deps[SERVICE.movie], initial: Array.isArray(initial) ? null : initial });
        };
        const configure = () => {
            entries?.dispose();
            if (settings.snapshot().enableJavDbApp !== "yes" || !service.enabled) { dialogScope?.dispose(); return; }
            const active = entries = new LifecycleScope("javdb-app:entries");
            const release = scope.addCleanup(() => active.dispose());
            active.addCleanup(release);
            /** @type {Map<Element, {button:HTMLButtonElement, child:LifecycleScope}>} */
            const mounted = new Map();
            const detailSlot = () => host.detectRoute?.() === "detail"
                ? (host.locateDetailSlots?.()?.summary || host.locateDetailRoot?.() || null)
                : null;
            const scan = () => {
                const targets = new Set(doc.querySelectorAll("[data-jhs-movie-code]"));
                const slot = detailSlot();
                if (slot) targets.add(slot);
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
                        const owned = node.closest("[data-jhs-movie-code]");
                        const entityLinks = owned
                            ? [...owned.querySelectorAll(".jhs-fc2-actors a[href]")].map(link => ({ href: /** @type {HTMLAnchorElement} */ (link).href, name: link.textContent.trim() }))
                            : host.readDetailEntityLinks?.() ?? [];
                        open({ kind: "home", movieId, carNum, entityLinks });
                    });
                    mountEnhancementAction(node, button, child);
                    mounted.set(node, { child, button });
                }
            };
            /** @param {MutationRecord[]} records */
            const hasRelevantMutation = records => {
                for (const [node, entry] of mounted) {
                    if (!node.isConnected || !entry.button.isConnected) return true;
                }
                const slot = detailSlot();
                if (slot && !mounted.has(slot)) return true;
                return records.some(record => {
                    const target = record.target.nodeType === 1 ? /** @type {Element} */ (record.target).closest("[data-jhs-movie-code]") : null;
                    if (target && !mounted.has(target)) return true;
                    return [...record.addedNodes, ...record.removedNodes].some(node => {
                        if (node.nodeType !== 1) return false;
                        const element = /** @type {Element} */ (node);
                        return element.matches("[data-jhs-movie-code]") || Boolean(element.querySelector("[data-jhs-movie-code]"));
                    });
                });
            };
            scan();
            if (doc.body) observeDocumentElements(active, doc.body, scan, hasRelevantMutation);
        };
        scope.listen(settings, "settings.changed", event => {
            if (/** @type {CustomEvent} */ (event).detail?.names?.includes("enableJavDbApp")) configure();
        });
        configure();
        return { commands: { "javdb-app.open": open } };
    },
});
