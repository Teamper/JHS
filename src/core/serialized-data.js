// @ts-check

/** Canonical key order for stored JSON data. WebDAV also encodes explicit undefined array entries. @param {any} value @param {boolean} [explicitUndefined] @returns {string | undefined} */
export function stableJson(value, explicitUndefined = false) {
    if (explicitUndefined && value === undefined) return "undefined";
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(item => stableJson(item, explicitUndefined)).join(",") + "]";
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key], explicitUndefined)).join(",") + "}";
}

/** @param {string | undefined} text */
export function sha256Digest(text) { return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)); }

/** @param {string | undefined} text */
export async function sha256Hex(text) {
    const digest = await sha256Digest(text);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
