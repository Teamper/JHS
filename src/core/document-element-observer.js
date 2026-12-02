// @ts-check

/** @typedef {{refresh: () => void, affects?: (records: MutationRecord[]) => boolean}} Subscription */
/** @typedef {{observer: MutationObserver, subscriptions: Set<Subscription>, pending: Set<Subscription>, frame: number | null}} Watch */
/** @type {WeakMap<HTMLElement, Watch>} */
const watches = new WeakMap();

/** Share one child-list observer and one refresh per subscriber per frame.
 * @param {import("./lifecycle-scope.js").LifecycleScope} scope @param {HTMLElement} root @param {() => void} refresh
 * @param {(records: MutationRecord[]) => boolean} [affects] */
export function observeDocumentElements(scope, root, refresh, affects) {
    scope.assertActive();
    const view = root.ownerDocument.defaultView;
    let watch = watches.get(root);
    if (!watch) {
        /** @type {Set<Subscription>} */ const subscriptions = new Set(), pending = new Set();
        /** @type {Watch} */ const shared = { subscriptions, pending, frame: null, observer: new MutationObserver(records => {
            if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1))) return;
            for (const entry of subscriptions) if (!pending.has(entry) && (!entry.affects || entry.affects(records))) pending.add(entry);
            if (!pending.size || shared.frame !== null) return;
            const flush = () => {
                shared.frame = null;
                const batch = [...pending];
                pending.clear();
                for (const entry of batch) if (subscriptions.has(entry)) {
                    try { entry.refresh(); }
                    catch (error) { queueMicrotask(() => { throw error; }); }
                }
            };
            if (view?.requestAnimationFrame) shared.frame = view.requestAnimationFrame(flush);
            else { shared.frame = 0; queueMicrotask(flush); }
        }) };
        shared.observer.observe(root, { childList: true, subtree: true });
        watches.set(root, watch = shared);
    }
    const entry = { refresh, affects }, owned = watch;
    owned.subscriptions.add(entry);
    scope.ownObserver({ disconnect() {
        owned.subscriptions.delete(entry);
        owned.pending.delete(entry);
        if (owned.subscriptions.size) return;
        owned.observer.disconnect();
        if (owned.frame !== null) view?.cancelAnimationFrame?.(owned.frame);
        watches.delete(root);
    } });
}
