package com.cubereader.android.ui.downloads

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.formatDateTimeShort
import com.cubereader.android.ui.components.formatFileSize
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.launch

@Composable
fun DownloadsScreen(
    container: AppContainer,
    onBack: () -> Unit,
    onOpenReader: (String) -> Unit
) {
    val colors = LocalCubeColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val books by container.db.bookDao().observeActiveBooks().collectAsState(initial = emptyList())
    val offlineList by container.db.offlineBookDao().observeAll().collectAsState(initial = emptyList())

    val bookMap = remember(books) { books.associateBy { it.id } }
    var verifying by remember { mutableStateOf(false) }

    val totalEpubBytes = remember(offlineList) { offlineList.sumOf { it.fileSize } }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.shelfBg)
            .statusBarsPadding()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.paper)
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "返回", tint = colors.ink)
            }
            Text("本机文件", color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        }

        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            // Storage Summary Card
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.card)
                        .padding(16.dp)
                ) {
                    Text("离线存储概览", color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "已导入 ${offlineList.size} 本 EPUB · ${formatFileSize(totalEpubBytes)}",
                        color = colors.ink,
                        fontSize = 14.sp
                    )
                    Spacer(Modifier.height(12.dp))
                    OutlinedButton(
                        enabled = !verifying,
                        onClick = {
                            verifying = true
                            scope.launch {
                                val bad = container.downloadManager.verifyAllOfflineBooks()
                                verifying = false
                                Toast.makeText(
                                    context,
                                    if (bad == 0) "全部离线书籍校验完整" else "发现 $bad 本文件异常，请重新导入",
                                    Toast.LENGTH_SHORT
                                ).show()
                            }
                        },
                        shape = RoundedCornerShape(999.dp)
                    ) {
                        Text(if (verifying) "校验中…" else "重新检查完整性", color = colors.ink, fontSize = 13.sp)
                    }
                }
            }

            item {
                Text("已导入书籍", color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
            }

            if (offlineList.isEmpty()) {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.card)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("还没有本机书籍", color = colors.muted, fontSize = 14.sp)
                        Spacer(Modifier.height(4.dp))
                        Text("在书架点击加号导入 EPUB", color = colors.muted, fontSize = 12.sp)
                    }
                }
            } else {
                items(offlineList, key = { it.bookId }) { item ->
                    val book = bookMap[item.bookId]
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.card)
                            .clickable { onOpenReader(item.bookId) }
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = book?.title ?: item.bookId,
                                color = colors.ink,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = "${formatFileSize(item.fileSize)} · 最近访问 ${formatDateTimeShort(item.lastAccessedAt)}",
                                color = colors.muted,
                                fontSize = 12.sp
                            )
                            if (item.invalidReason != null) {
                                Text("校验异常：${item.invalidReason}", color = colors.danger, fontSize = 12.sp)
                            }
                        }
                    }
                    HorizontalDivider(color = colors.line.copy(alpha = 0.3f))
                }
            }
        }
    }

}
