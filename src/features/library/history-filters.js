// @ts-check
import { normalizeCarNum } from "../../core/movie-identity.js";
import { STATE_FLAG_NAMES } from "../../core/state-model.js";

/** @typedef {Record<string,any>} Row */
/** @typedef {{name:string, filter:string, query:string, exact?:boolean, sort:string, flags:Record<string,boolean>}} HistoryPreset */

export const HISTORY_TASKS = new Map([
    ["favoriteMissing", "收藏未下载"], ["unwatched", "下载未观看"], ["favoriteUnwatched", "收藏未观看"],
    ["remarkMissing", "有备注未下载"], ["recentFavorite", "最近 7 天收藏"], ["watchedUnrated", "已看未评分"],
]);

/** A later edit or a rating is not evidence of when a movie was favorited.
 * @param {Row[]} entries @param {number} [now] */
export function recentFavorites(entries, now = Date.now()) {
    const codes = new Set();
    for (const entry of entries) {
        const date = Date.parse(entry.createdAt);
        if (entry.commitState !== "committed" || !(date >= now - 7 * 864e5 && date <= now)) continue;
        for (const change of entry.changes ?? []) {
            if (change.undoState !== "reverted" && change.fields?.includes("stateFlags.favorite")
                && change.after?.stateFlags?.favorite === true && change.before?.stateFlags?.favorite !== true) {
                codes.add(normalizeCarNum(change.carNum));
            }
        }
    }
    return codes;
}

/** @param {string} filter @param {Row} record @param {Set<any>} recent */
export function matchesHistoryTask(filter, record, recent) {
    const flags = record.stateFlags || {};
    switch (filter) {
        case "favoriteMissing": return flags.favorite === true && !flags.downloaded;
        case "unwatched": return flags.downloaded === true && !flags.watched;
        case "favoriteUnwatched": return flags.favorite === true && !flags.watched;
        case "watchedUnrated": return flags.watched === true && record.personalRating == null;
        case "remarkMissing": return Boolean(String(record.remark || "").trim()) && !flags.downloaded;
        case "recentFavorite": return flags.favorite === true && recent.has(normalizeCarNum(record.carNum));
        default: return false;
    }
}

/** @param {any} root */
export function historyFlags(root) {
    /** @type {Record<string,boolean>} */ const flags = {};
    root.find("[data-history-flag]").each((/** @type {number} */ _, /** @type {HTMLSelectElement} */ select) => {
        if (select.value && select.dataset.historyFlag) flags[select.dataset.historyFlag] = select.value === "yes";
    });
    return flags;
}

/** @param {unknown} value @returns {HistoryPreset[]} */
export function readHistoryPresets(value) {
    if (!Array.isArray(value)) return [];
    return value.filter(item => item && typeof item.name === "string" && item.name.trim()
        && typeof item.query === "string" && typeof item.filter === "string" && typeof item.sort === "string"
        && item.flags && STATE_FLAG_NAMES.every(flag => !Object.hasOwn(item.flags, flag) || typeof item.flags[flag] === "boolean"));
}

const labels = { favorite: "收藏", downloaded: "下载", watched: "观看", blocked: "屏蔽" };
export const HISTORY_CONDITIONS = `
    <details class="jhs-history-conditions">
        <summary class="jhs-btn jhs-btn--secondary">组合筛选</summary>
        <div class="jhs-toolbar">
            ${STATE_FLAG_NAMES.map(flag => `<select class="jhs-select-source" data-history-flag="${flag}" aria-label="${labels[flag]}条件">
                <option value="">${labels[flag]}不限</option><option value="yes">已${labels[flag]}</option><option value="no">未${labels[flag]}</option>
            </select>`).join("")}
        </div>
        <div class="jhs-toolbar">
            <select class="jhs-select-source" id="historyPreset" aria-label="常用筛选方案"><option value="">常用方案</option></select>
            <input class="jhs-field" id="historyPresetName" maxlength="40" aria-label="方案名称" placeholder="方案名称（仅本机）">
            <button type="button" class="jhs-btn jhs-btn--secondary" data-history-save>保存当前筛选</button>
            <button type="button" class="jhs-btn jhs-btn--ghost" data-history-forget disabled>删除方案</button>
        </div>
    </details>`;
