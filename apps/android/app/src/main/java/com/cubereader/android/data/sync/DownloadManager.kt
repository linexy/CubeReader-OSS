package com.cubereader.android.data.sync

import com.cubereader.android.data.local.CubeReaderDatabase
import com.cubereader.android.data.local.FileStorageManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class DownloadManager(
    private val db: CubeReaderDatabase,
    private val storage: FileStorageManager
) {
    suspend fun verifyAllOfflineBooks(): Int = withContext(Dispatchers.IO) {
        var invalidCount = 0
        val offlineList = db.offlineBookDao().getAll()
        for (item in offlineList) {
            val book = db.bookDao().getBook(item.bookId)
            val reason = when {
                book == null -> "identity"
                book.sha256 != item.sha256 -> "identity"
                else -> storage.verifyBookFile(item.bookId, item.sha256, book.fileSize)
            }
            if (reason != null) invalidCount++
            db.offlineBookDao().setInvalidReason(item.bookId, reason)
        }
        invalidCount
    }
}
