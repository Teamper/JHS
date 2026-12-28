// @ts-check

import { classifyJavDbPage } from "../../core/site-context.js";

export const LIST_SORT_LABELS = Object.freeze({ default: "默认", rateCount: "评价人数", score: "站点评分", date: "时间" });

/** Support JavDB's combined "4.2分, 由123人评价" and separate value/count fields.
 * @param {Element} card */
function readSiteRating(card) {
    const node = card.querySelector(".score"), text = node?.textContent?.trim() || "";
    const count = node?.querySelector(".count");
    const countText = (count?.textContent || text).replaceAll(",", "").trim();
    const rawCount = card.getAttribute("data-jhs-rate-count") || countText.match(/(\d+)\s*人/u)?.[1] || (count && /^\d+$/u.test(countText) ? countText : "");
    const value = node?.querySelector(".value")?.textContent || (!count ? text : "");
    const score = Number(value.match(/^\s*(\d+(?:\.\d+)?)\s*(?:分|$)/u)?.[1]);
    return { score: score > 0 && score <= 5 ? score : 0, votes: /^\d+$/u.test(rawCount) ? Number(rawCount) : 0 };
}

/** Feature-owned list ordering; the legacy contribution keeps only its menu presentation. */
export class ListSortController {
    /** @param {{hostAdapter: any, settings: any, document?: Document, location?: Location}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.settings = options.settings;
        this.document = options.document ?? options.hostAdapter?.document ?? globalThis.document;
        this.location = options.location ?? options.hostAdapter?.location ?? globalThis.location;
        this.ownedRankingSortOverride = null;
        /** @type {string | null} */ this.loadedSortOverride = null;
        this.disposed = false;
    }

    getPageContext() { return this.hostAdapter?.getPageContext?.() ?? classifyJavDbPage(this.location); }
    isOwnedRankingPage() { return this.hostAdapter?.site === "javdb" && ["movie-ranking", "playback-ranking", "top250-ranking"].includes(this.getPageContext()?.kind); }
    isExternalFc2CatalogPage() { return this.hostAdapter?.site === "javdb" && this.getPageContext()?.kind === "external-fc2-catalog"; }
    isFc2ListPage() { return this.hostAdapter?.site === "javdb" && this.location?.pathname === "/search_advanced" && new URLSearchParams(this.location.search).get("type") === "3"; }
    supportsLiveSorting() { return this.isOwnedRankingPage() || this.isFc2ListPage(); }
    sortsLoadedOnly() { return (this.settings.snapshot().autoPage ?? "yes") === "yes" && !this.supportsLiveSorting(); }

    isRestrictedContext() {
        const href = this.location?.href ?? "";
        return href.includes("/search?q") || href.includes("/search/") || href.includes("/users/");
    }

    supportsSorting() {
        if (this.supportsLiveSorting()) return true;
        if (this.hostAdapter?.site === "javdb" && this.location?.pathname === "/search_advanced") return false;
        return true;
    }

    activeSortMethod() {
        if (this.isOwnedRankingPage()) return this.ownedRankingSortOverride || "default";
        if (this.sortsLoadedOnly()) return this.loadedSortOverride || "default";
        const method = this.settings.snapshot().sortMethod;
        return this.supportsMethod(method) ? method : "default";
    }

    /** @param {string} method */
    supportsMethod(method) {
        return typeof method === "string" && Object.hasOwn(LIST_SORT_LABELS, method) &&
            (this.hostAdapter.site !== "javbus" || method === "default" || method === "date");
    }

    /** @param {string} method */
    async selectSortMethod(method) {
        if (this.disposed || !this.supportsMethod(method)) return;
        if (this.isOwnedRankingPage()) {
            this.ownedRankingSortOverride = method;
            await this.sortItems(method);
            return;
        }
        await this.settings.set("sortMethod", method);
        await this.sortItems(method, { force: true });
    }

    /** Keep historical sort keys and stable tie ordering while retaining card nodes and handlers. */
    /** @param {string} [methodOverride] @param {{force?: boolean}} [options] */
    async sortItems(methodOverride, { force = false } = {}) {
        if (this.disposed || !this.supportsSorting() || this.isRestrictedContext()) return;
        const loadedOnly = this.sortsLoadedOnly();
        if (loadedOnly && !force && methodOverride !== "default") return;
        const method = methodOverride || (force && loadedOnly ? this.settings.snapshot().sortMethod : this.activeSortMethod()) || "default";
        if (!this.supportsMethod(method)) return;
        const selectors = (this.hostAdapter?.getLiveListSelectors?.() ?? this.hostAdapter?.getListSelectors?.());
        if (!selectors?.boxSelector || !selectors?.itemSelector) return;
        const container = this.document.querySelector(selectors.boxSelector);
        if (!container) return;
        if (loadedOnly) this.loadedSortOverride = force ? method : null;
        const elements = [...container.children].filter(element => element.matches(selectors.itemSelector));
        elements.forEach((element, index) => {
            if (!element.hasAttribute("data-original-index")) element.setAttribute("data-original-index", String(index));
        });
        const items = elements.map((element, index) => {
            const originalIndex = Number(element.getAttribute("data-original-index")) || 0;
            if (method === "default") return { element, key: originalIndex, originalIndex, index };
            if (method === "rateCount" || method === "score") {
                const { score, votes } = readSiteRating(element);
                return { element, key: method === "score" ? score : votes, votes: score ? votes : 0, originalIndex, index };
            }
            const dateNode = [...element.querySelectorAll("date")].find((node) => /^\d{4}-\d{1,2}-\d{1,2}$/.test(node.textContent?.trim() ?? ""));
            const value = element.getAttribute("data-jhs-publish-time") || element.querySelector(".meta")?.textContent?.trim() || dateNode?.textContent?.trim() || "";
            const timestamp = Date.parse(value);
            return { element, key: Number.isFinite(timestamp) ? timestamp : 0, originalIndex, index };
        });
        items.sort((left, right) => method === "default"
            ? left.key - right.key
            : right.key - left.key || (right.votes ?? 0) - (left.votes ?? 0) || left.originalIndex - right.originalIndex || left.index - right.index);
        const sorted = items.map((item) => item.element);
        if (sorted.every((element, index) => element === elements[index])) return;
        const slots = elements.map(element => { const slot = this.document.createComment("jhs-sort-slot"); element.replaceWith(slot); return slot; });
        slots.forEach((slot, index) => slot.replaceWith(sorted[index]));
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.ownedRankingSortOverride = null;
        this.loadedSortOverride = null;
    }
}
