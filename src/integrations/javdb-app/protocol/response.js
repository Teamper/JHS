// @ts-check
import { JhsError, isAbortError } from "../../../core/jhs-error.js";
const authActions = new Set(["JWTVerificationError", "Unauthorized", "LoginRequired", "TokenInvalid", "TokenExpired"]);
/** @param {unknown} error */
export function sanitizeTransportError(error) {
    if (isAbortError(error)) return error;
    if (!(error instanceof JhsError)) return new Error("JavDB App 请求失败");
    switch (error.code) {
        case "TIMEOUT": return new JhsError("TIMEOUT", "JavDB App 请求超时", { source: "javdb-app" });
        case "RATE_LIMITED": return new JhsError("RATE_LIMITED", "JavDB App 请求过于频繁，请稍后再试", { source: "javdb-app" });
        case "CIRCUIT_OPEN": return new JhsError("CIRCUIT_OPEN", "JavDB App 服务暂不可用，请稍后再试", { source: "javdb-app" });
        case "CF_BLOCKED": return new JhsError("CF_BLOCKED", "JavDB App 触发安全验证", { source: "javdb-app" });
        default: return new JhsError(error.code || "NETWORK_ERROR", "JavDB App 请求失败", { source: "javdb-app" });
    }
}

const upgrades = new Set(["UpgradeRequired", "UpdateRequired", "AppUpgradeRequired", "AppVersionTooLow", "VersionTooLow", "ForceUpdate"]);
const rejected = new Set(["InvalidSignature", "SignatureInvalid", "SignatureError", "InvalidAppKey", "ProtocolRejected", "InvalidSign"]);
/** @typedef {"ok"|"device-expired"|"auth-required"|"resource-missing"|"rate-limited"|"upgrade-required"|"protocol-rejected"|"malformed"} Kind */

/** @param {{status:number,data?:any,responseText?:string}} response @param {{method:string,registration:boolean}} options */
export function classifyAppResponse(response, { method, registration }) {
    const { status } = response;
    let payload = response.data ?? response.responseText;
    if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    const raw = payload?.action;
    const action = authActions.has(raw) || upgrades.has(raw) || rejected.has(raw)
        || ["ResourceNotFound", "DeviceExpired", "RateLimited", "TooManyRequests"].includes(raw) ? raw : undefined;
    /** @param {Kind} kind @param {any} [data] */
    const result = (kind, data = null) => ({ kind, status, data, action });
    if (status === 204 && method === "DELETE") return result("ok");
    if (status === 429 || action === "RateLimited" || action === "TooManyRequests") return result("rate-limited");
    if (status === 426 || upgrades.has(action)) return result("upgrade-required");
    if (rejected.has(action)) return result("protocol-rejected");
    if (!registration && action === "DeviceExpired") return result("device-expired");
    if (authActions.has(action) || status === 401 || status === 403) return result("auth-required");
    if (action === "ResourceNotFound" || status === 404) return result("resource-missing");
    if (status >= 200 && status < 300 && [true, 1].includes(payload?.success)) return result("ok", payload.data);
    return result("malformed");
}

/** @param {ReturnType<typeof classifyAppResponse>} classified @param {{token?:string}} options */
export function toAppError({ kind, status, action }, { token }) {
    const [code, message] = {
        "auth-required": ["AUTH_REQUIRED", token ? "JavDB App 登录已失效，请重新登录" : "请先登录 JavDB App"],
        "resource-missing": ["NOT_FOUND", "JavDB App 未找到对应内容"],
        "rate-limited": ["RATE_LIMITED", "JavDB App 请求过于频繁，请稍后再试"],
        "upgrade-required": ["UNSUPPORTED", "JavDB App 需要升级"],
        "protocol-rejected": ["INVALID_RESPONSE", "JavDB App 协议被拒绝"],
        "device-expired": ["INVALID_RESPONSE", "设备已失效，请重试"],
        malformed: ["INVALID_RESPONSE", "JavDB App 响应异常"],
        ok: ["INVALID_RESPONSE", "JavDB App 请求失败"],
    }[kind];
    return new JhsError(code, message, { source: "javdb-app", details: { status, reason: kind, action } });
}
