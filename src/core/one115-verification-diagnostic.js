// @ts-check

// Same-tab detail frames and their owning list share only a bounded, non-identifying result.
const key = "jhs_115_verification_v1";
const codes = new Set([
    "MARKING", "READ_TASK", "WAIT_TASK", "WAIT_INDEX", "READ_DIRECTORY", "CLEANUP", "RENAMING",
    "VERIFYING", "VERIFIED", "PENDING", "DISABLED", "ABORTED", "ACCOUNT_CHANGED", "ACCOUNT_UNVERIFIED",
    "TASK_NOT_FOUND", "TASK_UNVERIFIED", "TASK_FAILED", "MULTIPLE_TASKS", "TASK_FOLDER_CONFLICT", "FILE_ID_MISSING",
    "SCAN_LIMIT", "PARENT_LOOKUP_FAILED", "PARENT_SELF", "PARENT_MISSING", "LIST_FAILED", "PAGE_INVALID", "FILE_NOT_FOUND", "FILE_CONFLICT", "SIZE_CONFLICT",
    "VIDEO_UNKNOWN", "DIRECTORY_UNVERIFIED", "CLEANUP_UNCONFIRMED", "VIDEO_UNDERSIZED", "TASK_SUBFOLDER",
]);

const renameCodes = new Set(["AMBIGUOUS", "TEMPLATE", "DISC", "COLLISION", "COLLISION_UNVERIFIED", "DISABLED", "BUSY", "UNCONFIRMED", "RENAMED", "UNCHANGED"]);

/** @param {any} result */
function completion(result) {
    return {
        ...(renameCodes.has(result?.renameCode) && { renameCode: String(result.renameCode) }),
        ...(typeof result?.marked === "boolean" && { marked: result.marked }),
        ...(result?.cleanupWarning === true && { cleanupWarning: true }),
    };
}

/** @param {string} code @param {boolean} ed2k @param {number} [elapsedMs] @param {unknown} [outcome] */
export function record115Verification(code, ed2k, elapsedMs, outcome) {
    if (!codes.has(code)) return;
    try {
        const entry = JSON.stringify({ code, ed2k, at: Date.now(), elapsedMs, ...completion(outcome) });
        sessionStorage.setItem(key, entry);
        sessionStorage.setItem(key + (ed2k ? "_ed2k" : "_magnet"), entry);
    }
    catch { /* Optional diagnostics must not affect a submission. */ }
}

/** @param {"ed2k"|"magnet"} [type] */
export function recent115Verification(type) {
    try {
        const value = JSON.parse(sessionStorage.getItem(type ? key + "_" + type : key) || "null");
        const age = Date.now() - value?.at;
        if (codes.has(value?.code) && typeof value.ed2k === "boolean" && Number.isSafeInteger(value.at)
            && (!type || value.ed2k === (type === "ed2k")) && age >= 0 && age <= 1800000) {
            return { code: String(value.code), type: value.ed2k ? "ed2k" : "magnet", at: Number(value.at), ...completion(value),
                ...(Number.isSafeInteger(value.elapsedMs) && value.elapsedMs >= 0 && { elapsedMs: value.elapsedMs }) };
        }
    } catch { /* Same-origin session storage may be disabled. */ }
    return undefined;
}
