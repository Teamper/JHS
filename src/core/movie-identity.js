// @ts-check
import { detectSite } from "./site-context.js";

export const JAVDB_WORK_KEY = /^JAVDB-[A-Z0-9_-]{2,64}$/;
const SIMPLE_CAR_PREFIXES = new Set(["ABC", "ABP", "ADN", "ATID", "BF", "CAWD", "DLDSS", "DVAJ", "FSDSS", "HEYZO", "HMN", "IPX", "IPZZ", "JUQ", "JUL", "JUX", "MEYD", "MIAA", "MIDE", "MIDV", "MIMK", "MIRD", "NIMA", "PRED", "RBD", "SDDE", "SONE", "SSIS", "SSNI", "STARS", "URE", "VEC", "WAAA", "WANZ", "XVSR"]);

/** @param {string} [text] */
export function extractWesternReleaseCode(text = "") {
    for (const [, label, year, month, day] of text.matchAll(/\b([a-z][a-z0-9]*)[._](\d{4}|\d{2})[._](\d{1,2})[._](\d{1,2})(?![a-z0-9])/gi)) {
        if (+month < 1 || +month > 12 || +day < 1 || +day > 31) continue;
        const fullYear = year.length === 4 ? year : `${+year >= 70 ? "19" : "20"}${year}`;
        return `${label.toUpperCase()}.${fullYear}.${month.padStart(2, "0")}.${day.padStart(2, "0")}`;
    }
    return null;
}

/** @param {unknown} value */
export function normalizeMovieCarNum(value) {
    if (typeof value !== "string") return null;
    // Common stored identifiers already have canonical case and separators.
    if (/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(value)) return value;
    let carNum = value.trim();
    if (!carNum || ["undefined", "null"].includes(carNum.toLowerCase())) return null;
    carNum = carNum.normalize("NFKC").toUpperCase();
    if (JAVDB_WORK_KEY.test(carNum)) return carNum;
    carNum = carNum.replace(/[‐‑‒–—―﹘﹣－]/g, "-").replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    const match = carNum.match(/^([A-Z]{2,8})(\d{2,7})$/);
    return match && SIMPLE_CAR_PREFIXES.has(match[1]) ? `${match[1]}-${match[2]}` : carNum || null;
}

/** @typedef {{eligible: boolean, reason: null | "missing" | "label-only" | "prefix-only" | "conflicting"}} MovieStateEligibility */

/** Runtime evidence only; this does not change legacy normalization or stored identities. @param {any} value @returns {MovieStateEligibility} */
export function getMovieStateEligibility(value) {
    const carNum = normalizeMovieCarNum(typeof value === "string" ? value : value?.carNum);
    if (!carNum || /^(?:N\/?A|NONE|UNKNOWN|UNDEFINED|NULL|未知|暂无|无|[-?]+)$/i.test(carNum)) return { eligible: false, reason: "missing" };
    if (SIMPLE_CAR_PREFIXES.has(carNum) || /^FC2(?:-?PPV)?$/.test(carNum)) return { eligible: false, reason: "prefix-only" };
    if (value?.stateEligibility?.eligible === false && value.stateEligibility.reason === "conflicting") return { eligible: false, reason: "conflicting" };
    if (!/\d/.test(carNum) && !JAVDB_WORK_KEY.test(carNum)) return { eligible: false, reason: "label-only" };
    if (value?.stateEligibility?.eligible === false) {
        const reason = value.stateEligibility.reason;
        return { eligible: false, reason: ["missing", "label-only", "prefix-only", "conflicting"].includes(reason) ? reason : "conflicting" };
    }
    return { eligible: true, reason: null };
}

/** @param {any} value @returns {MovieStateEligibility} */
export function assertMovieStateEligible(value) {
    const eligibility = getMovieStateEligibility(value);
    if (!eligibility.eligible) throw Object.assign(new Error(eligibility.reason === "conflicting" ? "影片番号信息存在冲突，暂不能更改状态" : "影片番号不完整，暂不能更改状态"), { code: "UNRELIABLE_MOVIE_IDENTITY" });
    return eligibility;
}

/** Extracts an id only from an explicit JavDB-style detail path. */
export function extractJavDbMovieId(/** @type {unknown} */ value, /** @type {string} */ baseUrl = "https://javdb.com") {
    try { return new URL(String(value || ""), baseUrl).pathname.match(/^\/v\/([^/]+)\/?$/)?.[1] || null; } catch { return null; }
}

/** @param {unknown[]} candidates @param {unknown} url @param {{baseUrl?: string, hint?: unknown}} [options] */
export function resolveJavDbMovieIdentity(candidates, url, { baseUrl = "https://javdb.com", hint } = {}) {
    const native = candidates.map(normalizeMovieCarNum).filter(value => value !== null);
    const normalizedHint = normalizeMovieCarNum(hint);
    let carNum = native[0] ?? normalizedHint;
    let stateEligibility = getMovieStateEligibility(carNum);
    if (!native.length) {
        if (stateEligibility.eligible) stateEligibility = { eligible: false, reason: "missing" };
        return { carNum, stateEligibility };
    }
    if (native.some(value => value !== carNum)) {
        return { carNum, stateEligibility: { eligible: false, reason: /** @type {const} */ ("conflicting") } };
    }

    let displayCarNum;
    if (stateEligibility.reason === "label-only" && typeof url === "string" && url) {
        const movieId = extractJavDbMovieId(url, baseUrl);
        if (movieId && /^[A-Za-z0-9_-]{2,64}$/.test(movieId) && detectSite(new URL(url, baseUrl)).isJavDB) {
            displayCarNum = carNum;
            carNum = `JAVDB-${movieId.toUpperCase()}`;
            stateEligibility = getMovieStateEligibility(carNum);
        }
    }
    if (stateEligibility.eligible && normalizedHint && normalizedHint !== carNum && normalizedHint !== displayCarNum) {
        const suffix = carNum?.startsWith(normalizedHint) ? carNum.slice(normalizedHint.length) : "";
        const matchesFullNumber = !displayCarNum && getMovieStateEligibility(normalizedHint).reason === "label-only"
            && /^(?:[.-]|\d)/.test(suffix) && /\d/.test(suffix);
        if (!matchesFullNumber) stateEligibility = { eligible: false, reason: "conflicting" };
    }
    return { carNum, stateEligibility, ...(displayCarNum && { displayCarNum }) };
}

export { normalizeMovieCarNum as normalizeCarNum };
