package com.cubereader.android.di

import android.content.Context
import com.cubereader.android.audio.TtsPlaybackManager
import com.cubereader.android.data.local.CubeReaderDatabase
import com.cubereader.android.data.local.FileStorageManager
import com.cubereader.android.data.local.SettingsStore
import com.cubereader.android.data.remote.CubeReaderApiClient
import com.cubereader.android.data.sync.DownloadManager
import com.cubereader.android.data.sync.LocalReadingRepository
import com.cubereader.android.data.sync.SyncEngine
import java.io.File

class AppContainer(val context: Context) {
    val settingsStore = SettingsStore(context)
    val storage = FileStorageManager(context)
    val db = CubeReaderDatabase.create(context)
    val api = CubeReaderApiClient()
    val syncEngine = SyncEngine(db, api, settingsStore)
    val repository = LocalReadingRepository(db, storage, settingsStore, syncEngine)
    val downloadManager = DownloadManager(db, storage)
    val ttsManager = TtsPlaybackManager(context, db, storage)

    suspend fun getOrFetchCoverFile(bookId: String, sha256: String, hasCover: Boolean): File? {
        if (!hasCover) return null
        return storage.coverFile(bookId, sha256).takeIf { it.isFile && it.length() > 0 }
    }
}
