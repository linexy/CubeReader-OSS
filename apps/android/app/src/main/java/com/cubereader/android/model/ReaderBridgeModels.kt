package com.cubereader.android.model

import kotlinx.serialization.Serializable

@Serializable
data class ReaderLocator(
    val cfi: String,
    val chapterHref: String? = null,
    val sectionIndex: Int? = null,
    val progress: Double = 0.0
)

@Serializable
data class ReaderPageProgress(
    val current: Int,
    val total: Int
)

@Serializable
data class ReaderTocItem(
    val id: String = "",
    val label: String = "",
    val href: String = "",
    val children: List<ReaderTocItem> = emptyList()
)

@Serializable
data class ReaderViewportRect(
    val x: Double,
    val y: Double,
    val width: Double,
    val height: Double
)

@Serializable
data class ReaderSelection(
    val cfi: String,
    val chapterHref: String? = null,
    val text: String,
    val exact: String,
    val prefix: String? = null,
    val suffix: String? = null,
    val viewportRect: ReaderViewportRect
)

@Serializable
data class ReaderSearchHit(
    val id: String,
    val cfi: String,
    val chapterHref: String? = null,
    val excerpt: String,
    val before: String = "",
    val match: String = "",
    val after: String = ""
)

@Serializable
data class ReaderSearchBatch(
    val searchId: String,
    val hits: List<ReaderSearchHit> = emptyList(),
    val scannedSections: Int = 0,
    val totalSections: Int = 0,
    val done: Boolean = false
)

@Serializable
data class ReaderTtsChapterInfo(
    val index: Int = 0,
    val href: String = "",
    val title: String = ""
)

@Serializable
data class ReaderTtsSentence(
    val index: Int,
    val text: String,
    val start: Int,
    val end: Int,
    val cfi: String,
    val startCfi: String,
    val endCfi: String
)

@Serializable
data class ReaderTtsChapter(
    val index: Int,
    val href: String,
    val title: String,
    val sentences: List<ReaderTtsSentence>,
    val textLength: Int
)

@Serializable
data class ReaderAnnotationPayload(
    val id: String,
    val cfi: String,
    val kind: String,
    val hasNote: Boolean = false,
    val color: String
)

@Serializable
data class ReaderAnchorInput(
    val annotationId: String,
    val cfi: String,
    val chapterHref: String? = null,
    val quoteExact: String,
    val quotePrefix: String? = null,
    val quoteSuffix: String? = null
)

@Serializable
data class ReaderAnchorResult(
    val annotationId: String,
    val status: String,
    val resolvedCfi: String? = null,
    val chapterHref: String? = null,
    val reason: String? = null
)

@Serializable
data class ReaderTypographyState(
    val requestedFont: String,
    val appliedFont: String? = null,
    val status: String,
    val reason: String? = null
)

@Serializable
data class ReaderRelocationCause(
    val source: String,
    val action: String? = null
)

@Serializable
data class ReaderReadyEvent(
    val toc: List<ReaderTocItem> = emptyList(),
    val locator: ReaderLocator? = null,
    val tocHref: String? = null,
    val pageProgress: ReaderPageProgress? = null,
    val atEnd: Boolean = false,
    val initialLocationStatus: String = "default",
    val ttsChapters: List<ReaderTtsChapterInfo> = emptyList()
)

@Serializable
data class ReaderRelocatedEvent(
    val locator: ReaderLocator,
    val tocHref: String? = null,
    val pageProgress: ReaderPageProgress? = null,
    val atEnd: Boolean = false,
    val cause: ReaderRelocationCause
)

@Serializable
data class ReaderSelectionEvent(
    val selection: ReaderSelection? = null
)

@Serializable
data class ReaderTapEvent(
    val fractionX: Double
)

@Serializable
data class ReaderAnnotationActivatedEvent(
    val annotationId: String,
    val viewportRect: ReaderViewportRect
)

@Serializable
data class ReaderFootnoteEvent(
    val text: String,
    val viewportRect: ReaderViewportRect
)

@Serializable
data class ReaderImageEvent(
    val image: ReaderImageData
)

@Serializable
data class ReaderImageData(
    val src: String,
    val alt: String = ""
)

@Serializable
data class ReaderLinkEvent(
    val href: String,
    val external: Boolean
)

@Serializable
data class ReaderErrorEvent(
    val code: String = "READER_ERROR",
    val message: String = "阅读器发生错误",
    val recoverable: Boolean = true
)
