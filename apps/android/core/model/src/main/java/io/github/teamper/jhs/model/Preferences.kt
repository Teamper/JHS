package io.github.teamper.jhs.model

import androidx.compose.runtime.Immutable

enum class ThemeMode(val label: String) { SYSTEM("跟随系统"), DARK("深色"), LIGHT("浅色") }
enum class AccentMode(val label: String) { INDIGO("电光蓝"), CORAL("珊瑚绯红"), DYNAMIC("动态取色") }
enum class GlassMode(val label: String) { AUTO("自动"), BLUR("模糊"), CLEAR("轻透"), SOLID("减弱透明度") }

@Immutable
data class Preferences(
    val theme: ThemeMode = ThemeMode.SYSTEM,
    val accent: AccentMode = AccentMode.INDIGO,
    val glass: GlassMode = GlassMode.AUTO,
    val compact: Boolean = false,
    val translate: Boolean = false,
    val autoPage: Boolean = true,
    val autoScan: Boolean = false,
    val privacy: Boolean = false,
    val showOriginalTitle: Boolean = true,
    val autoDav: Boolean = false,
    val stillColumns: Int = 3,
    val dataSaver: Boolean = false,
    val disabledSheets: Set<String> = emptySet(),
    val markCompleted: Boolean = false,
    val autoRename115: Boolean = false,
    val renameTemplate115: String = "",
)
