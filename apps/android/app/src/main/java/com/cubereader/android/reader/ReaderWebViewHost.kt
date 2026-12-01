package com.cubereader.android.reader

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import com.cubereader.android.data.local.FileStorageManager
import com.cubereader.android.model.ReaderAnchorInput
import com.cubereader.android.model.ReaderAnchorResult
import com.cubereader.android.model.ReaderAnnotationActivatedEvent
import com.cubereader.android.model.ReaderAnnotationPayload
import com.cubereader.android.model.ReaderErrorEvent
import com.cubereader.android.model.ReaderFootnoteEvent
import com.cubereader.android.model.ReaderImageEvent
import com.cubereader.android.model.ReaderLinkEvent
import com.cubereader.android.model.ReaderLocator
import com.cubereader.android.model.ReaderPreferences
import com.cubereader.android.model.ReaderReadyEvent
import com.cubereader.android.model.ReaderRelocatedEvent
import com.cubereader.android.model.ReaderSearchBatch
import com.cubereader.android.model.ReaderSelectionEvent
import com.cubereader.android.model.ReaderTapEvent
import com.cubereader.android.model.ReaderTtsChapter
import com.cubereader.android.model.ReaderTypographyState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import java.io.ByteArrayInputStream
import java.io.FileInputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

sealed interface ReaderBridgeEvent {
    data object BridgeReady : ReaderBridgeEvent
    data class Ready(val data: ReaderReadyEvent) : ReaderBridgeEvent
    data class Relocated(val data: ReaderRelocatedEvent) : ReaderBridgeEvent
    data class EndRequested(val locator: ReaderLocator) : ReaderBridgeEvent
    data class SelectionChanged(val data: ReaderSelectionEvent) : ReaderBridgeEvent
    data class ContentTapped(val fractionX: Double) : ReaderBridgeEvent
    data class AnnotationActivated(val data: ReaderAnnotationActivatedEvent) : ReaderBridgeEvent
    data class FootnoteActivated(val data: ReaderFootnoteEvent) : ReaderBridgeEvent
    data class ImageActivated(val data: ReaderImageEvent) : ReaderBridgeEvent
    data class LinkActivated(val data: ReaderLinkEvent) : ReaderBridgeEvent
    data object DismissOverlays : ReaderBridgeEvent
    data class TypographyChanged(val data: ReaderTypographyState) : ReaderBridgeEvent
    data class SearchBatch(val data: ReaderSearchBatch) : ReaderBridgeEvent
    data class AnchorsResolved(val requestId: String, val results: List<ReaderAnchorResult>, val done: Boolean) : ReaderBridgeEvent
    data class Error(val data: ReaderErrorEvent) : ReaderBridgeEvent
}

@Serializable
private data class EndRequestedPayload(val locator: ReaderLocator)

@Serializable
private data class TypographyEventPayload(val typography: ReaderTypographyState)

@Serializable
private data class AnchorsResolvedPayload(
    val requestId: String,
    val results: List<ReaderAnchorResult> = emptyList(),
    val done: Boolean = true
)

@Serializable
private data class TtsChapterLoadedPayload(
    val requestId: String,
    val chapterIndex: Int = 0,
    val chapter: ReaderTtsChapter? = null,
    val error: String? = null
)

@Serializable
private data class TtsSentenceFoundPayload(
    val requestId: String,
    val sentenceIndex: Int = -1
)

