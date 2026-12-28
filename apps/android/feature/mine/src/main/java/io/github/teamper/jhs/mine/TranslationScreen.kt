package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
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
            val first = profiles.firstOrNull { it.enabled }
            Text(if (first == null) "当前没有启用的服务。启用并保存后才能翻译标题。"
                else "开启「标题翻译」后，可见标题将发给 ${first.provider.label}。请求失败时会依次尝试其他已启用的服务。",
                color = if (first == null) jhsPalette.warning else jhsPalette.secondary,
                style = MaterialTheme.typography.bodySmall)
            profiles.forEachIndexed { index, profile ->
                val name = profile.provider.label
                SettingsCard {
                    Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                        SettingIcon(Glyph.TRANSLATE)
                        Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                        JhsSwitch(profile.enabled, { model.edit(profile.copy(enabled = it)) }, enabled = !status.busy,
                            modifier = Modifier.semantics { contentDescription = "启用 $name" })
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Pill("编辑", { editing = profile.provider }, compact = true, enabled = !status.busy)
                        Text("优先级 " + (index + 1), Modifier.padding(start = JhsSpace.sm),
                            style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
                        Spacer(Modifier.weight(1f))
                        GlyphButton(Glyph.UP, "上移 $name", { model.move(index, index - 1) }, enabled = !status.busy && index > 0)
                        GlyphButton(Glyph.DOWN, "下移 $name", { model.move(index, index + 1) }, enabled = !status.busy && index < profiles.lastIndex)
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
            ToggleRow("启用服务", enabled, Glyph.TRANSLATE) { enabled = it }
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
