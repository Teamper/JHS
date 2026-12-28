// @ts-check

export const JHS_ERROR_CODES = Object.freeze([
    "NETWORK_ERROR", "TIMEOUT", "AUTH_REQUIRED", "VIP_REQUIRED", "HOST_PERMISSION_REQUIRED", "NOT_FOUND", "PARSE_ERROR",
    "RESPONSE_TOO_LARGE", "RATE_LIMITED", "ABORTED", "UNSUPPORTED", "UNAVAILABLE", "INVALID_RESPONSE", "INVALID_URL", "INVALID_MAGNET",
    "CF_BLOCKED", "CIRCUIT_OPEN", "TASK_EXISTS", "OPERATION_FAILED", "OFFLINE_SIGN_FAILED",
    "MISSING_DEPENDENCY", "UNDECLARED_DEPENDENCY", "DUPLICATE_TOKEN", "BOOTSTRAP_FAILED",
    "BUDGET_EXCEEDED", "QUOTA_EXCEEDED", "CONTENT_REJECTED", "EMPTY_RESULT", "TRUNCATED_RESULT",
]);

export class JhsError extends Error {
    /** @param {string} code @param {string} message @param {{source?: string, retryable?: boolean, cause?: unknown, details?: Record<string, unknown>}} [options] */
    constructor(code, message, options = {}) {
        super(message, { cause: options.cause });
        if (!JHS_ERROR_CODES.includes(code)) throw new TypeError(`Unknown JhsError code: ${code}`);
        this.name = "JhsError";
        this.code = code;
        this.source = options.source ?? "jhs";
        this.retryable = options.retryable ?? false;
        this.details = options.details ? Object.freeze({ ...options.details }) : null;
    }

    /** @param {unknown} error @param {string} [source] */
    static from(error, source = "jhs") {
        if (error instanceof JhsError) return error;
        if (error instanceof DOMException && error.name === "AbortError") {
            return new JhsError("ABORTED", "请求已取消", { source, cause: error });
        }
        const message = error instanceof Error ? error.message : String(error ?? "未知错误");
        return new JhsError("NETWORK_ERROR", message, { source, cause: error, retryable: true });
    }

    toJSON() {
        return { code: this.code, message: this.message, source: this.source, retryable: this.retryable, details: this.details };
    }
}

const TRANSIENT_BLOCK_CODES = new Set(["RATE_LIMITED", "CIRCUIT_OPEN", "CF_BLOCKED"]);

/** @param {AbortSignal | undefined} signal */
export function throwIfAborted(signal) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

/** @param {unknown} error @returns {boolean} */
export function isAbortError(error) {
    if (!error || typeof error !== "object") return false;
    const item = /** @type {Record<string, any>} */ (error);
    return item.code === "ABORTED" || item.name === "AbortError";
}

/** @param {unknown} error @returns {boolean} */
export function isNotFoundError(error) {
    if (!error || typeof error !== "object") return false;
    const item = /** @type {Record<string, any>} */ (error);
    return item.code === "NOT_FOUND" || item.details?.status === 404 || item.status === 404;
}

/** @param {unknown} error @returns {boolean} */
export function isTransientBlockError(error) {
    if (!error || typeof error !== "object") return false;
    const item = /** @type {Record<string, any>} */ (error);
    return TRANSIENT_BLOCK_CODES.has(item.code);
}
