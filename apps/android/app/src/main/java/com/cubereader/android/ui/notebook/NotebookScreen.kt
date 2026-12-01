package com.cubereader.android.ui.notebook

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.IosShare
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.cubereader.android.data.local.AnnotationEntity
import com.cubereader.android.data.local.BookEntity
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.components.formatDateShort
import com.cubereader.android.ui.components.formatDurationZh
import com.cubereader.android.ui.reader.NoteEditorDialog
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File

private data class BookNotesGroup(
    val bookId: String,
    val book: BookEntity?,
    val noteCount: Int,
    val latestAt: Long,
    val finished: Boolean,
    val readingDurationMs: Long
)

@Composable
fun NotebookScreen(
    container: AppContainer,
    initialBookId: String?,
    onBack: () -> Unit,
    onJumpToReader: (bookId: String, cfi: String) -> Unit
) {
    val colors = LocalCubeColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val books by container.db.bookDao().observeActiveBooks().collectAsState(initial = emptyList())
    val allAnnotations by container.db.annotationDao().observeAllActive().collectAsState(initial = emptyList())
    val readingStates by container.db.readingStateDao().observeAll().collectAsState(initial = emptyList())
    val readingSegments by container.db.readingTimeDao().observeAll().collectAsState(initial = emptyList())

    var selectedBookId by remember { mutableStateOf(initialBookId) }
    var searchActive by remember { mutableStateOf(false) }
    var filterMode by remember { mutableStateOf("all") } // all | thoughts | highlights
    var search by remember { mutableStateOf("") }
    var editingAnn by remember { mutableStateOf<AnnotationEntity?>(null) }
    var deletingAnn by remember { mutableStateOf<AnnotationEntity?>(null) }
    var showExportDialog by remember { mutableStateOf(false) }

    val bookMap = remember(books) { books.associateBy { it.id } }
    val stateMap = remember(readingStates) { readingStates.associateBy { it.bookId } }
    val durationByBook = remember(readingSegments) {
        readingSegments.groupBy { it.bookId }.mapValues { (_, list) -> list.sumOf { it.durationMs } }
    }

    val bookGroups = remember(allAnnotations, bookMap, stateMap, durationByBook) {
        allAnnotations
            .groupBy { it.bookId }
            .map { (bId, list) ->
                BookNotesGroup(
                    bookId = bId,
                    book = bookMap[bId],
                    noteCount = list.size,
                    latestAt = list.maxOfOrNull { it.createdAt } ?: 0L,
                    finished = stateMap[bId]?.finishedAt != null,
                    readingDurationMs = durationByBook[bId] ?: 0L
                )
            }
            .sortedByDescending { it.latestAt }
    }

    val filtered = remember(allAnnotations, selectedBookId, filterMode, search) {
        val q = search.trim().lowercase()
        allAnnotations.filter { ann ->
            val matchBook = selectedBookId == null || ann.bookId == selectedBookId
            val hasNote = !ann.note.isNullOrBlank()
            val matchFilter = when (filterMode) {
                "thoughts" -> hasNote
                "highlights" -> !hasNote
                else -> true
            }
            val matchQuery = q.isEmpty() ||
                ann.quoteExact.lowercase().contains(q) ||
                (ann.note?.lowercase()?.contains(q) == true) ||
                (bookMap[ann.bookId]?.title?.lowercase()?.contains(q) == true)
            matchBook && matchFilter && matchQuery
        }
    }

    fun handleBack() {
        when {
            searchActive -> {
                searchActive = false
                search = ""
            }
            selectedBookId != null && initialBookId == null -> {
                selectedBookId = null
                filterMode = "all"
            }
            else -> onBack()
        }
    }

    BackHandler(onBack = ::handleBack)

    fun exportFile(format: String) {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        val ext = if (format == "json") "json" else "md"
        val file = File(dir, "cubereader-notes-${System.currentTimeMillis()}.$ext")
        val content = if (format == "json") {
            buildJsonObject {
                put("exportedAt", System.currentTimeMillis())
                put("notes", buildJsonArray {
                    filtered.forEach { a ->
                        val b = bookMap[a.bookId]
                        add(buildJsonObject {
                            put("id", a.id)
                            put("bookId", a.bookId)
                            put("bookTitle", b?.title ?: a.bookId)
                            put("bookAuthor", b?.author ?: "")
                            put("kind", a.kind)
                            put("color", a.color)
                            put("cfi", a.cfi)
                            put("quote", a.quoteExact)
                            put("note", a.note ?: "")
                            put("createdAt", a.createdAt)
                        })
                    }
                })
            }.toString()
        } else {
            buildString {
                appendLine("# CubeReader 读书笔记")
                appendLine()
                filtered.groupBy { it.bookId }.forEach { (bId, items) ->
                    val b = bookMap[bId]
                    appendLine("## ${b?.title ?: bId}")
                    if (!b?.author.isNullOrBlank()) appendLine("*${b?.author}*")
                    appendLine()
                    items.forEach { a ->
                        if (!a.note.isNullOrBlank()) {
                            appendLine(a.note)
                            appendLine()
                        }
                        appendLine("> ${a.quoteExact}")
                        appendLine()
                        appendLine("<sub>${formatDateShort(a.createdAt)}</sub>")
                        appendLine()
                    }
                }
            }
        }
        file.writeText(content, Charsets.UTF_8)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = if (format == "json") "application/json" else "text/markdown"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "导出笔记"))
    }

    val isOverviewMode = selectedBookId == null && !searchActive

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.shelfBg)
            .statusBarsPadding()
            .navigationBarsPadding()
    ) {
        // WeRead-style Top App Bar (matches Reference Image 3)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(if (isOverviewMode) colors.shelfBg else colors.paper)
                .padding(horizontal = 6.dp, vertical = 8.dp)
        ) {
            IconButton(
                onClick = ::handleBack,
                modifier = Modifier.align(Alignment.CenterStart)
            ) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "返回", tint = colors.ink)
            }

            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = 88.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = if (selectedBookId == null) "笔记" else (bookMap[selectedBookId]?.title ?: "书籍笔记"),
                    color = colors.ink,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(1.dp))
                Text(
                    text = if (selectedBookId == null) {
                        "${allAnnotations.size}个笔记 · 留在了 ${bookGroups.size} 本书上"
                    } else {
                        "${filtered.size} 条笔记"
                    },
                    color = colors.muted,
                    fontSize = 11.sp,
                    maxLines = 1
                )
            }

            Row(
                modifier = Modifier.align(Alignment.CenterEnd),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = {
                    searchActive = !searchActive
                    if (!searchActive) search = ""
                }) {
                    Icon(
                        imageVector = Icons.Outlined.Search,
                        contentDescription = "搜索笔记",
                        tint = if (searchActive) colors.accent else colors.ink,
                        modifier = Modifier.size(21.dp)
                    )
                }
                IconButton(onClick = { showExportDialog = true }, enabled = filtered.isNotEmpty()) {
                    Icon(
                        imageVector = Icons.Outlined.IosShare,
                        contentDescription = "导出",
                        tint = if (filtered.isNotEmpty()) colors.ink else colors.muted.copy(alpha = 0.4f),
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }

        if (!isOverviewMode) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        }

        // Capsule Search Bar (shown when searchActive is toggled on)
        if (searchActive) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 6.dp)
                    .height(40.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(colors.card)
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Outlined.Search, contentDescription = null, tint = colors.muted, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(8.dp))
                Box(modifier = Modifier.weight(1f)) {
                    if (search.isEmpty()) {
                        Text("搜索摘录、想法或书名…", color = colors.muted, fontSize = 14.sp)
                    }
                    BasicTextField(
                        value = search,
                        onValueChange = { search = it },
                        singleLine = true,
                        textStyle = TextStyle(color = colors.ink, fontSize = 14.sp),
                        cursorBrush = SolidColor(colors.accent),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (search.isNotEmpty()) {
                    IconButton(onClick = { search = "" }, modifier = Modifier.size(26.dp)) {
                        Icon(Icons.Outlined.Close, contentDescription = "清除", tint = colors.muted, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }

        if (isOverviewMode) {
            // WeRead Book-Grouped Notes Overview (matches Reference Image 3)
            if (bookGroups.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 20.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.card)
                        .padding(vertical = 48.dp, horizontal = 24.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = "暂无读书笔记\n阅读时长按正文即可划线或写想法",
                        color = colors.muted,
                        fontSize = 14.sp,
                        lineHeight = 22.sp,
                        textAlign = TextAlign.Center
                    )
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize()
                ) {
                    items(bookGroups, key = { it.bookId }) { group ->
                        BookNotesOverviewCard(
                            container = container,
                            group = group,
                            onClick = {
                                selectedBookId = group.bookId
                                filterMode = "all"
                            }
                        )
                    }
                }
            }
        } else {
            // Single-Book Notes Detail or Search Results View
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                listOf("all" to "全部", "thoughts" to "想法", "highlights" to "划线").forEach { (id, label) ->
                    val selected = filterMode == id
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (selected) colors.accent.copy(alpha = 0.12f) else colors.card)
                            .clickable { filterMode = id }
                            .padding(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text(
                            text = label,
                            color = if (selected) colors.accent else colors.muted,
                            fontSize = 13.sp,
                            fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal
                        )
                    }
                }
            }

            if (filtered.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 20.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.card)
                        .padding(vertical = 44.dp, horizontal = 24.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = "暂无匹配的笔记",
                        color = colors.muted,
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center
                    )
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize()
                ) {
                    items(filtered, key = { it.id }) { ann ->
                        val book = bookMap[ann.bookId]
                        val accentColor = remember(ann.color) {
                            runCatching { Color(android.graphics.Color.parseColor(ann.color)) }
                                .getOrDefault(Color(0xFFF06A72))
                        }
                        val hasNote = !ann.note.isNullOrBlank()

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.card)
                                .clickable { onJumpToReader(ann.bookId, ann.cfi) }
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
                                Spacer(Modifier.width(7.dp))
                                Text(
                                    text = if (selectedBookId == null) (book?.title ?: "未知书籍") else formatDateShort(ann.createdAt),
                                    color = colors.muted,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                if (selectedBookId == null) {
                                    Spacer(Modifier.width(8.dp))
                                    Text(formatDateShort(ann.createdAt), color = colors.muted.copy(alpha = 0.78f), fontSize = 11.sp)
                                }
                            }

                            if (hasNote) {
                                Spacer(Modifier.height(10.dp))
                                Text(
                                    text = ann.note.orEmpty(),
                                    color = colors.ink,
                                    fontSize = 15.sp,
                                    lineHeight = 22.sp
                                )
                            }

                            Spacer(Modifier.height(10.dp))

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (hasNote) colors.shelfBg else Color.Transparent)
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
                                    text = ann.quoteExact,
                                    color = if (hasNote) colors.muted else colors.ink,
                                    fontSize = if (hasNote) 13.sp else 14.sp,
                                    lineHeight = 20.sp,
                                    modifier = Modifier.weight(1f)
                                )
                            }

                            Spacer(Modifier.height(6.dp))

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                IconButton(onClick = { editingAnn = ann }, modifier = Modifier.size(30.dp)) {
                                    Icon(Icons.Outlined.Edit, contentDescription = "编辑", tint = colors.muted, modifier = Modifier.size(16.dp))
                                }
                                IconButton(onClick = { deletingAnn = ann }, modifier = Modifier.size(30.dp)) {
                                    Icon(Icons.Outlined.Delete, contentDescription = "删除", tint = colors.danger, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    editingAnn?.let { ann ->
        val book = bookMap[ann.bookId]
        NoteEditorDialog(
            quote = ann.quoteExact,
            initialNote = ann.note.orEmpty(),
            initialColor = ann.color,
            initialKind = ann.kind,
            onSave = { noteText, color, kind ->
                scope.launch {
                    container.repository.updateAnnotation(
                        annotationId = ann.id,
                        bookSha256 = book?.sha256.orEmpty(),
                        kind = kind,
                        color = color,
                        note = noteText,
                        updateNote = true
                    )
                    editingAnn = null
                }
            },
            onDismiss = { editingAnn = null }
        )
    }

    deletingAnn?.let { ann ->
        val book = bookMap[ann.bookId]
        AlertDialog(
            onDismissRequest = { deletingAnn = null },
            title = { Text("删除这条笔记？") },
            text = { Text("这条笔记将从本机删除。") },
            confirmButton = {
                TextButton(onClick = {
                    deletingAnn = null
                    scope.launch {
                        container.repository.deleteAnnotation(ann.id, book?.sha256.orEmpty())
                    }
                }) { Text("删除", color = colors.danger) }
            },
            dismissButton = {
                TextButton(onClick = { deletingAnn = null }) { Text("取消") }
            }
        )
    }

    if (showExportDialog) {
        AlertDialog(
            onDismissRequest = { showExportDialog = false },
            title = { Text("导出笔记 (${filtered.size} 条)") },
            text = { Text("导出包含摘录、想法与定位信息，不包含 EPUB 正文。") },
            confirmButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = {
                        showExportDialog = false
                        exportFile("md")
                    }) { Text("Markdown") }
                    TextButton(onClick = {
                        showExportDialog = false
                        exportFile("json")
                    }) { Text("JSON") }
                }
            },
            dismissButton = {
                TextButton(onClick = { showExportDialog = false }) { Text("取消") }
            }
        )
    }
}

