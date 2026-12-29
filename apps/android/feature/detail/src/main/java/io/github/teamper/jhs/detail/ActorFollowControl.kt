package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import io.github.teamper.jhs.data.ActorLinkHint
import io.github.teamper.jhs.data.LinkProblem
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Actor

@Composable
internal fun ActorFollowControl(actor: Actor, following: Boolean, toggle: () -> Unit) {
    TextAction(if (following) "已关注" else "+关注", toggle,
        Modifier.testTag("follow-actor-" + actor.key).semantics {
            contentDescription = (if (following) "取消关注" else "关注") + actor.name
        }, icon = if (following) Glyph.CHECK else null, style = MaterialTheme.typography.labelLarge)
}

@Composable
internal fun ActorLinkRetry(name: String, hint: ActorLinkHint, login: (String) -> Unit, retry: () -> Unit) {
    val action = if (hint.following) "关注" else "取消关注"
    val message = when (hint.problem) {
        LinkProblem.LOGIN -> "请重新登录"
        LinkProblem.FAILED -> "同步失败"
        else -> "结果待核实"
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("JavDB · $action $name · $message", Modifier.weight(1f), color = jhsPalette.warning,
            style = MaterialTheme.typography.bodySmall)
        if (hint.problem == LinkProblem.LOGIN) TextAction("登录", { login("javdb") })
        TextAction("重试", retry)
    }
}

data class ActorLookup(
    val name: String, val loading: Boolean = true, val actors: List<Actor> = emptyList(), val issue: DetailIssue? = null,
)

@Composable
internal fun ActorLookupSheet(
    lookup: ActorLookup, event: (DetailUiEvent) -> Unit, open: (Actor) -> Unit, login: (String) -> Unit,
) {
    fun dismiss() = event(DetailUiEvent.ResolveActor(null))
    GlassSheet(::dismiss) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("搜索演员 · " + lookup.name, Modifier.weight(1f))
            TextAction("关闭", ::dismiss)
        }
        when {
            lookup.loading -> LoadingProgress()
            lookup.issue != null -> {
                Text(lookup.issue.message, color = jhsPalette.secondary)
                lookup.issue.loginSite?.let { TextAction("登录或验证", { login(it) }) }
                TextAction("重试", { event(DetailUiEvent.ResolveActor(lookup.name)) })
            }
            lookup.actors.isEmpty() -> Text("未找到匹配的演员", color = jhsPalette.secondary)
            else -> for (actor in lookup.actors) {
                ActorCard(actor, { dismiss(); open(actor) })
            }
        }
    }
}
