package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.model.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LocalSearchDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun sameNameRowsPassStableIdentitiesWithoutSubmittingTheInput() {
        val actor = Actor("sample", "同名", Source.JAVDB)
        val bus = actor.copy(source = Source.JAVBUS)
        val matches = LocalMatches(
            listOf(CollectionMatch("c1", "同名", true), CollectionMatch("c2", "同名", true)),
            listOf(actor, bus),
        )
        val selected = mutableListOf<String>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                SearchScreen(SearchUiState(input = SearchInput("同名"), matches = matches),
                    event = { error("Unexpected search $it") }, padding = PaddingValues(12.dp), selected = emptySet(),
                    open = { error("Unexpected work") }, more = { error("Unexpected edit") },
                    showActor = { selected += ActorDetailRoute(it).seed().key }, login = { error("Unexpected login") },
                    showCollection = { selected += CollectionRoute(it).listId })
            }
        }
        for (detail in listOf("c2", "JavBus · sample", "c1", "JavDB · sample")) {
            val row = hasText(detail) and hasClickAction()
            compose.onNodeWithTag("local-suggestions").performScrollToNode(row)
            compose.onNode(row).performClick()
        }
        compose.onNodeWithTag("search-results").assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf("c2", "javbus:sample", "c1", "sample"), selected) }
    }
}
