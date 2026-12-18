// @ts-check

import { normalizeStateFlags } from "../../core/state-model.js";
import { getMovieStateEligibility } from "../../core/movie-identity.js";
import { buildFavoriteActressWorkIndex, matchCollectedActressEntriesForWork, filterFavoriteActressMatchesForDisplay, resolveFavoriteActressListHighlightMode, resolveFavoriteActressHighlightStyle } from "../../core/favorite-actress-highlight.js";
import { findMatchedTitleKeyword } from "../../core/keyword-match.js";
export { findMatchedTitleKeyword } from "../../core/keyword-match.js";
import { isHardHidden, matchesQuickFilter } from "../../core/list-filters.js";

/** @typedef {import("../../core/state-model.js").StateFlags} StateFlags */
/** @typedef {{ keyword?: boolean, actorBlacklist?: boolean, actressBlacklist?: boolean }} VisibilityReasons */

/**
 * 唯一列表判定器：页面展示、AutoPage 增量、跨页批量操作共用同一套
 * 屏蔽 / 状态 / 关键词 / 演员黑名单 / recent 语义，禁止第二套筛选判断。
 */

/** @param {{ titleKeywords?: string[], carMap?: Map<string, Record<string, any>>, actorCarNumToNameMap?: Map<string, string>, actressCarNumToNameMap?: Map<string, string>, recentCarNums?: Set<string>, ratings?: Record<string, any>, settings?: Record<string, any>, favoriteActresses?: any[], favoriteActressIndex?: ReturnType<typeof buildFavoriteActressWorkIndex>, favoriteActressHighlightEnabled?: boolean }} options */
export function createListEvaluationContext(options = {}) {
    const settings = options.settings ?? {};
    const favoriteActressIndex = options.favoriteActressIndex ?? buildFavoriteActressWorkIndex(options.favoriteActresses);
    const favoriteActressHighlightEnabled = options.favoriteActressHighlightEnabled ?? resolveFavoriteActressHighlightStyle(settings).enabled;
    return {
        titleKeywords: Array.isArray(options.titleKeywords) ? options.titleKeywords : [],
        carMap: options.carMap instanceof Map ? options.carMap : new Map(),
        actorCarNumToNameMap: options.actorCarNumToNameMap instanceof Map ? options.actorCarNumToNameMap : new Map(),
        actressCarNumToNameMap: options.actressCarNumToNameMap instanceof Map ? options.actressCarNumToNameMap : new Map(),
        recentCarNums: options.recentCarNums instanceof Set ? options.recentCarNums : new Set(),
        settings,
        ratings: options.ratings ?? {},
        favoriteActressIndex,
        favoriteActressHighlightEnabled,
        listMode: resolveFavoriteActressListHighlightMode(settings),
    };
}

/**
 * @param {{ carNum?: string | null, displayCarNum?: string, title?: string, stateEligibility?: import("../../core/movie-identity.js").MovieStateEligibility, cardNames?: string, cardStarIds?: string[] }} record
 * @param {ReturnType<typeof createListEvaluationContext>} context
 * @param {{ filter?: unknown, pageActor?: import("../../core/favorite-actress-highlight.js").PageActor | null }} [options]
 * @returns {{ flags: StateFlags, visibilityReasons: VisibilityReasons, matchedKeyword: string | null, recent: boolean, hardHidden: boolean, matchesCurrentFilter: boolean, favoriteActresses: string[], collectedActress: boolean, rated: boolean }}
 */
export function evaluateListItem(record, context, { filter = "waitCheck", pageActor } = {}) {
    const carNum = record?.carNum;
    const reliable = getMovieStateEligibility(record).eligible;
    const state = carNum && reliable ? context.carMap.get(carNum) : null;
    const flags = normalizeStateFlags(state?.stateFlags);
    const keyword = context.titleKeywords.length && carNum ? findMatchedTitleKeyword(context.titleKeywords, record.title || "", record.displayCarNum ?? carNum) : null;
    const visibilityReasons = {
        keyword: !!keyword,
        actorBlacklist: carNum && reliable ? context.actorCarNumToNameMap.has(carNum) : false,
        actressBlacklist: carNum && reliable ? context.actressCarNumToNameMap.has(carNum) : false,
    };
    const recent = carNum && reliable ? context.recentCarNums.has(carNum) : false;
    const hardHidden = isHardHidden(flags, visibilityReasons);
    const matches = context.favoriteActressIndex?.hasActresses
        ? matchCollectedActressEntriesForWork({
            carNum: reliable ? (carNum || "") : "",
            recordNames: state?.names,
            cardNames: record?.cardNames,
            cardStarIds: record?.cardStarIds,
        }, context.favoriteActressIndex)
        : [];
    const collectedActress = matches.length > 0, rated = Boolean(carNum && reliable && context.ratings?.[carNum]);
    return {
        flags,
        collectedActress,
        rated,
        visibilityReasons,
        matchedKeyword: keyword,
        recent,
        hardHidden,
        matchesCurrentFilter: matchesQuickFilter(filter, flags, { visibilityReasons, recent, favoriteActress: collectedActress, rated }),
        favoriteActresses: filterFavoriteActressMatchesForDisplay(matches, {
            enabled: !hardHidden && context.favoriteActressHighlightEnabled, listMode: context.listMode,
            pageActor, index: context.favoriteActressIndex,
        }),
    };
}
