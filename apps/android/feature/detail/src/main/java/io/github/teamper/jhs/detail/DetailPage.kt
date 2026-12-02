package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import androidx.compose.material3.Text

enum class DetailAction(val label: String) {
    ORIGINAL("原站预告"), DMM("DMM 高清预告"), STILLS("剧照"), LONG("长缩略图"), MAGNETS("磁力来源"),
    CLOUD("115 / 123"), FILES("115 文件"), SUBTITLES("字幕"), WANTED("JavDB 想看"), WATCHED("JavDB 看过"),
    COLLECTIONS("JavDB 清单"), COMMENTS("评论"), MEDIA("Emby / Jellyfin"), SITE("原站");

    val needsCatalogDetail: Boolean get() = this == ORIGINAL || this == STILLS || this == MAGNETS || this == CLOUD
}

data class TitleTranslation(val text: String? = null, val loading: Boolean = false, val error: String? = null)

@Composable
fun DetailPage(
    work: Work, loading: Boolean, issue: String?,
    padding: PaddingValues, copy: (String) -> Unit,
    flag: (Status) -> Unit, rate: () -> Unit, selected: Set<String>, more: (Work) -> Unit,
    action: (DetailAction) -> Unit, open: (Work) -> Unit, showActor: (Actor) -> Unit,
    translation: TitleTranslation? = null, showOriginal: Boolean = true, retryTranslation: () -> Unit = {},
    retryDetail: () -> Unit = {}, openSession: (() -> Unit)? = null,
) {
    val colors = jhsPalette
    LazyColumn(
        Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 14.dp),
        verticalArrangement = Arrangement.spacedBy(15.dp),
    ) {
        item {
            Box(Modifier.fillMaxWidth().heightIn(min = 340.dp), contentAlignment = Alignment.BottomCenter) {
                Artwork(work.cover, Modifier.matchParentSize().blur(25.dp), alternates = work.coverAlternates, showStatus = false, cacheOnly = !work.source.online)
                Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(
                    colors.canvas.copy(alpha = .24f), colors.canvas.copy(alpha = .92f), colors.canvas,
                ))))
                Column(Modifier.statusBarsPadding().padding(start = 18.dp, end = 18.dp, top = 56.dp, bottom = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Artwork(work.cover, Modifier.widthIn(max = 300.dp).fillMaxWidth(.77f)
                        .aspectRatio(1.48f).clip(RoundedCornerShape(18.dp)), alternates = work.coverAlternates, cacheOnly = !work.source.online)
                    val translated = translation?.text
                    Text(translated ?: work.title, color = colors.text, fontWeight = FontWeight.SemiBold, fontSize = 21.sp,
                        textAlign = TextAlign.Center)
                    if (showOriginal && translated != null && translated != work.title) {
                        Text(work.title, color = colors.secondary, fontSize = 15.sp, textAlign = TextAlign.Center)
                    }
                    if (translation?.loading == true) ListRowSkeleton(Modifier.widthIn(max = 220.dp))
                    translation?.error?.let {
                        Text(it, color = colors.secondary, fontSize = 13.sp)
                        Pill("重试翻译", retryTranslation, compact = true)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        work.number?.let { Pill(it, { copy(it) }, active = true, compact = true, icon = Glyph.COPY) }
                        work.releaseDate?.let { Text(it, color = colors.secondary, fontSize = 13.sp) }
                    }
                }
            }
        }
        item {
            Column(Modifier.padding(horizontal = 13.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                if (work.eligible) {
                    ChipRail {
                        for (state in Status.entries) {
                            Pill(state.label, { flag(state) }, work.flags and state.bit != 0, compact = true, icon = state.glyph())
                        }
                    }
                    Group {
                        SettingRow("个人评分与备注", work.personalRating?.toString(), rate, icon = Glyph.STAR)
                        if (work.note.isNotBlank()) Text(work.note, Modifier.padding(start = 15.dp, end = 15.dp, bottom = 13.dp), color = colors.secondary)
                    }
                }
                if (loading) DetailSkeleton()
                issue?.let {
                    val retry = PlaceholderAction("重试详情", retryDetail)
                    if (openSession != null) StatePlaceholder(Glyph.LOCK, "详情需要验证", description = it,
                        primary = PlaceholderAction("打开官方登录或验证", openSession), secondary = retry)
                    else StatePlaceholder(Glyph.ERROR, "读取详情失败", description = it, primary = retry)
                }
                ChipRail {
                    for (entry in listOf(DetailAction.ORIGINAL, DetailAction.DMM, DetailAction.STILLS, DetailAction.LONG)) {
                        if (!work.source.online && entry.needsCatalogDetail) continue
                        Pill(entry.label, { action(entry) }, compact = true,
                            enabled = !entry.needsCatalogDetail || (!loading && issue == null))
                    }
                }
                if (work.cast.isNotEmpty()) {
                    SectionTitle("演员")
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(work.cast, key = Actor::key) { item ->
                            Pill(item.name, { showActor(item) }, compact = true)
                        }
                    }
                }
            }
        }
        item {
            Column(Modifier.padding(horizontal = 13.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Group("资源") {
                    for (entry in listOf(DetailAction.MAGNETS, DetailAction.CLOUD, DetailAction.FILES, DetailAction.SUBTITLES, DetailAction.MEDIA)) {
                        SettingRow(entry.label, onClick = if (!entry.needsCatalogDetail || (!loading && issue == null)) {
                            { action(entry) }
                        } else null, icon = when (entry) {
                            DetailAction.SUBTITLES -> Glyph.SUBTITLES
                            DetailAction.MAGNETS -> Glyph.DOWNLOAD
                            DetailAction.CLOUD, DetailAction.FILES, DetailAction.MEDIA -> Glyph.CLOUD
                            else -> null
                        })
                    }
                }
                if (work.source.online) Group("JavDB") {
                    for (entry in listOf(DetailAction.WANTED, DetailAction.WATCHED, DetailAction.COLLECTIONS, DetailAction.COMMENTS)) {
                        SettingRow(entry.label, onClick = { action(entry) })
                    }
                }
                Group("资料") {
                    if (work.publicRating != null) SettingRow("站点评分", work.publicRating.toString())
                    for ((label, value) in work.fields.take(15)) SettingRow(label.trimEnd(':', '：'), value)
                    if (work.url != null) SettingRow("打开原站", onClick = { action(DetailAction.SITE) })
                }
            }
        }
        if (work.related.isNotEmpty()) {
            item { SectionTitle("相关作品", Modifier.padding(horizontal = 14.dp)) }
            items(work.related, key = Work::key) { item ->
                Box(Modifier.padding(horizontal = 13.dp)) {
                    WorkCard(item, compact = true, selected = item.key in selected,
                        open = { open(item) }, more = { more(item) })
                }
            }
        }
    }
}
