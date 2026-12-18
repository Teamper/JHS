// @ts-check

import { _ } from "./constants.js";
import { cleanActressName } from "./actress-measurements.js";
import { normalizeMovieCarNum } from "./movie-identity.js";

export const FAVORITE_ACTRESS_LIST_HIGHLIGHT_MODES = Object.freeze(["all", "excludeCurrent", "off"]);
export const FAVORITE_ACTRESS_HIGHLIGHT_SETTING_KEYS = Object.freeze([
    "enableFavoriteActresses", "favoriteActressListHighlight", "highlightedTagNumber", "highlightedTagColor",
]);

/** @param {Record<string, any> | null | undefined} settings @returns {"all" | "excludeCurrent" | "off"} */
export function resolveFavoriteActressListHighlightMode(settings) {
    const mode = settings?.favoriteActressListHighlight;
    return FAVORITE_ACTRESS_LIST_HIGHLIGHT_MODES.includes(mode) ? mode : "all";
}

/** @typedef {{starId: string | null, displayName: string}} Actress */
/** @typedef {Actress & {evidence: "actor-link" | "work-index" | "alias"}} ActressMatch */
/** @typedef {{site: string, starId?: string, name?: string}} PageActor */

const NAME_SPLIT_RE = /[\s,，、/|()（）·・]+/u;
const HAS_NAME_DELIM_RE = /[\s,，、/|()（）·・]/u;
const REGEXP_SPECIAL_RE = /[.*+?^${}()|[\]\\]/gu;

/** @param {string} value */
function escapeRegExp(value) {
    return value.replace(REGEXP_SPECIAL_RE, "\\$&");
}

/** @param {unknown} value */
function cleanActorAlias(value) {
    return cleanActressName(value);
}

/**
 * Resolve border width, color, and enablement shared by detail and poster-wall actress highlights.
 * @param {Record<string, any> | null | undefined} settings
 * @returns {{ enabled: boolean, width: number, color: string }}
 */
export function resolveFavoriteActressHighlightStyle(settings) {
    const enabled = (settings?.enableFavoriteActresses ?? _) === _;
    const rawWidth = Number(settings?.highlightedTagNumber);
    const width = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 1;
    const rawColor = typeof settings?.highlightedTagColor === "string" ? settings.highlightedTagColor.trim() : "";
    const color = /^#[\da-f]{3,8}$/iu.test(rawColor) ? rawColor : "var(--jhs-danger)";
    return { enabled, width, color };
}

/**
 * Build the local poster-wall highlight lookup.
 * @param {any[]} [actresses]
 * @param {import("./actress-work-index.js").ActressWorkIndex | null} [workIndex]
 */
export function buildFavoriteActressWorkIndex(actresses = [], workIndex = null) {
    /** @type {Map<string, Set<Actress>>} */
    const works = new Map();
    /** @type {Map<string, Actress>} */
    const identities = new Map();
    /** @type {Map<string, Set<Actress>>} */
    const aliases = new Map();
    /** @type {Map<string, RegExp>} */
    const phraseMatchers = new Map();

    /** @param {Map<string, Set<Actress>>} map @param {string} key @param {Actress} actor */
    function add(map, key, actor) {
        if (!key) return;
        const actors = map.get(key) ?? new Set();
        actors.add(actor);
        map.set(key, actors);
    }

    for (const actress of Array.isArray(actresses) ? actresses : []) {
        if (!actress || typeof actress !== "object") continue;
        const starId = String(actress.starId || "").trim();
        const displayName = cleanActorAlias(actress.name) || starId;
        if (!displayName) continue;
        const key = starId ? `id:${starId}` : `name:${displayName}`;
        const actor = identities.get(key) ?? { starId: starId || null, displayName };
        identities.set(key, actor);
        for (const item of Array.isArray(actress.newVideoList) ? actress.newVideoList : []) {
            const rawCarNum = typeof item === "string" ? item : item?.carNum;
            const normalized = normalizeMovieCarNum(rawCarNum);
            if (normalized) add(works, normalized, actor);
        }
        for (const code of workIndex?.actors?.[starId]?.works ?? []) add(works, code, actor);
        const rawAliases = [
            actress.name,
            ...(Array.isArray(actress.allName)
                ? actress.allName
                : typeof actress.allName === "string"
                    ? actress.allName.split(/[,，、]/u)
                    : []),
        ];
        for (const rawAlias of rawAliases) {
            const alias = cleanActorAlias(rawAlias);
            const lower = alias.toLowerCase();
            add(aliases, lower, actor);
            if (lower.length >= 2 && HAS_NAME_DELIM_RE.test(lower) && !phraseMatchers.has(lower)) {
                phraseMatchers.set(lower, new RegExp(`(?:^|[\\s,，、/|()（）·・])${escapeRegExp(lower)}(?=$|[\\s,，、/|()（）·・])`, "u"));
            }
        }
    }

    return Object.freeze({ hasActresses: identities.size > 0, works, identities, aliases, phraseMatchers });
}

