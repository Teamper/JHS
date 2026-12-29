package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.model.Source
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.HttpUrl
import org.jsoup.nodes.Document

/** Web account writes use the same session and mutation lock as reviews. Never execute returned JS. */
internal class JavDbActorActions(
    private val origin: HttpUrl,
    private val generation: () -> Int,
    private val account: suspend (Int) -> JavDbAccount,
    private val document: suspend (HttpUrl, Int, String) -> Document,
    private val post: suspend (HttpUrl, Int, String) -> String,
) {
    suspend fun change(id: String, following: Boolean, authorize: suspend (String) -> Boolean): Boolean {
        require(CatalogParser.siteId.matches(id))
        val version = generation()
        val identity = account(version).identity
        suspend fun verify() {
            currentCoroutineContext().ensureActive()
            if (!authorize(identity) || generation() != version) throw CatalogAccessRequired("javdb")
        }
        verify()
        val actor = requireNotNull(origin.resolve("/actors/$id"))
        val collect = requireNotNull(actor.resolve("/actors/$id/collect"))
        val uncollect = requireNotNull(actor.resolve("/actors/$id/uncollect"))
        suspend fun selected(): Boolean? {
            val page = document(actor, version, identity)
            JavDbLibraryReader.checkPage(page, identity)
            val controls = page.select("#button-collect-actor")
            if (controls.isEmpty()) return null
            val control = controls.single()
            return when (CatalogParser.link(control.attr("href"), actor, true)) {
                collect -> false
                uncollect -> true
                else -> error("无法核实原站演员身份。")
            }
        }
        val current = selected()
        val fresh = account(version)
        if (fresh.identity != identity || fresh.csrf.isBlank()) throw CatalogAccessRequired("javdb")
        verify()
        if (current == following) return true
        val response = post(if (following) collect else uncollect, version, fresh.csrf)
        verify()
        val observed = selected()
        if (account(version).identity != identity) throw CatalogAccessRequired("javdb")
        verify()
        // Some layouts omit the control. Only accept an unambiguous update of that exact button.
        return observed?.let { it == following } ?: (actorResponse(response) == following)
    }
}

private val actorChange = Regex("""(?:\$|jQuery)\(\s*["']#button-collect-actor["']\s*\)\s*\.\s*(addClass|removeClass)\s*\(""")
internal fun actorResponse(response: String): Boolean? {
    if ('<' in response) return null
    return actorChange.findAll(response).singleOrNull()?.let { it.groupValues[1] == "addClass" }
}

internal fun actorCollection(doc: Document, base: HttpUrl): List<Actor> {
    val root = requireNotNull(doc.select("#actors").singleOrNull()) { "无法确定原站演员列表。" }
    val cards = root.select(".actor-box")
    require(cards.isNotEmpty() || root.children().isEmpty() && root.text().isBlank() ||
        root.selectFirst(".empty-message, .no-results") != null) { "原站演员列表格式异常。" }
    return cards.map { card ->
        val link = requireNotNull(card.select("a[title][href]").singleOrNull())
        val url = requireNotNull(CatalogParser.link(link.attr("href"), base, true))
        require(url.query == null && url.fragment == null)
        val id = requireNotNull(Regex("/actors/([A-Za-z0-9_-]{1,64})/?").matchEntire(url.encodedPath)).groupValues[1]
        val name = link.attr("title").substringBefore(',').trim()
        require(name.isNotBlank())
        val image = link.selectFirst("img")
        val cover = listOf("data-src", "src").firstNotNullOfOrNull {
            CatalogParser.link(image?.attr(it), base)?.takeIf(ProviderParser::mediaAllowed)?.toString()
        }
        val type = link.selectFirst(".info")?.text()?.let {
            if ("無碼" in it || "无码" in it) "uncensored" else "censored"
        }
        Actor(id, name, Source.JAVDB, cover, type)
    }
}
