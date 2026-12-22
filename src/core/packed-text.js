// @ts-check

import { inflateSync, strFromU8 } from "fflate";

/** @param {string} payload */
function decodeBytes(payload) {
    const native = /** @type {typeof Uint8Array & {fromBase64?: (value: string) => Uint8Array}} */ (Uint8Array);
    if (native.fromBase64) return native.fromBase64(payload);
    const binary = atob(payload), bytes = new Uint8Array(binary.length);
    for (let offset = 0; offset < binary.length; offset++) bytes[offset] = binary.charCodeAt(offset);
    return bytes;
}

/** Synchronous, page-local reader for trusted build-time data, never executable code.
 * @param {string} payload @param {number} expectedCount
 * @returns {(index: number) => string}
 */
export function createPackedTextReader(payload, expectedCount) {
    /** @type {string[] | undefined} */
    let texts;
    return (index) => {
        if (!Number.isInteger(index) || index < 0 || index >= expectedCount) throw new RangeError("Invalid static text index");
        if (!texts) {
            try {
                const decoded = JSON.parse(strFromU8(inflateSync(decodeBytes(payload))));
                if (!Array.isArray(decoded) || decoded.length !== expectedCount || decoded.some(text => typeof text !== "string")) {
                    throw new TypeError("Invalid static text table");
                }
                texts = decoded;
                payload = "";
            } catch (cause) {
                throw Object.assign(new Error("JHS static text resources could not be decoded"), { code: "STATIC_TEXT_DECODE_FAILED", cause });
            }
        }
        return texts[index];
    };
}
