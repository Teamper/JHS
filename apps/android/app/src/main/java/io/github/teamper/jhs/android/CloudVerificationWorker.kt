package io.github.teamper.jhs.android

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.await
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first

class CloudVerificationWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val graph = (applicationContext as JhsApplication).graph
        return try {
            graph.initialize()
            if (graph.cloud.verifyQueued()) Result.retry() else Result.success()
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: IOException) {
            Result.retry()
        } catch (_: Exception) {
            Result.failure()
        }
    }
}

/** The request is a wakeup only. The existing receipt database is the sole durable source of task and account data. */
internal class CloudVerificationSchedule(context: Context) {
    private val manager = WorkManager.getInstance(context)
    private val name = "jhs-cloud-verification"

    suspend fun enqueue(newSubmission: Boolean) {
        val request = OneTimeWorkRequestBuilder<CloudVerificationWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInitialDelay(15, TimeUnit.SECONDS)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // KEEP alone can drop a submission arriving just after a running worker's final database read.
        val running = newSubmission && manager.getWorkInfosForUniqueWorkFlow(name).first()
            .filterNot { it.state.isFinished }.singleOrNull()?.state == WorkInfo.State.RUNNING
        val policy = if (running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP
        manager.enqueueUniqueWork(name, policy, request).await()
    }
}
