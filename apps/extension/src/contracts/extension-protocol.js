// @ts-check
import { JhsError, JHS_ERROR_CODES } from "../../../../src/core/jhs-error.js";
export const CHANNEL = "jhs-extension-v1";
export const EXTENSION_STATE_METHODS = Object.freeze([
    "addBlacklistItem", "addFavoriteActressList", "appendOfflineHistory", "batchSaveBlacklistCarList",
    "batchUpdateFavoriteActressProfiles", "clearActressProfileBackfillAttempts", "clearFinishedOfflineHistory", "clearPersonalRating", "confirmOfflineSubmission",
    "getActivityLog", "getActressProfileBackfillSnapshot", "getActressProfileBackfillState", "getBlacklist", "getBlacklistCarList", "getBlacklistMap", "getCarList", "getCarMap",
    "getFavoriteActressList", "getListActivity", "getNewVideoDecisions", "getOfflineHistory",
    "getActressWorkIndex", "mergeActressWorkIndex", "clearActressWorkIndex",
    "getPersonalRatings", "getState", "patch", "rebindFavoriteActress", "remove", "removeBlacklistActor", "removeBlacklistActors", "removeBlacklistedMovie",
    "removeFavoriteActress", "removeFromNewVideoList", "removeOfflineHistory", "setCollectionMembership",
    "setNewVideoDecision", "setPersonalRating", "toggle", "undoTransaction", "updateBlacklistItem", "updateFavoriteActress", "updateOfflineVerification",
]);

/** Internal wrapper so pack() distinguishes encoded FormData from user objects carrying a "$jhs" key. */
class EncodedFormData {
    /** @param {Array<[string, any]>} entries */
    constructor(entries) {
        this.entries = entries;
    }
}

/** @param {Uint8Array} bytes @returns {string} */
function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/** @param {string} base64 @returns {Uint8Array<ArrayBuffer>} */
function base64ToBytes(base64) {
    const binary = atob(base64);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * Convert FormData request bodies (including Blob/File bytes) into a JSON-safe transport wrapper.
 * @param {any} data
 * @returns {Promise<any>}
 */
export async function encodeRequestData(data) {
    if (typeof FormData === "undefined" || !(data instanceof FormData)) return data;
    /** @type {Array<[string, any]>} */
    const entries = [];
    for (const [key, value] of data.entries()) {
        if (typeof Blob !== "undefined" && value instanceof Blob) {
            const bytes = new Uint8Array(await value.arrayBuffer());
            const isFile = typeof File !== "undefined" && value instanceof File;
            const name = isFile ? value.name : ("name" in value && typeof value.name === "string" ? value.name : "blob");
            entries.push([key, {
                $jhs: isFile ? "file" : "blob",
                name,
                type: value.type || "",
                ...(isFile ? { lastModified: value.lastModified } : {}),
                base64: bytesToBase64(bytes),
            }]);
        } else {
            entries.push([key, String(value)]);
        }
    }
    return new EncodedFormData(entries);
}

// Chrome messaging uses JSON. Preserve the values used by existing service contracts.
/** @param {any} value @returns {any} */
export function pack(value) {
    if (value === undefined) return { $jhs: "undefined" };
    if (value instanceof EncodedFormData) return { $jhs: "form-data", entries: value.entries };
    if (value instanceof Map) return { $jhs: "map", value: pack([...value]) };
    if (value instanceof Set) return { $jhs: "set", value: pack([...value]) };
    if (value instanceof ArrayBuffer) return { $jhs: "bytes", value: Array.from(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) return pack(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    if (Array.isArray(value)) return value.map(pack);
    if (value && typeof value === "object" && Object.hasOwn(value, "$jhs")) return { $jhs: "record", value: Object.entries(value).map(([key, item]) => [key, pack(item)]) };
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item !== "function" && !(item instanceof AbortSignal)).map(([key, item]) => [key, pack(item)]));
    return value;
}

/** @param {any} value @returns {any} */
export function unpack(value) {
    if (Array.isArray(value)) return value.map(unpack);
    if (!value || typeof value !== "object") return value;
    if (value.$jhs === "undefined") return undefined;
    if (value.$jhs === "form-data") {
        const form = new FormData();
        for (const [key, entry] of Array.isArray(value.entries) ? value.entries : []) {
            if (typeof entry === "string") {
                form.append(key, entry);
            } else if (entry?.$jhs === "file" && typeof entry.base64 === "string") {
                const bytes = base64ToBytes(entry.base64);
                const filename = entry.name || "blob";
                const file = new File([bytes], filename, {
                    type: entry.type || "",
                    ...(typeof entry.lastModified === "number" ? { lastModified: entry.lastModified } : {}),
                });
                form.append(key, file, filename);
            } else if (entry?.$jhs === "blob" && typeof entry.base64 === "string") {
                const bytes = base64ToBytes(entry.base64);
                const blob = new Blob([bytes], { type: entry.type || "" });
                form.append(key, blob, entry.name || "blob");
            }
        }
        return form;
    }
    if (value.$jhs === "map") return new Map(unpack(value.value));
    if (value.$jhs === "set") return new Set(unpack(value.value));
    if (value.$jhs === "bytes") return new Uint8Array(value.value).buffer;
    if (value.$jhs === "record") return Object.fromEntries(value.value.map((/** @type {[string, any]} */ pair) => [pair[0], unpack(pair[1])]));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpack(item)]));
}

/** @param {any} error */
export function failure(error) {
    return { ok: false, error: { name: error.name, message: error.message, code: error.code, retryable: error.retryable, details: error.details } };
}

/** @param {any} message */
export function checkMessage(message) {
    if (message?.channel !== CHANNEL || typeof message.id !== "string" || typeof message.method !== "string" || !Array.isArray(message.args)) throw new TypeError("扩展消息格式无效");
}

/** @param {any} response @returns {any} */
export function unwrapResponse(response) {
    if (response?.ok === true) return unpack(response.value);
    const error = response?.error;
    const message = error?.message || "扩展后台连接中断";
    if (JHS_ERROR_CODES.includes(error?.code)) throw new JhsError(error.code, message, { source: "extension", details: error.details, retryable: error.retryable });
    throw Object.assign(new Error(message), error);
}
