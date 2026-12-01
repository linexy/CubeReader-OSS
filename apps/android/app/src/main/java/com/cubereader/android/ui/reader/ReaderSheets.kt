package com.cubereader.android.ui.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.widget.Toast
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.TrendingUp
import androidx.compose.material.icons.outlined.AutoStories
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.IosShare
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.VerticalAlignBottom
import androidx.compose.material.icons.rounded.VerticalAlignTop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import com.cubereader.android.model.ReaderViewportRect
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.data.local.AnnotationEntity
import com.cubereader.android.data.local.BookEntity
import com.cubereader.android.di.AppContainer
import com.cubereader.android.model.AnnotationColors
import com.cubereader.android.model.ReaderPageProgress
import com.cubereader.android.model.ReaderPreferences
import com.cubereader.android.model.ReaderSearchHit
import com.cubereader.android.model.ReaderTocItem
import com.cubereader.android.model.ReaderTypographyState
import com.cubereader.android.reader.ShareCardGenerator
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.components.formatDateShort
import com.cubereader.android.ui.components.formatDurationZh
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private data class FlatTocRow(val item: ReaderTocItem, val depth: Int)

private fun flattenToc(items: List<ReaderTocItem>, depth: Int = 0): List<FlatTocRow> =
    items.flatMap { listOf(FlatTocRow(it, depth)) + flattenToc(it.children, depth + 1) }

private val ReaderFontOptions = listOf(
    "system-serif" to "系统宋体",
    "app-cjk-serif" to "思源宋体",
    "app-lxgw-wenkai" to "霞鹜文楷",
)

fun fontLabelForId(fontFamily: String): String =
    ReaderFontOptions.firstOrNull { it.first == fontFamily }?.second ?: "思源宋体"

