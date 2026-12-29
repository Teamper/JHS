package io.github.teamper.jhs.android

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import io.github.teamper.jhs.data.AutoSyncResult
import io.github.teamper.jhs.data.One115SyncRepository
import io.github.teamper.jhs.cloud.One115FileOperations
import io.github.teamper.jhs.sync.One115SyncService
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException

private const val PERIODIC = "jhs-one115-periodic"
private const val FOREGROUND = "jhs-one115-foreground"
private const val PENDING_ONLY = "pendingOnly"
private val connected = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

class One115AutoSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val graph = (applicationContext as JhsApplication).graph
        try {
            graph.initialize()
            return when (graph.one115Sync.runAutomatic(inputData.getBoolean(PENDING_ONLY, false))) {
                AutoSyncResult.SUCCESS -> Result.success()
                AutoSyncResult.RETRY -> Result.retry()
                AutoSyncResult.FAILED -> Result.failure()
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: IOException) {
            return Result.retry()
        } catch (_: Exception) {
            return Result.failure()
        }
    }
}

internal class One115WorkSchedule(context: Context) {
    private val manager = WorkManager.getInstance(context)

    fun update(enabled: Boolean) {
        if (!enabled) {
            manager.cancelUniqueWork(PERIODIC)
            manager.cancelUniqueWork(FOREGROUND)
            return
        }
        val request = PeriodicWorkRequestBuilder<One115AutoSyncWorker>(30, TimeUnit.MINUTES)
            .setConstraints(connected).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
        manager.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun enqueuePending() {
        val request = OneTimeWorkRequestBuilder<One115AutoSyncWorker>()
            .setInputData(workDataOf(PENDING_ONLY to true))
            .setConstraints(connected).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
        manager.enqueueUniqueWork(FOREGROUND, ExistingWorkPolicy.KEEP, request)
    }
}

// UI and WorkManager must share the same cancellation fence and publication lock.
private object One115Runtime {
    private var repository: One115SyncRepository? = null
    @Synchronized fun get(graph: AppGraph): One115SyncRepository {
        return repository ?: One115SyncRepository(graph.store,
            One115SyncService(graph.store, One115FileOperations(graph.http), graph.application.filesDir.resolve("one115-sync")),
            One115WorkSchedule(graph.application)::update).also { repository = it }
    }
}

internal val AppGraph.one115Sync: One115SyncRepository get() = One115Runtime.get(this)
