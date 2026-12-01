package com.cubereader.android.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface BookDao {
    @Query("SELECT * FROM books WHERE deletedAt IS NULL ORDER BY updatedAt DESC")
    fun observeActiveBooks(): Flow<List<BookEntity>>

    @Query("SELECT * FROM books WHERE id = :id LIMIT 1")
    fun observeBook(id: String): Flow<BookEntity?>

    @Query("SELECT * FROM books WHERE id = :id LIMIT 1")
    suspend fun getBook(id: String): BookEntity?

    @Query("SELECT * FROM books")
    suspend fun getAllBooks(): List<BookEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(book: BookEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(books: List<BookEntity>)

    @Query("DELETE FROM books")
    suspend fun clearAll()
}

@Dao
interface ReadingStateDao {
    @Query("SELECT * FROM reading_states")
    fun observeAll(): Flow<List<ReadingStateEntity>>

    @Query("SELECT * FROM reading_states WHERE bookId = :bookId LIMIT 1")
    fun observeByBook(bookId: String): Flow<ReadingStateEntity?>

    @Query("SELECT * FROM reading_states WHERE bookId = :bookId LIMIT 1")
    suspend fun getByBook(bookId: String): ReadingStateEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(state: ReadingStateEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(states: List<ReadingStateEntity>)

    @Query("DELETE FROM reading_states")
    suspend fun clearAll()
}

@Dao
interface AnnotationDao {
    @Query("SELECT * FROM annotations WHERE deletedAt IS NULL ORDER BY createdAt DESC")
    fun observeAllActive(): Flow<List<AnnotationEntity>>

    @Query("SELECT * FROM annotations WHERE bookId = :bookId AND deletedAt IS NULL ORDER BY createdAt ASC")
    fun observeActiveByBook(bookId: String): Flow<List<AnnotationEntity>>

    @Query("SELECT * FROM annotations WHERE id = :id LIMIT 1")
    suspend fun getById(id: String): AnnotationEntity?

    @Query("SELECT * FROM annotations WHERE bookId = :bookId AND deletedAt IS NULL ORDER BY createdAt ASC")
    suspend fun getActiveByBook(bookId: String): List<AnnotationEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(annotation: AnnotationEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(annotations: List<AnnotationEntity>)

    @Query("DELETE FROM annotations")
    suspend fun clearAll()
}

@Dao
interface LocalIntentDao {
    @Query("SELECT * FROM local_intents ORDER BY queuedAt ASC")
    suspend fun getAllOrdered(): List<LocalIntentEntity>

    @Query("SELECT COUNT(*) FROM local_intents")
    fun observePendingCount(): Flow<Int>

    @Query("SELECT COUNT(*) FROM local_intents WHERE bookId = :bookId")
    fun observePendingCountForBook(bookId: String): Flow<Int>

    @Query("SELECT * FROM local_intents WHERE slotKey = :slotKey AND status = 'queued' LIMIT 1")
    suspend fun findQueuedBySlot(slotKey: String): LocalIntentEntity?

    @Query("SELECT * FROM local_intents WHERE entityType = :entityType AND entityId = :entityId ORDER BY queuedAt ASC")
    suspend fun findByEntity(entityType: String, entityId: String): List<LocalIntentEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(intent: LocalIntentEntity)

    @Query("UPDATE local_intents SET status = :status, frozenMutationJson = :frozenJson WHERE id = :id")
    suspend fun markInflight(id: String, status: String, frozenJson: String)

    @Query("DELETE FROM local_intents WHERE id IN (:ids)")
    suspend fun deleteByIds(ids: List<String>)

    @Query("DELETE FROM local_intents WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM local_intents")
    suspend fun clearAll()
}

@Dao
interface OfflineBookDao {
    @Query("SELECT * FROM offline_books ORDER BY lastAccessedAt DESC")
    fun observeAll(): Flow<List<OfflineBookEntity>>

    @Query("SELECT * FROM offline_books WHERE bookId = :bookId LIMIT 1")
    fun observeByBook(bookId: String): Flow<OfflineBookEntity?>

    @Query("SELECT * FROM offline_books WHERE bookId = :bookId LIMIT 1")
    suspend fun getByBook(bookId: String): OfflineBookEntity?

    @Query("SELECT * FROM offline_books")
    suspend fun getAll(): List<OfflineBookEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(item: OfflineBookEntity)

    @Query("UPDATE offline_books SET lastAccessedAt = :timestamp WHERE bookId = :bookId")
    suspend fun touch(bookId: String, timestamp: Long)

    @Query("UPDATE offline_books SET invalidReason = :reason WHERE bookId = :bookId")
    suspend fun setInvalidReason(bookId: String, reason: String?)

    @Query("DELETE FROM offline_books WHERE bookId = :bookId")
    suspend fun deleteByBook(bookId: String)
}

@Dao
interface ReadingTimeDao {
    @Query("SELECT * FROM reading_time_segments ORDER BY startedAt DESC")
    fun observeAll(): Flow<List<ReadingTimeSegmentEntity>>

    @Query("SELECT * FROM reading_time_segments WHERE synced = 0 ORDER BY startedAt ASC LIMIT :limit")
    suspend fun getUnsynced(limit: Int = 200): List<ReadingTimeSegmentEntity>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertAll(segments: List<ReadingTimeSegmentEntity>)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(segment: ReadingTimeSegmentEntity)

    @Query("UPDATE reading_time_segments SET synced = 1 WHERE id IN (:ids)")
    suspend fun markSynced(ids: List<String>)

    @Query("DELETE FROM reading_time_segments")
    suspend fun clearAll()
}

@Dao
interface SyncMetaDao {
    @Query("SELECT * FROM sync_meta WHERE key = 'main' LIMIT 1")
    fun observe(): Flow<SyncMetaEntity?>

    @Query("SELECT * FROM sync_meta WHERE key = 'main' LIMIT 1")
    suspend fun get(): SyncMetaEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(meta: SyncMetaEntity)

    @Transaction
    suspend fun updateMeta(transform: (SyncMetaEntity) -> SyncMetaEntity) {
        val current = get() ?: SyncMetaEntity()
        upsert(transform(current))
    }
}

@Dao
interface ListeningPositionDao {
    @Query("SELECT * FROM listening_positions WHERE bookId = :bookId LIMIT 1")
    suspend fun getByBook(bookId: String): ListeningPositionEntity?

    @Query("SELECT * FROM listening_positions WHERE bookId = :bookId LIMIT 1")
    fun observeByBook(bookId: String): Flow<ListeningPositionEntity?>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(position: ListeningPositionEntity)

    @Query("DELETE FROM listening_positions WHERE bookId = :bookId")
    suspend fun deleteByBook(bookId: String)
}
