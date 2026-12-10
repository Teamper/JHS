// @ts-check
export const REVIEW_KEY = "filter_keyword_review", LEGACY_REVIEW_KEY = "review_filter_keyword";
let writeChain = Promise.resolve();

/** @param {...unknown} lists */
export function mergeReviewKeywords(...lists) {
    return [...new Set(lists.flatMap(list => Array.isArray(list) ? list.map(String) : []))];
}

/** Merge mistaken 6.5 writes with the canonical portable list under its write lock. */
/** @param {{get: (key: string) => Promise<unknown>, set: (key: string, value: unknown) => Promise<unknown>, remove?: (key: string) => Promise<unknown>}} storage @param {string} [keyword] @param {{coordinator?: {runExclusive: (operation: () => any) => Promise<any>}, alreadyLocked?: boolean}} [options] */
export function readReviewKeywords(storage, keyword, options = {}) {
    const write = async () => {
        const [current, legacy] = await Promise.all([storage.get(REVIEW_KEY), storage.get(LEGACY_REVIEW_KEY)]);
        const values = mergeReviewKeywords(current, legacy, keyword == null ? [] : [keyword]);
        if (JSON.stringify(current ?? []) !== JSON.stringify(values)) {
            await storage.set(REVIEW_KEY, values);
            if (JSON.stringify(await storage.get(REVIEW_KEY)) !== JSON.stringify(values)) throw new Error("评论关键词回读失败");
        }
        if (Array.isArray(legacy) && JSON.stringify(await storage.get(LEGACY_REVIEW_KEY)) === JSON.stringify(legacy)) await storage.remove?.(LEGACY_REVIEW_KEY);
        return values;
    };
    if (options.alreadyLocked) return write();
    const operation = writeChain.then(async () => {
        if (options.coordinator?.runExclusive) return options.coordinator.runExclusive(write);
        const locks = globalThis.navigator?.locks;
        return locks?.request ? await locks.request("jhs_keyword_lock", write) : await write();
    });
    writeChain = operation.then(() => {}, () => {});
    return operation;
}
