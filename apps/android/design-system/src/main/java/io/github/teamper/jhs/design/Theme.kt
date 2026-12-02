package io.github.teamper.jhs.design

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme as materialDark
import androidx.compose.material3.lightColorScheme as materialLight
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import top.yukonga.miuix.kmp.theme.MiuixTheme
import top.yukonga.miuix.kmp.theme.darkColorScheme
import top.yukonga.miuix.kmp.theme.lightColorScheme

enum class ThemeMode(val label: String) { SYSTEM("随系统"), DARK("深色"), LIGHT("浅色") }
enum class AccentMode(val label: String) { INDIGO("电光蓝"), CORAL("珊瑚绯红"), DYNAMIC("动态取色") }
enum class GlassMode(val label: String) { AUTO("自动"), BLUR("模糊"), CLEAR("轻透"), SOLID("减弱透明度") }

@Immutable
data class JhsPalette(
    val dark: Boolean,
    val canvas: Color,
    val surface: Color,
    val elevated: Color,
    val recessed: Color,
    val text: Color,
    val secondary: Color,
    val hairline: Color,
    val accent: Color,
    val onAccent: Color,
    val danger: Color,
)

fun palette(dark: Boolean, accent: AccentMode, dynamic: Color? = null): JhsPalette {
    val foreground = if (dark) Color(0xFFF5F7FF) else Color(0xFF111622)
    val indigo = if (dark) Color(0xFF6D8CFF) else Color(0xFF2F54EB)
    val coral = if (dark) Color(0xFFFF8C93) else Color(0xFFB22B4A)
    val surface = if (dark) Color(0xFF1A1F2B) else Color(0xFFE8ECF2)
    val preferred = when (accent) {
        AccentMode.INDIGO -> indigo
        AccentMode.CORAL -> coral
        AccentMode.DYNAMIC -> dynamic?.takeIf { contrast(it, surface) >= 4.5 } ?: indigo
    }
    val onAccent = if (contrast(preferred, Color(0xFF080A0F)) >= 4.5) Color(0xFF080A0F) else Color.White
    return JhsPalette(
        dark, if (dark) Color(0xFF080A0F) else Color(0xFFF4F6F9),
        if (dark) Color(0xFF12151D) else Color.White, if (dark) Color(0xFF1A1F2B) else Color.White,
        if (dark) Color(0xFF0E1118) else Color(0xFFE8ECF2), foreground,
        if (dark) Color(0xFFB3BED5) else Color(0xFF4B586E),
        (if (dark) Color.White else Color(0xFF111622)).copy(alpha = .08f),
        preferred, onAccent, coral,
    )
}

internal fun contrast(first: Color, second: Color): Double {
    val a = first.luminance().toDouble()
    val b = second.luminance().toDouble()
    return (maxOf(a, b) + .05) / (minOf(a, b) + .05)
}

private val LocalPalette = staticCompositionLocalOf { palette(true, AccentMode.INDIGO) }
val LocalGlassMode = staticCompositionLocalOf { GlassMode.AUTO }
val jhsPalette: JhsPalette @Composable get() = LocalPalette.current

@Composable
fun JhsTheme(mode: ThemeMode, accent: AccentMode, glass: GlassMode, content: @Composable () -> Unit) {
    val dark = when (mode) { ThemeMode.SYSTEM -> isSystemInDarkTheme(); ThemeMode.DARK -> true; ThemeMode.LIGHT -> false }
    val context = LocalContext.current
    val dynamic = if (Build.VERSION.SDK_INT >= 31 && accent == AccentMode.DYNAMIC) {
        Color(context.getColor(if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_700))
    } else null
    val colors = remember(dark, accent, dynamic) { palette(dark, accent, dynamic) }
    val miuix = if (dark) darkColorScheme(primary = colors.accent, onPrimary = colors.onAccent,
        background = colors.canvas, surface = colors.surface, onBackground = colors.text, onSurface = colors.text)
    else lightColorScheme(primary = colors.accent, onPrimary = colors.onAccent,
        background = colors.canvas, surface = colors.surface, onBackground = colors.text, onSurface = colors.text)
    val material = if (dark) materialDark(primary = colors.accent, onPrimary = colors.onAccent,
        background = colors.canvas, surface = colors.surface, onSurface = colors.text)
    else materialLight(primary = colors.accent, onPrimary = colors.onAccent,
        background = colors.canvas, surface = colors.surface, onSurface = colors.text)
    CompositionLocalProvider(LocalPalette provides colors, LocalGlassMode provides glass) {
        MiuixTheme(colors = miuix) { MaterialTheme(colorScheme = material, content = content) }
    }
}
