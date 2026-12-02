// @ts-check

/** Identify nodes that were already in the list before moving within the same mutation batch.
 * @param {MutationRecord[]} records @param {Element | null} root */
export function findReorderedListNodes(records, root) {
    const added = new Set(), moved = new Set();
    for (const record of records) {
        if (record.type !== "childList") continue;
        for (const node of record.removedNodes) {
            if (node.nodeType === 1 && !added.has(node) && root?.contains(node)) moved.add(node);
        }
        for (const node of record.addedNodes) if (node.nodeType === 1) added.add(node);
    }
    return moved;
}

/** Own debounced discovery of list cards added by host-page navigation. */
export class ListDomObserver {
    /** @param {{root: Element | null, itemSelector: string, scope: any, getRevision: () => string, isProcessed: (item: Element) => boolean, onRemoved: (nodes: NodeList | Node[]) => void, onAddedNodes: (count: number) => void, onAdded: (items: Element[], revision: string) => Promise<any> | any, onRetained?: (items: Element[]) => void, onError?: (error: unknown) => void, onMissingRoot?: () => void, delay?: number}} options */
    constructor(options) {
        this.root = options.root;
        this.itemSelector = options.itemSelector;
        this.scope = options.scope;
        this.getRevision = options.getRevision;
        this.isProcessed = options.isProcessed;
        this.onRemoved = options.onRemoved;
        this.onAddedNodes = options.onAddedNodes;
        this.onAdded = options.onAdded;
        this.onRetained = options.onRetained;
        this.onError = options.onError ?? (() => {});
        this.onMissingRoot = options.onMissingRoot ?? (() => {});
        this.delay = options.delay ?? 100;
        /** @type {Set<Element>} */ this.pendingItems = new Set();
        /** @type {MutationObserver | null} */ this.observer = null;
        /** @type {ReturnType<typeof setTimeout> | null} */ this.timer = null;
        this.disposed = false;
    }

    start() {
        this.scope.assertActive();
        if (this.disposed) throw new Error("List DOM observer is disposed");
        if (this.observer) return this.observer;
        if (!this.root) {
            this.onMissingRoot();
            return null;
        }
        this.observer = this.scope.observe(this.root, ((/** @type {MutationRecord[]} */ records) => this.handleMutations(records)), { childList: true, subtree: false });
        this.scope.addCleanup(() => this.dispose());
        return this.observer;
    }

    /** @param {MutationRecord[]} records */
    handleMutations(records) {
        if (this.disposed) return;
        const discovered = new Set();
        const moved = findReorderedListNodes(records, this.root);
        for (const record of records) {
            const removed = [...record.removedNodes].filter(node => node.nodeType === 1 && !moved.has(node));
            if (removed.length) this.onRemoved(removed);
            for (const node of record.addedNodes) {
                if (node.nodeType !== 1 || moved.has(node)) continue;
                const element = /** @type {Element} */ (node);
                element.matches(this.itemSelector) && discovered.add(element);
                element.querySelectorAll(this.itemSelector).forEach((/** @type {Element} */ item) => {
                    discovered.add(item);
                });
            }
        }
        const retained = /** @type {Element[]} */ ([]), added = /** @type {Element[]} */ ([]);
        for (const item of discovered) if (this.root?.contains(item)) (this.isProcessed(item) ? retained : added).push(item);
        if (retained.length) this.onRetained?.(retained);
        if (added.length) this.onAddedNodes(added.length);
        added.forEach(item => this.pendingItems.add(item));
        if (!this.pendingItems.size) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            if (this.disposed) return;
            const items = [ ...this.pendingItems ].filter((item) => item.isConnected && !this.isProcessed(item));
            this.pendingItems.clear();
            if (items.length) void Promise.resolve(this.onAdded(items, this.getRevision())).catch(this.onError);
        }, this.delay);
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.pendingItems.clear();
        if (this.observer) this.scope.releaseObserver(this.observer);
        this.observer = null;
    }
}
