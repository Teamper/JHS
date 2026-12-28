// @ts-check

import { b, k, u, y } from "../../core/constants.js";
import { hasAnyState, normalizeStateFlags } from "../../core/state-model.js";
import { readCardNames, readCardStarIds } from "../../core/list-item-reader.js";
import { isHardHidden } from "../../core/list-filters.js";
import { evaluateListItem, findMatchedTitleKeyword } from "./list-evaluator.js";
import { OwnedPopover } from "../../core/owned-popover.js";

export const LIST_CARD_STATE_STYLES = `.jhs-status-tags{position:absolute;z-index:var(--jhs-z-content);top:var(--jhs-space-1);display:flex;flex-wrap:wrap;gap:var(--jhs-space-1);max-width:90%}.jhs-status-tags--right{right:var(--jhs-space-1);justify-content:flex-end}.jhs-status-tags--left{left:var(--jhs-space-1)}.status-tag{padding:0 var(--jhs-space-1);border-radius:var(--jhs-radius-pill)}.status-tag--blocked{background:var(--jhs-status-filter);color:var(--jhs-status-filter-on)}.status-tag--favorite{background:var(--jhs-status-fav);color:var(--jhs-status-fav-on)}.status-tag--downloaded{background:var(--jhs-status-down);color:var(--jhs-status-down-on)}.status-tag--watched{background:var(--jhs-status-watch);color:var(--jhs-status-watch-on)}.jhs-card-cover-frame{position:relative}.jhs-card-reason{align-self:flex-start;margin:var(--jhs-space-2)}.status-tag--favorite-actress{background:var(--jhs-accent-tint);color:var(--jhs-accent-text)}.jhs-card-reasons{padding:var(--jhs-space-3);gap:var(--jhs-space-2);overflow:auto}.jhs-card-reasons p{margin:0;overflow-wrap:anywhere}`;

const BADGES = Object.freeze({
    blocked: { text: u, color: "var(--jhs-status-filter)", on: "var(--jhs-status-filter-on)", tip: "单番号屏蔽" },
    favorite: { text: b, color: "var(--jhs-status-fav)", on: "var(--jhs-status-fav-on)", tip: "" },
    downloaded: { text: y, color: "var(--jhs-status-down)", on: "var(--jhs-status-down-on)", tip: "" },
    watched: { text: k, color: "var(--jhs-status-watch)", on: "var(--jhs-status-watch-on)", tip: "" },
    keyword: { text: "关键词屏蔽", color: "var(--jhs-status-filter)", on: "var(--jhs-status-filter-on)" },
    actorBlacklist: { text: "男演员屏蔽", color: "var(--jhs-status-filter)", on: "var(--jhs-status-filter-on)" },
    actressBlacklist: { text: "女演员屏蔽", color: "var(--jhs-status-filter)", on: "var(--jhs-status-filter-on)" },
    favoriteActress: { text: "收藏演员", color: "var(--jhs-accent-tint)", on: "var(--jhs-accent)" },
});

/** @param {Element} item @param {string} name @param {string} value */
function setChangedAttribute(item, name, value) {
    if (item.getAttribute(name) !== value) item.setAttribute(name, value);
}

/**
 * Enrich a parsed list-card record with DOM-derived actor names and star IDs
 * so rendering and batch evaluation match collected actresses identically.
 * @template {Record<string, any>} T
 * @param {T} record
 * @param {any} item
 * @param {{ favoriteActressIndex?: { hasActresses?: boolean } | null } | null | undefined} context
 * @returns {T & { cardNames?: string, cardStarIds?: string[] }}
 */
export function enrichCardActorIdentity(record, item, context) {
    if (!context?.favoriteActressIndex?.hasActresses) return record;
    if (record.cardNames !== undefined && record.cardStarIds !== undefined) return record;
    return {
        ...record,
        cardNames: record.cardNames ?? readCardNames(item),
        cardStarIds: record.cardStarIds ?? readCardStarIds(item),
    };
}

