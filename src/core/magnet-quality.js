// @ts-check

import { stripMediaWatermarks } from "./movie-code-evidence.js";

/** @param {Record<string, any>} magnet */
export function calcMagnetScore(magnet) {
    const signals = getMagnetQualitySignals(`${magnet.title || ""} ${magnet.resolution || ""}`, Boolean(magnet.hasSubtitle || magnet.hasSubtitleTag));
    return scoreMagnet(magnet, signals);
}

/** @param {Record<string, any>} magnet @param {ReturnType<typeof getMagnetQualitySignals>} signals */
function scoreMagnet(magnet, signals) {
    let total = 0;
    const seeders = Number(magnet.seeders) || 0;
    const seedersScore = seeders >= 50 ? 35 : seeders >= 10 ? 25 : seeders >= 1 ? 15 : 3;
    total += seedersScore;
    const title = String(magnet.title || "").toLowerCase(), { resolution } = signals;
    const resolutionScore = resolution === "4k" || resolution === "2160p" ? 25 : resolution === "1080p" ? 20 : resolution === "720p" ? 15 : magnet.hasHdTag ? 20 : 5;
    total += resolutionScore;
    const subtitleScore = signals.subtitle ? 20 : 0;
    total += subtitleScore;
    const days = daysSince(magnet.date), freshnessScore = days <= 7 ? 15 : days <= 30 ? 12 : days <= 90 ? 8 : 3;
    total += freshnessScore;
    const completenessScore = /sample|预告|trailer/.test(title) ? -15 : 0;
    total += completenessScore;
    return { total: Math.max(0, Math.min(100, total)), seeders: seedersScore, resolution: resolutionScore, subtitle: subtitleScore, freshness: freshnessScore, completeness: completenessScore };
}

/** @param {unknown} value */
function daysSince(value) {
    try { const date = new Date(String(value || "")); return Number.isNaN(date.getTime()) ? 999 : Math.max(0, Math.floor((Date.now() - date.getTime()) / 86_400_000)); } catch { return 999; }
}

/** @param {unknown} title @param {boolean} [hasSubtitleTag] */
export function getMagnetQualitySignals(title, hasSubtitleTag = false) {
    const value = stripMediaWatermarks(String(title || "")).toLowerCase();
    /** @type {string[]} */ const tags = value.match(/(?<![a-z0-9])(?:4k|2160p|1080p|720p)(?![a-z0-9])/g) || [];
    const resolution = ["4k", "2160p", "1080p", "720p"].find(tag => tags.includes(tag)) || "";
    const negative = /(?:无|無|没有|沒有|不含|不带|不帶)\s*(?:中文|中英)?(?:字幕|中字)|(?<![a-z0-9])(?:no|without)[ ._-]*(?:chinese[ ._-]*)?sub(?:title)?s?(?![a-z0-9])/.test(value);
    const subtitle = !negative && (hasSubtitleTag || /-u?c(?![a-z0-9])|(?<![a-z0-9])chinese(?![a-z0-9])|中字|字幕/.test(value));
    const uncensored = /-uc?(?![a-z0-9])|无码|無碼|破解|(?<![a-z0-9])uncensored(?![a-z0-9])/.test(value);
    return { resolution, subtitle, noSubtitle: negative, uncensored, recognized: Boolean(resolution) || subtitle, highQuality: resolution === "4k" || resolution === "2160p" || subtitle };
}

/** @param {{title?: unknown, hasHdTag?: boolean, hasSubtitleTag?: boolean, date?: unknown, seeders?: number}} magnet */
export function assessMagnetQuality({ title = "", hasHdTag = false, hasSubtitleTag = false, date = null, seeders = 0 } = {}) {
    const signals = getMagnetQualitySignals(title, hasSubtitleTag), highQuality = hasHdTag || signals.highQuality;
    const score = scoreMagnet({ title, date, seeders, hasHdTag }, signals);
    return { ...signals, highQuality, score, grade: magnetGrade(score.total) };
}

/** @param {number} score */
export function magnetGrade(score) { return score >= 70 ? "高" : score >= 40 ? "中" : "低"; }
