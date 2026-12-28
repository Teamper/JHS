// @ts-check
import { extractInfoHash } from "./info-hash.js";
import { getMagnetQualitySignals } from "./magnet-quality.js";
import { mediaNameCodeTokens, movieCodeKey } from "./movie-code-evidence.js";
import { is115Preview } from "./one-one-five-file-identity.js";
import { isOfflineSubmissionPending } from "./offline-submission-state.js";

/** @typedef {{pixels:number, subtitle:boolean, noSubtitle:boolean}} Quality */
/** @param {string} name @param {string} code @param {boolean} [hasSubtitle] */
export function versionEvidence(name, code, hasSubtitle = false) {
    const tokens = mediaNameCodeTokens(name);
    if (!tokens.length || tokens.some(token => token !== movieCodeKey(code)) || is115Preview(name)) return null;
    const { resolution, subtitle, noSubtitle } = getMagnetQualitySignals(name, hasSubtitle);
    const pixels = resolution === "4k" ? 2160 : Number.parseInt(resolution, 10) || 0;
    return { pixels, subtitle, noSubtitle };
}

/** @param {Quality} version */
export function versionText(version) {
    const { pixels, subtitle, noSubtitle } = version;
    return [pixels === 2160 ? "4K" : pixels ? pixels + "p" : "", subtitle ? "字幕" : noSubtitle ? "无字幕" : ""].filter(Boolean).join(" ");
}

/** @param {Record<string,any>} row */
export function receiptLabel(row) {
    if (isOfflineSubmissionPending(row)) return "待核实";
    if (row.status === "failed" || row.verification?.status === "failed") return "失败";
    if (row.status === "success" || row.verification?.status === "verified") return "已完成";
    if (row.submissionOutcome === "exists") return "云端已存在";
    return row.status === "submitted" || row.submissionOutcome === "submitted" ? "已提交" : "待核实";
}

/** Compare only the versions the current page actually identified. A download
 * flag, unknown filename or lack of a subtitle tag cannot prove a lower quality.
 * @param {string} code @param {(Quality|null)[]} versions @param {Record<string,any>[]} receipts @param {string} watch */
export function createVersionComparison(code, versions, receipts, watch) {
    const best = versions.length && versions.every(value => value?.pixels)
        ? Math.max(...versions.map(value => value?.pixels || 0)) : 0;
    const noSubtitle = versions.length > 0 && versions.every(value => value?.noSubtitle);
    const seen = new Map();
    for (const item of receipts) {
        const hash = extractInfoHash(item.resource || "");
        if (!hash || item.status === "failed" && !isOfflineSubmissionPending(item)) continue;
        const label = receiptLabel(item);
        if (!seen.has(hash) || label === "已完成") seen.set(hash, label);
    }
    /** @param {Record<string,any>} record */
    return record => {
        const duplicate = seen.get(extractInfoHash(record.magnet || ""));
        if (duplicate) return "同资源" + duplicate;
        const evidence = versionEvidence(String(record.title || ""), code, !!(record.hasSubtitle || record.hasSubtitleTag));
        if (!evidence) return "";
        const reasons = [];
        if (best && evidence.pixels > best) reasons.push((evidence.pixels === 2160 ? "4K" : evidence.pixels + "p") + " 升级候选");
        if (noSubtitle && evidence.subtitle) reasons.push("字幕升级候选");
        if (!reasons.length && (watch === "subtitle" && evidence.subtitle || watch === "4k" && evidence.pixels === 2160 || watch === "any")) {
            reasons.push("符合关注条件");
        }
        return reasons.join(" · ");
    };
}
