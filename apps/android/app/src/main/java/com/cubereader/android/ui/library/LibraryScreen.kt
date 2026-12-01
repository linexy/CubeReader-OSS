package com.cubereader.android.ui.library

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.data.local.BookEntity
import com.cubereader.android.data.local.OfflineBookEntity
import com.cubereader.android.data.local.ReadingStateEntity
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.zip.ZipFile

private data class LocalImportPreview(
    val title: String,
    val author: String? = null,
    val coverBitmap: Bitmap? = null
)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun LibraryScreen(
    container: AppContainer,
    recentOnly: Boolean,
    pendingImportUri: Uri?,
    onImportConsumed: () -> Unit,
    onOpenReader: (String) -> Unit,
    onOpenBookDetail: (String) -> Unit,
    onOpenBookNotebook: (String) -> Unit
) {
    val colors = LocalCubeColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val books by container.db.bookDao().observeActiveBooks().collectAsState(initial = emptyList())
    val readingStates by container.db.readingStateDao().observeAll().collectAsState(initial = emptyList())
    val offlineBooks by container.db.offlineBookDao().observeAll().collectAsState(initial = emptyList())
    val conn by container.settingsStore.connectionConfig.collectAsState(initial = null)
    val syncState by container.syncEngine.state.collectAsState()

    var searchQuery by remember { mutableStateOf("") }
    var menuBook by remember { mutableStateOf<BookEntity?>(null) }
    var editBook by remember { mutableStateOf<BookEntity?>(null) }
    var deleteBook by remember { mutableStateOf<BookEntity?>(null) }

    var importingPreview by remember { mutableStateOf<LocalImportPreview?>(null) }
    var bannerError by remember { mutableStateOf<String?>(null) }

    fun importFromUri(uri: Uri) {
        scope.launch {
            bannerError = null
            var temp: File? = null
            try {
                val source = container.storage.createTempFile("import_", ".epub")
                temp = source
                val parsed = withContext(Dispatchers.IO) {
                    val displayName = if (uri.scheme == "content") {
                        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                            if (it.moveToFirst()) it.getString(0) else null
                        }
                    } else uri.lastPathSegment
                    val fallbackTitle = displayName?.substringBeforeLast('.')?.takeIf { it.isNotBlank() } ?: "未命名书籍"
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        source.outputStream().use { output ->
                            val buffer = ByteArray(65536)
                            var total = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                total += count
                                require(total <= 300L * 1024 * 1024) { "EPUB 超过 300 MiB" }
                                output.write(buffer, 0, count)
                            }
                        }
                    } ?: throw IllegalStateException("无法读取所选 EPUB 文件")
                    extractEpubPreview(source, fallbackTitle)
                }
                importingPreview = parsed
                container.repository.importBook(source, parsed.title, parsed.author, parsed.coverBitmap)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                bannerError = e.message ?: "导入 EPUB 失败"
            } finally {
                temp?.delete()
                importingPreview = null
            }
        }
    }

    // Handle external "Open with CubeReader" .epub intent
    androidx.compose.runtime.LaunchedEffect(pendingImportUri) {
        if (pendingImportUri != null) {
            importFromUri(pendingImportUri)
            onImportConsumed()
        }
    }

    val epubPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) importFromUri(uri)
    }

    val stateMap = remember(readingStates) { readingStates.associateBy { it.bookId } }
    val offlineMap = remember(offlineBooks) { offlineBooks.associateBy { it.bookId } }

    val visibleBooks = remember(books, stateMap, searchQuery, recentOnly) {
        val q = searchQuery.trim().lowercase()
        val filtered = books.filter { book ->
            val matchesQuery = q.isEmpty() ||
                book.title.lowercase().contains(q) ||
                (book.author?.lowercase()?.contains(q) == true)
            val matchesTab = if (recentOnly) stateMap.containsKey(book.id) else true
            matchesQuery && matchesTab
        }
        filtered.sortedByDescending { book ->
            val st = stateMap[book.id]
            maxOf(st?.lastLocalActionAt ?: 0L, st?.clientUpdatedAt ?: 0L, if (recentOnly) 0L else book.createdAt)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.shelfBg)
            .statusBarsPadding()
    ) {
        // Compact pill search bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .height(38.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (colors.isDark) colors.surface else Color(0xFFECEEF1))
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Outlined.Search,
                    contentDescription = "搜索",
                    tint = colors.muted,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchQuery.isEmpty()) {
                        Text("搜索书名或作者", color = colors.muted, fontSize = 14.sp)
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = TextStyle(color = colors.ink, fontSize = 14.sp),
                        cursorBrush = SolidColor(colors.accent),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (searchQuery.isNotEmpty()) {
                    Icon(
                        imageVector = Icons.Outlined.Close,
                        contentDescription = "清除",
                        tint = colors.muted,
                        modifier = Modifier
                            .size(18.dp)
                            .clickable { searchQuery = "" }
                    )
                }
            }
        }

        // Section Header: Title + Import + Sync
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = if (recentOnly) "最近阅读" else "书架",
                color = colors.ink,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (conn?.isConfigured == true) IconButton(
                    onClick = { scope.launch { container.syncEngine.syncNow() } },
                    enabled = !syncState.syncing
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Refresh,
                        contentDescription = "刷新同步",
                        tint = if (syncState.syncing) colors.accent else colors.muted,
                        modifier = Modifier.size(20.dp)
                    )
                }
                if (!recentOnly) {
                    IconButton(onClick = { epubPicker.launch(arrayOf("application/epub+zip", "*/*")) }) {
                        Icon(
                            imageVector = Icons.Outlined.Add,
                            contentDescription = "导入 EPUB",
                            tint = colors.ink,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
            }
        }

        if (bannerError != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.danger.copy(alpha = 0.12f))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = bannerError!!,
                    color = colors.danger,
                    fontSize = 13.sp,
                    modifier = Modifier.weight(1f)
                )
                Icon(
                    imageVector = Icons.Outlined.Close,
                    contentDescription = "关闭提示",
                    tint = colors.danger,
                    modifier = Modifier
                        .size(18.dp)
                        .clickable { bannerError = null }
                )
            }
        }

        val showImportingCell = importingPreview != null && !recentOnly && searchQuery.isBlank()

        if (visibleBooks.isEmpty() && !showImportingCell) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = when {
                            searchQuery.isNotBlank() -> "没有找到匹配的书籍"
                            recentOnly -> "还没有阅读记录"
                            else -> "书架还是空的"
                        },
                        color = colors.ink,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Medium
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = if (recentOnly) "从书架点击任意封面开始阅读" else "点击右上角 + 导入本地 EPUB 书籍",
                        color = colors.muted,
                        fontSize = 13.sp
                    )
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                if (showImportingCell) {
                    item(key = "__importing__") {
                        ImportingBookGridItem(
                            preview = importingPreview!!,
                        )
                    }
                }
                items(visibleBooks, key = { it.id }) { book ->
                    val state = stateMap[book.id]
                    val offline = offlineMap[book.id]
                    BookGridItem(
                        container = container,
                        book = book,
                        readingState = state,
                        offline = offline,
                        onClick = { onOpenReader(book.id) },
                        onLongClick = { menuBook = book }
                    )
                }
            }
        }
    }

    // Long-press Book Menu
    menuBook?.let { target ->
        ModalBottomSheet(
            onDismissRequest = { menuBook = null },
            containerColor = colors.card
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                MenuActionTile(Icons.Outlined.Edit, "编辑书名") {
                    menuBook = null
                    editBook = target
                }
                MenuActionTile(Icons.AutoMirrored.Outlined.MenuBook, "书籍详情") {
                    menuBook = null
                    onOpenBookDetail(target.id)
                }
                MenuActionTile(Icons.Outlined.Delete, "删除", tint = colors.danger) {
                    menuBook = null
                    deleteBook = target
                }
            }
            Spacer(Modifier.height(20.dp))
        }
    }

    editBook?.let { target ->
        var titleInput by remember(target.id) { mutableStateOf(target.title) }
        var authorInput by remember(target.id) { mutableStateOf(target.author.orEmpty()) }
        var saving by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { if (!saving) editBook = null },
            title = { Text("编辑书籍信息") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = titleInput,
                        onValueChange = { titleInput = it },
                        label = { Text("书名") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = authorInput,
                        onValueChange = { authorInput = it },
                        label = { Text("作者") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !saving && titleInput.isNotBlank(),
                    onClick = {
                        saving = true
                        scope.launch {
                            try {
                                container.repository.updateBookMetadata(target, titleInput, authorInput)
                                editBook = null
                            } catch (e: Exception) {
                                bannerError = e.message ?: "更新失败"
                            } finally {
                                saving = false
                            }
                        }
                    }
                ) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { editBook = null }) { Text("取消") }
            }
        )
    }

    deleteBook?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteBook = null },
            title = { Text("删除《${target.title}》？") },
            text = { Text("将移除本机书架中的书和 EPUB 文件。重新导入同一文件可恢复笔记与进度。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        val b = target
                        deleteBook = null
                        scope.launch {
                            try {
                                container.repository.removeBook(b)
                            } catch (e: Exception) {
                                bannerError = e.message ?: "删除失败"
                            }
                        }
                    }
                ) { Text("确认删除", color = colors.danger) }
            },
            dismissButton = {
                TextButton(onClick = { deleteBook = null }) { Text("取消") }
            }
        )
    }
}

