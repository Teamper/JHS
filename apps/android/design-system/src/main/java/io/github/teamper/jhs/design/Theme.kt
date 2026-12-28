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
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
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
    // The original system tint is for controls and highlights. Keep accent safe for small text.
    val tint: Color = accent,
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
        listOf(Color.Black, Color(0xFF151517), Color(0xFF1C1C1E), Color(0xFF242426), Color(0xFF2C2C2E))
    } else {
        listOf(Color(0xFFF2F2F7), Color(0xFFE7E7ED), Color.White, Color(0xFFFCFCFF), Color(0xFFF8F8FA))
    }
    val foreground = if (dark) Color(0xFFF5F5F7) else Color(0xFF1C1C1E)
    val blue = if (dark) Color(0xFF0A84FF) else Color(0xFF007AFF)
    val coral = if (dark) Color(0xFFFF8C93) else Color(0xFFB22B4A)
    val tint = when (accent) {
        AccentMode.INDIGO -> blue
        AccentMode.CORAL -> coral
        AccentMode.DYNAMIC -> dynamic?.takeIf { candidate -> surfaces.all { contrast(candidate, it) >= 4.5 } } ?: blue
    }
    val ink = if (tint != blue) tint else if (dark) Color(0xFF51A5FF) else Color(0xFF0060C8)
    val onAccent = if (contrast(ink, Color.Black) >= 4.5) Color.Black else Color.White
    return JhsTokens(
        dark = dark,
        canvas = surfaces[0],
        recessed = surfaces[1],
        surface = surfaces[2],
        elevated = surfaces[3],
        surfaceHighest = surfaces[4],
        text = foreground,
        secondary = if (dark) Color(0xFFBCBCC4) else Color(0xFF58585F),
        hairline = if (dark) Color.White.copy(alpha = .16f) else Color(0xFF3C3C43).copy(alpha = .19f),
        accent = ink,
        tint = tint,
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

internal val workNumberStyle = TextStyle(
    fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, fontSize = 11.5.sp, lineHeight = 16.sp,
)

internal val jhsTypography = Typography(
    displayLarge = TextStyle(fontSize = 40.sp, lineHeight = 48.sp, fontWeight = FontWeight.SemiBold),
    headlineSmall = TextStyle(fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.Bold),
    titleLarge = TextStyle(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium),
    bodyLarge = TextStyle(fontSize = 15.sp, lineHeight = 21.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 17.sp),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 11.sp, lineHeight = 15.sp, fontWeight = FontWeight.Normal),
)

private val jhsShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(14.dp),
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
    val dynamic = if (Build.VERSION.SDK_INT >= 31 && accent == AccentMode.DYNAMIC) {
        colorResource(if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_700)
    } else null
    val colors = remember(dark, accent, dynamic) { palette(dark, accent, dynamic) }
    val material = remember(colors) { colors.colorScheme() }
    CompositionLocalProvider(LocalTokens provides colors, LocalGlassMode provides glass) {
        MaterialTheme(colorScheme = material, typography = jhsTypography, shapes = jhsShapes) {
            ProvideTextStyle(jhsTypography.bodyMedium, content)
        }
    }
}
