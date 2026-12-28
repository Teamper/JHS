package io.github.teamper.jhs.android

import androidx.navigation.NavHostController
import io.github.teamper.jhs.data.historyNumber
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.cloud.DownloadTarget
import io.github.teamper.jhs.model.eligibleNumber
import kotlinx.serialization.Serializable

@Serializable data object DiscoverRoute
@Serializable data object FollowRoute
@Serializable data object FollowedActorsRoute
@Serializable data object LibraryRoute
@Serializable data object MineRoute
@Serializable data object SearchRoute
@Serializable internal data class ExactSearchRoute(val exactNumber: String)
@Serializable data class CollectionRoute(val listId: String)

internal fun NavHostController.openExactSearch(number: String) {
    val code = historyNumber(number)?.takeIf(::eligibleNumber) ?: return
    navigate(ExactSearchRoute(code))
}

@Serializable
data class WorkDetailRoute(
    val source: String,
    val id: String,
    val number: String?,
    val title: String,
    val url: String?,
    val cover: String?,
    val released: String?,
    val eligible: Boolean,
    val displayNumber: String? = null,
    val subtitle: Boolean = false,
    val publicRating: String? = null,
    val focusSheet: Boolean = false,
) {
    fun seed() = Work(id, Source.valueOf(source), number, title, url, cover, released, eligible = eligible,
        displayNumber = displayNumber, subtitle = subtitle, publicRating = publicRating?.toDoubleOrNull())

    constructor(work: Work) : this(work.source.name, work.id, work.number, work.title, work.url, work.cover,
        work.releaseDate, work.eligible, work.displayNumber, work.subtitle, work.publicRating?.toString())
}

@Serializable
data class ActorDetailRoute(
    val source: String,
    val id: String,
    val name: String,
    val cover: String?,
    val classification: String?,
    val height: Int = 0,
    val cup: String?,
) {
    fun seed() = Actor(id, name, Source.valueOf(source), cover, classification, height.takeIf { it > 0 }, cup)

    constructor(actor: Actor) : this(actor.source.name, actor.id, actor.name, actor.cover, actor.classification,
        actor.heightCm ?: 0, actor.cup)
}

@Serializable data class ListWorksRoute(val id: String, val name: String)
@Serializable data class AccountsRoute(val focusSite: String? = null)
@Serializable
data class CloudTasksRoute(val key: String? = null, val attemptId: String? = null, val legacyTime: Long? = null) {
    fun target() = key?.let { DownloadTarget(it, attemptId, legacyTime) }
}
@Serializable data object WebDavRoute
@Serializable data object MediaServerRoute
@Serializable data object TranslationRoute
@Serializable data object RulesRoute
@Serializable data object HistoryRoute
@Serializable data object BackupRoute
@Serializable data object ImageCacheRoute
@Serializable data object ListsRoute
@Serializable data object DiagnosticsRoute
