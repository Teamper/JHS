package io.github.teamper.jhs.android

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.spring
import androidx.compose.animation.slideInHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import io.github.teamper.jhs.design.jhsPalette
import io.github.teamper.jhs.design.suspendPageInput

@Composable
internal fun RetainedPage(foreground: Boolean, visible: Boolean = true, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().suspendPageInput(!foreground).drawWithContent { if (visible) drawContent() }) {
        content()
    }
}

@Composable
internal fun PageOverlay(foreground: Boolean, content: @Composable () -> Unit) {
    val entered = remember { MutableTransitionState(false).apply { targetState = true } }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    AnimatedVisibility(entered, Modifier.fillMaxSize(), enter = slideInHorizontally(spring(stiffness = 560f)) {
        if (rtl) -it else it
    }) {
        Box(Modifier.fillMaxSize().background(jhsPalette.canvas).suspendPageInput(!foreground)) {
            content()
        }
    }
}