@Composable
private fun BookNotesOverviewCard(
    container: AppContainer,
    group: BookNotesGroup,
    onClick: () -> Unit
) {
    val colors = LocalCubeColors.current
    val book = group.book
    val title = book?.title ?: "未知书籍"

    val metaText = buildString {
        if (group.finished) append("已读完")
        if (group.readingDurationMs >= 60_000L) {
            if (isNotEmpty()) append(" · ")
            append(formatDurationZh(group.readingDurationMs))
        } else if (isEmpty()) {
            append(formatDateShort(group.latestAt))
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(colors.card)
            .clickable(onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = "${group.noteCount}",
                    color = colors.ink,
                    fontSize = 24.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.width(3.dp))
                Text(
                    text = "个笔记",
                    color = colors.ink,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(bottom = 3.dp)
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(
                text = "《$title》",
                color = colors.muted,
                fontSize = 14.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(6.dp))
            Text(
                text = metaText,
                color = colors.muted.copy(alpha = 0.78f),
                fontSize = 12.sp,
                maxLines = 1
            )
        }

        Spacer(Modifier.width(16.dp))

        BookCoverImage(
            container = container,
            bookId = group.bookId,
            sha256 = book?.sha256.orEmpty(),
            title = title,
            author = book?.author,
            hasCover = book?.hasCover == true,
            modifier = Modifier
                .width(52.dp)
                .shadow(2.dp, RoundedCornerShape(4.dp)),
            cornerRadius = 4.dp
        )
    }
}