class ReaderBridgeController(
    private val context: Context,
    private val storage: FileStorageManager,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = true
        coerceInputValues = true
    }

    private var webView: WebView? = null
    private var bridgeReady = false
    private val pendingCommands = mutableListOf<String>()

    private val _events = MutableSharedFlow<ReaderBridgeEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<ReaderBridgeEvent> = _events.asSharedFlow()

    private val pendingTtsChapters = ConcurrentHashMap<String, CompletableDeferred<ReaderTtsChapter?>>()
    private val pendingTtsSentence = ConcurrentHashMap<String, CompletableDeferred<Int>>()

    @SuppressLint("SetJavaScriptEnabled")
    fun attachWebView(view: WebView, initialTheme: String) {
        this.webView = view
        this.bridgeReady = false
        view.setBackgroundColor(themePaperColor(initialTheme))
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            builtInZoomControls = false
            displayZoomControls = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
        }
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/reader/") { path -> serveReaderAsset(path) }
            .addPathHandler("/assets/fonts/") { path -> serveFont(path) }
            .addPathHandler("/books/") { path -> serveBook(path) }
            .build()

        view.addJavascriptInterface(JsHost(), "AndroidHost")
        view.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                if (consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e("CubeReaderWebView", "${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})")
                }
                return super.onConsoleMessage(consoleMessage)
            }
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url.toString()
                return !url.startsWith(APP_ASSETS_ORIGIN) &&
                    !url.startsWith("blob:") &&
                    url != "about:blank"
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                if (request.isForMainFrame) {
                    _events.tryEmit(
                        ReaderBridgeEvent.Error(
                            ReaderErrorEvent(
                                code = "WEBVIEW_LOAD_ERROR",
                                message = "阅读器引擎加载失败 (${error.description})",
                                recoverable = true
                            )
                        )
                    )
                }
            }
        }
        view.loadUrl("https://appassets.androidplatform.net/reader/android-reader.html")
    }

    private fun serveReaderAsset(rawPath: String): WebResourceResponse {
        val assetPath = resolveReaderAssetPath(rawPath) ?: return notFoundResponse()
        return try {
            val stream = context.assets.open(assetPath)
            val (mimeType, encoding) = mimeAndEncodingFor(assetPath)
            WebResourceResponse(
                mimeType,
                encoding,
                200,
                "OK",
                mapOf(
                    "Cache-Control" to "no-store",
                    "Access-Control-Allow-Origin" to APP_ASSETS_ORIGIN
                ),
                stream
            )
        } catch (_: Exception) {
            notFoundResponse()
        }
    }

    fun detach() {
        dispatchCommand(buildJsonObject { put("type", "close") })
        webView?.removeJavascriptInterface("AndroidHost")
        webView = null
        bridgeReady = false
        pendingCommands.clear()
        pendingTtsChapters.values.forEach { it.cancel() }
        pendingTtsChapters.clear()
        pendingTtsSentence.values.forEach { it.cancel() }
        pendingTtsSentence.clear()
    }

    private fun serveBook(path: String): WebResourceResponse {
        val bookId = path.removeSuffix(".epub").trim('/')
        if (!bookId.matches(Regex("[a-f0-9]{64}"))) return notFoundResponse()
        val local = storage.bookFile(bookId)
        if (local.exists() && local.isFile && local.length() > 0) {
            return WebResourceResponse(
                "application/epub+zip",
                null,
                200,
                "OK",
                mapOf("Cache-Control" to "no-store"),
                FileInputStream(local)
            )
        }
        return notFoundResponse()
    }

    private fun serveFont(path: String): WebResourceResponse {
        val fileName = Uri.parse(path).lastPathSegment ?: return notFoundResponse()
        if (!Regex("^[a-f0-9]{64}\\.woff2$").matches(fileName)) return notFoundResponse()
        return try {
            WebResourceResponse("font/woff2", null, context.assets.open("fonts/$fileName"))
        } catch (_: java.io.FileNotFoundException) {
            notFoundResponse()
        }
    }

    private fun notFoundResponse() =
        WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun dispatchCommand(obj: JsonObject) {
        val raw = obj.toString()
        mainHandler.post {
            if (!bridgeReady) {
                pendingCommands.add(raw)
                return@post
            }
            sendRaw(raw)
        }
    }

    private fun sendRaw(rawJson: String) {
        val escaped = json.encodeToString(rawJson)
        webView?.evaluateJavascript("window.CubeReaderBridge && window.CubeReaderBridge.dispatch($escaped);", null)
    }

    fun openBook(
        bookId: String,
        sha256: String,
        initialLocator: ReaderLocator?,
        preferences: ReaderPreferences
    ) {
        val sessionId = UUID.randomUUID().toString()
        dispatchCommand(buildJsonObject {
            put("type", "open")
            put("bookId", bookId)
            put("sha256", sha256)
            put("bookUrl", "/books/$bookId.epub")
            put("sessionId", sessionId)
            if (initialLocator != null) put("initialLocator", json.encodeToJsonElement(initialLocator))
            else put("initialLocator", kotlinx.serialization.json.JsonNull)
            put("preferences", json.encodeToJsonElement(preferences))
        })
    }

    fun nextPage() = dispatchCommand(buildJsonObject { put("type", "next") })
    fun previousPage() = dispatchCommand(buildJsonObject { put("type", "previous") })

    fun goToCfi(cfi: String, source: String = "user", action: String = "annotation") =
        dispatchCommand(buildJsonObject {
            put("type", "goToCfi")
            put("cfi", cfi)
            put("source", source)
            put("action", action)
        })

    fun goToHref(href: String, action: String = "toc") =
        dispatchCommand(buildJsonObject {
            put("type", "goToHref")
            put("href", href)
            put("action", action)
        })

    fun goToProgress(progress: Double) =
        dispatchCommand(buildJsonObject {
            put("type", "goToProgress")
            put("progress", progress.coerceIn(0.0, 1.0))
        })

    fun setPreferences(preferences: ReaderPreferences) {
        mainHandler.post { webView?.setBackgroundColor(themePaperColor(preferences.theme)) }
        dispatchCommand(buildJsonObject {
            put("type", "setPreferences")
            put("preferences", json.encodeToJsonElement(preferences))
        })
    }

    fun setAnnotations(annotations: List<ReaderAnnotationPayload>) =
        dispatchCommand(buildJsonObject {
            put("type", "setAnnotations")
            put("annotations", json.encodeToJsonElement(annotations))
        })

    fun addAnnotation(annotation: ReaderAnnotationPayload) =
        dispatchCommand(buildJsonObject {
            put("type", "addAnnotation")
            put("annotation", json.encodeToJsonElement(annotation))
        })

    fun updateAnnotation(annotation: ReaderAnnotationPayload) =
        dispatchCommand(buildJsonObject {
            put("type", "updateAnnotation")
            put("annotation", json.encodeToJsonElement(annotation))
        })

    fun removeAnnotation(annotationId: String) =
        dispatchCommand(buildJsonObject {
            put("type", "removeAnnotation")
            put("annotationId", annotationId)
        })

    fun resolveAnchors(anchors: List<ReaderAnchorInput>): String {
        val requestId = UUID.randomUUID().toString()
        dispatchCommand(buildJsonObject {
            put("type", "resolveAnchors")
            put("requestId", requestId)
            put("anchors", json.encodeToJsonElement(anchors))
        })
        return requestId
    }

    fun search(query: String): String {
        val searchId = UUID.randomUUID().toString()
        dispatchCommand(buildJsonObject {
            put("type", "search")
            put("searchId", searchId)
            put("query", query)
        })
        return searchId
    }

    fun clearSearch() = dispatchCommand(buildJsonObject { put("type", "clearSearch") })
    fun clearSelection() = dispatchCommand(buildJsonObject { put("type", "clearSelection") })

    fun setTtsHighlight(cfi: String?) = dispatchCommand(buildJsonObject {
        put("type", "setTtsHighlight")
        if (cfi != null) put("cfi", cfi) else put("cfi", kotlinx.serialization.json.JsonNull)
    })

    suspend fun readTtsChapter(chapterIndex: Int): ReaderTtsChapter? {
        val requestId = UUID.randomUUID().toString()
        val deferred = CompletableDeferred<ReaderTtsChapter?>()
        pendingTtsChapters[requestId] = deferred
        dispatchCommand(buildJsonObject {
            put("type", "readTtsChapter")
            put("requestId", requestId)
            put("chapterIndex", chapterIndex)
        })
        return try {
            deferred.await()
        } finally {
            pendingTtsChapters.remove(requestId)
        }
    }

    suspend fun findTtsSentence(chapterIndex: Int, cfi: String): Int {
        val requestId = UUID.randomUUID().toString()
        val deferred = CompletableDeferred<Int>()
        pendingTtsSentence[requestId] = deferred
        dispatchCommand(buildJsonObject {
            put("type", "findTtsSentence")
            put("requestId", requestId)
            put("chapterIndex", chapterIndex)
            put("cfi", cfi)
        })
        return try {
            deferred.await()
        } finally {
            pendingTtsSentence.remove(requestId)
        }
    }

    private inner class JsHost {
        @JavascriptInterface
        fun postEvent(type: String, payloadJson: String) {
            runCatching {
                when (type) {
                    "bridgeReady" -> {
                        mainHandler.post {
                            bridgeReady = true
                            val queued = pendingCommands.toList()
                            pendingCommands.clear()
                            queued.forEach { sendRaw(it) }
                        }
                        _events.tryEmit(ReaderBridgeEvent.BridgeReady)
                    }
                    "ready" -> _events.tryEmit(
                        ReaderBridgeEvent.Ready(json.decodeFromString(ReaderReadyEvent.serializer(), payloadJson))
                    )
                    "relocated" -> _events.tryEmit(
                        ReaderBridgeEvent.Relocated(json.decodeFromString(ReaderRelocatedEvent.serializer(), payloadJson))
                    )
                    "endRequested" -> {
                        val p = json.decodeFromString(EndRequestedPayload.serializer(), payloadJson)
                        _events.tryEmit(ReaderBridgeEvent.EndRequested(p.locator))
                    }
                    "selection" -> _events.tryEmit(
                        ReaderBridgeEvent.SelectionChanged(json.decodeFromString(ReaderSelectionEvent.serializer(), payloadJson))
                    )
                    "contentTapped" -> {
                        val p = json.decodeFromString(ReaderTapEvent.serializer(), payloadJson)
                        _events.tryEmit(ReaderBridgeEvent.ContentTapped(p.fractionX))
                    }
                    "annotationActivated" -> _events.tryEmit(
                        ReaderBridgeEvent.AnnotationActivated(
                            json.decodeFromString(ReaderAnnotationActivatedEvent.serializer(), payloadJson)
                        )
                    )
                    "footnoteActivated" -> _events.tryEmit(
                        ReaderBridgeEvent.FootnoteActivated(
                            json.decodeFromString(ReaderFootnoteEvent.serializer(), payloadJson)
                        )
                    )
                    "imageActivated" -> _events.tryEmit(
                        ReaderBridgeEvent.ImageActivated(json.decodeFromString(ReaderImageEvent.serializer(), payloadJson))
                    )
                    "linkActivated" -> _events.tryEmit(
                        ReaderBridgeEvent.LinkActivated(json.decodeFromString(ReaderLinkEvent.serializer(), payloadJson))
                    )
                    "dismissOverlays" -> _events.tryEmit(ReaderBridgeEvent.DismissOverlays)
                    "typographyChanged" -> {
                        val p = json.decodeFromString(TypographyEventPayload.serializer(), payloadJson)
                        _events.tryEmit(ReaderBridgeEvent.TypographyChanged(p.typography))
                    }
                    "searchBatch" -> _events.tryEmit(
                        ReaderBridgeEvent.SearchBatch(json.decodeFromString(ReaderSearchBatch.serializer(), payloadJson))
                    )
                    "anchorsResolved" -> {
                        val p = json.decodeFromString(AnchorsResolvedPayload.serializer(), payloadJson)
                        _events.tryEmit(ReaderBridgeEvent.AnchorsResolved(p.requestId, p.results, p.done))
                    }
                    "ttsChapterLoaded" -> {
                        val p = json.decodeFromString(TtsChapterLoadedPayload.serializer(), payloadJson)
                        pendingTtsChapters.remove(p.requestId)?.complete(p.chapter)
                    }
                    "ttsSentenceFound" -> {
                        val p = json.decodeFromString(TtsSentenceFoundPayload.serializer(), payloadJson)
                        pendingTtsSentence.remove(p.requestId)?.complete(p.sentenceIndex)
                    }
                    "error" -> _events.tryEmit(
                        ReaderBridgeEvent.Error(json.decodeFromString(ReaderErrorEvent.serializer(), payloadJson))
                    )
                }
            }.onFailure { err ->
                Log.e("CubeReaderBridge", "Failed to handle bridge event '$type': ${err.message}", err)
            }
        }
    }

    companion object {
        const val APP_ASSETS_ORIGIN = "https://appassets.androidplatform.net"

        fun resolveReaderAssetPath(rawPath: String): String? {
            val normalized = rawPath.trimStart('/').substringBefore('?').substringBefore('#')
            if (normalized.isEmpty() || normalized.contains("..") || normalized.contains('\\')) return null
            return "reader/$normalized"
        }

        fun mimeAndEncodingFor(assetPath: String): Pair<String, String?> = when (
            assetPath.substringAfterLast('.', "").lowercase()
        ) {
            "html", "htm" -> "text/html" to "utf-8"
            "js", "mjs" -> "application/javascript" to "utf-8"
            "css" -> "text/css" to "utf-8"
            "json" -> "application/json" to "utf-8"
            "svg" -> "image/svg+xml" to "utf-8"
            "woff2" -> "font/woff2" to null
            "png" -> "image/png" to null
            "webp" -> "image/webp" to null
            else -> "application/octet-stream" to null
        }

        fun themePaperColor(theme: String): Int = when (theme) {
            "dark" -> Color.parseColor("#000000")
            "sepia" -> Color.parseColor("#f3ecd8")
            else -> Color.parseColor("#f8f8fa")
        }
    }
}
