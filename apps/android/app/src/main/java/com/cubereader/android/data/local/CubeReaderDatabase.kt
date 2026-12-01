package com.cubereader.android.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [
        BookEntity::class,
        ReadingStateEntity::class,
        AnnotationEntity::class,
        LocalIntentEntity::class,
        OfflineBookEntity::class,
        ReadingTimeSegmentEntity::class,
        SyncMetaEntity::class,
        ListeningPositionEntity::class
    ],
    version = 1,
    exportSchema = false
)
abstract class CubeReaderDatabase : RoomDatabase() {
    abstract fun bookDao(): BookDao
    abstract fun readingStateDao(): ReadingStateDao
    abstract fun annotationDao(): AnnotationDao
    abstract fun localIntentDao(): LocalIntentDao
    abstract fun offlineBookDao(): OfflineBookDao
    abstract fun readingTimeDao(): ReadingTimeDao
    abstract fun syncMetaDao(): SyncMetaDao
    abstract fun listeningPositionDao(): ListeningPositionDao

    companion object {
        fun create(context: Context): CubeReaderDatabase =
            Room.databaseBuilder(
                context.applicationContext,
                CubeReaderDatabase::class.java,
                "cubereader_local.db"
            ).build()
    }
}