// ─────────────────────────────────────────────────────────────────────────────
// TAB 1: 目录 & 搜本书 (Matches WeRead Screenshot 247)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun TocAndSearchPanel(
    toc: List<ReaderTocItem>,
    currentTocHref: String?,
    progressPercent: Int,
    pageProgress: ReaderPageProgress?,
    initialSearchMode: Boolean,
    query: String,
    hits: List<ReaderSearchHit>,
    searching: Boolean,
    palette: ReaderChromePalette,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onClearSearch: () -> Unit,
    onSelectHref: (String) -> Unit,
    onSelectHit: (ReaderSearchHit) -> Unit,
    onOpenCompletion: () -> Unit,
    onDismiss: () -> Unit
) {
    var searchMode by remember(initialSearchMode) { mutableStateOf(initialSearchMode) }
    val rows = remember(toc) { flattenToc(toc) }
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()

    val isNearBottom by remember(rows.size) {
        derivedStateOf {
            val lastVisible = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            rows.isNotEmpty() && lastVisible >= (rows.size - 2).coerceAtLeast(0)
        }
    }

    LaunchedEffect(rows, currentTocHref, searchMode) {
        if (!searchMode && currentTocHref != null && rows.isNotEmpty()) {
            val idx = rows.indexOfFirst { row ->
                row.item.href.isNotBlank() &&
                    (currentTocHref == row.item.href ||
                        currentTocHref.substringBefore('#') == row.item.href.substringBefore('#'))
            }
            if (idx > 2) {
                listState.scrollToItem((idx - 2).coerceAtLeast(0))
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight()
            .background(palette.sheetBg)
    ) {
        WeReadDragHandle(palette)

        // Top segmented capsule: [ 🔍 搜本书 | 目录 ]
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .height(40.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(palette.trackBg)
                .padding(3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            SegmentedTabPill(
                selected = searchMode,
                palette = palette,
                modifier = Modifier.weight(1f),
                onClick = { searchMode = true }
            ) {
                Icon(
                    imageVector = Icons.Outlined.Search,
                    contentDescription = null,
                    tint = if (searchMode) palette.ink else palette.muted,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(Modifier.width(5.dp))
                Text(
                    text = "搜本书",
                    color = if (searchMode) palette.ink else palette.muted,
                    fontSize = 14.sp,
                    fontWeight = if (searchMode) FontWeight.Medium else FontWeight.Normal
                )
            }
            SegmentedTabPill(
                selected = !searchMode,
                palette = palette,
                modifier = Modifier.weight(1f),
                onClick = { searchMode = false }
            ) {
                Text(
                    text = "目录",
                    color = if (!searchMode) palette.ink else palette.muted,
                    fontSize = 14.sp,
                    fontWeight = if (!searchMode) FontWeight.Medium else FontWeight.Normal
                )
            }
        }

        Spacer(Modifier.height(8.dp))

        if (!searchMode) {
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(bottom = 72.dp),
                    modifier = Modifier.fillMaxSize()
                ) {
                    items(rows.size) { index ->
                        val row = rows[index]
                        val active = currentTocHref != null && row.item.href.isNotBlank() &&
                            (currentTocHref == row.item.href ||
                                currentTocHref.substringBefore('#') == row.item.href.substringBefore('#'))

                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = row.item.href.isNotBlank()) {
                                        onSelectHref(row.item.href)
                                        onDismiss()
                                    }
                                    .padding(
                                        start = (20 + row.depth * 16).dp,
                                        end = 20.dp,
                                        top = 15.dp,
                                        bottom = 15.dp
                                    ),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = row.item.label.trim(),
                                    color = palette.ink,
                                    fontSize = if (row.depth == 0) 15.sp else 14.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                            }

                            if (active) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onDismiss() }
                                        .padding(start = (32 + row.depth * 16).dp, end = 20.dp, bottom = 14.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Outlined.MenuBook,
                                        contentDescription = null,
                                        tint = palette.accent,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Spacer(Modifier.width(7.dp))
                                    Text(
                                        text = "当前读到",
                                        color = palette.accent,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.weight(1f)
                                    )
                                    val locHint = pageProgress?.let { "${it.current}/${it.total}" } ?: "$progressPercent%"
                                    Text(
                                        text = locHint,
                                        color = palette.muted,
                                        fontSize = 12.sp
                                    )
                                }
                            }

                            HorizontalDivider(
                                modifier = Modifier.padding(horizontal = 20.dp),
                                thickness = 0.5.dp,
                                color = palette.divider
                            )
                        }
                    }

                    item {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    onDismiss()
                                    onOpenCompletion()
                                }
                                .padding(horizontal = 20.dp, vertical = 16.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "阅读完成总结",
                                color = palette.muted,
                                fontSize = 14.sp
                            )
                        }
                    }
                }

                // Floating "去底部 / 回顶部" pill matching Screenshot 247
                if (rows.size > 8) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 14.dp)
                            .shadow(
                                elevation = if (palette.isDark) 3.dp else 6.dp,
                                shape = RoundedCornerShape(20.dp),
                                ambientColor = Color.Black.copy(alpha = 0.14f)
                            )
                            .clip(RoundedCornerShape(20.dp))
                            .background(palette.cardBg)
                            .clickable {
                                scope.launch {
                                    if (isNearBottom) {
                                        listState.animateScrollToItem(0)
                                    } else {
                                        listState.animateScrollToItem(rows.size)
                                    }
                                }
                            }
                            .padding(horizontal = 16.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = if (isNearBottom) Icons.Rounded.VerticalAlignTop else Icons.Rounded.VerticalAlignBottom,
                            contentDescription = null,
                            tint = palette.ink.copy(alpha = 0.78f),
                            modifier = Modifier.size(15.dp)
                        )
                        Spacer(Modifier.width(5.dp))
                        Text(
                            text = if (isNearBottom) "回顶部" else "去底部",
                            color = palette.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }
        } else {
            // Search inside book
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp)
                        .clip(RoundedCornerShape(22.dp))
                        .background(palette.cardBg)
                        .padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Search,
                        contentDescription = null,
                        tint = palette.muted,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (query.isEmpty()) {
                            Text("输入书内关键词…", color = palette.muted, fontSize = 14.sp)
                        }
                        BasicTextField(
                            value = query,
                            onValueChange = onQueryChange,
                            singleLine = true,
                            textStyle = TextStyle(color = palette.ink, fontSize = 14.sp),
                            cursorBrush = SolidColor(palette.accent),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = {
                                if (query.isNotBlank()) onSearch()
                            }),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    if (query.isNotEmpty()) {
                        IconButton(
                            onClick = {
                                onQueryChange("")
                                onClearSearch()
                            },
                            modifier = Modifier.size(28.dp)
                        ) {
                            Icon(Icons.Outlined.Close, contentDescription = "清除", tint = palette.muted, modifier = Modifier.size(16.dp))
                        }
                    }
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = "搜索",
                        color = if (query.isNotBlank()) palette.accent else palette.muted.copy(alpha = 0.5f),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(enabled = query.isNotBlank(), onClick = onSearch)
                            .padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }

                Spacer(Modifier.height(10.dp))

                if (searching) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp)
                    ) {
                        CircularProgressIndicator(
                            color = palette.accent,
                            modifier = Modifier.size(15.dp),
                            strokeWidth = 2.dp
                        )
                        Spacer(Modifier.width(8.dp))
                        Text("正在检索全书… 已找到 ${hits.size} 处", color = palette.muted, fontSize = 12.sp)
                    }
                } else if (hits.isNotEmpty()) {
                    Text(
                        text = "共找到 ${hits.size} 处匹配",
                        color = palette.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp)
                    )
                }

                if (!searching && hits.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = if (query.isBlank()) "输入关键词以检索全书内容" else "未找到相关内容",
                            color = palette.muted,
                            fontSize = 14.sp
                        )
                    }
                } else {
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(top = 4.dp, bottom = 18.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        items(hits, key = { it.id }) { hit ->
                            val highlighted = remember(hit, palette.accent) {
                                buildAnnotatedString {
                                    if (hit.match.isNotBlank()) {
                                        append(hit.before)
                                        withStyle(SpanStyle(color = palette.accent, fontWeight = FontWeight.SemiBold)) {
                                            append(hit.match)
                                        }
                                        append(hit.after)
                                    } else {
                                        append(hit.excerpt)
                                    }
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(palette.cardBg)
                                    .clickable {
                                        onSelectHit(hit)
                                        onDismiss()
                                    }
                                    .padding(14.dp)
                            ) {
                                Text(
                                    text = highlighted,
                                    color = palette.ink,
                                    fontSize = 14.sp,
                                    lineHeight = 21.sp,
                                    maxLines = 3,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SegmentedTabPill(
    selected: Boolean,
    palette: ReaderChromePalette,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
    content: @Composable () -> Unit
) {
    Row(
        modifier = modifier
            .fillMaxHeight()
            .then(
                if (selected) {
                    Modifier
                        .shadow(2.dp, RoundedCornerShape(17.dp), ambientColor = Color.Black.copy(alpha = 0.08f))
                        .clip(RoundedCornerShape(17.dp))
                        .background(palette.cardBg)
                } else {
                    Modifier.clip(RoundedCornerShape(17.dp))
                }
            )
            .clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        content()
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// TAB 2: 书内笔记 (Matches WeRead Screenshot 246)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun ReaderNotesPanel(
    container: AppContainer,
    book: BookEntity,
    readingDurationMs: Long,
    annotations: List<AnnotationEntity>,
    pendingCount: Int,
    palette: ReaderChromePalette,
    onJumpToAnnotation: (AnnotationEntity) -> Unit,
    onEditAnnotation: (AnnotationEntity) -> Unit,
    onShareAnnotation: (AnnotationEntity) -> Unit,
    onDeleteAnnotation: (AnnotationEntity) -> Unit,
    onOpenCompletion: () -> Unit,
    onOpenAllNotes: (() -> Unit)?,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    var thoughtsOnly by remember { mutableStateOf(false) }
    var searchVisible by remember { mutableStateOf(false) }
    var noteQuery by remember { mutableStateOf("") }

    val visibleAnnotations = remember(annotations, thoughtsOnly, noteQuery) {
        val q = noteQuery.trim().lowercase()
        annotations.filter { ann ->
            val passFilter = !thoughtsOnly || !ann.note.isNullOrBlank()
            val passQuery = q.isEmpty() ||
                ann.quoteExact.lowercase().contains(q) ||
                (ann.note?.lowercase()?.contains(q) == true)
            passFilter && passQuery
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight()
            .background(palette.sheetBg)
    ) {
        WeReadDragHandle(palette)

        LazyColumn(
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.weight(1f).fillMaxWidth()
        ) {
            // Book header summary card (exact WeRead Screenshot 246 structure)
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(palette.cardBg)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = book.title,
                                color = palette.ink,
                                fontSize = 17.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Spacer(Modifier.height(8.dp))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable {
                                        onDismiss()
                                        onOpenCompletion()
                                    }
                                    .padding(vertical = 2.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.TrendingUp,
                                    contentDescription = null,
                                    tint = palette.muted,
                                    modifier = Modifier.size(15.dp)
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    text = "时长 ${formatDurationZh(readingDurationMs)}",
                                    color = palette.muted,
                                    fontSize = 13.sp
                                )
                                Text(
                                    text = " · ",
                                    color = palette.muted,
                                    fontSize = 13.sp
                                )
                                Text(
                                    text = "阅读明细",
                                    color = palette.accent,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                            if (pendingCount > 0) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = "待同步 $pendingCount 条修改",
                                    color = palette.muted,
                                    fontSize = 11.sp
                                )
                            }
                        }
                        Spacer(Modifier.width(14.dp))
                        BookCoverImage(
                            container = container,
                            bookId = book.id,
                            sha256 = book.sha256,
                            title = book.title,
                            author = book.author,
                            hasCover = book.hasCover,
                            modifier = Modifier
                                .width(46.dp)
                                .shadow(2.dp, RoundedCornerShape(4.dp))
                                .clip(RoundedCornerShape(4.dp))
                        )
                    }

                    HorizontalDivider(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        thickness = 0.5.dp,
                        color = palette.divider
                    )

                    // 4-column action bar
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 12.dp, horizontal = 8.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly
                    ) {
                        NoteCardAction(
                            icon = Icons.Outlined.FilterList,
                            label = if (thoughtsOnly) "仅看想法" else "全部笔记",
                            tint = if (thoughtsOnly) palette.accent else palette.ink.copy(alpha = 0.72f),
                            labelColor = if (thoughtsOnly) palette.accent else palette.muted,
                            onClick = { thoughtsOnly = !thoughtsOnly }
                        )
                        NoteCardAction(
                            icon = Icons.Outlined.Search,
                            label = "搜索笔记",
                            tint = if (searchVisible) palette.accent else palette.ink.copy(alpha = 0.72f),
                            labelColor = if (searchVisible) palette.accent else palette.muted,
                            onClick = {
                                searchVisible = !searchVisible
                                if (!searchVisible) noteQuery = ""
                            }
                        )
                        NoteCardAction(
                            icon = Icons.Outlined.IosShare,
                            label = "复制笔记",
                            tint = if (annotations.isNotEmpty()) palette.ink.copy(alpha = 0.72f) else palette.muted.copy(alpha = 0.45f),
                            labelColor = if (annotations.isNotEmpty()) palette.muted else palette.muted.copy(alpha = 0.45f),
                            enabled = annotations.isNotEmpty(),
                            onClick = {
                                val allText = visibleAnnotations.joinToString("\n\n") { a ->
                                    buildString {
                                        if (!a.note.isNullOrBlank()) appendLine(a.note)
                                        append("> ${a.quoteExact}")
                                    }
                                }
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText(book.title, allText))
                                Toast.makeText(context, "已复制 ${visibleAnnotations.size} 条笔记", Toast.LENGTH_SHORT).show()
                            }
                        )
                        NoteCardAction(
                            icon = Icons.Outlined.AutoStories,
                            label = "阅读总结",
                            tint = palette.ink.copy(alpha = 0.72f),
                            labelColor = palette.muted,
                            onClick = {
                                onDismiss()
                                onOpenCompletion()
                            }
                        )
                    }
                }
            }

            // Optional inline note search bar
            if (searchVisible) {
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(42.dp)
                            .clip(RoundedCornerShape(21.dp))
                            .background(palette.cardBg)
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Outlined.Search, contentDescription = null, tint = palette.muted, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.width(8.dp))
                        Box(modifier = Modifier.weight(1f)) {
                            if (noteQuery.isEmpty()) {
                                Text("搜索本书划线或想法…", color = palette.muted, fontSize = 13.sp)
                            }
                            BasicTextField(
                                value = noteQuery,
                                onValueChange = { noteQuery = it },
                                singleLine = true,
                                textStyle = TextStyle(color = palette.ink, fontSize = 13.sp),
                                cursorBrush = SolidColor(palette.accent),
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                        if (noteQuery.isNotEmpty()) {
                            IconButton(onClick = { noteQuery = "" }, modifier = Modifier.size(26.dp)) {
                                Icon(Icons.Outlined.Close, contentDescription = "清除", tint = palette.muted, modifier = Modifier.size(15.dp))
                            }
                        }
                    }
                }
            }

            if (visibleAnnotations.isEmpty()) {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(palette.cardBg)
                            .padding(horizontal = 24.dp, vertical = 44.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(
                            text = if (annotations.isEmpty()) "你可以在这里记录本书的\n想法、划线、书签" else "没有找到匹配的笔记",
                            color = palette.muted,
                            fontSize = 14.sp,
                            lineHeight = 22.sp,
                            textAlign = TextAlign.Center
                        )
                        if (annotations.isEmpty() && onOpenAllNotes != null) {
                            Spacer(Modifier.height(10.dp))
                            Text(
                                text = "查看我的全部笔记",
                                color = palette.muted,
                                fontSize = 13.sp,
                                textDecoration = TextDecoration.Underline,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable {
                                        onDismiss()
                                        onOpenAllNotes()
                                    }
                                    .padding(horizontal = 6.dp, vertical = 4.dp)
                            )
                        }
                    }
                }
            } else {
                items(visibleAnnotations, key = { it.id }) { ann ->
                    WeReadNoteCard(
                        annotation = ann,
                        palette = palette,
                        onJump = {
                            onJumpToAnnotation(ann)
                            onDismiss()
                        },
                        onEdit = { onEditAnnotation(ann) },
                        onShare = { onShareAnnotation(ann) },
                        onDelete = { onDeleteAnnotation(ann) }
                    )
                }
            }
        }
    }
}

