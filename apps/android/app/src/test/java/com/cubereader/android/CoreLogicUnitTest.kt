package com.cubereader.android

import com.cubereader.android.data.local.FileStorageManager
import com.cubereader.android.data.local.SettingsStore
import com.cubereader.android.data.remote.CubeReaderApiClient
import com.cubereader.android.reader.ReaderBridgeController
import com.cubereader.android.reader.ShareCardGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreLogicUnitTest {
    @Test
    fun normalizeServerUrlHandlesSchemesAndTrailingSlashes() {
        assertEquals("https://books.example.com", SettingsStore.normalizeServerUrl("books.example.com/"))
        assertEquals("https://books.example.com", SettingsStore.normalizeServerUrl("  https://books.example.com/// "))
        assertEquals("http://192.168.1.20:8787", SettingsStore.normalizeServerUrl("http://192.168.1.20:8787/"))
        assertEquals("", SettingsStore.normalizeServerUrl("   "))
    }

    @Test
    fun sha256OfBytesMatchesStandardVector() {
        assertEquals(
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            FileStorageManager.sha256OfBytes("hello".toByteArray())
        )
    }

    @Test
    fun shareCardPaginatesLongQuotesAtSentenceBoundaries() {
        val shortPages = ShareCardGenerator.paginateQuote("这是一句很短的书摘。")
        assertEquals(1, shortPages.size)

        val longQuote = buildString {
            repeat(30) { append("这是第${it + 1}句用于测试分页的完整中文句子。") }
        }
        val pages = ShareCardGenerator.paginateQuote(longQuote, maxCharsPerCard = 120)
        assertTrue(pages.size >= 3)
        assertTrue(pages.first().endsWith("。"))
        assertEquals(longQuote, pages.joinToString(""))
    }

    @Test
    fun resolvesReaderAssetPathsAndMimeTypesForWebView() {
        assertEquals(
            "reader/android-reader.html",
            ReaderBridgeController.resolveReaderAssetPath("android-reader.html")
        )
        assertEquals(
            "reader/assets/index-abc.js",
            ReaderBridgeController.resolveReaderAssetPath("/assets/index-abc.js?v=1")
        )
        assertNull(ReaderBridgeController.resolveReaderAssetPath("../secret"))
        assertNull(ReaderBridgeController.resolveReaderAssetPath(""))

        assertEquals("text/html" to "utf-8", ReaderBridgeController.mimeAndEncodingFor("reader/android-reader.html"))
        assertEquals("application/javascript" to "utf-8", ReaderBridgeController.mimeAndEncodingFor("reader/assets/index.js"))
        assertEquals("font/woff2" to null, ReaderBridgeController.mimeAndEncodingFor("reader/font.woff2"))
    }

    @Test
    fun sanitizesAndroidUploadFilenamesToAsciiEpub() {
        assertEquals("book.epub", CubeReaderApiClient.sanitizeUploadFilename("哈利波特"))
        assertEquals("book.epub", CubeReaderApiClient.sanitizeUploadFilename("   "))
        assertTrue(CubeReaderApiClient.sanitizeUploadFilename("【精排】哈利·波特全集.epub").endsWith(".epub"))
        assertTrue(CubeReaderApiClient.sanitizeUploadFilename("【精排】哈利·波特全集.epub").all { it.code in 0x20..0x7E })
    }
}