/**
 * Match collected actresses for one list/poster-wall card using local data only.
 * @param {{ carNum?: string, recordNames?: string, cardNames?: string, cardStarIds?: string[] }} card
 * @param {ReturnType<typeof buildFavoriteActressWorkIndex> | null | undefined} index
 * @returns {ActressMatch[]}
 */
export function matchCollectedActressEntriesForWork(card, index) {
    if (!index?.hasActresses) return [];
    /** @type {Map<Actress, ActressMatch>} */
    const matched = new Map();
    /** @param {Actress} actor @param {ActressMatch["evidence"]} evidence */
    function append(actor, evidence) {
        if (!matched.has(actor)) matched.set(actor, { ...actor, evidence });
    }
    for (const id of Array.isArray(card?.cardStarIds) ? card.cardStarIds : []) {
        const actor = index.identities.get(`id:${String(id).trim()}`);
        if (actor) append(actor, "actor-link");
    }
    for (const actor of index.works.get(normalizeMovieCarNum(card?.carNum) ?? "") ?? []) append(actor, "work-index");
    for (const value of [card?.recordNames, card?.cardNames]) {
        const text = cleanActorAlias(value).toLowerCase();
        if (!text) continue;
        for (const token of text.split(NAME_SPLIT_RE)) {
            if (token.length < 2) continue;
            for (const actor of index.aliases.get(token) ?? []) append(actor, "alias");
        }
        for (const [alias, regex] of index.phraseMatchers) {
            if (regex.test(text)) for (const actor of index.aliases.get(alias) ?? []) append(actor, "alias");
        }
    }
    return [...matched.values()];
}

/** @param {ActressMatch[]} matches
 * @param {{enabled: boolean, listMode: string, pageActor?: PageActor | null, index?: ReturnType<typeof buildFavoriteActressWorkIndex> | null}} options */
export function filterFavoriteActressMatchesForDisplay(matches, { enabled, listMode, pageActor, index }) {
    if (!enabled || listMode === "off") return [];
    let excludedId = "", excludedName = "";
    if (listMode === "excludeCurrent") {
        if (pageActor?.site === "javdb") excludedId = pageActor.starId?.trim() ?? "";
        if (pageActor?.site === "javbus") {
            const candidates = index?.aliases.get(cleanActorAlias(pageActor.name).toLowerCase());
            if (candidates?.size === 1) {
                const [actor] = candidates;
                excludedId = actor.starId ?? "";
                excludedName = actor.displayName;
            }
        }
    }
    const names = new Set();
    for (const { starId, displayName } of matches) {
        if (excludedId ? starId === excludedId : !starId && displayName === excludedName) continue;
        names.add(displayName);
    }
    return [...names];
}

/** @param {Parameters<typeof matchCollectedActressEntriesForWork>[0]} card
 * @param {Parameters<typeof matchCollectedActressEntriesForWork>[1]} index */
export function matchCollectedActressesForWork(card, index) {
    return filterFavoriteActressMatchesForDisplay(matchCollectedActressEntriesForWork(card, index), { enabled: true, listMode: "all" });
}