/** Own list-card state attributes, status badges, and the current-page state summary. */
export class ListCardStatePresenter {
    /** @param {{hostAdapter: any, document?: Document, readCardIdentity?: (item: Element) => any, yieldFrame?: () => Promise<void>}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.document = options.document ?? options.hostAdapter?.document ?? globalThis.document;
        this.readCardIdentity = options.readCardIdentity ?? null;
        /** @type {Map<Element, any>} */ this.summaryItems = new Map();
        /** @type {any} */ this.summary = null;
        /** @type {OwnedPopover | null} */ this.reasonPopover = null;
        /** @type {WeakMap<Element, HTMLButtonElement>} */ this.reasons = new WeakMap();
        this.yieldFrame = options.yieldFrame ?? (() => new Promise((resolve) => {
            const view = this.document?.defaultView;
            const scheduler = /** @type {any} */ (view)?.scheduler;
            if (scheduler?.yield) void scheduler.yield().then(resolve); else setTimeout(resolve);
        }));
    }

    readPageActor() {
        const host = this.hostAdapter;
        const path = host?.location?.pathname ?? this.document?.location?.pathname ?? "";
        const routeId = host?.site === "javdb" && path.match(/^\/actors\/([^/?#]+)/u)?.[1];
        if (!routeId && !host?.isActorPage?.()) return null;
        const profile = host.readActorProfile?.();
        return { site: host.site, starId: profile?.starId || routeId || undefined, name: profile?.name };
    }

    /** Evaluate and present a stable list generation, yielding between card groups to keep input responsive. */
    /** @param {Element[]} items @param {{context: any, filter: unknown, applyCurrentActorExclusion?: boolean, tagPosition?: string, isCurrent: () => boolean}} options */
    async processItems(items, { context, filter, applyCurrentActorExclusion = false, tagPosition = "rightTop", isCurrent }) {
        if (!this.readCardIdentity) throw new Error("List card identity reader is unavailable");
        const pageActor = applyCurrentActorExclusion && context.listMode === "excludeCurrent" ? this.readPageActor() : null;
        const visibleItems = [];
        let deadline = performance.now() + 4;
        for (let index = 0; index < items.length; index++) {
            if (!isCurrent()) return null;
            if (index > 0 && (index % 12 === 0 || performance.now() >= deadline)) {
                await this.yieldFrame();
                if (!isCurrent()) return null;
                deadline = performance.now() + 4;
            }
            const item = items[index];
            if (this.hostAdapter?.isMovieListItem?.(item) === false) continue;
            const record = this.readCardIdentity(item), { carNum, title } = record;
            const enrichedRecord = enrichCardActorIdentity(record, item, context);
            const evaluation = evaluateListItem(enrichedRecord, context, { filter, pageActor });
            this.presentCard({ item, carNum, title, evaluation, context, tagPosition });
            if (!evaluation.hardHidden) visibleItems.push(item);
        }
        return visibleItems;
    }

    /**
     * @param {{item: Element, carNum: string, title: string, evaluation: any, context: any, tagPosition?: string}} options
     */
    presentCard({ item, carNum, title, evaluation, context, tagPosition = "rightTop" }) {
        const { flags, visibilityReasons, matchedKeyword = "", recent, hardHidden } = evaluation;
        const favoriteActresses = !hardHidden && Array.isArray(evaluation.favoriteActresses) ? evaluation.favoriteActresses : [];
        setChangedAttribute(item, "data-jhs-flags", JSON.stringify(flags));
        setChangedAttribute(item, "data-jhs-visibility", JSON.stringify(visibilityReasons));
        setChangedAttribute(item, "data-jhs-recent", recent ? "yes" : "no");
        setChangedAttribute(item, "data-jhs-tag-position", tagPosition);
        item.toggleAttribute("data-jhs-collected-actress", Boolean(evaluation.collectedActress));
        item.toggleAttribute("data-jhs-rated", Boolean(evaluation.rated));
        if (favoriteActresses.length) {
            setChangedAttribute(item, "data-jhs-favorite-actress", "yes");
            setChangedAttribute(item, "data-jhs-favorite-actress-names", favoriteActresses.join("，"));
        } else {
            item.removeAttribute("data-jhs-favorite-actress");
            item.removeAttribute("data-jhs-favorite-actress-names");
        }

        const signature = JSON.stringify({ flags, visibilityReasons, P: tagPosition, keyword: visibilityReasons.keyword ? (matchedKeyword || findMatchedTitleKeyword(context.titleKeywords, title, carNum)) : "", actors: context.actorCarNumToNameMap?.get(carNum), actresses: context.actressCarNumToNameMap?.get(carNum), favoriteActresses });
        if (item.getAttribute("data-jhs-state-signature") !== signature) {
            item.setAttribute("data-jhs-state-signature", signature);
            const reason = this.reasons.get(item);
            if (reason && this.reasonPopover?.anchor === reason) this.reasonPopover.close();
            reason?.remove();
            this.reasons.delete(item);
            item.querySelectorAll(".jhs-status-tags,.jhs-card-reason").forEach((node) => node.remove());
            this.renderBadges(item, { carNum, title, flags, visibilityReasons, matchedKeyword, context, tagPosition, favoriteActresses });
        }
        this.updateSummary(item, { flags, visibilityReasons, hardHidden });
        return hardHidden;
    }

    /** @param {Element} item @param {{carNum: string, title: string, flags: any, visibilityReasons: any, matchedKeyword?: string | null, context: any, tagPosition: string, favoriteActresses?: string[]}} options */
    renderBadges(item, { carNum, title, flags, visibilityReasons, matchedKeyword, context, tagPosition, favoriteActresses = [] }) {
        const definitions = [
            [ "blocked", flags.blocked, "单番号屏蔽" ],
            [ "favorite", flags.favorite ],
            [ "downloaded", flags.downloaded ],
            [ "watched", flags.watched ],
            [ "keyword", visibilityReasons.keyword, visibilityReasons.keyword && (matchedKeyword || findMatchedTitleKeyword(context.titleKeywords, title, carNum) || "未知") ],
            [ "actorBlacklist", visibilityReasons.actorBlacklist, context.actorCarNumToNameMap.get(carNum) || "" ],
            [ "actressBlacklist", visibilityReasons.actressBlacklist, context.actressCarNumToNameMap.get(carNum) || "" ],
            [ "favoriteActress", favoriteActresses.length > 0, favoriteActresses.length ? `收藏演员：${favoriteActresses.join("，")}` : "" ],
        ].filter(([, enabled]) => enabled);
        if (!definitions.length) return;

        const box = this.document.createElement("span");
        box.className = `jhs-status-tags ${tagPosition === "rightTop" ? "jhs-status-tags--right" : "jhs-status-tags--left"}`;
        const isJavDb = this.hostAdapter?.site === "javdb";
        for (const [key, , tip = ""] of definitions) {
            const definition = BADGES[/** @type {keyof typeof BADGES} */ (key)];
            const badge = this.document.createElement("span");
            const toneClass = ["keyword", "actorBlacklist", "actressBlacklist"].includes(String(key)) ? "status-tag--blocked" : key === "favoriteActress" ? "status-tag--favorite-actress" : `status-tag--${key}`;
            badge.className = `jhs-badge ${key === "favoriteActress" ? "jhs-badge--accent" : isJavDb ? "jhs-badge--success" : "jhs-badge--neutral"} status-tag ${toneClass}`;
            badge.dataset.tip = tip;
            if (["keyword", "actorBlacklist", "actressBlacklist", "favoriteActress"].includes(String(key))) badge.setAttribute("data-jhs-privacy-sensitive", "");
            badge.title = "";
            badge.textContent = definition.text;
            box.append(badge);
        }

        const frame = item.querySelector(".cover,.photo-frame") ?? item.querySelector(".item-tag") ?? item;
        frame.classList.add("jhs-card-cover-frame");
        frame.append(box);
        const reasons = definitions.filter(([key]) => ["keyword", "actorBlacklist", "actressBlacklist"].includes(String(key)));
        if (reasons.length) {
            const button = this.document.createElement("button");
            button.type = "button";
            button.className = "jhs-btn jhs-btn--secondary jhs-card-reason";
            button.textContent = "屏蔽原因";
            button.setAttribute("aria-label", `${carNum} 的屏蔽原因`);
            button.setAttribute("aria-haspopup", "dialog"); button.setAttribute("aria-expanded", "false");
            if (item.matches("a")) item.after(button);
            else item.append(button);
            this.reasons.set(item, button);
            button.addEventListener("click", (/** @type {MouseEvent} */ event) => {
                event.preventDefault(); event.stopPropagation();
                const current = this.reasonPopover;
                if (current && current.anchor === button && current.opened) return current.close(true);
                this.reasonPopover?.close();
                const panel = this.document.createElement("div"), title = this.document.createElement("strong"), close = this.document.createElement("button");
                panel.className = "jhs-card-reasons"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", `${carNum} 的屏蔽原因`);
                title.textContent = "规则屏蔽原因"; panel.append(title);
                for (const [key, , tip] of reasons) {
                    const line = this.document.createElement("p");
                    line.setAttribute("data-jhs-privacy-kind", key === "keyword" ? "title" : "actor");
                    line.textContent = `${BADGES[/** @type {keyof typeof BADGES} */ (String(key))].text}：${tip || "未知"}`; panel.append(line);
                }
                close.type = "button"; close.className = "jhs-btn jhs-btn--secondary"; close.textContent = "关闭"; panel.append(close);
                this.document.body.append(panel);
                const popover = new OwnedPopover(button, panel, { onClose: () => { panel.remove(); if (this.reasonPopover === popover) this.reasonPopover = null; } });
                this.reasonPopover = popover; close.addEventListener("click", () => popover.close(true)); popover.open(close);
            });
        }
    }

    dispose() { this.reasonPopover?.close(); this.reasonPopover = null; this.resetSummary(); }

    /** @param {Element} item @param {any} next */
    updateSummary(item, next) {
        const previous = this.summaryItems.get(item);
        this.summary ??= this.collectSummary([]);
        if (previous) this.adjustSummary(this.summary, previous, -1);
        this.adjustSummary(this.summary, next, 1);
        this.summaryItems.set(item, next);
    }
    /** @param {any} summary @param {any} state @param {number} direction */
    adjustSummary(summary, state, direction) {
        const { flags, visibilityReasons: reasons, hardHidden } = state;
        summary.total += direction;
        if (flags.favorite) summary.favorite += direction;
        if (flags.downloaded) summary.downloaded += direction;
        if (flags.watched) summary.watched += direction;
        if (hardHidden) summary.blockedItems += direction;
        if (!hasAnyState(flags) && !hardHidden) summary.pending += direction;
        if (flags.blocked) summary.debug.manualBlocked += direction;
        if (reasons.keyword) summary.debug.keywordBlocked += direction;
        if (reasons.actorBlacklist) summary.debug.actorBlocked += direction;
        if (reasons.actressBlacklist) summary.debug.actressBlocked += direction;
    }
    removeDetachedSummaries() {
        for (const [item, value] of this.summaryItems) if (!item.isConnected) {
            this.adjustSummary(this.summary, value, -1);
            this.summaryItems.delete(item);
        }
    }
    resetSummary() { this.summaryItems.clear(); this.summary = null; }
    getSummary() { return this.summary ? { ...this.summary, debug: { ...this.summary.debug } } : this.collectSummary(); }

    /** Collect the same current-page state and debug counters exposed by the 6.5.1 compatibility surface. */
    /** @param {Iterable<Element> | null} [items] */
    collectSummary(items = null) {
        const selectors = items === null ? (this.hostAdapter?.getLiveListSelectors?.() ?? this.hostAdapter?.getListSelectors?.()) : null;
        const cards = items ?? (selectors?.itemSelector && this.document ? this.document.querySelectorAll(selectors.itemSelector) : []);
        const summary = { total: 0, pending: 0, blockedItems: 0, favorite: 0, downloaded: 0, watched: 0, debug: { manualBlocked: 0, keywordBlocked: 0, actorBlocked: 0, actressBlocked: 0 } };
        for (const item of cards) {
            if (this.hostAdapter?.isMovieListItem?.(item) === false) continue;
            const flags = normalizeStateFlags(this.readJson(item.getAttribute("data-jhs-flags"), {}));
            const reasons = this.readJson(item.getAttribute("data-jhs-visibility"), {});
            const hardHidden = isHardHidden(flags, reasons);
            this.adjustSummary(summary, { flags, visibilityReasons: reasons, hardHidden }, 1);
        }
        return summary;
    }

    /** @param {string | null} raw @param {any} fallback */
    readJson(raw, fallback) {
        try { return JSON.parse(raw || ""); } catch { return fallback; }
    }
}
