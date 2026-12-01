package com.cubereader.android.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Serializable
data class ApiDataEnvelope<T>(
    val data: T
)

@Serializable
data class ApiErrorBody(
    val code: String,
    val message: String,
    val details: JsonElement? = null
)

@Serializable
data class ApiErrorEnvelope(
    val error: ApiErrorBody
)

@Serializable
data class HealthStatusDto(
    val status: String,
    val database: String,
    val storage: String
)

@Serializable
data class AuthStatusDto(
    val enabled: Boolean,
    val authenticated: Boolean,
    val expiresAt: Long? = null
)

@Serializable
data class DeviceTokenLoginResponseDto(
    val enabled: Boolean,
    val authenticated: Boolean,
    val token: String? = null,
    val tokenId: String? = null,
    val expiresAt: Long? = null
)

@Serializable
data class RevokeTokenResponseDto(
    val revoked: Boolean
)

@Serializable
data class BookDto(
    val id: String,
    val sha256: String,
    val title: String,
    val author: String? = null,
    val language: String? = null,
    val identifier: String? = null,
    val publisher: String? = null,
    val fileSize: Long,
    val hasCover: Boolean,
    val coverMediaType: String? = null,
    val revision: Long,
    val createdAt: Long,
    val updatedAt: Long,
    val deletedAt: Long? = null
)

@Serializable
data class ReadingStateDto(
    val bookId: String,
    val cfi: String,
    val chapterHref: String? = null,
    val sectionIndex: Int? = null,
    val progress: Double,
    val finishedAt: Long? = null,
    val revision: Long,
    val originDeviceId: String,
    val clientUpdatedAt: Long,
    val serverUpdatedAt: Long
)

@Serializable
data class AnnotationFieldRevisionsDto(
    val kind: Long,
    val color: Long,
    val note: Long,
    val deletedAt: Long
)

@Serializable
data class AnnotationDto(
    val id: String,
    val bookId: String,
    val kind: String,
    val cfi: String,
    val chapterHref: String? = null,
    val quoteExact: String,
    val quotePrefix: String? = null,
    val quoteSuffix: String? = null,
    val color: String,
    val note: String? = null,
    val createdAt: Long,
    val deletedAt: Long? = null,
    val revision: Long,
    val fieldRevisions: AnnotationFieldRevisionsDto,
    val originDeviceId: String,
    val clientUpdatedAt: Long,
    val serverUpdatedAt: Long
)

@Serializable
data class BootstrapResponseDto(
    val protocolVersion: Int,
    val syncEpoch: String,
    val serverHeadSeq: Long,
    val books: List<BookDto>,
    val readingStates: List<ReadingStateDto>,
    val annotations: List<AnnotationDto>,
    val recoveryItems: List<JsonObject> = emptyList()
)

@Serializable
data class MutationResultDto(
    val mutationId: String,
    val entityType: String,
    val entityId: String,
    val status: String,
    val duplicate: Boolean,
    val appliedRevision: Long? = null,
    val resultSeq: Long? = null,
    val authoritative: JsonObject? = null,
    val recovery: JsonElement? = null,
    val reason: String? = null
)

@Serializable
data class SyncChangeDto(
    val seq: Long,
    val entityType: String,
    val entityId: String,
    val operation: String,
    val serverUpdatedAt: Long,
    val payload: JsonObject
)

@Serializable
data class SyncResponseDto(
    val protocolVersion: Int,
    val syncEpoch: String,
    val mutationResults: List<MutationResultDto>,
    val changes: List<SyncChangeDto>,
    val nextServerSeq: Long,
    val serverHeadSeq: Long,
    val hasMore: Boolean
)

@Serializable
data class ReadingTimeSegmentDto(
    val id: String,
    val bookId: String,
    val deviceId: String,
    val startedAt: Long,
    val durationMs: Long
)

@Serializable
data class ReadingTimeSyncResponseDto(
    val syncEpoch: String,
    val acceptedIds: List<String>,
    val segments: List<ReadingTimeSegmentDto>,
    val nextSeq: Long,
    val hasMore: Boolean
)

@Serializable
data class DictionaryEntryDto(
    val headword: String,
    val pinyin: String? = null,
    val definitions: List<String>
)

@Serializable
data class DictionaryLookupDto(
    val query: String,
    val source: String,
    val entries: List<DictionaryEntryDto>
)

@Serializable
data class WikipediaArticleDto(
    val title: String,
    val displayTitle: String? = null,
    val extract: String,
    val url: String,
    val redirectedFrom: String? = null
)

@Serializable
data class WikipediaChoiceDto(
    val title: String,
    val displayTitle: String? = null,
    val url: String
)

@Serializable
data class WikipediaLookupDto(
    val kind: String,
    val query: String,
    val article: WikipediaArticleDto? = null,
    val reason: String? = null,
    val choices: List<WikipediaChoiceDto> = emptyList()
)

@Serializable
data class TtsVoiceInfoDto(
    val id: String,
    val name: String,
    val language: String,
    val group: String = ""
)

@Serializable
data class TtsStatusDto(
    val enabled: Boolean,
    val ready: Boolean,
    val voices: List<TtsVoiceInfoDto> = emptyList()
)

@Serializable
data class ReaderPreferences(
    val theme: String = "light",
    val flow: String = "paginated",
    val spread: String = "single",
    val fontFamily: String = "app-cjk-serif",
    val fontSize: Int = 18,
    val lineHeight: Double = 2.0,
    val letterSpacing: Double = 0.0,
    val paragraphSpacing: Double = 1.0,
    val paragraphIndent: Double = 2.0,
    val pageMargin: Int = 24,
    val textAlign: String = "justify",
    val respectPublisherStyles: Boolean = false
)

object AnnotationColors {
    val palette = listOf(
        "#F06A72", // coral pink-red (WeRead)
        "#9E82F3", // lavender purple (WeRead)
        "#58A6F7", // sky blue (WeRead)
        "#5CC97A", // fresh green (WeRead)
        "#F8BA60"  // warm amber-yellow (WeRead)
    )
    const val DEFAULT = "#F06A72"
}

object TtsPresets {
    val defaultVoices = listOf(
        TtsVoiceInfoDto("mimo_default", "MiMo 默认", "auto", "自动"),
        TtsVoiceInfoDto("冰糖", "冰糖", "zh-CN", "中文"),
        TtsVoiceInfoDto("茉莉", "茉莉", "zh-CN", "中文"),
        TtsVoiceInfoDto("苏打", "苏打", "zh-CN", "中文"),
        TtsVoiceInfoDto("白桦", "白桦", "zh-CN", "中文"),
        TtsVoiceInfoDto("Mia", "Mia", "en", "英文"),
        TtsVoiceInfoDto("Chloe", "Chloe", "en", "英文"),
        TtsVoiceInfoDto("Milo", "Milo", "en", "英文"),
        TtsVoiceInfoDto("Dean", "Dean", "en", "英文"),
    )
    val rates = listOf(0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f)
}

@Serializable
data class MobilePosition(
    val cfi: String,
    val chapterHref: String?,
    val sectionIndex: Int?,
    val progress: Double,
    val finishedAt: Long?,
    val clientUpdatedAt: Long,
    val originDeviceId: String
)
