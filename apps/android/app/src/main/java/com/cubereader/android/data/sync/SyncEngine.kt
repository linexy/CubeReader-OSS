package com.cubereader.android.data.sync

import androidx.room.withTransaction
import com.cubereader.android.data.local.CubeReaderDatabase
import com.cubereader.android.data.local.ReadingStateEntity
import com.cubereader.android.data.local.SettingsStore
import com.cubereader.android.data.remote.CubeReaderApiClient
import com.cubereader.android.model.MobilePosition
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

enum class ConnectionStatus { UNCONFIGURED, ONLINE, ERROR }
data class SyncStateSnapshot(
    val status: ConnectionStatus = ConnectionStatus.UNCONFIGURED,
    val syncing: Boolean = false,
    val message: String? = null,
    val lastSyncedAt: Long? = null
)

class SyncEngine(
    private val db: CubeReaderDatabase,
    private val api: CubeReaderApiClient,
    private val settingsStore: SettingsStore
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private var timer: Job? = null
    private val current = MutableStateFlow(SyncStateSnapshot())
    val state = current.asStateFlow()

    @Synchronized fun scheduleSync(delayMs: Long = 1500L) {
        timer?.cancel()
        timer = scope.launch {
            delay(delayMs)
            scope.launch { syncNow() }
        }
    }

    suspend fun configure(url: String, token: String?) {
        mutex.withLock {
            settingsStore.saveServerAndToken(url, token, token != null)
            current.value = SyncStateSnapshot()
        }
        if (url.isNotEmpty()) syncNow()
    }

    suspend fun syncNow(): Boolean = mutex.withLock {
        val cfg = settingsStore.getConnectionSnapshot()
        if (!cfg.isConfigured) return false
        current.value = current.value.copy(syncing = true, message = null)
        try {
            val books = db.bookDao().getAllBooks().filter { it.deletedAt == null }
            if (books.isEmpty()) api.exchangeProgress(cfg, null, null)
            for (book in books) {
                val local = db.readingStateDao().getByBook(book.id)
                val sent = local?.let { MobilePosition(it.cfi, it.chapterHref, it.sectionIndex, it.progress,
                    it.finishedAt, it.clientUpdatedAt, it.originDeviceId ?: cfg.deviceId) }
                val received = api.exchangeProgress(cfg, book.sha256, sent) ?: continue
                if (received == sent) continue
                db.withTransaction {
                    // A page turn during the request must survive a late response.
                    if (db.readingStateDao().getByBook(book.id) == local) {
                        db.readingStateDao().upsert(ReadingStateEntity(book.id, received.cfi,
                            received.chapterHref, received.sectionIndex, received.progress, received.finishedAt,
                            0, received.originDeviceId, received.clientUpdatedAt, System.currentTimeMillis(), local?.lastLocalActionAt))
                    }
                }
            }
            current.value = SyncStateSnapshot(ConnectionStatus.ONLINE, lastSyncedAt = System.currentTimeMillis())
            true
        } catch (e: CancellationException) {
            current.value = current.value.copy(syncing = false)
            throw e
        } catch (e: Exception) {
            current.value = current.value.copy(status = ConnectionStatus.ERROR, syncing = false,
                message = if (e is com.cubereader.android.data.remote.ApiException && e.status == 401)
                    "同步授权无效，请检查服务器的进度同步令牌" else e.message ?: "同步失败")
            false
        }
    }
}
