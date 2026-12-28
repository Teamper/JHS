package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FollowReadStoreTest {
    @get:Rule val files = TemporaryFolder()

    @Test fun baselineIncludesLegacyRowsAndAliasesAndNeverRunsAgainAfterRestart() = runTest {
        val file = files.root.resolve("reads.preferences_pb")
        val scope = Job()
        val existing = Json.parseToJsonElement("""
            [{"newVideoList": ["ａｂｃ１２３", {"carNum":"FC2-1234567"}, {"carNum":"未知"}]},
             {"newVideoList": [{"carNum":"ABC-123"},{"carNum":"FC2PPV1234567"},
                 {"carNum":"ABC-300","stateEligibility":{"eligible":false}}]}]
        """)
        val reads = DataStoreFollowReads(PreferenceDataStoreFactory.create(
            scope = CoroutineScope(coroutineContext + scope), produceFile = { file },
        )) { existing }
        try {
            reads.initialize()
            assertEquals(setOf("ABC-123", "FC2-PPV-1234567"), reads.read.first())
            reads.markRead(setOf("abc222", "FC2-1234567"))
        } finally { scope.cancelAndJoin() }

        val reopened = DataStoreFollowReads(PreferenceDataStoreFactory.create(scope = backgroundScope) { file }) {
            error("新作不能在重启时被并入首次基线")
        }
        reopened.initialize()
        assertEquals(setOf("ABC-123", "FC2-PPV-1234567", "ABC-222"), reopened.read.first())
    }

    @Test fun emptyBaselineAndConcurrentMarkingOnlyCommitTheRequestedNumbers() = runTest {
        val file = files.root.resolve("updates.preferences_pb")
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { file }
        val starts = AtomicInteger()
        val reads = DataStoreFollowReads(db) { starts.incrementAndGet(); JsonArray(emptyList()) }
        reads.initialize()
        reads.initialize()
        assertEquals(1, starts.get())
        assertEquals(emptySet<String>(), reads.read.first())
        val first = launch { reads.markRead(setOf("ABC-101", "ABC-102")) }
        val second = launch { reads.markRead(setOf("ABC-102", "ABC-103")) }
        first.join()
        second.join()
        assertEquals(setOf("ABC-101", "ABC-102", "ABC-103"), reads.read.first())
    }

    @Test fun futureHistoryIsNeverReinterpretedOrOverwritten() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("future.preferences_pb") }
        val before = db.edit {
            it[intPreferencesKey("followReadVersion")] = 2
            it[stringSetPreferencesKey("followReadNumbers")] = setOf("opaque")
        }
        val reads = DataStoreFollowReads(db) { error("不应读取旧格式") }
        reads.initialize()
        assertNull(reads.read.first())
        assertTrue(runCatching { reads.markRead(setOf("ABC-100")) }.isFailure)
        assertEquals(before, db.data.first())
    }

    @Test fun capacityDropsDepartedNumbersWithoutMarkingNewlyArrivedWorks() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("limit.preferences_pb") }
        db.edit {
            it[intPreferencesKey("followReadVersion")] = 1
            it[stringSetPreferencesKey("followReadNumbers")] = (1..50_000).mapTo(mutableSetOf()) { "ABC-$it" }
        }
        val reads = DataStoreFollowReads(db) {
            Json.parseToJsonElement("""[{"newVideoList":["ABC-100","ABC-50001","ABC-50002"]}]""")
        }
        reads.markRead(setOf("ABC-50001"))
        assertEquals(setOf("ABC-100", "ABC-50001"), reads.read.first())
    }
}
