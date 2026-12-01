package com.cubereader.android.ui.reader

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.cubereader.android.data.local.AnnotationEntity
import com.cubereader.android.di.AppContainer
import com.cubereader.android.model.AnnotationColors
import com.cubereader.android.model.ReaderAnchorInput
import com.cubereader.android.model.ReaderAnnotationPayload
import com.cubereader.android.model.ReaderImageData
import com.cubereader.android.model.ReaderLocator
import com.cubereader.android.model.ReaderPageProgress
import com.cubereader.android.model.ReaderPreferences
import com.cubereader.android.model.ReaderSearchHit
import com.cubereader.android.model.ReaderSelection
import com.cubereader.android.model.ReaderTocItem
import com.cubereader.android.model.ReaderTtsChapterInfo
import com.cubereader.android.model.ReaderTypographyState
import com.cubereader.android.model.ReaderViewportRect
import com.cubereader.android.reader.ReaderBridgeController
import com.cubereader.android.reader.ReaderBridgeEvent
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.components.formatDateShort
import com.cubereader.android.ui.components.formatDurationZh
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

@Composable
fun ReaderScreen(
    container: AppContainer,
    bookId: String,
    initialJumpCfi: String? = null,
    volumeKeyEvents: SharedFlow<Int>,
    onBack: () -> Unit,
    onOpenBookDetail: (String) -> Unit,
    onOpenAllNotes: (() -> Unit)? = null
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val appColors = LocalCubeColors.current

    val book by container.db.bookDao().observeBook(bookId).collectAsState(initial = null)
    val readingState by container.db.readingStateDao().observeByBook(bookId).collectAsState(initial = null)
    val annotations by container.db.annotationDao().observeActiveByBook(bookId).collectAsState(initial = emptyList())
    val pendingCount by container.db.localIntentDao().observePendingCountForBook(bookId).collectAsState(initial = 0)
    val readingSegments by container.db.readingTimeDao().observeAll().collectAsState(initial = emptyList())
    val prefs by container.settingsStore.readerPreferences.collectAsState(initial = ReaderPreferences())
    val androidOpts by container.settingsStore.readerOptions.collectAsState(
        initial = com.cubereader.android.data.local.AndroidReaderOptions()
    )
    val ttsState by container.ttsManager.state.collectAsState()

    val bridge = remember(bookId) {
        ReaderBridgeController(context, container.storage)
    }

    var isReady by remember { mutableStateOf(false) }
    var openError by remember { mutableStateOf<String?>(null) }

    // Unified WeRead 5-tab HUD state (null = reading mode; non-null = HUD visible on that tab)
    var activeHudTab by remember { mutableStateOf<ReaderHudTab?>(null) }
    var tocInitialSearch by remember { mutableStateOf(false) }
    var activeSubSheet by remember { mutableStateOf<String?>(null) } // font | paragraph | pageturn | audio | completion

    var toc by remember { mutableStateOf<List<ReaderTocItem>>(emptyList()) }
    var ttsChapters by remember { mutableStateOf<List<ReaderTtsChapterInfo>>(emptyList()) }
    var currentLocator by remember { mutableStateOf<ReaderLocator?>(null) }
    var currentTocHref by remember { mutableStateOf<String?>(null) }
    var pageProgress by remember { mutableStateOf<ReaderPageProgress?>(null) }
    var typographyState by remember { mutableStateOf<ReaderTypographyState?>(null) }
    var activeSelection by remember { mutableStateOf<ReaderSelection?>(null) }
    var activeAnnotation by remember { mutableStateOf<AnnotationEntity?>(null) }
    var activeAnchorRect by remember { mutableStateOf<ReaderViewportRect?>(null) }
    var activeColor by remember { mutableStateOf(AnnotationColors.DEFAULT) }
    var activeKind by remember { mutableStateOf("underline") }
    var webViewSize by remember { mutableStateOf(IntSize.Zero) }

    var inlineComposerTarget by remember { mutableStateOf<Pair<ReaderSelection?, AnnotationEntity?>?>(null) }
    var noteEditorTarget by remember { mutableStateOf<Pair<ReaderSelection?, AnnotationEntity?>?>(null) }
    var shareTarget by remember { mutableStateOf<Pair<String, Long>?>(null) }
    var footnoteText by remember { mutableStateOf<String?>(null) }
    var viewingImage by remember { mutableStateOf<ReaderImageData?>(null) }
    var searchQuery by remember { mutableStateOf("") }
    var searchHits by remember { mutableStateOf<List<ReaderSearchHit>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }

    val resolvedCfiMap = remember { mutableStateMapOf<String, String>() }

    val palette = rememberReaderChromePalette(prefs.theme)
    val paperColor = remember(prefs.theme) {
        when (prefs.theme) {
            "dark" -> Color(0xFF000000)
            "sepia" -> Color(0xFFF3ECD8)
            else -> Color(0xFFF8F8FA)
        }
    }

    val bookTotalMs = remember(readingSegments, bookId) {
        readingSegments.filter { it.bookId == bookId }.sumOf { it.durationMs }
    }

    val flatTocHrefs = remember(toc) {
        fun collect(items: List<ReaderTocItem>): List<String> =
            items.flatMap { listOfNotNull(it.href.takeIf { h -> h.isNotBlank() }) + collect(it.children) }
        collect(toc).distinctBy { it.substringBefore('#') }
    }
    val currentChapterIdx = remember(flatTocHrefs, currentTocHref) {
        if (currentTocHref == null) -1
        else flatTocHrefs.indexOfFirst { it.substringBefore('#') == currentTocHref!!.substringBefore('#') }
    }

    // Window brightness, wake lock, and status bar icon contrast
    DisposableEffect(activity, prefs.theme, androidOpts.keepScreenOn, androidOpts.brightness) {
        val window = activity?.window
        val originalBrightness = window?.attributes?.screenBrightness ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        if (window != null) {
            if (androidOpts.keepScreenOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

            val lp = window.attributes
            lp.screenBrightness = androidOpts.brightness ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            window.attributes = lp

            WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars =
                prefs.theme != "dark"
        }
        onDispose {
            if (window != null) {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                val lp = window.attributes
                lp.screenBrightness = originalBrightness
                window.attributes = lp
            }
        }
    }

    // Active reading time tracker
    var isForeground by remember { mutableStateOf(true) }
    DisposableEffect(lifecycleOwner) {
        val obs = LifecycleEventObserver { _, event ->
            isForeground = event == Lifecycle.Event.ON_RESUME || event == Lifecycle.Event.ON_START
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }

    LaunchedEffect(isReady, isForeground, activeSubSheet) {
        if (!isReady || !isForeground || activeSubSheet == "audio" || activeSubSheet == "completion") return@LaunchedEffect
        var sliceStart = System.currentTimeMillis()
        try {
            while (true) {
                delay(20_000L)
                val now = System.currentTimeMillis()
                val elapsed = now - sliceStart
                if (elapsed >= 1_000L) {
                    container.repository.recordReadingTime(bookId, sliceStart, elapsed.coerceAtMost(30_000L))
                }
                sliceStart = now
            }
        } finally {
            val elapsed = System.currentTimeMillis() - sliceStart
            if (elapsed >= 3_000L) {
                scope.launch {
                    container.repository.recordReadingTime(bookId, sliceStart, elapsed.coerceAtMost(30_000L))
                }
            }
        }
    }

    // Hardware volume keys for page turning
    LaunchedEffect(volumeKeyEvents, androidOpts.volumeKeyPageTurn, isReady, activeHudTab, activeSubSheet) {
        volumeKeyEvents.collectLatest { direction ->
            if (!androidOpts.volumeKeyPageTurn || !isReady || activeHudTab != null || activeSubSheet != null) {
                return@collectLatest
            }
            if (direction > 0) bridge.nextPage() else bridge.previousPage()
        }
    }

    // Sync TTS highlight into reader when listening to this book
    LaunchedEffect(ttsState.active, ttsState.bookId, ttsState.currentSentenceCfi, isReady) {
        if (!isReady) return@LaunchedEffect
        if (ttsState.active && ttsState.bookId == bookId) {
            bridge.setTtsHighlight(ttsState.currentSentenceCfi)
        } else {
            bridge.setTtsHighlight(null)
        }
    }

    // Sync preferences to WebView only when changed after initial open
    var appliedPrefs by remember(bookId) { mutableStateOf<ReaderPreferences?>(null) }
    LaunchedEffect(prefs, isReady) {
        if (isReady && appliedPrefs != null && prefs != appliedPrefs) {
            appliedPrefs = prefs
            bridge.setPreferences(prefs)
        }
    }

    // Open book once book entity is loaded
    var openedOnce by remember(bookId) { mutableStateOf(false) }
    LaunchedEffect(book?.id, book?.sha256) {
        val currentBook = book ?: return@LaunchedEffect
        if (openedOnce) return@LaunchedEffect
        openedOnce = true
        container.db.offlineBookDao().touch(currentBook.id, System.currentTimeMillis())
        val initialPrefs = container.settingsStore.readerPreferences.first()
        appliedPrefs = initialPrefs
        val savedState = container.db.readingStateDao().getByBook(currentBook.id)
        val initialLocator = when {
            !initialJumpCfi.isNullOrBlank() -> ReaderLocator(cfi = initialJumpCfi)
            savedState != null -> ReaderLocator(
                cfi = savedState.cfi,
                chapterHref = savedState.chapterHref,
                sectionIndex = savedState.sectionIndex,
                progress = savedState.progress
            )
            else -> null
        }
        bridge.openBook(currentBook.id, currentBook.sha256, initialLocator, initialPrefs)
    }

    // Redraw annotations whenever annotation list or resolved CFIs update
    LaunchedEffect(isReady, annotations, resolvedCfiMap.size) {
        if (!isReady) return@LaunchedEffect
        val payloads = annotations.map { ann ->
            ReaderAnnotationPayload(
                id = ann.id,
                cfi = resolvedCfiMap[ann.id] ?: ann.cfi,
                kind = ann.kind,
                hasNote = !ann.note.isNullOrBlank(),
                color = ann.color
            )
        }
        bridge.setAnnotations(payloads)
    }

    // Consume FoliateReaderEngine events
    LaunchedEffect(bridge) {
        bridge.events.collect { event ->
            when (event) {
                is ReaderBridgeEvent.Ready -> {
                    isReady = true
                    openError = null
                    toc = event.data.toc
                    ttsChapters = event.data.ttsChapters
                    currentLocator = event.data.locator
                    currentTocHref = event.data.tocHref
                    pageProgress = event.data.pageProgress
                    container.ttsManager.attachChapterLoader { idx -> bridge.readTtsChapter(idx) }
                    if (annotations.isNotEmpty()) {
                        bridge.resolveAnchors(
                            annotations.map {
                                ReaderAnchorInput(it.id, it.cfi, it.chapterHref, it.quoteExact, it.quotePrefix, it.quoteSuffix)
                            }
                        )
                    }
                }
                is ReaderBridgeEvent.Relocated -> {
                    currentLocator = event.data.locator
                    currentTocHref = event.data.tocHref
                    pageProgress = event.data.pageProgress
                    val currentBook = book
                    if (event.data.cause.source == "user" && currentBook != null) {
                        scope.launch {
                            container.repository.saveReadingProgress(currentBook, event.data.locator)
                        }
                    }
                }
                is ReaderBridgeEvent.EndRequested -> {
                    activeHudTab = null
                    activeSubSheet = "completion"
                }
                is ReaderBridgeEvent.ContentTapped -> {
                    if (activeSelection != null || activeAnnotation != null) {
                        activeSelection = null
                        activeAnnotation = null
                        activeAnchorRect = null
                        bridge.clearSelection()
                    } else if (activeHudTab != null) {
                        activeHudTab = null
                    } else {
                        when {
                            event.fractionX < 0.30 -> bridge.previousPage()
                            event.fractionX > 0.70 -> bridge.nextPage()
                            else -> {
                                tocInitialSearch = false
                                activeHudTab = ReaderHudTab.PROGRESS
                            }
                        }
                    }
                }
                is ReaderBridgeEvent.SelectionChanged -> {
                    val sel = event.data.selection
                    if (sel != null) {
                        activeAnnotation = null
                        activeSelection = sel
                        activeAnchorRect = sel.viewportRect
                        activeHudTab = null
                    } else {
                        activeSelection = null
                        if (activeAnnotation == null) {
                            activeAnchorRect = null
                        }
                    }
                }
                is ReaderBridgeEvent.AnnotationActivated -> {
                    activeSelection = null
                    activeHudTab = null
                    val found = annotations.firstOrNull { it.id == event.data.annotationId }
                    activeAnnotation = found
                    activeAnchorRect = if (found != null) event.data.viewportRect else null
                    if (found != null) {
                        activeColor = found.color
                        activeKind = found.kind
                    }
                }
                is ReaderBridgeEvent.FootnoteActivated -> {
                    footnoteText = event.data.text
                }
                is ReaderBridgeEvent.ImageActivated -> {
                    activeHudTab = null
                    activeSelection = null
                    activeAnnotation = null
                    activeAnchorRect = null
                    viewingImage = event.data.image
                }
                is ReaderBridgeEvent.LinkActivated -> {
                    if (event.data.external && event.data.href.startsWith("http")) {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(event.data.href)))
                        }
                    }
                }
                is ReaderBridgeEvent.DismissOverlays -> {
                    activeSelection = null
                    activeAnnotation = null
                    activeAnchorRect = null
                    footnoteText = null
                }
                is ReaderBridgeEvent.TypographyChanged -> {
                    typographyState = event.data
                }
                is ReaderBridgeEvent.SearchBatch -> {
                    searchHits = (searchHits + event.data.hits).distinctBy { it.id }
                    if (event.data.done) searching = false
                }
                is ReaderBridgeEvent.AnchorsResolved -> {
                    event.results.forEach { res ->
                        if (res.resolvedCfi != null) resolvedCfiMap[res.annotationId] = res.resolvedCfi
                    }
                }
                is ReaderBridgeEvent.Error -> {
                    if (!isReady) openError = event.data.message
                    else Toast.makeText(context, event.data.message, Toast.LENGTH_SHORT).show()
                }
                else -> Unit
            }
        }
    }

    DisposableEffect(bridge) {
        onDispose { bridge.detach() }
    }

    BackHandler {
        when {
            viewingImage != null -> viewingImage = null
            inlineComposerTarget != null -> inlineComposerTarget = null
            activeSubSheet != null -> activeSubSheet = null
            activeHudTab != null -> activeHudTab = null
            activeSelection != null || activeAnnotation != null -> {
                activeSelection = null
                activeAnnotation = null
                activeAnchorRect = null
                bridge.clearSelection()
            }
            else -> onBack()
        }
    }

    val chapterTitle = remember(toc, currentTocHref) {
        fun findLabel(items: List<ReaderTocItem>): String? {
            for (item in items) {
                if (currentTocHref != null && item.href.isNotBlank() && item.href.substringBefore('#') == currentTocHref!!.substringBefore('#')) {
                    return item.label.trim()
                }
                findLabel(item.children)?.let { return it }
            }
            return null
        }
        findLabel(toc) ?: book?.title.orEmpty()
    }

    val currentProgress = (currentLocator?.progress ?: readingState?.progress ?: 0.0).toFloat().coerceIn(0f, 1f)
    val isExpandedSheetTab = activeHudTab == ReaderHudTab.TOC || activeHudTab == ReaderHudTab.NOTES

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(paperColor)
    ) {
        // Content layout: compact chapter header + Foliate WebView + page footer
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = chapterTitle,
                    color = palette.ink.copy(alpha = 0.42f),
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .onSizeChanged { webViewSize = it }
            ) {
                AndroidView(
                    factory = { ctx ->
                        WebView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                            bridge.attachWebView(this, prefs.theme)
                        }
                    },
                    modifier = Modifier.fillMaxSize()
                )

                // Highlight-anchored 2-level selection popover (positioned directly at viewportRect)
                if ((activeSelection != null || activeAnnotation != null) && inlineComposerTarget == null) {
                    val sel = activeSelection
                    val ann = activeAnnotation
                    val currentBook = book
                    AnchoredSelectionPopover(
                        anchorRect = activeAnchorRect,
                        containerSize = webViewSize,
                        isExistingAnnotation = ann != null,
                        activeColor = activeColor,
                        activeKind = ann?.kind ?: activeKind,
                        onSelectColor = { newColor ->
                            activeColor = newColor
                            if (ann != null && currentBook != null) {
                                scope.launch {
                                    val updated = container.repository.updateAnnotation(ann.id, currentBook.sha256, color = newColor)
                                    activeAnnotation = updated
                                }
                            }
                        },
                        onSelectKind = { newKind ->
                            activeKind = newKind
                            if (ann != null && currentBook != null) {
                                scope.launch {
                                    val updated = container.repository.updateAnnotation(
                                        ann.id, currentBook.sha256, kind = newKind, color = activeColor
                                    )
                                    activeAnnotation = updated
                                }
                            }
                        },
                        onCopy = {
                            val txt = sel?.exact ?: ann?.quoteExact.orEmpty()
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("摘录", txt))
                            Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
                            activeSelection = null
                            activeAnnotation = null
                            activeAnchorRect = null
                            bridge.clearSelection()
                        },
                        onHighlightOrDelete = {
                            if (currentBook != null) {
                                scope.launch {
                                    if (sel != null) {
                                        val created = container.repository.createAnnotation(
                                            book = currentBook,
                                            kind = activeKind,
                                            cfi = sel.cfi,
                                            chapterHref = sel.chapterHref,
                                            quoteExact = sel.exact,
                                            quotePrefix = sel.prefix,
                                            quoteSuffix = sel.suffix,
                                            color = activeColor,
                                            note = null
                                        )
                                        // Transition seamlessly in-place to Level 2 (style & color bar)
                                        activeSelection = null
                                        activeAnnotation = created
                                        bridge.clearSelection()
                                    } else if (ann != null) {
                                        container.repository.deleteAnnotation(ann.id, currentBook.sha256)
                                        bridge.removeAnnotation(ann.id)
                                        activeAnnotation = null
                                        activeAnchorRect = null
                                    }
                                }
                            }
                        },
                        onWriteNote = {
                            inlineComposerTarget = sel to ann
                            activeSelection = null
                            activeAnnotation = null
                            activeAnchorRect = null
                            bridge.clearSelection()
                        },
                        onShare = {
                            val quote = sel?.exact ?: ann?.quoteExact.orEmpty()
                            val date = ann?.createdAt ?: System.currentTimeMillis()
                            if (quote.isNotBlank()) shareTarget = quote to date
                            activeSelection = null
                            activeAnnotation = null
                            activeAnchorRect = null
                            bridge.clearSelection()
                        },
                        onDictionary = {
                            val txt = (sel?.exact ?: ann?.quoteExact).orEmpty().trim()
                            if (txt.isNotEmpty()) {
                                val intent = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
                                    .putExtra(Intent.EXTRA_PROCESS_TEXT, txt.take(64))
                                    .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
                                try {
                                    context.startActivity(intent)
                                } catch (_: android.content.ActivityNotFoundException) {
                                    android.widget.Toast.makeText(context, "本机未安装支持选词查询的应用", android.widget.Toast.LENGTH_SHORT).show()
                                }
                                activeSelection = null
                                activeAnnotation = null
                                activeAnchorRect = null
                                bridge.clearSelection()
                            }
                        }
                    )
                }

                if (!isReady && openError == null) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = palette.accent)
                    }
                }

                if (openError != null) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(paperColor)
                            .padding(28.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("无法打开书籍", color = palette.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.height(10.dp))
                        Text(openError!!, color = palette.muted, fontSize = 14.sp)
                        Spacer(Modifier.height(20.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            TextButton(onClick = onBack) { Text("返回书架") }
                            Button(
                                onClick = {
                                    openError = null
                                    book?.let { b ->
                                        bridge.openBook(b.id, b.sha256, currentLocator, prefs)
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = palette.accent)
                            ) { Text("重试") }
                        }
                    }
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.End
            ) {
                val pct = (currentProgress * 100).toInt()
                val footerText = pageProgress?.let { "${it.current}/${it.total}  $pct%" } ?: "$pct%"
                Text(
                    text = footerText,
                    color = palette.ink.copy(alpha = 0.42f),
                    fontSize = 11.sp
                )
            }
        }

        // Inline WeRead-style thought composer docked above keyboard
        inlineComposerTarget?.let { (sel, ann) ->
            val currentBook = book
            if (currentBook != null) {
                InlineThoughtComposer(
                    quote = sel?.exact ?: ann?.quoteExact.orEmpty(),
                    initialNote = ann?.note.orEmpty(),
                    palette = palette,
                    onSave = { noteText ->
                        scope.launch {
                            if (sel != null) {
                                container.repository.createAnnotation(
                                    book = currentBook,
                                    kind = activeKind,
                                    cfi = sel.cfi,
                                    chapterHref = sel.chapterHref,
                                    quoteExact = sel.exact,
                                    quotePrefix = sel.prefix,
                                    quoteSuffix = sel.suffix,
                                    color = activeColor,
                                    note = noteText
                                )
                            } else if (ann != null) {
                                container.repository.updateAnnotation(
                                    annotationId = ann.id,
                                    bookSha256 = currentBook.sha256,
                                    kind = ann.kind,
                                    color = ann.color,
                                    note = noteText,
                                    updateNote = true
                                )
                            }
                            inlineComposerTarget = null
                        }
                    },
                    onDismiss = { inlineComposerTarget = null }
                )
            }
        }

        // Scrim behind expanded TOC / Notes sheets (or tap-to-dismiss area above compact panels)
        AnimatedVisibility(
            visible = activeHudTab != null,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            val dismissInteraction = remember { MutableInteractionSource() }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        if (isExpandedSheetTab) Color.Black.copy(alpha = 0.28f)
                        else Color.Transparent
                    )
                    .clickable(
                        interactionSource = dismissInteraction,
                        indication = null
                    ) { activeHudTab = null }
            )
        }

        // Top HUD Bar (shown for compact reading control tabs)
        AnimatedVisibility(
            visible = activeHudTab != null && !isExpandedSheetTab,
            enter = fadeIn() + slideInVertically { -it / 2 },
            exit = fadeOut() + slideOutVertically { -it / 2 },
            modifier = Modifier.align(Alignment.TopCenter)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.panelBg)
                    .statusBarsPadding()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "返回",
                            tint = palette.ink
                        )
                    }
                    Text(
                        text = book?.title.orEmpty(),
                        color = palette.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .clickable { onOpenBookDetail(bookId) }
                    )
                    IconButton(onClick = { onOpenBookDetail(bookId) }) {
                        Icon(
                            Icons.Outlined.MoreHoriz,
                            contentDescription = "书籍详情",
                            tint = palette.ink
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = palette.divider)
            }
        }

        // Unified WeRead 5-Tab Bottom HUD & Full-Height Sheet
        AnimatedVisibility(
            visible = activeHudTab != null,
            enter = fadeIn() + slideInVertically { it / 3 },
            exit = fadeOut() + slideOutVertically { it / 3 },
            modifier = Modifier.align(Alignment.BottomCenter)
        ) {
            val tab = activeHudTab ?: ReaderHudTab.PROGRESS
            val interceptClick = remember { MutableInteractionSource() }

            if (tab == ReaderHudTab.TOC || tab == ReaderHudTab.NOTES) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .fillMaxHeight(0.88f)
                        .shadow(16.dp, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                        .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                        .background(palette.sheetBg)
                        .clickable(interactionSource = interceptClick, indication = null) {}
                ) {
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        when (tab) {
                            ReaderHudTab.TOC -> TocAndSearchPanel(
                                toc = toc,
                                currentTocHref = currentTocHref,
                                progressPercent = (currentProgress * 100).toInt(),
                                pageProgress = pageProgress,
                                initialSearchMode = tocInitialSearch,
                                query = searchQuery,
                                hits = searchHits,
                                searching = searching,
                                palette = palette,
                                onQueryChange = { searchQuery = it },
                                onSearch = {
                                    searchHits = emptyList()
                                    searching = true
                                    bridge.search(searchQuery.trim())
                                },
                                onClearSearch = {
                                    searchHits = emptyList()
                                    searching = false
                                    bridge.clearSearch()
                                },
                                onSelectHref = { bridge.goToHref(it) },
                                onSelectHit = { hit -> bridge.goToCfi(hit.cfi, "user", "search-result") },
                                onOpenCompletion = { activeSubSheet = "completion" },
                                onDismiss = { activeHudTab = null }
                            )
                            ReaderHudTab.NOTES -> book?.let { b ->
                                ReaderNotesPanel(
                                    container = container,
                                    book = b,
                                    readingDurationMs = bookTotalMs,
                                    annotations = annotations,
                                    pendingCount = pendingCount,
                                    palette = palette,
                                    onJumpToAnnotation = { ann ->
                                        bridge.goToCfi(resolvedCfiMap[ann.id] ?: ann.cfi, "user", "annotation")
                                    },
                                    onEditAnnotation = { ann ->
                                        activeHudTab = null
                                        noteEditorTarget = null to ann
                                    },
                                    onShareAnnotation = { ann ->
                                        activeHudTab = null
                                        shareTarget = ann.quoteExact to ann.createdAt
                                    },
                                    onDeleteAnnotation = { ann ->
                                        scope.launch {
                                            container.repository.deleteAnnotation(ann.id, b.sha256)
                                            bridge.removeAnnotation(ann.id)
                                        }
                                    },
                                    onOpenCompletion = { activeSubSheet = "completion" },
                                    onOpenAllNotes = onOpenAllNotes,
                                    onDismiss = { activeHudTab = null }
                                )
                            }
                            else -> Unit
                        }
                    }
                    WeReadBottomTabBar(
                        activeTab = tab,
                        palette = palette,
                        onSelectTab = { next ->
                            if (next != ReaderHudTab.TOC) tocInitialSearch = false
                            activeHudTab = next
                        }
                    )
                }
            } else {
                // Compact bottom panels (Progress / Appearance / Typography) + Floating "听" button
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(end = 18.dp, bottom = 14.dp),
                        horizontalArrangement = Arrangement.End
                    ) {
                        WeReadFloatingListenButton(
                            isPlaying = ttsState.active && ttsState.bookId == bookId,
                            palette = palette,
                            onClick = {
                                activeHudTab = null
                                val currentBook = book
                                if (currentBook != null && (!ttsState.active || ttsState.bookId != currentBook.id)) {
                                    scope.launch {
                                        val secIdx = currentLocator?.sectionIndex ?: ttsChapters.firstOrNull()?.index ?: 0
                                        val startSentence = currentLocator?.cfi?.let { cfi ->
                                            bridge.findTtsSentence(secIdx, cfi).coerceAtLeast(0)
                                        } ?: 0
                                        container.ttsManager.startListening(
                                            book = currentBook,
                                            chapters = ttsChapters,
                                            startChapterIndex = secIdx,
                                            startSentenceIndex = startSentence,
                                            loader = { idx -> bridge.readTtsChapter(idx) }
                                        )
                                    }
                                }
                                activeSubSheet = "audio"
                            }
                        )
                    }

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .shadow(14.dp, RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp))
                            .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp))
                            .background(palette.panelBg)
                            .clickable(interactionSource = interceptClick, indication = null) {}
                    ) {
                        when (tab) {
                            ReaderHudTab.PROGRESS -> ProgressPanel(
                                progress = currentProgress,
                                pageProgress = pageProgress,
                                readingDurationMs = bookTotalMs,
                                annotationCount = annotations.size,
                                hasPrevChapter = currentChapterIdx > 0,
                                hasNextChapter = currentChapterIdx in 0 until flatTocHrefs.lastIndex,
                                palette = palette,
                                onProgressCommit = { pos -> bridge.goToProgress(pos.toDouble()) },
                                onPrevChapter = {
                                    if (currentChapterIdx > 0) {
                                        bridge.goToHref(flatTocHrefs[currentChapterIdx - 1])
                                    }
                                },
                                onNextChapter = {
                                    if (currentChapterIdx in 0 until flatTocHrefs.lastIndex) {
                                        bridge.goToHref(flatTocHrefs[currentChapterIdx + 1])
                                    }
                                },
                                onOpenNotesTab = { activeHudTab = ReaderHudTab.NOTES },
                                onOpenSearchTab = {
                                    tocInitialSearch = true
                                    activeHudTab = ReaderHudTab.TOC
                                },
                                onOpenCompletion = {
                                    activeHudTab = null
                                    activeSubSheet = "completion"
                                }
                            )
                            ReaderHudTab.APPEARANCE -> AppearancePanel(
                                currentTheme = prefs.theme,
                                brightness = androidOpts.brightness,
                                palette = palette,
                                onBrightnessChange = { v -> scope.launch { container.settingsStore.setBrightness(v) } },
                                onSelectTheme = { t -> scope.launch { container.settingsStore.saveReaderPreferences(prefs.copy(theme = t)) } }
                            )
                            ReaderHudTab.TYPOGRAPHY -> TypographyPanel(
                                prefs = prefs,
                                palette = palette,
                                onUpdatePrefs = { next -> scope.launch { container.settingsStore.saveReaderPreferences(next) } },
                                onOpenFontPicker = { activeSubSheet = "font" },
                                onOpenParagraphSheet = { activeSubSheet = "paragraph" },
                                onOpenPageTurnSheet = { activeSubSheet = "pageturn" }
                            )
                            else -> Unit
                        }

                        WeReadBottomTabBar(
                            activeTab = tab,
                            palette = palette,
                            onSelectTab = { next ->
                                if (next != ReaderHudTab.TOC) tocInitialSearch = false
                                activeHudTab = next
                            }
                        )
                    }
                }
            }
        }

        // Fullscreen pinch-to-zoom image viewer (tap to close)
        AnimatedVisibility(
            visible = viewingImage != null,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            viewingImage?.let { img ->
                ReaderImageViewer(
                    image = img,
                    onDismiss = { viewingImage = null }
                )
            }
        }
    }

    // Sub-Sheets & Dialogs
    when (activeSubSheet) {
        "font" -> FontPickerSheet(
            currentFont = prefs.fontFamily,
            typographyState = typographyState,
            palette = palette,
            onSelectFont = { font -> scope.launch { container.settingsStore.saveReaderPreferences(prefs.copy(fontFamily = font)) } },
            onDismiss = { activeSubSheet = null }
        )
        "paragraph" -> ParagraphStyleSheet(
            prefs = prefs,
            palette = palette,
            onUpdatePrefs = { next -> scope.launch { container.settingsStore.saveReaderPreferences(next) } },
            onDismiss = { activeSubSheet = null }
        )
        "pageturn" -> PageTurnModeSheet(
            prefs = prefs,
            volumeKeyPageTurn = androidOpts.volumeKeyPageTurn,
            keepScreenOn = androidOpts.keepScreenOn,
            palette = palette,
            onUpdatePrefs = { next -> scope.launch { container.settingsStore.saveReaderPreferences(next) } },
            onVolumeKeyChange = { v -> scope.launch { container.settingsStore.setVolumeKeyPageTurn(v) } },
            onKeepScreenOnChange = { v -> scope.launch { container.settingsStore.setKeepScreenOn(v) } },
            onDismiss = { activeSubSheet = null }
        )
        "audio" -> ReaderAudiobookSheet(
            container = container,
            hasCover = book?.hasCover == true,
            onJumpToOriginal = { cfi ->
                bridge.goToCfi(cfi, source = "tts")
                bridge.setTtsHighlight(cfi)
            },
            onDismiss = { activeSubSheet = null }
        )
        "completion" -> book?.let { b ->
            val finishedAt = readingState?.finishedAt
            AlertDialog(
                onDismissRequest = { activeSubSheet = null },
                title = { Text("全书阅读总结", fontFamily = FontFamily.Serif) },
                text = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        BookCoverImage(
                            container = container,
                            bookId = b.id,
                            sha256 = b.sha256,
                            title = b.title,
                            author = b.author,
                            hasCover = b.hasCover,
                            modifier = Modifier.width(96.dp)
                        )
                        Spacer(Modifier.height(12.dp))
                        Text(b.title, fontFamily = FontFamily.Serif, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                        Spacer(Modifier.height(8.dp))
                        Text(
                            "累计阅读 ${formatDurationZh(bookTotalMs)} · 笔记 ${annotations.size} 条",
                            color = appColors.muted,
                            fontSize = 13.sp
                        )
                        if (finishedAt != null) {
                            Spacer(Modifier.height(6.dp))
                            Text("已于 ${formatDateShort(finishedAt)} 读完", color = appColors.accent, fontSize = 13.sp)
                        }
                    }
                },
                confirmButton = {
                    if (finishedAt == null) {
                        Button(
                            onClick = { scope.launch { container.repository.markBookFinished(b) } },
                            colors = ButtonDefaults.buttonColors(containerColor = palette.accent)
                        ) { Text("标记读完") }
                    } else {
                        TextButton(onClick = { activeSubSheet = null }) { Text("完成") }
                    }
                },
                dismissButton = {
                    TextButton(onClick = { activeSubSheet = null }) { Text("返回正文") }
                }
            )
        }
    }



    noteEditorTarget?.let { (sel, ann) ->
        val currentBook = book
        if (currentBook != null) {
            NoteEditorDialog(
                quote = sel?.exact ?: ann?.quoteExact.orEmpty(),
                initialNote = ann?.note.orEmpty(),
                initialColor = ann?.color ?: activeColor,
                initialKind = ann?.kind ?: "highlight",
                onSave = { noteText, color, kind ->
                    scope.launch {
                        if (sel != null) {
                            container.repository.createAnnotation(
                                book = currentBook,
                                kind = kind,
                                cfi = sel.cfi,
                                chapterHref = sel.chapterHref,
                                quoteExact = sel.exact,
                                quotePrefix = sel.prefix,
                                quoteSuffix = sel.suffix,
                                color = color,
                                note = noteText
                            )
                        } else if (ann != null) {
                            container.repository.updateAnnotation(
                                annotationId = ann.id,
                                bookSha256 = currentBook.sha256,
                                kind = kind,
                                color = color,
                                note = noteText,
                                updateNote = true
                            )
                        }
                        noteEditorTarget = null
                    }
                },
                onDismiss = { noteEditorTarget = null }
            )
        }
    }

    shareTarget?.let { (quote, date) ->
        book?.let { b ->
            ShareCardDialog(
                container = container,
                book = b,
                quote = quote,
                dateMillis = date,
                onDismiss = { shareTarget = null }
            )
        }
    }

    footnoteText?.let { fn ->
        AlertDialog(
            onDismissRequest = { footnoteText = null },
            title = { Text("注释", fontSize = 15.sp, fontWeight = FontWeight.SemiBold) },
            text = { Text(fn, fontSize = 14.sp, lineHeight = 20.sp) },
            confirmButton = {
                TextButton(onClick = { footnoteText = null }) { Text("关闭") }
            }
        )
    }
}
