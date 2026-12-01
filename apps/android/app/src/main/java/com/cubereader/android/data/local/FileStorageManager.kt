package com.cubereader.android.data.local

import android.content.Context
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.security.MessageDigest

class FileStorageManager(context: Context) {
    private val baseDir = context.filesDir
    val booksDir: File = File(baseDir, "books").apply { mkdirs() }
    val coversDir: File = File(baseDir, "covers").apply { mkdirs() }
    val fontsDir: File = File(baseDir, "fonts").apply { mkdirs() }
    val ttsCacheDir: File = File(context.cacheDir, "tts_audio").apply { mkdirs() }
    val tmpDir: File = File(context.cacheDir, "tmp").apply { mkdirs() }

    fun bookFile(bookId: String): File = File(booksDir, "$bookId.epub")

    fun coverFile(bookId: String, sha256: String): File = File(coversDir, "${bookId}_${sha256.take(16)}.webp")

    fun fontFile(fileName: String): File = File(fontsDir, fileName)

    fun ttsAudioFile(cacheKey: String): File = File(ttsCacheDir, "$cacheKey.wav")

    fun createTempFile(prefix: String, suffix: String): File {
        tmpDir.mkdirs()
        return File.createTempFile(prefix, suffix, tmpDir)
    }

    fun deleteBookFile(bookId: String): Boolean {
        val file = bookFile(bookId)
        return !file.exists() || file.delete()
    }

    fun totalOfflineBooksBytes(): Long =
        booksDir.listFiles()?.filter { it.isFile }?.sumOf { it.length() } ?: 0L

    fun totalFontsBytes(): Long =
        fontsDir.listFiles()?.filter { it.isFile }?.sumOf { it.length() } ?: 0L

    fun cachedFontCount(): Int =
        fontsDir.listFiles()?.count { it.isFile && it.name.endsWith(".woff2") } ?: 0

    fun pruneTtsCache(maxFiles: Int = 80) {
        val files = ttsCacheDir.listFiles()?.filter { it.isFile } ?: return
        if (files.size <= maxFiles) return
        files.sortedBy { it.lastModified() }
            .take(files.size - maxFiles)
            .forEach { it.delete() }
    }

    fun verifyBookFile(bookId: String, expectedSha256: String, expectedSize: Long): String? {
        val file = bookFile(bookId)
        if (!file.exists() || !file.isFile) return "unavailable"
        if (expectedSize > 0 && file.length() != expectedSize) return "size"
        val actual = runCatching { sha256OfFile(file) }.getOrNull() ?: return "unreadable"
        if (!actual.equals(expectedSha256, ignoreCase = true)) return "checksum"
        return null
    }

    companion object {
        fun sha256OfFile(file: File): String = FileInputStream(file).use { sha256OfStream(it) }

        fun sha256OfStream(input: InputStream): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        fun sha256OfBytes(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
