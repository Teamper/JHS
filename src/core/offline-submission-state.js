// @ts-check

export const OFFLINE_PROVIDER_INTEGRATIONS = new Map([["115", "one115"], ["123", "pan123"]]);

/** @param {{status?: string, submissionOutcome?: string, errorCode?: string}} record */
export function isOfflineSubmissionPending(record) {
    return record.status === "pending" || record.submissionOutcome === "unknown"
        || (!record.submissionOutcome && record.status === "failed" && ["TIMEOUT", "NETWORK_ERROR", "ABORTED"].includes(record.errorCode ?? ""));
}
