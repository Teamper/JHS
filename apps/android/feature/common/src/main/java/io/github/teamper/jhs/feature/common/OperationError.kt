package io.github.teamper.jhs.feature.common

import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.session.HttpStatusException

fun operationError(error: Throwable, fallback: String = "操作失败，请重试。"): String = when (error) {
    is CatalogAccessRequired -> "请在官方来源完成登录或验证。"
    is HttpStatusException -> "来源请求失败（HTTP " + error.code + "）。"
    else -> when (val message = error.message) {
        "此数据来自更新版本的 JHS。", "备份数据版本无效。", "请输入清单名称。",
        "这条操作已失效。", "这条操作已撤销。", "作品已有更新，请先检查最新状态。",
        "请输入 HTTPS WebDAV 地址，连接凭证请分别填写。", "发现多份旧 WebDAV 连接，请重新保存所用连接。",
        "请更新系统 WebView 以启用独立账号会话。", "此地址不属于所选会话。", "请先关闭该账号的会话页面。",
        "已有会话页面打开。", "无法读取备份文件。", "备份文件过大。",
        "请先连接 123 云盘会话。", "123 云盘授权无效。", "请先连接 115 云盘会话。",
        "123 云盘请求失败，请检查登录状态。", "115 未返回账号身份。", "115 改名结果待确认，请重新匹配。",
        "作品番号不完整。", "磁力链接格式无效。", "匹配视频已移动或改名，请重新匹配。",
        "该文件名已有另一份字幕回执，请先核对 115 目录。", "115 已有同名文件，请在云盘核对。",
        "115 账号已切换，请重新匹配视频。", "请切换到上传字幕的 115 账号。", "115 账号已切换。",
        "账号已切换，请重新核对云盘任务。", "账号已切换，提交回执待核实。", "请切换到该回执对应的云盘账号。",
        "115 拒绝了任务，请在云盘核对原因。", "115 任务结果待核实。", "123 拒绝了任务，请在云盘核对原因。",
        "123 任务结果待核实。", "回执已更新。", "此旧回执缺少任务标识，请到对应云盘手动核对。",
        "没有可导出的数据。", "备份数据格式无效。", "备份内没有可恢复的数据。", "找不到恢复点。", "请输入媒体库 HTTPS 地址。", "请输入 API 密钥。", "缺少番号。",
        "已有字幕文件正在保存。", "无法保存字幕文件。" -> message
        else -> fallback
    }
}