@Composable
private fun NoteCardAction(
    icon: ImageVector,
    label: String,
    tint: Color,
    labelColor: Color,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(20.dp))
        Spacer(Modifier.height(5.dp))
        Text(label, color = labelColor, fontSize = 11.sp)
    }
}

@Composable
private fun WeReadNoteCard(
    annotation: AnnotationEntity,
    palette: ReaderChromePalette,
    onJump: () -> Unit,
    onEdit: () -> Unit,
    onShare: () -> Unit,
    onDelete: () -> Unit
) {
    val accentColor = remember(annotation.color) {
        runCatching { Color(android.graphics.Color.parseColor(annotation.color)) }
            .getOrDefault(Color(0xFFF6E07A))
    }
    val hasNote = !annotation.note.isNullOrBlank()
    val kindLabel = when {
        hasNote -> "想法"
        annotation.kind == "wavy" -> "波浪线"
        annotation.kind == "underline" -> "直线"
        else -> "划线"
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(palette.cardBg)
            .clickable(onClick = onJump)
            .padding(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(accentColor)
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = kindLabel,
                color = palette.muted,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = formatDateShort(annotation.createdAt),
                color = palette.muted.copy(alpha = 0.78f),
                fontSize = 11.sp,
                modifier = Modifier.weight(1f)
            )
            IconButton(onClick = onEdit, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Outlined.Edit, contentDescription = "编辑", tint = palette.muted, modifier = Modifier.size(16.dp))
            }
            IconButton(onClick = onShare, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Outlined.Share, contentDescription = "分享", tint = palette.muted, modifier = Modifier.size(15.dp))
            }
            IconButton(onClick = onDelete, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Outlined.Delete, contentDescription = "删除", tint = palette.muted, modifier = Modifier.size(16.dp))
            }
        }

        if (hasNote) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = annotation.note.orEmpty(),
                color = palette.ink,
                fontSize = 15.sp,
                lineHeight = 22.sp
            )
        }

        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(if (hasNote) palette.sheetBg.copy(alpha = 0.75f) else Color.Transparent)
                .padding(horizontal = if (hasNote) 12.dp else 0.dp, vertical = if (hasNote) 10.dp else 2.dp),
            verticalAlignment = Alignment.Top
        ) {
            Box(
                modifier = Modifier
                    .padding(top = 4.dp)
                    .width(3.dp)
                    .height(16.dp)
                    .clip(CircleShape)
                    .background(accentColor)
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = annotation.quoteExact,
                color = if (hasNote) palette.muted else palette.ink,
                fontSize = if (hasNote) 13.sp else 14.sp,
                lineHeight = 20.sp,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// TAB 3: 阅读进度与统计 (Matches WeRead Screenshot 248)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun ProgressPanel(
    progress: Float,
    pageProgress: ReaderPageProgress?,
    readingDurationMs: Long,
    annotationCount: Int,
    hasPrevChapter: Boolean,
    hasNextChapter: Boolean,
    palette: ReaderChromePalette,
    onProgressCommit: (Float) -> Unit,
    onPrevChapter: () -> Unit,
    onNextChapter: () -> Unit,
    onOpenNotesTab: () -> Unit,
    onOpenSearchTab: () -> Unit,
    onOpenCompletion: () -> Unit
) {
    var sliderPos by remember(progress) { mutableFloatStateOf(progress.coerceIn(0f, 1f)) }
    val displayPct = (sliderPos * 100f).roundToInt().coerceIn(0, 100)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.panelBg)
            .padding(horizontal = 20.dp, vertical = 14.dp)
    ) {
        // 3-column metrics strip matching WeRead Screenshot 248
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Progress %
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        text = "$displayPct",
                        color = palette.ink,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = "%",
                        color = palette.ink,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(bottom = 3.dp, start = 1.dp)
                    )
                }
                Spacer(Modifier.height(3.dp))
                Text(
                    text = pageProgress?.let { "第 ${it.current}/${it.total} 页" } ?: "当前进度",
                    color = palette.muted,
                    fontSize = 11.sp,
                    maxLines = 1
                )
            }

            Box(modifier = Modifier.width(0.5.dp).height(26.dp).background(palette.divider))

            // Reading duration
            Column(
                modifier = Modifier
                    .weight(1.35f)
                    .clickable(onClick = onOpenCompletion),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                DurationHeadline(durationMs = readingDurationMs, ink = palette.ink)
                Spacer(Modifier.height(3.dp))
                Text(
                    text = "阅读时长",
                    color = palette.muted,
                    fontSize = 11.sp
                )
            }

            Box(modifier = Modifier.width(0.5.dp).height(26.dp).background(palette.divider))

            // Notes count
            Column(
                modifier = Modifier
                    .weight(0.95f)
                    .clickable(onClick = onOpenNotesTab),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        text = "$annotationCount",
                        color = palette.ink,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = "条",
                        color = palette.ink,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(bottom = 3.dp, start = 2.dp)
                    )
                }
                Spacer(Modifier.height(3.dp))
                Text(
                    text = "笔记",
                    color = palette.muted,
                    fontSize = 11.sp
                )
            }
        }

        Spacer(Modifier.height(16.dp))

        // Compact WeRead capsule progress slider with < and > chapter jump buttons
        WeReadCapsuleSlider(
            value = sliderPos,
            onValueChange = { sliderPos = it },
            onValueChangeFinished = { onProgressCommit(sliderPos) },
            palette = palette,
            height = 34.dp,
            thumbWidth = 30.dp,
            leadingContent = {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowLeft,
                    contentDescription = "上一章",
                    tint = if (hasPrevChapter) palette.ink.copy(alpha = 0.72f) else palette.muted.copy(alpha = 0.35f),
                    modifier = Modifier.size(18.dp)
                )
            },
            trailingContent = {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                    contentDescription = "下一章",
                    tint = if (hasNextChapter) palette.ink.copy(alpha = 0.72f) else palette.muted.copy(alpha = 0.35f),
                    modifier = Modifier.size(18.dp)
                )
            },
            onLeadingClick = if (hasPrevChapter) onPrevChapter else null,
            onTrailingClick = if (hasNextChapter) onNextChapter else null,
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(Modifier.height(14.dp))

        // Two rounded action pills
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            WeReadActionPill(
                label = "阅读明细",
                palette = palette,
                modifier = Modifier.weight(1f),
                onClick = onOpenCompletion
            )
            WeReadActionPill(
                label = "全文搜索",
                palette = palette,
                modifier = Modifier.weight(1f),
                onClick = onOpenSearchTab
            )
        }
    }
}

