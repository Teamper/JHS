package io.github.teamper.jhs.library

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*

@Composable
internal fun LibrarySearch(value: String, change: (String) -> Unit) {
    val colors = jhsPalette
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val requester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    val hint = "番号、标题、演员或备注"
    val style = MaterialTheme.typography.bodyMedium.copy(color = colors.text)
    BasicTextField(value, change,
        Modifier.fillMaxWidth().height(48.dp).testTag("library-search").focusRequester(requester)
            .onFocusChanged { focused = it.isFocused }.semantics { contentDescription = hint },
        singleLine = true, textStyle = style, cursorBrush = SolidColor(colors.tint),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { keyboard?.hide(); focus.clearFocus() }),
    ) { inner ->
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            LiquidGlassSurface(Modifier.fillMaxWidth().height(42.dp), active = focused) {
                Row(Modifier.fillMaxSize().padding(start = JhsSpace.sm, end = if (value.isEmpty()) JhsSpace.sm else 0.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    JhsIcon(Glyph.SEARCH, Modifier.size(18.dp), colors.text)
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) HomeSearchPrompt(hint, "搜索片库", style)
                        inner()
                    }
                    if (value.isNotEmpty()) {
                        Box(Modifier.size(42.dp).clip(CircleShape).clickable(role = Role.Button) {
                            change("")
                            requester.requestFocus()
                            keyboard?.show()
                        }, contentAlignment = Alignment.Center) {
                            JhsIcon(Glyph.CLOSE, Modifier.size(17.dp), colors.text, "清除搜索内容")
                        }
                    }
                }
            }
        }
    }
}
