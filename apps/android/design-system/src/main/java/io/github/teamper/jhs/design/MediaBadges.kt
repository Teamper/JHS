package io.github.teamper.jhs.design

import androidx.compose.runtime.*
import io.github.teamper.jhs.model.Work

/** Scoped to the resumed destination and current server configuration. No server data enters the UI. */
class MediaBadgeLookup(val contains: suspend (String) -> Boolean)

val LocalMediaBadgeLookup = staticCompositionLocalOf<MediaBadgeLookup?> { null }

@Composable
fun inMediaLibrary(work: Work, visible: Boolean, paused: Boolean = false): Boolean {
    val lookup = LocalMediaBadgeLookup.current ?: return false
    val number = work.number?.takeIf { visible && work.eligible && !it.startsWith("JAVDB-") } ?: return false
    var found by remember(lookup, number) { mutableStateOf(false) }
    // A covering sheet suspends the reader while preserving the current button's space.
    LaunchedEffect(lookup, number, paused) { if (!paused) found = lookup.contains(number) }
    return found
}