@Composable
private fun DurationHeadline(durationMs: Long, ink: Color) {
    val totalMinutes = (durationMs / 60_000L).toInt()
    val hours = totalMinutes / 60
    val minutes = totalMinutes % 60
    Row(verticalAlignment = Alignment.Bottom) {
        if (hours > 0) {
            Text("$hours", color = ink, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Text("小时", color = ink, fontSize = 11.sp, modifier = Modifier.padding(bottom = 3.dp, start = 1.dp, end = 3.dp))
            Text("$minutes", color = ink, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Text("分钟", color = ink, fontSize = 11.sp, modifier = Modifier.padding(bottom = 3.dp, start = 1.dp))
        } else if (totalMinutes > 0) {
            Text("$totalMinutes", color = ink, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Text("分钟", color = ink, fontSize = 11.sp, modifier = Modifier.padding(bottom = 3.dp, start = 2.dp))
        } else {
            Text("<1", color = ink, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
            Text("分钟", color = ink, fontSize = 11.sp, modifier = Modifier.padding(bottom = 3.dp, start = 2.dp))
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// TAB 4: 亮度与颜色主题 (Matches WeRead Screenshot 245)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun AppearancePanel(
    currentTheme: String,
    brightness: Float?,
    palette: ReaderChromePalette,
    onBrightnessChange: (Float?) -> Unit,
    onSelectTheme: (String) -> Unit
) {
    val effectiveBrightness = brightness ?: 0.55f

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.panelBg)
            .padding(horizontal = 20.dp, vertical = 14.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("亮度", color = palette.muted, fontSize = 12.sp)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .clickable {
                        onBrightnessChange(if (brightness == null) 0.55f else null)
                    }
                    .padding(horizontal = 6.dp, vertical = 2.dp)
            ) {
                Text(
                    text = if (brightness == null) "已跟随系统" else "跟随系统",
                    color = if (brightness == null) palette.accent else palette.muted,
                    fontSize = 12.sp,
                    fontWeight = if (brightness == null) FontWeight.Medium else FontWeight.Normal
                )
            }
        }

        Spacer(Modifier.height(8.dp))

        // Compact WeRead capsule brightness slider
        WeReadCapsuleSlider(
            value = effectiveBrightness,
            valueRange = 0.05f..1.0f,
            onValueChange = { onBrightnessChange(it) },
            palette = palette,
            height = 34.dp,
            thumbWidth = 30.dp,
            leadingContent = {
                Icon(
                    imageVector = Icons.Outlined.WbSunny,
                    contentDescription = "亮度",
                    tint = palette.ink.copy(alpha = 0.72f),
                    modifier = Modifier.size(16.dp)
                )
            },
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(Modifier.height(16.dp))

        Text("颜色", color = palette.muted, fontSize = 12.sp)
        Spacer(Modifier.height(8.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            WeReadThemeSwatch(
                bg = Color(0xFFFFFFFF),
                selected = currentTheme == "light",
                accent = palette.accent,
                borderUnselected = Color(0xFFE0E2E7),
                modifier = Modifier.weight(1f),
                onClick = { onSelectTheme("light") }
            )
            WeReadThemeSwatch(
                bg = Color(0xFFF6EFE0),
                selected = currentTheme == "sepia",
                accent = palette.accent,
                borderUnselected = Color(0xFFE5DAC1),
                modifier = Modifier.weight(1f),
                onClick = { onSelectTheme("sepia") }
            )
            WeReadThemeSwatch(
                bg = Color(0xFF0A0A0C),
                selected = currentTheme == "dark",
                accent = palette.accent,
                borderUnselected = Color(0xFF2B2C32),
                modifier = Modifier.weight(1f),
                onClick = { onSelectTheme("dark") }
            ) {
                Icon(
                    imageVector = Icons.Rounded.DarkMode,
                    contentDescription = "夜间",
                    tint = palette.accent,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

@Composable
private fun WeReadThemeSwatch(
    bg: Color,
    selected: Boolean,
    accent: Color,
    borderUnselected: Color,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
    content: (@Composable () -> Unit)? = null
) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = modifier
            .height(38.dp)
            .clip(shape)
            .background(bg)
            .border(
                width = if (selected) 2.dp else 1.dp,
                color = if (selected) accent else borderUnselected,
                shape = shape
            )
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        content?.invoke()
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// TAB 5: 字体与排版 (Matches WeRead Screenshot 244)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun TypographyPanel(
    prefs: ReaderPreferences,
    palette: ReaderChromePalette,
    onUpdatePrefs: (ReaderPreferences) -> Unit,
    onOpenFontPicker: () -> Unit,
    onOpenParagraphSheet: () -> Unit,
    onOpenPageTurnSheet: () -> Unit
) {
    val publisherMode = prefs.respectPublisherStyles

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.panelBg)
            .padding(horizontal = 20.dp, vertical = 14.dp)
    ) {
        // Header row: "字体大小" on left, "原书样式" compact switch on right
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "字体大小",
                color = palette.ink,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "原书样式",
                    color = palette.muted,
                    fontSize = 12.sp
                )
                Spacer(Modifier.width(8.dp))
                WeReadCompactSwitch(
                    checked = publisherMode,
                    onCheckedChange = { onUpdatePrefs(prefs.copy(respectPublisherStyles = it)) },
                    palette = palette
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        // Full-width Font Size capsule slider with numeric thumb label (e.g., "20")
        WeReadCapsuleSlider(
            value = prefs.fontSize.toFloat(),
            valueRange = 12f..36f,
            onValueChange = { v ->
                val nextSize = v.roundToInt().coerceIn(12, 36)
                if (nextSize != prefs.fontSize) {
                    onUpdatePrefs(prefs.copy(fontSize = nextSize))
                }
            },
            palette = palette,
            height = 34.dp,
            thumbWidth = 34.dp,
            thumbLabel = "${prefs.fontSize}",
            leadingContent = {
                Text("A", color = palette.ink.copy(alpha = 0.72f), fontSize = 11.sp, fontWeight = FontWeight.Medium)
            },
            trailingContent = {
                Text("A", color = palette.ink.copy(alpha = 0.72f), fontSize = 16.sp, fontWeight = FontWeight.Medium)
            },
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(Modifier.height(12.dp))

        // Two side-by-side compact capsule sliders: 边距 & 行距
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            WeReadCapsuleSlider(
                value = prefs.pageMargin.toFloat(),
                valueRange = 8f..56f,
                onValueChange = { v ->
                    val snapped = ((v / 4f).roundToInt() * 4).coerceIn(8, 56)
                    if (snapped != prefs.pageMargin) {
                        onUpdatePrefs(prefs.copy(pageMargin = snapped))
                    }
                },
                palette = palette,
                height = 32.dp,
                thumbWidth = 44.dp,
                thumbLabel = "边距",
                leadingContent = {
                    Text("小", color = palette.ink.copy(alpha = 0.72f), fontSize = 12.sp)
                },
                trailingContent = {
                    Text("大", color = palette.ink.copy(alpha = 0.72f), fontSize = 12.sp)
                },
                modifier = Modifier.weight(1f)
            )

            WeReadCapsuleSlider(
                value = prefs.lineHeight.toFloat(),
                valueRange = 1.2f..2.8f,
                enabled = !publisherMode,
                onValueChange = { v ->
                    val snapped = (v * 10f).roundToInt().coerceIn(12, 28) / 10.0
                    if (snapped != prefs.lineHeight) {
                        onUpdatePrefs(prefs.copy(lineHeight = snapped))
                    }
                },
                palette = palette,
                height = 32.dp,
                thumbWidth = 44.dp,
                thumbLabel = "行距",
                leadingContent = {
                    Text("紧", color = palette.ink.copy(alpha = if (publisherMode) 0.35f else 0.72f), fontSize = 12.sp)
                },
                trailingContent = {
                    Text("松", color = palette.ink.copy(alpha = if (publisherMode) 0.35f else 0.72f), fontSize = 12.sp)
                },
                modifier = Modifier.weight(1f)
            )
        }

        Spacer(Modifier.height(12.dp))

        // Three capsule sub-sheet pills: Font, 首行缩进, 翻页方式 (matches Screenshot 244)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            WeReadActionPill(
                label = fontLabelForId(prefs.fontFamily),
                palette = palette,
                showChevron = true,
                enabled = !publisherMode,
                modifier = Modifier.weight(1f),
                onClick = onOpenFontPicker
            )
            WeReadActionPill(
                label = "首行缩进",
                palette = palette,
                showChevron = true,
                enabled = !publisherMode,
                modifier = Modifier.weight(1f),
                onClick = onOpenParagraphSheet
            )
            WeReadActionPill(
                label = "翻页方式",
                palette = palette,
                showChevron = true,
                modifier = Modifier.weight(1f),
                onClick = onOpenPageTurnSheet
            )
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Typography Sub-Sheets (Font Picker / Paragraph & Indent / Page Turn & Options)
// ─────────────────────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FontPickerSheet(
    currentFont: String,
    typographyState: ReaderTypographyState?,
    palette: ReaderChromePalette,
    onSelectFont: (String) -> Unit,
    onDismiss: () -> Unit
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.panelBg,
        dragHandle = { WeReadDragHandle(palette) }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 6.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("选择字体", color = palette.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                if (typographyState != null) {
                    val statusText = when (typographyState.status) {
                        "loading" -> "正在加载字体…"
                        "fallback" -> typographyState.reason ?: "已回退系统字体"
                        else -> ""
                    }
                    if (statusText.isNotEmpty()) {
                        Text(statusText, color = palette.muted, fontSize = 12.sp)
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            ReaderFontOptions.forEach { (id, label) ->
                val selected = currentFont == id
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (selected) palette.accent.copy(alpha = 0.10f) else Color.Transparent)
                        .clickable {
                            onSelectFont(id)
                            onDismiss()
                        }
                        .padding(horizontal = 14.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = label,
                        color = if (selected) palette.accent else palette.ink,
                        fontSize = 15.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                    )
                    if (selected) {
                        Icon(
                            imageVector = Icons.Outlined.Check,
                            contentDescription = "已选中",
                            tint = palette.accent,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
            Spacer(Modifier.height(18.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ParagraphStyleSheet(
    prefs: ReaderPreferences,
    palette: ReaderChromePalette,
    onUpdatePrefs: (ReaderPreferences) -> Unit,
    onDismiss: () -> Unit
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.panelBg,
        dragHandle = { WeReadDragHandle(palette) }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 6.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("段落与对齐", color = palette.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = {
                    onUpdatePrefs(ReaderPreferences(theme = prefs.theme, flow = prefs.flow))
                }) {
                    Text("恢复默认", color = palette.accent, fontSize = 13.sp)
                }
            }

            Spacer(Modifier.height(12.dp))
            Text("首行缩进", color = palette.muted, fontSize = 12.sp)
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                listOf(0.0 to "无缩进", 2.0 to "2 字符", 4.0 to "4 字符").forEach { (indent, label) ->
                    val selected = prefs.paragraphIndent.roundToInt() == indent.toInt()
                    ChoicePill(label, selected, palette, Modifier.weight(1f)) {
                        onUpdatePrefs(prefs.copy(paragraphIndent = indent))
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
            Text("段间距 (${String.format("%.1fem", prefs.paragraphSpacing)})", color = palette.muted, fontSize = 12.sp)
            Spacer(Modifier.height(8.dp))
            WeReadCapsuleSlider(
                value = prefs.paragraphSpacing.toFloat(),
                valueRange = 0f..2.4f,
                onValueChange = { v ->
                    val snapped = ((v * 5f).roundToInt() / 5.0).coerceIn(0.0, 2.4)
                    if (snapped != prefs.paragraphSpacing) {
                        onUpdatePrefs(prefs.copy(paragraphSpacing = snapped))
                    }
                },
                palette = palette,
                height = 32.dp,
                thumbWidth = 40.dp,
                thumbLabel = String.format("%.1f", prefs.paragraphSpacing),
                leadingContent = { Text("紧", color = palette.muted, fontSize = 12.sp) },
                trailingContent = { Text("宽", color = palette.muted, fontSize = 12.sp) },
                modifier = Modifier.fillMaxWidth()
            )

            Spacer(Modifier.height(16.dp))
            Text("对齐方式", color = palette.muted, fontSize = 12.sp)
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                ChoicePill("两端对齐", prefs.textAlign == "justify", palette, Modifier.weight(1f)) {
                    onUpdatePrefs(prefs.copy(textAlign = "justify"))
                }
                ChoicePill("左对齐", prefs.textAlign == "left", palette, Modifier.weight(1f)) {
                    onUpdatePrefs(prefs.copy(textAlign = "left"))
                }
                ChoicePill("原书对齐", prefs.textAlign == "publisher", palette, Modifier.weight(1f)) {
                    onUpdatePrefs(prefs.copy(textAlign = "publisher"))
                }
            }

            Spacer(Modifier.height(22.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PageTurnModeSheet(
    prefs: ReaderPreferences,
    volumeKeyPageTurn: Boolean,
    keepScreenOn: Boolean,
    palette: ReaderChromePalette,
    onUpdatePrefs: (ReaderPreferences) -> Unit,
    onVolumeKeyChange: (Boolean) -> Unit,
    onKeepScreenOnChange: (Boolean) -> Unit,
    onDismiss: () -> Unit
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.panelBg,
        dragHandle = { WeReadDragHandle(palette) }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 6.dp)
        ) {
            Text("翻页与阅读选项", color = palette.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(14.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                ChoicePill("左右分页", prefs.flow == "paginated", palette, Modifier.weight(1f)) {
                    onUpdatePrefs(prefs.copy(flow = "paginated"))
                }
                ChoicePill("上下滚动", prefs.flow == "scrolled", palette, Modifier.weight(1f)) {
                    onUpdatePrefs(prefs.copy(flow = "scrolled"))
                }
            }
            Spacer(Modifier.height(18.dp))
            HorizontalDivider(thickness = 0.5.dp, color = palette.divider)
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("音量键翻页", color = palette.ink, fontSize = 14.sp)
                WeReadCompactSwitch(
                    checked = volumeKeyPageTurn,
                    onCheckedChange = onVolumeKeyChange,
                    palette = palette
                )
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("阅读时屏幕常亮", color = palette.ink, fontSize = 14.sp)
                WeReadCompactSwitch(
                    checked = keepScreenOn,
                    onCheckedChange = onKeepScreenOnChange,
                    palette = palette
                )
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun ChoicePill(
    label: String,
    selected: Boolean,
    palette: ReaderChromePalette,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    Box(
        modifier = modifier
            .height(34.dp)
            .clip(RoundedCornerShape(17.dp))
            .background(if (selected) palette.accent.copy(alpha = 0.12f) else palette.pillBg)
            .border(
                width = 1.dp,
                color = if (selected) palette.accent else Color.Transparent,
                shape = RoundedCornerShape(17.dp)
            )
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = when {
                !enabled -> palette.muted.copy(alpha = 0.45f)
                selected -> palette.accent
                else -> palette.ink
            },
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
            maxLines = 1
        )
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Highlight-Anchored Selection Popover (WeRead 2-level minimalist menu)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun AnchoredSelectionPopover(
    anchorRect: ReaderViewportRect?,
    containerSize: IntSize,
    isExistingAnnotation: Boolean,
    activeColor: String,
    activeKind: String,
    onSelectColor: (String) -> Unit,
    onSelectKind: (String) -> Unit,
    onCopy: () -> Unit,
    onHighlightOrDelete: () -> Unit,
    onWriteNote: () -> Unit,
    onShare: () -> Unit,
    onDictionary: () -> Unit
) {
    val density = LocalDensity.current
    var popoverSize by remember { mutableStateOf(IntSize.Zero) }

    val marginPx = with(density) { 12.dp.toPx() }
    val gapPx = with(density) { 10.dp.toPx() }

    val anchorCenterX = if (anchorRect != null) {
        with(density) { (anchorRect.x + anchorRect.width / 2.0).dp.toPx() }
    } else {
        containerSize.width / 2f
    }
    val anchorTopY = if (anchorRect != null) {
        with(density) { anchorRect.y.dp.toPx() }
    } else {
        containerSize.height * 0.65f
    }
    val anchorBottomY = if (anchorRect != null) {
        with(density) { (anchorRect.y + anchorRect.height).dp.toPx() }
    } else {
        anchorTopY
    }

    val placeAbove = anchorTopY - popoverSize.height - gapPx >= marginPx
    val rawX = anchorCenterX - popoverSize.width / 2f
    val clampedX = if (containerSize.width > 0 && popoverSize.width > 0) {
        rawX.coerceIn(marginPx, (containerSize.width - popoverSize.width - marginPx).coerceAtLeast(marginPx))
    } else {
        marginPx
    }
    val rawY = if (placeAbove) {
        anchorTopY - popoverSize.height - gapPx
    } else {
        anchorBottomY + gapPx
    }
    val clampedY = if (containerSize.height > 0 && popoverSize.height > 0) {
        rawY.coerceIn(marginPx, (containerSize.height - popoverSize.height - marginPx).coerceAtLeast(marginPx))
    } else {
        rawY.coerceAtLeast(marginPx)
    }

    // Caret center relative to the main bar's left edge
    val pointerRelX = if (popoverSize.width > 0) {
        (anchorCenterX - clampedX).coerceIn(
            with(density) { 20.dp.toPx() },
            (popoverSize.width - with(density) { 20.dp.toPx() }).coerceAtLeast(with(density) { 20.dp.toPx() })
        )
    } else {
        with(density) { 60.dp.toPx() }
    }

    val barBg = Color(0xFF2B2C30)
    val subBg = Color(0xFF34353A)
    val selectedColorObj = remember(activeColor) {
        runCatching { Color(android.graphics.Color.parseColor(activeColor)) }
            .getOrDefault(Color(0xFFF6E07A))
    }

    @Composable
    fun SecondaryStyleAndColorRow() {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            // 3 circular style toggles: highlight (box A), underline (A_), wavy (A~)
            LineStyleCircleButton(
                kind = "highlight",
                selected = activeKind == "highlight",
                accentColor = selectedColorObj,
                bg = subBg,
                onClick = { onSelectKind("highlight") }
            )
            LineStyleCircleButton(
                kind = "underline",
                selected = activeKind == "underline",
                accentColor = selectedColorObj,
                bg = subBg,
                onClick = { onSelectKind("underline") }
            )
            LineStyleCircleButton(
                kind = "wavy",
                selected = activeKind == "wavy",
                accentColor = selectedColorObj,
                bg = subBg,
                onClick = { onSelectKind("wavy") }
            )

            // 5-color capsule pill
            Row(
                modifier = Modifier
                    .height(34.dp)
                    .shadow(6.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.25f))
                    .clip(CircleShape)
                    .background(subBg)
                    .padding(horizontal = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                AnnotationColors.palette.forEach { hex ->
                    val c = remember(hex) { Color(android.graphics.Color.parseColor(hex)) }
                    val selected = hex.equals(activeColor, ignoreCase = true)
                    Box(
                        modifier = Modifier
                            .size(19.dp)
                            .clip(CircleShape)
                            .background(c)
                            .clickable { onSelectColor(hex) },
                        contentAlignment = Alignment.Center
                    ) {
                        if (selected) {
                            Icon(
                                imageVector = Icons.Outlined.Check,
                                contentDescription = null,
                                tint = Color(0xFF1F2329),
                                modifier = Modifier.size(12.dp)
                            )
                        }
                    }
                }
            }
        }
    }

    @Composable
    fun MainPopoverBar() {
        val barWidthPx = remember { mutableIntStateOf(0) }
        Column(horizontalAlignment = Alignment.Start) {
            if (!placeAbove) {
                PopoverCaret(
                    color = barBg,
                    pointingUp = true,
                    centerXPx = pointerRelX,
                    widthPx = barWidthPx.intValue
                )
            }
            Row(
                modifier = Modifier
                    .onSizeChanged { barWidthPx.intValue = it.width }
                    .shadow(10.dp, RoundedCornerShape(12.dp), ambientColor = Color.Black.copy(alpha = 0.35f))
                    .clip(RoundedCornerShape(12.dp))
                    .background(barBg)
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                PopoverActionItem(label = "复制", onClick = onCopy) {
                    Icon(Icons.Outlined.ContentCopy, contentDescription = "复制", tint = Color.White, modifier = Modifier.size(17.dp))
                }
                PopoverActionItem(
                    label = if (isExistingAnnotation) "删除划线" else "划线",
                    onClick = onHighlightOrDelete
                ) {
                    HighlightActionIcon(isDelete = isExistingAnnotation)
                }
                PopoverActionItem(label = "写想法", onClick = onWriteNote) {
                    Icon(Icons.Outlined.Edit, contentDescription = "写想法", tint = Color.White, modifier = Modifier.size(17.dp))
                }
                PopoverActionItem(label = "分享书摘", onClick = onShare) {
                    Icon(Icons.Outlined.Share, contentDescription = "分享书摘", tint = Color.White, modifier = Modifier.size(17.dp))
                }
                PopoverActionItem(label = "查询", onClick = onDictionary) {
                    Icon(Icons.Outlined.Search, contentDescription = "查询", tint = Color.White, modifier = Modifier.size(17.dp))
                }
            }
            if (placeAbove) {
                PopoverCaret(
                    color = barBg,
                    pointingUp = false,
                    centerXPx = pointerRelX,
                    widthPx = barWidthPx.intValue
                )
            }
        }
    }

    Column(
        modifier = Modifier
            .offset { IntOffset(clampedX.roundToInt(), clampedY.roundToInt()) }
            .onSizeChanged { popoverSize = it },
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        if (placeAbove) {
            if (isExistingAnnotation) {
                SecondaryStyleAndColorRow()
                Spacer(Modifier.height(8.dp))
            }
            MainPopoverBar()
        } else {
            MainPopoverBar()
            if (isExistingAnnotation) {
                Spacer(Modifier.height(8.dp))
                SecondaryStyleAndColorRow()
            }
        }
    }
}

@Composable
private fun PopoverCaret(
    color: Color,
    pointingUp: Boolean,
    centerXPx: Float,
    widthPx: Int
) {
    val density = LocalDensity.current
    val widthDp = if (widthPx > 0) with(density) { widthPx.toDp() } else 240.dp
    Canvas(modifier = Modifier.size(width = widthDp, height = 7.dp)) {
        val half = 7.dp.toPx()
        val cx = centerXPx.coerceIn(half + 10.dp.toPx(), (size.width - half - 10.dp.toPx()).coerceAtLeast(half))
        val path = Path().apply {
            if (pointingUp) {
                moveTo(cx - half, size.height)
                lineTo(cx, 0f)
                lineTo(cx + half, size.height)
            } else {
                moveTo(cx - half, 0f)
                lineTo(cx, size.height)
                lineTo(cx + half, 0f)
            }
            close()
        }
        drawPath(path, color = color)
    }
}

@Composable
private fun HighlightActionIcon(isDelete: Boolean) {
    Canvas(modifier = Modifier.size(17.dp)) {
        val w = size.width
        val h = size.height
        val stroke = 1.35.dp.toPx()
        // Crisp geometric "A" matching Material Outlined 17dp icon weight & baseline
        val aTopY = h * 0.12f
        val aBotY = h * 0.72f
        val aLeftX = w * 0.24f
        val aRightX = w * 0.76f
        val aCenterX = w * 0.50f
        drawLine(
            color = Color.White,
            start = Offset(aCenterX, aTopY),
            end = Offset(aLeftX, aBotY),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
        drawLine(
            color = Color.White,
            start = Offset(aCenterX, aTopY),
            end = Offset(aRightX, aBotY),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
        drawLine(
            color = Color.White,
            start = Offset(w * 0.34f, h * 0.52f),
            end = Offset(w * 0.66f, h * 0.52f),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
        // Underline bar
        drawLine(
            color = Color.White,
            start = Offset(w * 0.16f, h * 0.90f),
            end = Offset(w * 0.84f, h * 0.90f),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
        if (isDelete) {
            drawLine(
                color = Color.White,
                start = Offset(w * 0.18f, h * 0.14f),
                end = Offset(w * 0.84f, h * 0.80f),
                strokeWidth = 1.45.dp.toPx(),
                cap = StrokeCap.Round
            )
        }
    }
}

@Composable
private fun LineStyleCircleButton(
    kind: String,
    selected: Boolean,
    accentColor: Color,
    bg: Color,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .size(34.dp)
            .shadow(6.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.25f))
            .clip(CircleShape)
            .background(bg)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        when (kind) {
            "highlight" -> {
                Box(
                    modifier = Modifier
                        .size(18.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (selected) accentColor else Color.White.copy(alpha = 0.26f)),
                    contentAlignment = Alignment.Center
                ) {
                    Canvas(modifier = Modifier.size(11.dp)) {
                        val w = size.width
                        val h = size.height
                        val c = if (selected) Color(0xFF1F2329) else Color.White
                        val stroke = 1.25.dp.toPx()
                        drawLine(c, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.18f, h * 0.88f), stroke, StrokeCap.Round)
                        drawLine(c, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.82f, h * 0.88f), stroke, StrokeCap.Round)
                        drawLine(c, Offset(w * 0.28f, h * 0.62f), Offset(w * 0.72f, h * 0.62f), stroke, StrokeCap.Round)
                    }
                }
            }
            "underline" -> {
                Canvas(modifier = Modifier.size(18.dp)) {
                    val w = size.width
                    val h = size.height
                    val stroke = 1.3.dp.toPx()
                    drawLine(Color.White, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.24f, h * 0.70f), stroke, StrokeCap.Round)
                    drawLine(Color.White, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.76f, h * 0.70f), stroke, StrokeCap.Round)
                    drawLine(Color.White, Offset(w * 0.34f, h * 0.50f), Offset(w * 0.66f, h * 0.50f), stroke, StrokeCap.Round)
                    drawLine(
                        color = if (selected) accentColor else Color.White.copy(alpha = 0.82f),
                        start = Offset(w * 0.14f, h * 0.88f),
                        end = Offset(w * 0.86f, h * 0.88f),
                        strokeWidth = 1.7.dp.toPx(),
                        cap = StrokeCap.Round
                    )
                }
            }
            else -> {
                Canvas(modifier = Modifier.size(18.dp)) {
                    val w = size.width
                    val h = size.height
                    val stroke = 1.3.dp.toPx()
                    drawLine(Color.White, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.24f, h * 0.68f), stroke, StrokeCap.Round)
                    drawLine(Color.White, Offset(w * 0.5f, h * 0.12f), Offset(w * 0.76f, h * 0.68f), stroke, StrokeCap.Round)
                    drawLine(Color.White, Offset(w * 0.34f, h * 0.48f), Offset(w * 0.66f, h * 0.48f), stroke, StrokeCap.Round)
                    val y = h * 0.86f
                    val amp = 1.5.dp.toPx()
                    val path = Path().apply {
                        moveTo(w * 0.12f, y)
                        quadraticTo(w * 0.24f, y - amp, w * 0.37f, y)
                        quadraticTo(w * 0.50f, y + amp, w * 0.63f, y)
                        quadraticTo(w * 0.76f, y - amp, w * 0.88f, y)
                    }
                    drawPath(
                        path = path,
                        color = if (selected) accentColor else Color.White.copy(alpha = 0.82f),
                        style = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round)
                    )
                }
            }
        }
    }
}

@Composable
private fun PopoverActionItem(
    label: String,
    onClick: () -> Unit,
    icon: @Composable () -> Unit
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 9.dp, vertical = 3.dp)
    ) {
        icon()
        Spacer(Modifier.height(4.dp))
        Text(
            text = label,
            color = Color.White.copy(alpha = 0.92f),
            fontSize = 10.sp,
            maxLines = 1
        )
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Inline Thought Composer (WeRead-style compact bar docked above keyboard)
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun InlineThoughtComposer(
    quote: String,
    initialNote: String,
    palette: ReaderChromePalette,
    onSave: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var noteText by remember(initialNote) { mutableStateOf(initialNote) }
    val focusRequester = remember { FocusRequester() }
    val dismissInteraction = remember { MutableInteractionSource() }
    val interceptInteraction = remember { MutableInteractionSource() }

    LaunchedEffect(Unit) {
        runCatching { focusRequester.requestFocus() }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.24f))
            .clickable(interactionSource = dismissInteraction, indication = null, onClick = onDismiss)
    ) {
        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(palette.panelBg)
                .clickable(interactionSource = interceptInteraction, indication = null) {}
                .imePadding()
                .navigationBarsPadding()
                .padding(horizontal = 14.dp, vertical = 12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 40.dp, max = 110.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(palette.trackBg)
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    contentAlignment = Alignment.CenterStart
                ) {
                    if (noteText.isEmpty()) {
                        Text(
                            text = "写下这一刻的想法...",
                            color = palette.muted,
                            fontSize = 14.sp
                        )
                    }
                    BasicTextField(
                        value = noteText,
                        onValueChange = { noteText = it },
                        textStyle = TextStyle(
                            color = palette.ink,
                            fontSize = 14.sp,
                            lineHeight = 20.sp
                        ),
                        cursorBrush = SolidColor(palette.accent),
                        modifier = Modifier
                            .fillMaxWidth()
                            .focusRequester(focusRequester)
                    )
                }

                val canSend = noteText.isNotBlank() || initialNote.isNotBlank()
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(if (canSend) palette.accent else palette.accent.copy(alpha = 0.35f))
                        .clickable(enabled = canSend) { onSave(noteText.trim()) },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ArrowUpward,
                        contentDescription = "保存想法",
                        tint = Color.White,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }

            Spacer(Modifier.height(9.dp))

            Text(
                text = "引用：$quote",
                color = palette.muted,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 4.dp)
            )
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Note Editor Sheet (Spacious WeRead-style bottom sheet for writing thoughts)
// ─────────────────────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteEditorDialog(
    quote: String,
    initialNote: String,
    initialColor: String,
    initialKind: String,
    onSave: (note: String, color: String, kind: String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = LocalCubeColors.current
    val palette = rememberReaderChromePalette(if (colors.isDark) "dark" else "light")
    var noteText by remember { mutableStateOf(initialNote) }
    var color by remember { mutableStateOf(initialColor) }
    var kind by remember { mutableStateOf(initialKind) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    val accentColor = remember(color) {
        runCatching { Color(android.graphics.Color.parseColor(color)) }
            .getOrDefault(Color(0xFFF6E07A))
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = palette.panelBg,
        dragHandle = { WeReadDragHandle(palette) }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
        ) {
            // Top bar: 取消 | 写想法 | 保存
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "取消",
                    color = palette.muted,
                    fontSize = 15.sp,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onDismiss)
                        .padding(horizontal = 6.dp, vertical = 6.dp)
                )
                Text(
                    text = "写想法",
                    color = palette.ink,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .background(palette.accent)
                        .clickable { onSave(noteText, color, kind) }
                        .padding(horizontal = 16.dp, vertical = 7.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text("保存", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }

            Spacer(Modifier.height(14.dp))

            // Quoted passage card with vertical highlight bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(palette.sheetBg)
                    .padding(12.dp),
                verticalAlignment = Alignment.Top
            ) {
                Box(
                    modifier = Modifier
                        .padding(top = 3.dp)
                        .width(3.dp)
                        .height(18.dp)
                        .clip(CircleShape)
                        .background(accentColor)
                )
                Spacer(Modifier.width(10.dp))
                Text(
                    text = quote,
                    color = palette.muted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Spacer(Modifier.height(14.dp))

            // Spacious thought input area
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 120.dp, max = 220.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(palette.sheetBg.copy(alpha = 0.65f))
                    .padding(14.dp)
            ) {
                if (noteText.isEmpty()) {
                    Text(
                        text = "记录此刻的想法…",
                        color = palette.muted.copy(alpha = 0.8f),
                        fontSize = 15.sp
                    )
                }
                BasicTextField(
                    value = noteText,
                    onValueChange = { noteText = it },
                    textStyle = TextStyle(
                        color = palette.ink,
                        fontSize = 15.sp,
                        lineHeight = 23.sp
                    ),
                    cursorBrush = SolidColor(palette.accent),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Spacer(Modifier.height(14.dp))

            // Color palette & highlight style row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    AnnotationColors.palette.forEach { hex ->
                        val selected = hex.equals(color, ignoreCase = true)
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .background(Color(android.graphics.Color.parseColor(hex)))
                                .border(if (selected) 2.dp else 0.dp, palette.ink, CircleShape)
                                .clickable { color = hex },
                            contentAlignment = Alignment.Center
                        ) {
                            if (selected) {
                                Icon(
                                    Icons.Outlined.Check,
                                    contentDescription = null,
                                    tint = Color(0xFF1F2329),
                                    modifier = Modifier.size(13.dp)
                                )
                            }
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("highlight" to "马克笔", "wavy" to "波浪线", "underline" to "直线").forEach { (id, label) ->
                        val selected = kind == id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(14.dp))
                                .background(if (selected) palette.accent.copy(alpha = 0.12f) else palette.pillBg)
                                .border(
                                    width = 1.dp,
                                    color = if (selected) palette.accent else Color.Transparent,
                                    shape = RoundedCornerShape(14.dp)
                                )
                                .clickable { kind = id }
                                .padding(horizontal = 10.dp, vertical = 6.dp)
                        ) {
                            Text(
                                text = label,
                                color = if (selected) palette.accent else palette.muted,
                                fontSize = 12.sp,
                                fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Dictionary / Wikipedia & Share Card Dialogs
// ─────────────────────────────────────────────────────────────────────────────

@Composable
fun ShareCardDialog(
    container: AppContainer,
    book: BookEntity,
    quote: String,
    dateMillis: Long,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val pages = remember(quote) { ShareCardGenerator.paginateQuote(quote) }
    var pageIndex by remember { mutableIntStateOf(0) }
    var bitmap by remember { mutableStateOf<Bitmap?>(null) }

    LaunchedEffect(book.id, quote, pageIndex) {
        bitmap = withContext(Dispatchers.IO) {
            val coverFile = container.getOrFetchCoverFile(book.id, book.sha256, book.hasCover)
            val coverBmp = coverFile?.let { runCatching { BitmapFactory.decodeFile(it.absolutePath) }.getOrNull() }
            ShareCardGenerator.renderCard(
                quote = pages[pageIndex],
                bookTitle = book.title,
                bookAuthor = book.author,
                dateMillis = dateMillis,
                coverBitmap = coverBmp,
                pageIndex = pageIndex,
                totalPages = pages.size
            )
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("分享书摘", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                if (pages.size > 1) {
                    Text("${pageIndex + 1} / ${pages.size}", fontSize = 13.sp, color = LocalCubeColors.current.muted)
                }
            }
        },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                val bmp = bitmap
                if (bmp != null) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "书摘卡片预览",
                        contentScale = ContentScale.FillWidth,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                    )
                } else {
                    CircularProgressIndicator(modifier = Modifier.padding(24.dp))
                }
                if (pages.size > 1) {
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TextButton(enabled = pageIndex > 0, onClick = { pageIndex-- }) { Text("上一张") }
                        TextButton(enabled = pageIndex < pages.lastIndex, onClick = { pageIndex++ }) { Text("下一张") }
                    }
                }
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    enabled = bitmap != null,
                    onClick = {
                        bitmap?.let {
                            val ok = ShareCardGenerator.saveToGallery(context, it, "cubereader_${System.currentTimeMillis()}")
                            Toast.makeText(context, if (ok) "已保存到相册" else "保存失败", Toast.LENGTH_SHORT).show()
                        }
                    }
                ) { Text("保存图片") }
                Button(
                    enabled = bitmap != null,
                    onClick = {
                        bitmap?.let {
                            ShareCardGenerator.shareBitmap(context, it, "cubereader_${System.currentTimeMillis()}")
                        }
                    }
                ) { Text("系统分享") }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("关闭") }
        }
    )
}
