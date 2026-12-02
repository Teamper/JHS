package io.github.teamper.jhs.android

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import kotlinx.serialization.Serializable

@Serializable data object DiscoverRoute
@Serializable data object FollowRoute
@Serializable data object LibraryRoute
@Serializable data object MineRoute
@Serializable data class SearchRoute(val source: String)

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
) {
    fun seed() = Work(id, Source.valueOf(source), number, title, url, cover, released, eligible = eligible)

    constructor(work: Work) : this(work.source.name, work.id, work.number, work.title, work.url, work.cover,
        work.releaseDate, work.eligible)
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

@Serializable data object AccountsRoute
@Serializable data object CloudTasksRoute
@Serializable data object WebDavRoute
@Serializable data object MediaServerRoute
@Serializable data object TranslationRoute
@Serializable data object RulesRoute
@Serializable data object HistoryRoute
@Serializable data object BackupRoute
@Serializable data object ImageCacheRoute
@Serializable data object ListsRoute
@Serializable data object DiagnosticsRoute
