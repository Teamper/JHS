package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.*
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.parsers.DEEPL_PRO_ENDPOINT
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.parsers.TranslationProvider
import top.yukonga.miuix.kmp.basic.Text

@Composable
internal fun TranslationSettings(vm: JhsViewModel) {
    val scope = rememberCoroutineScope()
    val task = remember(scope) { PanelTask(scope) }
    var draft by remember { mutableStateOf<List<TranslationProfile>?>(null) }
    var editing by remember { mutableStateOf<TranslationProvider?>(null) }
    val load = { task.run { draft = vm.connections.translationProfiles() } }
    LaunchedEffect(vm) { load() }
    val profiles = draft
    task.message?.let { Text(it, color = jhsPalette.secondary) }
    if (profiles == null) {
        if (task.busy) Text("正在读取翻译服务…", color = jhsPalette.secondary)
        else Pill("重新读取", load)
        return
    }
    fun move(index: Int, destination: Int) {
        draft = profiles.toMutableList().apply { add(destination, removeAt(index)) }
    }
    Group("按列表顺序尝试") {
        profiles.forEachIndexed { index, profile ->
            SettingRow(profile.provider.label, if (profile.enabled) "已启用" else "已停用",
                onClick = { editing = profile.provider }) {
                if (index > 0) GlyphButton(Glyph.UP, "上移 ${profile.provider.label}", { move(index, index - 1) })
                if (index < profiles.lastIndex) GlyphButton(Glyph.DOWN, "下移 ${profile.provider.label}", { move(index, index + 1) })
            }
        }
    }
    Pill(if (task.busy) "正在保存…" else "保存翻译设置", { task.run {
        vm.saveTranslation(profiles)
        task.message = "翻译设置已保存"
    } }, active = true, enabled = !task.busy)
    profiles.firstOrNull { it.provider == editing }?.let { profile ->
        TranslationProfileSheet(profile, { editing = null }) { updated ->
            draft = profiles.map { if (it.provider == updated.provider) updated else it }
            editing = null
        }
    }
}

@Composable
private fun TranslationProfileSheet(profile: TranslationProfile, close: () -> Unit, update: (TranslationProfile) -> Unit) {
    val provider = profile.provider
    GlassSheet(close) {
        var enabled by remember { mutableStateOf(profile.enabled) }
        var endpoint by remember { mutableStateOf(profile.endpoint) }
        var model by remember { mutableStateOf(profile.model) }
        var secret by remember { mutableStateOf("") }
        var forgetKey by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(null) }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(provider.label)
            ToggleRow("启用服务", enabled) { enabled = it }
            if (provider.configurableEndpoint) SearchField(endpoint, { endpoint = it.take(2048) }, "完整 HTTPS 接口地址")
            if (provider == TranslationProvider.DEEPL) ChipRail {
                Pill("免费接口", { endpoint = provider.endpoint }, endpoint == provider.endpoint, compact = true)
                Pill("付费接口", { endpoint = DEEPL_PRO_ENDPOINT }, endpoint == DEEPL_PRO_ENDPOINT, compact = true)
            }
            if (provider.model.isNotEmpty()) SearchField(model, { model = it.take(160) }, "模型 ID")
            if (provider.usesKey) {
                val hint = when {
                    profile.apiKey.isNotEmpty() && !forgetKey && endpoint.trim() == profile.endpoint -> "已保存密钥，可输入新密钥"
                    provider == TranslationProvider.DEEPLX -> "API 密钥（可选）"
                    else -> "API 密钥"
                }
                SearchField(secret, { secret = it.take(4096) }, hint, secret = true)
                if (profile.apiKey.isNotEmpty() && !forgetKey) Pill("清除原密钥", { forgetKey = true }, compact = true)
            }
            error?.let { Text(it, color = jhsPalette.danger) }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("取消", close)
                Pill("确定", {
                    val oldKey = profile.apiKey.takeIf { !forgetKey && endpoint.trim() == profile.endpoint }.orEmpty()
                    try {
                        update(profile.copy(enabled = enabled, endpoint = endpoint, model = model,
                            apiKey = secret.trim().ifEmpty { oldKey }).normalized())
                    } catch (problem: IllegalArgumentException) { error = problem.message }
                }, active = true)
            }
        }
    }
}
