// @ts-check

export const OFFLINE_PROVIDER_INTEGRATIONS = new Map([["115", "one115"], ["123", "pan123"]]);

/** @param {{status?: string, submissionOutcome?: string, errorCode?: string}} record */
export function isOfflineSubmissionPending(record) {
    return record.status === "pending" || record.submissionOutcome === "unknown"
        || (!record.submissionOutcome && record.status === "failed" && ["TIMEOUT", "NETWORK_ERROR", "ABORTED"].includes(record.errorCode ?? ""));
}

/** @param {Record<string,any>} record @param {any} [verification] */
export function needsOfflineAttention(record, verification = record.verification) {
    return isOfflineSubmissionPending(record) || record.status === "failed"
        || ["failed", "undersized", "unverified", "timeout", "cancelled", "disabled"].includes(verification?.status)
        || verification?.renameWarning === true || verification?.cleanupWarning === true || verification?.marked === false
        || Boolean(verification?.renameCode && !["RENAMED", "UNCHANGED"].includes(verification.renameCode));
}
