package io.github.teamper.jhs.design

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.designsystem.R
import io.github.teamper.jhs.model.Status

enum class Glyph(internal val drawable: Int) {
    BACK(R.drawable.jhs_icon_back),
    CHEVRON(R.drawable.jhs_icon_chevron),
    CHECK(R.drawable.jhs_icon_check),
    SEARCH(R.drawable.jhs_icon_search),
    FILTER(R.drawable.jhs_icon_filter),
    STAR(R.drawable.jhs_icon_star),
    SUBTITLES(R.drawable.jhs_icon_subtitles),
    CLOUD(R.drawable.jhs_icon_cloud),
    HISTORY(R.drawable.jhs_icon_history),
    SETTINGS(R.drawable.jhs_icon_settings),
    MORE(R.drawable.jhs_icon_more),
    CLOSE(R.drawable.jhs_icon_close),
    DOWNLOAD(R.drawable.jhs_icon_download),
    WATCHED(R.drawable.jhs_icon_watched),
    BLOCK(R.drawable.jhs_icon_block),
    PERSON(R.drawable.jhs_icon_person),
    LIST(R.drawable.jhs_icon_list),
    COPY(R.drawable.jhs_icon_copy),
    UP(R.drawable.jhs_icon_up),
    DOWN(R.drawable.jhs_icon_down),
    HIDE(R.drawable.jhs_icon_hide),
    ERROR(R.drawable.jhs_icon_error),
    EMPTY(R.drawable.jhs_icon_empty),
    LOCK(R.drawable.jhs_icon_lock),
    DISCOVER(R.drawable.jhs_icon_discover),
    DISCOVER_SELECTED(R.drawable.jhs_icon_discover_selected),
    FOLLOW(R.drawable.jhs_icon_follow),
    FOLLOW_SELECTED(R.drawable.jhs_icon_follow_selected),
    LIBRARY(R.drawable.jhs_icon_library),
    LIBRARY_SELECTED(R.drawable.jhs_icon_library_selected),
    MINE_SELECTED(R.drawable.jhs_icon_mine_selected),
    REFRESH(R.drawable.jhs_icon_refresh),
    SORT(R.drawable.jhs_icon_sort),
    PLAY(R.drawable.jhs_icon_play),
    PAUSE(R.drawable.jhs_icon_pause),
    VOLUME(R.drawable.jhs_icon_volume),
    BRIGHTNESS(R.drawable.jhs_icon_brightness),
    FULLSCREEN(R.drawable.jhs_icon_fullscreen),
    EXPAND(R.drawable.jhs_icon_expand),
    SCHEDULE(R.drawable.jhs_icon_schedule),
    PALETTE(R.drawable.jhs_icon_palette),
    LAYERS(R.drawable.jhs_icon_layers),
    TRANSLATE(R.drawable.jhs_icon_translate),
    PHOTO(R.drawable.jhs_icon_photo),
    BACKUP(R.drawable.jhs_icon_backup),
    DIAGNOSTICS(R.drawable.jhs_icon_diagnostics),
}

internal fun DockTab.glyph(active: Boolean): Glyph = when (this) {
    DockTab.DISCOVER -> if (active) Glyph.DISCOVER_SELECTED else Glyph.DISCOVER
    DockTab.LIBRARY -> if (active) Glyph.LIBRARY_SELECTED else Glyph.LIBRARY
}

fun Status.glyph(): Glyph = when (this) {
    Status.FAVORITE -> Glyph.STAR
    Status.DOWNLOADED -> Glyph.DOWNLOAD
    Status.WATCHED -> Glyph.WATCHED
    Status.BLOCKED -> Glyph.BLOCK
}

@Composable
fun JhsIcon(glyph: Glyph, modifier: Modifier = Modifier, color: Color = jhsPalette.secondary, description: String? = null) {
    Icon(painterResource(glyph.drawable), description, modifier.size(20.dp), tint = color)
}

@Composable
fun GlyphButton(glyph: Glyph, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    IconButton(onClick = onClick, modifier = modifier, enabled = enabled) {
        JhsIcon(glyph, color = if (enabled) jhsPalette.secondary else jhsPalette.secondary.copy(alpha = .42f), description = label)
    }
}
