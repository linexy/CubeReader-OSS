package com.cubereader.android.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.components.formatDateShort
import com.cubereader.android.ui.components.formatFileSize
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.launch

@Composable
fun BookDetailScreen(
    container: AppContainer,
    bookId: String,
    onBack: () -> Unit,
    onOpenReader: (String) -> Unit,
    onOpenBookNotebook: (String) -> Unit,
    onOpenDownloads: () -> Unit
) {
    val colors = LocalCubeColors.current
    val scope = rememberCoroutineScope()

    val book by container.db.bookDao().observeBook(bookId).collectAsState(initial = null)
    val state by container.db.readingStateDao().observeByBook(bookId).collectAsState(initial = null)
    val offline by container.db.offlineBookDao().observeByBook(bookId).collectAsState(initial = null)
    val annotations by container.db.annotationDao().observeActiveByBook(bookId).collectAsState(initial = emptyList())

    var showEdit by remember { mutableStateOf(false) }
    var showDeleteConfirm by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.paper)
            .statusBarsPadding()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "返回", tint = colors.ink)
            }
            Text("书籍详情", color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.Medium)
        }

        val current = book
        if (current == null) {
            Column(modifier = Modifier.padding(24.dp)) {
                Text("找不到这本书", color = colors.muted)
            }
            return
        }


        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp)
        ) {
            Row(modifier = Modifier.fillMaxWidth()) {
                BookCoverImage(
                    container = container,
                    bookId = current.id,
                    sha256 = current.sha256,
                    title = current.title,
                    author = current.author,
                    hasCover = current.hasCover,
                    modifier = Modifier.width(110.dp)
                )
                Spacer(Modifier.width(16.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = current.title,
                        color = colors.ink,
                        fontSize = 20.sp,
                        lineHeight = 27.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFamily = FontFamily.Serif
                    )
                    if (!current.author.isNullOrBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(current.author, color = colors.muted, fontSize = 14.sp)
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = buildString {
                            append(formatFileSize(current.fileSize))
                            if (!current.publisher.isNullOrBlank()) append(" · ${current.publisher}")
                        },
                        color = colors.muted,
                        fontSize = 12.sp
                    )
                    Spacer(Modifier.height(4.dp))
                    val pct = ((state?.progress ?: 0.0) * 100).toInt()
                    Text(
                        text = if (state?.finishedAt != null) "已读完 (${formatDateShort(state!!.finishedAt!!)})"
                        else if (state != null) "阅读进度 $pct% · ${annotations.size} 条笔记"
                        else "尚未开始阅读",
                        color = colors.accent,
                        fontSize = 13.sp
                    )
                }
            }

            Spacer(Modifier.height(22.dp))

            Button(
                onClick = { onOpenReader(current.id) },
                shape = RoundedCornerShape(999.dp),
                colors = ButtonDefaults.buttonColors(containerColor = colors.action, contentColor = Color.White),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(46.dp)
            ) {
                Text(if (state != null) "继续阅读" else "开始阅读", fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }

            Spacer(Modifier.height(12.dp))

            OutlinedButton(onClick = { onOpenBookNotebook(current.id) }) {
                Text("本书笔记 (${annotations.size})")
            }

            if (offline?.invalidReason != null) {
                Spacer(Modifier.height(8.dp))
                Text(
                    "本地文件校验异常 (${offline!!.invalidReason})，请重新导入原文件。",
                    color = colors.danger,
                    fontSize = 13.sp
                )
            }

            if (errorMsg != null) {
                Spacer(Modifier.height(10.dp))
                Text(errorMsg!!, color = colors.danger, fontSize = 13.sp)
            }

            Spacer(Modifier.height(20.dp))
            HorizontalDivider(color = colors.line)
            Spacer(Modifier.height(14.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                OutlinedButton(
                    onClick = { showEdit = true },
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier.weight(1f).height(44.dp)
                ) {
                    Text("编辑信息", color = colors.ink, fontSize = 14.sp)
                }
                OutlinedButton(
                    onClick = onOpenDownloads,
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier.weight(1f).height(44.dp)
                ) {
                    Text("本机文件", color = colors.ink, fontSize = 14.sp)
                }
            }

            Spacer(Modifier.height(16.dp))
            TextButton(
                onClick = { showDeleteConfirm = true },
                modifier = Modifier.align(Alignment.CenterHorizontally)
            ) {
                Text("从书库删除本书", color = colors.danger, fontSize = 14.sp)
            }
        }

        if (showEdit) {
            var titleInput by remember(current.id) { mutableStateOf(current.title) }
            var authorInput by remember(current.id) { mutableStateOf(current.author.orEmpty()) }
            AlertDialog(
                onDismissRequest = { showEdit = false },
                title = { Text("编辑元信息") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = titleInput,
                            onValueChange = { titleInput = it },
                            label = { Text("书名") },
                            singleLine = true
                        )
                        OutlinedTextField(
                            value = authorInput,
                            onValueChange = { authorInput = it },
                            label = { Text("作者") },
                            singleLine = true
                        )
                    }
                },
                confirmButton = {
                    TextButton(
                        enabled = titleInput.isNotBlank(),
                        onClick = {
                            scope.launch {
                                try {
                                    container.repository.updateBookMetadata(current, titleInput, authorInput)
                                    showEdit = false
                                } catch (e: Exception) {
                                    errorMsg = e.message ?: "更新失败"
                                }
                            }
                        }
                    ) { Text("保存") }
                },
                dismissButton = {
                    TextButton(onClick = { showEdit = false }) { Text("取消") }
                }
            )
        }

        if (showDeleteConfirm) {
            AlertDialog(
                onDismissRequest = { showDeleteConfirm = false },
                title = { Text("确认删除《${current.title}》？") },
                text = { Text("将移除本机书架中的书和 EPUB 文件，保留笔记与进度。") },
                confirmButton = {
                    TextButton(onClick = {
                        showDeleteConfirm = false
                        scope.launch {
                            try {
                                container.repository.removeBook(current)
                                onBack()
                            } catch (e: Exception) {
                                errorMsg = e.message ?: "删除失败"
                            }
                        }
                    }) { Text("删除", color = colors.danger) }
                },
                dismissButton = {
                    TextButton(onClick = { showDeleteConfirm = false }) { Text("取消") }
                }
            )
        }
    }
}
