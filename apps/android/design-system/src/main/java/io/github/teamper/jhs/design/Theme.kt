package io.github.teamper.jhs.design

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode

@Immutable
data class JhsTokens(
    val dark: Boolean,
    val canvas: Color,
    val recessed: Color,
    val surface: Color,
    val elevated: Color,
    val surfaceHighest: Color,
    val text: Color,
    val secondary: Color,
    val hairline: Color,
    val accent: Color,
    val onAccent: Color,
    val success: Color,
    val warning: Color,
    val danger: Color,
) {
    val surfaces: List<Color> get() = listOf(canvas, recessed, surface, elevated, surfaceHighest)
}

object JhsSpace {
    val xxs = 4.dp
    val xs = 8.dp
    val sm = 12.dp
    val md = 16.dp
    val lg = 24.dp
    val xl = 32.dp
}

internal fun palette(dark: Boolean, accent: AccentMode, dynamic: Color? = null): JhsTokens {
    val surfaces = if (dark) {
        listOf(Color(0xFF080A0F), Color(0xFF0E1118), Color(0xFF12151D), Color(0xFF1A1F2B), Color(0xFF252B39))
    } else {
        listOf(Color(0xFFF4F6F9), Color(0xFFE8ECF2), Color(0xFFF8FAFC), Color(0xFFFBFCFE), Color.White)
    }
    val foreground = if (dark) Color(0xFFF5F7FF) else Color(0xFF111622)
    val indigo = if (dark) Color(0xFF6D8CFF) else Color(0xFF2F54EB)
    val coral = if (dark) Color(0xFFFF8C93) else Color(0xFFB22B4A)
    val preferred = when (accent) {
        AccentMode.INDIGO -> indigo
        AccentMode.CORAL -> coral
        AccentMode.DYNAMIC -> dynamic?.takeIf { candidate -> surfaces.all { contrast(candidate, it) >= 4.5 } } ?: indigo
    }
    val darkInk = Color(0xFF080A0F)
    val onAccent = if (contrast(preferred, darkInk) >= 4.5) darkInk else Color.White
    return JhsTokens(
        dark = dark,
        canvas = surfaces[0],
        recessed = surfaces[1],
        surface = surfaces[2],
        elevated = surfaces[3],
        surfaceHighest = surfaces[4],
        text = foreground,
        secondary = if (dark) Color(0xFFB3BED5) else Color(0xFF4B586E),
        hairline = (if (dark) Color.White else foreground).copy(alpha = .10f),
        accent = preferred,
        onAccent = onAccent,
        success = if (dark) Color(0xFF72D5A3) else Color(0xFF176641),
        warning = if (dark) Color(0xFFF5CC73) else Color(0xFF875100),
        danger = coral,
    )
}

internal fun contrast(first: Color, second: Color): Double {
    val a = first.luminance().toDouble()
    val b = second.luminance().toDouble()
    return (maxOf(a, b) + .05) / (minOf(a, b) + .05)
}

private fun JhsTokens.colorScheme() = (if (dark) darkColorScheme() else lightColorScheme()).copy(
    primary = accent,
    onPrimary = onAccent,
    primaryContainer = recessed,
    onPrimaryContainer = accent,
    secondary = secondary,
    onSecondary = if (dark) Color.Black else Color.White,
    background = canvas,
    onBackground = text,
    surface = surface,
    onSurface = text,
    onSurfaceVariant = secondary,
    surfaceContainerLowest = canvas,
    surfaceContainerLow = recessed,
    surfaceContainer = surface,
    surfaceContainerHigh = elevated,
    surfaceContainerHighest = surfaceHighest,
    outline = secondary,
    outlineVariant = hairline,
    error = danger,
    onError = if (dark) Color.Black else Color.White,
)

private val jhsTypography = Typography(
    displayLarge = TextStyle(fontSize = 40.sp, lineHeight = 48.sp, fontWeight = FontWeight.SemiBold),
    headlineSmall = TextStyle(fontSize = 24.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold),
    titleLarge = TextStyle(fontSize = 22.sp, lineHeight = 30.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 17.sp, lineHeight = 24.sp, fontWeight = FontWeight.Medium),
    bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 21.sp),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
)

private val jhsShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

private val LocalTokens = staticCompositionLocalOf { palette(true, AccentMode.INDIGO) }
val LocalGlassMode = staticCompositionLocalOf { GlassMode.AUTO }
val jhsPalette: JhsTokens @Composable get() = LocalTokens.current

@Composable
fun JhsTheme(mode: ThemeMode, accent: AccentMode, glass: GlassMode, content: @Composable () -> Unit) {
    val dark = when (mode) {
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
    }
    val context = LocalContext.current
    val dynamic = if (Build.VERSION.SDK_INT >= 31 && accent == AccentMode.DYNAMIC) {
        Color(context.getColor(if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_700))
    } else null
    val colors = remember(dark, accent, dynamic) { palette(dark, accent, dynamic) }
    val material = remember(colors) { colors.colorScheme() }
    CompositionLocalProvider(LocalTokens provides colors, LocalGlassMode provides glass) {
        MaterialTheme(colorScheme = material, typography = jhsTypography, shapes = jhsShapes) {
            ProvideTextStyle(jhsTypography.bodyMedium, content)
        }
    }
}
