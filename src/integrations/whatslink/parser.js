// @ts-check
import { JhsError } from "../../core/jhs-error.js";

/** @param {any} data */
export function parseMagnetInspection(data) {
    if (data?.code === 429) throw new JhsError("RATE_LIMITED", "WhatsLink 请求过于频繁", { source: "whatslink" });
    if (data?.error || data?.success === false || data?.state === false || typeof data?.name !== "string" || !data.name.trim()
        || !Array.isArray(data.screenshots) || !Number.isSafeInteger(data.size) || data.size < 0
        || !Number.isSafeInteger(data.count) || data.count < 0) {
        throw new JhsError("INVALID_RESPONSE", "WhatsLink 返回的磁力信息无效", { source: "whatslink" });
    }
    const screenshots = [];
    for (const shot of data.screenshots) {
        const value = typeof shot === "string" ? shot : shot?.screenshot;
        if (typeof value !== "string" || !URL.canParse(value)) continue;
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username || url.password) continue;
        screenshots.push(url.href);
        if (screenshots.length === 12) break;
    }
    return Object.freeze({
        name: data.name.trim().slice(0, 300), type: typeof data.type === "string" ? data.type : "",
        fileType: typeof data.file_type === "string" ? data.file_type : "",
        sizeBytes: data.size, count: data.count, screenshots: Object.freeze(screenshots),
    });
}
