package io.github.teamper.jhs.design

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.Status

enum class Glyph {
    BACK, CHEVRON, CHECK, SEARCH, FILTER, STAR, SUBTITLES, CLOUD, HISTORY,
    SETTINGS, MORE, CLOSE, DOWNLOAD, WATCHED, BLOCK, PERSON, LIST, COPY, UP, DOWN,
}

fun Status.glyph(): Glyph = when (this) {
    Status.FAVORITE -> Glyph.STAR
    Status.DOWNLOADED -> Glyph.DOWNLOAD
    Status.WATCHED -> Glyph.WATCHED
    Status.BLOCKED -> Glyph.BLOCK
}

@Composable
fun JhsIcon(glyph: Glyph, modifier: Modifier = Modifier, color: Color = jhsPalette.secondary, description: String? = null) {
    val semantics = if (description == null) Modifier else Modifier.semantics { contentDescription = description }
    Canvas(modifier.size(20.dp).then(semantics)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(1.8f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun at(x: Int, y: Int) = Offset(x * unit, y * unit)
        fun line(vararg xy: Int) {
            val path = Path().apply {
                moveTo(xy[0] * unit, xy[1] * unit)
                for (index in 2 until xy.size step 2) lineTo(xy[index] * unit, xy[index + 1] * unit)
            }
            drawPath(path, color, style = stroke)
        }
        fun circle(x: Int, y: Int, radius: Int) = drawCircle(color, radius * unit, at(x, y), style = stroke)
        fun box(left: Int, top: Int, width: Int, height: Int) = drawRoundRect(
            color, at(left, top), Size(width * unit, height * unit), CornerRadius(2 * unit), style = stroke,
        )
        when (glyph) {
            Glyph.BACK -> { line(11, 5, 4, 12, 11, 19); line(4, 12, 20, 12) }
            Glyph.CHEVRON -> line(9, 5, 16, 12, 9, 19)
            Glyph.CHECK -> line(4, 12, 9, 17, 20, 6)
            Glyph.SEARCH -> { circle(10, 10, 6); line(15, 15, 20, 20) }
            Glyph.FILTER -> line(3, 4, 21, 4, 14, 12, 14, 20, 10, 18, 10, 12, 3, 4)
            Glyph.STAR -> line(12, 2, 15, 9, 22, 9, 17, 14, 19, 21, 12, 17, 5, 21, 7, 14, 2, 9, 9, 9, 12, 2)
            Glyph.SUBTITLES -> { box(2, 5, 20, 14); line(6, 11, 10, 11); line(14, 11, 18, 11); line(6, 15, 18, 15) }
            Glyph.CLOUD -> {
                val path = Path().apply {
                    moveTo(6 * unit, 18 * unit)
                    cubicTo(0f, 18 * unit, 0f, 9 * unit, 7 * unit, 10 * unit)
                    cubicTo(7 * unit, 2 * unit, 19 * unit, 2 * unit, 19 * unit, 11 * unit)
                    cubicTo(24 * unit, 11 * unit, 24 * unit, 18 * unit, 19 * unit, 18 * unit)
                    close()
                }
                drawPath(path, color, style = stroke)
            }
            Glyph.HISTORY -> { circle(12, 12, 9); line(12, 6, 12, 12, 16, 14) }
            Glyph.SETTINGS -> {
                for ((y, x) in listOf(6 to 8, 12 to 16, 18 to 10)) {
                    line(3, y, x - 2, y); circle(x, y, 2); line(x + 2, y, 21, y)
                }
            }
            Glyph.MORE -> for (x in listOf(5, 12, 19)) drawCircle(color, 1.5f * unit, at(x, 12))
            Glyph.CLOSE -> { line(6, 6, 18, 18); line(18, 6, 6, 18) }
            Glyph.DOWNLOAD -> { line(12, 3, 12, 15); line(7, 10, 12, 15, 17, 10); line(4, 16, 4, 20, 20, 20, 20, 16) }
            Glyph.WATCHED -> {
                val path = Path().apply {
                    moveTo(2 * unit, 12 * unit)
                    quadraticTo(12 * unit, -unit, 22 * unit, 12 * unit)
                    quadraticTo(12 * unit, 25 * unit, 2 * unit, 12 * unit)
                }
                drawPath(path, color, style = stroke)
                circle(12, 12, 3)
            }
            Glyph.BLOCK -> { circle(12, 12, 9); line(6, 6, 18, 18) }
            Glyph.PERSON -> {
                circle(12, 7, 4)
                drawArc(color, 180f, 180f, false, at(4, 14), Size(16 * unit, 12 * unit), style = stroke)
            }
            Glyph.LIST -> for (y in listOf(6, 12, 18)) { drawCircle(color, unit, at(4, y)); line(8, y, 20, y) }
            Glyph.COPY -> { box(8, 8, 12, 13); line(16, 4, 4, 4, 4, 17) }
            Glyph.UP -> { line(6, 10, 12, 4, 18, 10); line(12, 4, 12, 20) }
            Glyph.DOWN -> { line(6, 14, 12, 20, 18, 14); line(12, 4, 12, 20) }
        }
    }
}

@Composable
fun GlyphButton(glyph: Glyph, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Box(modifier.size(48.dp).clip(CircleShape)
        .semantics { contentDescription = label }
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        JhsIcon(glyph, color = if (enabled) jhsPalette.secondary else jhsPalette.secondary.copy(alpha = .42f))
    }
}
