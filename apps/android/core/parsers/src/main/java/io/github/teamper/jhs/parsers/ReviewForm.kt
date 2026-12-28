package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.isLabelOnly
import io.github.teamper.jhs.model.normalizeNumber
import okhttp3.FormBody
import okhttp3.HttpUrl
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

enum class ReviewChange { MARK, REMOVE, RATE, SAVE_RATED }

class ProtectedReview : IllegalStateException("原站有短评，请到 JavDB 手动处理。")

internal class ReviewForm(val url: HttpUrl, val csrf: String, val body: FormBody, val method: String = "POST") {
    companion object {
        private const val status = "video_review[status]"
        private const val content = "video_review[content]"
        private const val rating = "video_review[score]"
        private fun group(page: Document) = page.select(".movie-panel-info .review-buttons").singleOrNull()
            ?: error("原站状态无法核实。")

        private fun action(form: Element, movie: HttpUrl): HttpUrl =
            CatalogParser.link(form.attr("action"), movie, true)?.takeIf {
                it.query == null && it.fragment == null && form.attr("method").equals("post", true)
            } ?: error("原站状态表单地址无效。")

        private fun selected(form: Element, movie: HttpUrl): String {
            val prefix = movie.encodedPath.trimEnd('/') + "/reviews/"
            val path = action(form, movie).encodedPath
            require(path.startsWith(prefix) && CatalogParser.siteId.matches(path.removePrefix(prefix)))
            require(form.select("input[name=_method]").single().attr("value") == "put")
            return form.select("input[checked]").single { it.attr("name") == status }.attr("value").also {
                require(it in setOf("watched", "want_watch", "want_to_watch"))
            }
        }

        private fun editForm(page: Document, movie: HttpUrl): Element? {
            val group = group(page)
            val titles = group.select(".review-title a[href]")
            val forms = group.select("form[id^=edit_review]")
            if (forms.isEmpty()) {
                require(titles.isEmpty() && group.select("a[data-method=delete]").isEmpty())
                val want = group.select("form[action$=/want_to_watch]").single()
                require(action(want, movie).encodedPath == movie.encodedPath.trimEnd('/') + "/reviews/want_to_watch")
                return null
            }
            val edit = forms.single()
            val watched = selected(edit, movie) == "watched"
            val title = requireNotNull(CatalogParser.link(titles.single().attr("href"), movie, true))
            require(title.encodedPath == if (watched) "/users/watched_videos" else "/users/want_watch_videos")
            return edit
        }

        private fun selectedScore(edit: Element): Int? {
            val choices = edit.select("input[checked]").filter { it.attr("name") == rating }
            if (choices.isEmpty()) return null
            return choices.single().attr("value").toInt().also { require(it in 1..5) }
        }

        private fun verifyMovie(page: Document, movie: HttpUrl, work: Work) {
            require(movie.encodedPath.trimEnd('/') == "/v/" + work.id)
            val codes = page.select(".movie-panel-info .first-block .value, .video-title strong, h2.title strong, h2.title .video-number")
                .filter { it.closest(".movie-list, .item") == null }.mapNotNull { normalizeNumber(it.text()) }
            fun canonical(number: String?) = number?.replace("FC2-PPV-", "FC2-")
            if (work.number?.startsWith("JAVDB-") == true) {
                val label = codes.distinct().singleOrNull()
                require(work.number == "JAVDB-" + work.id.uppercase() && label != null && isLabelOnly(label) &&
                    (work.displayNumber == null || label == normalizeNumber(work.displayNumber))) { "原站作品身份不一致。" }
            }
            else require(codes.isNotEmpty() && codes.all { canonical(it) == canonical(work.number) }) { "原站番号不一致。" }
        }

        fun verified(page: Document, movie: HttpUrl, work: Work, watched: Boolean, expected: Int?, change: ReviewChange): Boolean {
            verifyMovie(page, movie, work)
            val edit = editForm(page, movie) ?: return change == ReviewChange.REMOVE
            return change != ReviewChange.REMOVE && (selected(edit, movie) == "watched") == watched &&
                (!watched || selectedScore(edit) == expected)
        }

        fun prepare(page: Document, movie: HttpUrl, work: Work, watched: Boolean, score: Int?,
                    change: ReviewChange = ReviewChange.MARK): ReviewForm? {
            require(change !in setOf(ReviewChange.RATE, ReviewChange.SAVE_RATED) || watched)
            require(change == ReviewChange.REMOVE || !watched || score != null && score in 1..5)
            verifyMovie(page, movie, work)
            val group = group(page)
            val edit = editForm(page, movie)
            val existing = edit?.let { selected(it, movie) == "watched" }
            if (change == ReviewChange.REMOVE) {
                // Never erase the opposite status, or delete a review carrying user-written text.
                if (edit == null || existing != watched) return null
                if (edit.select("textarea").single { it.attr("name") == content }.wholeText().isNotBlank())
                    throw ProtectedReview()
                val link = group.select("a[data-method=delete][href]").single()
                val target = action(edit, movie)
                require(CatalogParser.link(link.attr("href"), movie, true) == target)
                val csrf = page.select("meta[name=csrf-token]").single().attr("content")
                require(csrf.isNotBlank() && csrf.length <= 4096 && csrf.none(Char::isISOControl))
                return ReviewForm(target, csrf, FormBody.Builder().build(), "DELETE")
            }
            if (change == ReviewChange.RATE) require(existing == true) { "原站看过状态已变化。" }
            if (existing == true && change in setOf(ReviewChange.RATE, ReviewChange.SAVE_RATED)) {
                if (selectedScore(requireNotNull(edit)) == score) return null
            } else if (existing == watched) return null
            val path = movie.encodedPath.trimEnd('/') + "/reviews"
            val body = FormBody.Builder()
            val form = if (edit != null) {
                // A new favorite must never downgrade an existing watched review or erase its text.
                require(watched)
                require(edit.select("input").any { it.attr("name") == status && it.attr("value") == "watched" })
                val note = edit.select("textarea").single { it.attr("name") == content }.wholeText()
                body.add("_method", "put").add(status, "watched").add(content, note)
                edit
            } else {
                val expected = path + if (watched) "" else "/want_to_watch"
                val new = group.select(if (watched) "form#new_review" else "form[action$=/want_to_watch]").single()
                require(action(new, movie).encodedPath == expected && new.selectFirst("input[name=_method]") == null)
                if (watched) {
                    val state = new.select("input").single { it.attr("name") == status }.attr("value")
                    require(state.isEmpty() || state == "watched")
                    body.add(status, state).add(content, "")
                }
                new
            }
            if (watched) {
                require(form.select("input").any { it.attr("name") == rating && it.attr("value") == score.toString() && !it.hasAttr("disabled") })
                body.add(rating, requireNotNull(score).toString())
            }
            val csrf = form.select("input[name=authenticity_token]").single().attr("value")
            require(csrf.isNotBlank() && csrf.length <= 4096 && csrf.none(Char::isISOControl))
            return ReviewForm(action(form, movie), csrf, body.add("authenticity_token", csrf).build())
        }
    }
}
