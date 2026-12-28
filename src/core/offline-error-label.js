// @ts-check

/** User-facing offline errors must exclude request URLs and credentials. @param {unknown} code */
export function offlineErrorLabel(code) {
    if (["AUTH_REQUIRED", "TOKEN_EXPIRED", "TOKEN_MISSING"].includes(String(code))) return "云盘授权已失效，请重新登录";
    if (code === "TIMEOUT") return "云盘响应超时，请先核实任务";
    if (code === "NETWORK_ERROR") return "连接云盘失败，请检查网络";
    if (code === "CIRCUIT_OPEN") return "云盘暂不可用，请稍后重试";
    if (code === "OFFLINE_SIGN_FAILED") return "115 离线签名无效，请稍后重试";
    if (code === "NOT_FOUND") return "离线保存目录不存在或已失效，请重新选择目录";
    if (code === "QUOTA_EXCEEDED") return "云盘空间不足，请清理空间后重试";
    if (code === "RATE_LIMITED") return "云盘请求过于频繁，请稍后重试";
    if (code === "CF_BLOCKED") return "请打开云盘网页完成安全验证后重试";
    if (code === "OPERATION_FAILED") return "云盘拒绝创建离线任务，请检查链接与保存目录";
    if (code === "CONTENT_REJECTED") return "云盘拒绝请求，请检查访问权限";
    return "离线提交失败，请检查授权后重试";
}
