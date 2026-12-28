package io.github.teamper.jhs.database

import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class WorkInvalidationsTest {
    @Test fun unrelatedValuesNeverEnterTheWorkLoaderAndRatingsAndWritesStillInvalidate() = runBlocking {
        val values = setOf("jhs_values")
        val works = setOf("works")
        for (initial in listOf(null, "rating-1")) {
            var rating = initial
            var event = "initial"
            val loaded = flow {
                emit(works + values)
                repeat(1000) {
                    event = "recent-$it"
                    emit(values)
                }
                event = "rating-only"
                rating = "rating-2"
                emit(values)
                event = "setting"
                emit(values)
                event = "flag"
                emit(works)
                event = "restore"
                rating = "rating-3"
                emit(works + values)
                event = "audit"
                emit(values)
                event = "clear ratings"
                rating = null
                emit(values)
            }.workInvalidations { rating }.map { event }.toList()
            assertEquals(listOf("initial", "rating-only", "flag", "restore", "clear ratings"), loaded)
        }
    }
}
