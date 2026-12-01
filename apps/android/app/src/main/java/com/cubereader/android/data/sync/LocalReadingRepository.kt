package com.cubereader.android.data.sync

import androidx.room.withTransaction
import com.cubereader.android.data.local.AnnotationEntity
import com.cubereader.android.data.local.BookEntity
import com.cubereader.android.data.local.CubeReaderDatabase
import com.cubereader.android.data.local.ReadingStateEntity
import com.cubereader.android.data.local.ReadingTimeSegmentEntity
import com.cubereader.android.data.local.SettingsStore
import com.cubereader.android.data.local.FileStorageManager
import com.cubereader.android.data.local.OfflineBookEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import android.graphics.Bitmap
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import com.cubereader.android.model.ReaderLocator
import java.io.File
import java.util.UUID

class LocalReadingRepository(
    private val db: CubeReaderDatabase,
    private val storage: FileStorageManager,
    private val settingsStore: SettingsStore,
    private val syncEngine: SyncEngine
) {
    /** Persist the page turn before attempting optional network sync. */
    suspend fun saveReadingProgress(
        book: BookEntity,
        locator: ReaderLocator,
        finishedAt: Long? = null
    ) {
        val now = System.currentTimeMillis()
        val deviceId = settingsStore.ensureDeviceId()
        db.withTransaction {
            val existing = db.readingStateDao().getByBook(book.id)
            val resolvedFinishedAt = existing?.finishedAt ?: finishedAt
            val canonicalRevision = existing?.canonicalRevision ?: 0L
            db.readingStateDao().upsert(
                ReadingStateEntity(
                    bookId = book.id,
                    cfi = locator.cfi,
                    chapterHref = locator.chapterHref,
                    sectionIndex = locator.sectionIndex,
                    progress = locator.progress.coerceIn(0.0, 1.0),
                    finishedAt = resolvedFinishedAt,
                    canonicalRevision = canonicalRevision,
                    originDeviceId = deviceId,
                    clientUpdatedAt = now,
                    serverUpdatedAt = existing?.serverUpdatedAt ?: 0L,
                    lastLocalActionAt = now
                )
            )

        }
        syncEngine.scheduleSync(5_000L)
    }

    suspend fun markBookFinished(book: BookEntity) {
        val current = db.readingStateDao().getByBook(book.id)
        val locator = if (current != null) {
            ReaderLocator(
                cfi = current.cfi,
                chapterHref = current.chapterHref,
                sectionIndex = current.sectionIndex,
                progress = current.progress
            )
        } else {
            return
        }
        saveReadingProgress(book, locator, finishedAt = current.finishedAt ?: System.currentTimeMillis())
    }

    suspend fun createAnnotation(
        book: BookEntity,
        kind: String,
        cfi: String,
        chapterHref: String?,
        quoteExact: String,
        quotePrefix: String?,
        quoteSuffix: String?,
        color: String,
        note: String?
    ): AnnotationEntity {
        val now = System.currentTimeMillis()
        val id = UUID.randomUUID().toString()
        val cleanedNote = note?.trim()?.takeIf { it.isNotEmpty() }
        val trimmedPrefix = quotePrefix?.takeLast(64)
        val trimmedSuffix = quoteSuffix?.take(64)
        val entity = AnnotationEntity(
            id = id,
            bookId = book.id,
            kind = kind,
            cfi = cfi,
            chapterHref = chapterHref,
            quoteExact = quoteExact,
            quotePrefix = trimmedPrefix,
            quoteSuffix = trimmedSuffix,
            color = color,
            note = cleanedNote,
            createdAt = now,
            deletedAt = null,
            canonicalRevision = 0L,
            clientUpdatedAt = now,
            serverUpdatedAt = 0L
        )
        db.annotationDao().upsert(entity)
        return entity
    }

    suspend fun updateAnnotation(
        annotationId: String,
        bookSha256: String,
        kind: String? = null,
        color: String? = null,
        note: String? = null,
        updateNote: Boolean = false
    ): AnnotationEntity? {
        val now = System.currentTimeMillis()
        var updated: AnnotationEntity? = null
        db.withTransaction {
            val existing = db.annotationDao().getById(annotationId) ?: return@withTransaction
            val nextKind = kind ?: existing.kind
            val nextColor = color ?: existing.color
            val nextNote = if (updateNote) note?.trim()?.takeIf { it.isNotEmpty() } else existing.note
            val next = existing.copy(
                kind = nextKind,
                color = nextColor,
                note = nextNote,
                clientUpdatedAt = now
            )
            db.annotationDao().upsert(next)
            updated = next

        }
        return updated
    }

    suspend fun deleteAnnotation(annotationId: String, bookSha256: String) {
        val now = System.currentTimeMillis()
        db.withTransaction {
            val existing = db.annotationDao().getById(annotationId) ?: return@withTransaction
            db.annotationDao().upsert(existing.copy(deletedAt = now, clientUpdatedAt = now))
        }
    }

    suspend fun recordReadingTime(bookId: String, startedAt: Long, durationMs: Long) {
        val clamped = durationMs.coerceIn(1_000L, 30_000L)
        val deviceId = settingsStore.ensureDeviceId()
        db.readingTimeDao().insert(
            ReadingTimeSegmentEntity(
                id = UUID.randomUUID().toString(),
                bookId = bookId,
                deviceId = deviceId,
                startedAt = startedAt,
                durationMs = clamped,
                synced = false
            )
        )
    }

    suspend fun importBook(file: File, title: String, author: String?, cover: Bitmap?) = withContext(Dispatchers.IO) {
        val sha = FileStorageManager.sha256OfFile(file)
        val destination = storage.bookFile(sha)
        val size = file.length()
        val now = System.currentTimeMillis()
        db.withTransaction {
            val previous = db.bookDao().getBook(sha)
            Files.move(file.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            val coverFile = storage.coverFile(sha, sha)
            if (cover != null && !coverFile.exists()) {
                coverFile.outputStream().use { check(cover.compress(Bitmap.CompressFormat.WEBP, 85, it)) }
            }
            val hasCover = coverFile.length() > 0
            val book = previous?.copy(deletedAt = null, updatedAt = now, hasCover = hasCover)
                ?: BookEntity(id = sha, sha256 = sha, title = title, author = author, language = null,
                    identifier = null, publisher = null, fileSize = size, hasCover = hasCover,
                    coverMediaType = if (hasCover) "image/webp" else null, revision = 1,
                    createdAt = now, updatedAt = now, deletedAt = null)
            db.offlineBookDao().upsert(OfflineBookEntity(sha, sha, destination.absolutePath, size, now, now, null))
            db.bookDao().upsert(book)
        }
        syncEngine.scheduleSync()
    }

    suspend fun updateBookMetadata(book: BookEntity, title: String, author: String?) {
        require(title.isNotBlank()) { "请输入书名" }
        db.bookDao().upsert(book.copy(title = title.trim(), author = author?.trim()?.ifEmpty { null },
            updatedAt = System.currentTimeMillis()))
    }

    suspend fun removeBook(book: BookEntity) = withContext(Dispatchers.IO) {
        db.withTransaction {
            db.bookDao().upsert(book.copy(deletedAt = System.currentTimeMillis()))
            db.offlineBookDao().deleteByBook(book.id)
            check(storage.deleteBookFile(book.id)) { "无法移除本机文件" }
        }
    }
}
