package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.parsers.DEEPL_PRO_ENDPOINT
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.parsers.TranslationProvider
import androidx.compose.material3.Text

@Composable
fun TranslationScreen(model: TranslationViewModel, padding: PaddingValues) {
    val current by model.state.collectAsStateWithLifecycle()
    val status by model.status.collectAsStateWithLifecycle()
    var editing by rememberSaveable { mutableStateOf<TranslationProvider?>(null) }
    SettingsPanel(model, padding) {
        val profiles = current
        if (profiles == null) {
            if (!status.busy) Pill("重新读取", model::reload)
        } else {
            Group("按列表顺序尝试") {
                profiles.forEachIndexed { index, profile ->
                    val name = profile.provider.label
                    SettingRow(name, if (profile.enabled) "已启用" else "已停用", onClick = { editing = profile.provider }) {
                        if (index > 0) GlyphButton(Glyph.UP, "上移 " + name, { model.move(index, index - 1) })
                        if (index < profiles.lastIndex) GlyphButton(Glyph.DOWN, "下移 " + name, { model.move(index, index + 1) })
                    }
                }
            }
            Pill("保存翻译设置", model::save, active = true, enabled = !status.busy)
        }
    }
    current?.firstOrNull { it.provider == editing }?.let { profile ->
        TranslationProfileSheet(profile, { editing = null }) { updated ->
            model.edit(updated)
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
            if (provider.configurableEndpoint) {
                FormField(endpoint, { endpoint = it.take(2048) }, "HTTPS 接口地址", keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Next, validate = {
                        if (enabled || it.isNotBlank()) connectionAddressIssue(it, defaultPort = true) else null
                    })
            }
            if (provider == TranslationProvider.DEEPL) ChipRail {
                Pill("免费接口", { endpoint = provider.endpoint }, endpoint == provider.endpoint, compact = true)
                Pill("付费接口", { endpoint = DEEPL_PRO_ENDPOINT }, endpoint == DEEPL_PRO_ENDPOINT, compact = true)
            }
            if (provider.model.isNotEmpty()) FormField(model, { model = it.take(160) }, "模型 ID", imeAction = ImeAction.Next,
                validate = { value -> "请输入模型 ID。".takeIf { enabled && value.isBlank() } })
            if (provider.usesKey) {
                val hint = when {
                    profile.apiKey.isNotEmpty() && !forgetKey && endpoint.trim() == profile.endpoint -> "已保存密钥，可输入新密钥"
                    provider == TranslationProvider.DEEPLX -> "API 密钥（可选）"
                    else -> "API 密钥"
                }
                FormField(secret, { secret = it.take(4096) }, hint, secret = true, validate = { value ->
                    "密钥中有无效字符。".takeIf { value.trim().any { character -> character !in '!'..'~' } }
                })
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
