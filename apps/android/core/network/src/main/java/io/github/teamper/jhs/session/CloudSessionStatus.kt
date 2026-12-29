package io.github.teamper.jhs.session

/** Sanitized reasons only. Provider messages can contain resource links and account data. */
enum class CloudSessionStatus(val description: String) {
    AUTH_EXPIRED("云盘授权已过期。"),
    QUOTA("云盘空间或离线额度不足。"),
    RATE_LIMITED("云盘请求过于频繁，请稍后重试。"),
    CHALLENGE("请在云盘官网完成安全验证。"),
    UNAVAILABLE("云盘暂时不可用，请稍后重试。"),
    UNCERTAIN_DISPATCH("任务结果待核实。");

    companion object {
        fun http(code: Int) = when (code) {
            401 -> AUTH_EXPIRED
            403 -> CHALLENGE
            429 -> RATE_LIMITED
            507 -> QUOTA
            else -> UNAVAILABLE
        }
    }
}

open class CloudSessionFailure(
    val status: CloudSessionStatus,
    message: String = status.description,
) : IllegalStateException(message)
