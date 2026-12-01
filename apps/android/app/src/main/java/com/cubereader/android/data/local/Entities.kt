package com.cubereader.android.data.local

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "books")
data class BookEntity(
    @PrimaryKey val id: String,
    val sha256: String,
    val title: String,
    val author: String?,
    val language: String?,
    val identifier: String?,
    val publisher: String?,
    val fileSize: Long,
    val hasCover: Boolean,
    val coverMediaType: String?,
    val revision: Long,
    val createdAt: Long,
    val updatedAt: Long,
    val deletedAt: Long?
)

@Entity(tableName = "reading_states")
data class ReadingStateEntity(
    @PrimaryKey val bookId: String,
    val cfi: String,
    val chapterHref: String?,
    val sectionIndex: Int?,
    val progress: Double,
    val finishedAt: Long?,
    val canonicalRevision: Long,
    val originDeviceId: String?,
    val clientUpdatedAt: Long,
    val serverUpdatedAt: Long,
    val lastLocalActionAt: Long?
)

@Entity(
    tableName = "annotations",
    indices = [Index("bookId"), Index("deletedAt")]
)
data class AnnotationEntity(
    @PrimaryKey val id: String,
    val bookId: String,
    val kind: String,
    val cfi: String,
    val chapterHref: String?,
    val quoteExact: String,
    val quotePrefix: String?,
    val quoteSuffix: String?,
    val color: String,
    val note: String?,
    val createdAt: Long,
    val deletedAt: Long?,
    val canonicalRevision: Long,
    val clientUpdatedAt: Long,
    val serverUpdatedAt: Long
)

@Entity(
    tableName = "local_intents",
    indices = [Index("slotKey"), Index("status"), Index("bookId")]
)
data class LocalIntentEntity(
    @PrimaryKey val id: String,
    val entityType: String, // "reading_state" | "annotation"
    val entityId: String,
    val bookId: String,
    val bookSha256: String,
    val syncEpoch: String,
    val status: String, // "queued" | "inflight"
    val slotKey: String,
    val operation: String, // "upsert" | "create" | "patch" | "delete"
    val baseRevision: Long,
    val payloadJson: String,
    val frozenMutationJson: String?,
    val clientUpdatedAt: Long,
    val queuedAt: Long
)

@Entity(tableName = "offline_books")
data class OfflineBookEntity(
    @PrimaryKey val bookId: String,
    val sha256: String,
    val filePath: String,
    val fileSize: Long,
    val downloadedAt: Long,
    val lastAccessedAt: Long,
    val invalidReason: String?
)

@Entity(
    tableName = "reading_time_segments",
    indices = [Index("bookId"), Index("synced"), Index("startedAt")]
)
data class ReadingTimeSegmentEntity(
    @PrimaryKey val id: String,
    val bookId: String,
    val deviceId: String,
    val startedAt: Long,
    val durationMs: Long,
    val synced: Boolean
)

@Entity(tableName = "sync_meta")
data class SyncMetaEntity(
    @PrimaryKey val key: String = "main",
    val protocolVersion: Int = 1,
    val syncEpoch: String? = null,
    val lastServerSeq: Long = 0,
    val readingTimeSeq: Long = 0,
    val bootstrapComplete: Boolean = false,
    val mode: String = "uninitialized", // "uninitialized" | "ready" | "reconciling" | "upgrade_required"
    val lastSyncedAt: Long? = null,
    val lastError: String? = null
)

@Entity(tableName = "listening_positions")
data class ListeningPositionEntity(
    @PrimaryKey val bookId: String,
    val bookSha256: String,
    val chapterIndex: Int,
    val sentenceIndex: Int,
    val voice: String,
    val rate: Float,
    val updatedAt: Long
)

data class BookWithState(
    val book: BookEntity,
    val readingState: ReadingStateEntity?,
    val offline: OfflineBookEntity?,
    val annotationCount: Int
)