@Composable
private fun ImportingBookGridItem(
    preview: LocalImportPreview
) {
    val colors = LocalCubeColors.current
    val shape = RoundedCornerShape(4.dp)

    Column(modifier = Modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(0.7f)
                .clip(shape)
                .background(if (colors.isDark) Color(0xFF1F2125) else Color(0xFFECEAE3))
                .border(0.5.dp, colors.line, shape)
        ) {
            val bmp = preview.coverBitmap
            if (bmp != null) {
                Image(
                    bitmap = bmp.asImageBitmap(),
                    contentDescription = preview.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            } else {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(10.dp),
                    contentAlignment = Alignment.TopStart
                ) {
                    Text(
                        text = preview.title,
                        color = colors.ink,
                        fontSize = 13.sp,
                        lineHeight = 18.sp,
                        fontWeight = FontWeight.Medium,
                        fontFamily = FontFamily.Serif,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = preview.title,
                color = colors.ink,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.height(2.dp))
        Text(
            text = "正在导入",
            color = colors.muted,
            fontSize = 11.sp,
            maxLines = 1
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BookGridItem(
    container: AppContainer,
    book: BookEntity,
    readingState: ReadingStateEntity?,
    offline: OfflineBookEntity?,
    onClick: () -> Unit,
    onLongClick: () -> Unit
) {
    val colors = LocalCubeColors.current
    val isDownloaded = offline != null && offline.invalidReason == null
    val isFinished = readingState?.finishedAt != null

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
    ) {
        Box {
            BookCoverImage(
                container = container,
                bookId = book.id,
                sha256 = book.sha256,
                title = book.title,
                author = book.author,
                hasCover = book.hasCover,
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 4.dp
            )
            if (isFinished) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(5.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(Color.Black.copy(alpha = 0.65f))
                        .padding(horizontal = 5.dp, vertical = 2.dp)
                ) {
                    Text("读完", color = Color.White, fontSize = 10.sp)
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (isDownloaded) {
                Icon(
                    imageVector = Icons.Outlined.CheckCircle,
                    contentDescription = "已保存在本机",
                    tint = colors.muted.copy(alpha = 0.72f),
                    modifier = Modifier.size(13.dp)
                )
                Spacer(Modifier.width(3.dp))
            }
            Text(
                text = book.title,
                color = colors.ink,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

private fun extractEpubPreview(epubFile: File, fallbackTitle: String): LocalImportPreview {
    return ZipFile(epubFile).use { zip ->
            fun document(path: String): org.w3c.dom.Document {
                val entry = zip.getEntry(path) ?: error("EPUB 缺少 $path")
                require(entry.size in 1..8_388_608) { "EPUB 元数据大小异常" }
                val parser = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply {
                    isNamespaceAware = true
                }.newDocumentBuilder()
                parser.setEntityResolver { _, _ -> throw org.xml.sax.SAXException("不支持外部 XML 实体") }
                return zip.getInputStream(entry).use { parser.parse(it) }
            }
            val root = document("META-INF/container.xml").getElementsByTagNameNS("*", "rootfile").item(0) as? org.w3c.dom.Element
            val opfPath = root?.getAttribute("full-path")?.takeIf { it.isNotBlank() } ?: error("EPUB 缺少内容清单")
            val opfDir = opfPath.substringBeforeLast('/', "")
            val opf = document(opfPath)
            require(opf.documentElement.localName == "package" && opf.getElementsByTagNameNS("*", "itemref").length > 0) { "EPUB 缺少可阅读章节" }
            fun metadata(name: String) = opf.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", name)
                .item(0)?.textContent?.trim()?.takeIf { it.isNotEmpty() }
            val title = metadata("title") ?: fallbackTitle
            val items = opf.getElementsByTagNameNS("*", "item")
            val meta = opf.getElementsByTagNameNS("*", "meta")
            val coverId = (0 until meta.length).map { meta.item(it) as org.w3c.dom.Element }
                .firstOrNull { it.getAttribute("name") == "cover" }?.getAttribute("content")
            val coverHref = (0 until items.length).map { items.item(it) as org.w3c.dom.Element }
                .firstOrNull { "cover-image" in it.getAttribute("properties").split(' ') || it.getAttribute("id") == coverId }
                ?.getAttribute("href")

            val coverEntry = coverHref?.let { href ->
                val cleanHref = Uri.decode(href.substringBefore('#'))
                val full = if (opfDir.isNotEmpty() && !cleanHref.startsWith("/")) "$opfDir/$cleanHref" else cleanHref.trimStart('/')
                zip.getEntry(full) ?: zip.getEntry(cleanHref)
            } ?: zip.entries().asSequence().firstOrNull { entry ->
                val name = entry.name.lowercase()
                !entry.isDirectory && name.contains("cover") &&
                    (name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".png") || name.endsWith(".webp"))
            }

            val coverBitmap = coverEntry?.takeIf { it.size in 1..16_777_216 }?.let { entry ->
                zip.getInputStream(entry).use { input ->
                    val bytes = input.readBytes()
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                    val sample = (maxOf(opts.outWidth, opts.outHeight) / 480).coerceAtLeast(1)
                    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
                }
            }
            LocalImportPreview(title, metadata("creator"), coverBitmap)
    }
}

@Composable
private fun MenuActionTile(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tint: Color? = null,
    onClick: () -> Unit
) {
    val colors = LocalCubeColors.current
    val effectiveTint = tint ?: colors.ink
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp)
    ) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(colors.surface),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, contentDescription = label, tint = effectiveTint, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.height(6.dp))
        Text(label, color = effectiveTint, fontSize = 12.sp)
    }
}
