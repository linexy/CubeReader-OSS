package com.cubereader.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.formatDurationZh
import com.cubereader.android.ui.theme.LocalCubeColors
import java.util.Calendar

private enum class StatsRange(val label: String) {
    WEEK("周"),
    MONTH("月"),
    YEAR("年"),
    ALL("总")
}

@Composable
fun MeScreen(
    container: AppContainer,
    onOpenNotebook: () -> Unit,
    onOpenDownloads: () -> Unit,
    onOpenDeviceSettings: () -> Unit
) {
    val colors = LocalCubeColors.current
    val segments by container.db.readingTimeDao().observeAll().collectAsState(initial = emptyList())
    val annotations by container.db.annotationDao().observeAllActive().collectAsState(initial = emptyList())
    val readingStates by container.db.readingStateDao().observeAll().collectAsState(initial = emptyList())
    val offlineBooks by container.db.offlineBookDao().observeAll().collectAsState(initial = emptyList())
    val syncState by container.syncEngine.state.collectAsState()

    var selectedRange by remember { mutableStateOf(StatsRange.WEEK) }

    val rangeStartMs = remember(selectedRange) {
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        when (selectedRange) {
            StatsRange.WEEK -> { cal.add(Calendar.DAY_OF_YEAR, -6); cal.timeInMillis }
            StatsRange.MONTH -> { cal.add(Calendar.DAY_OF_YEAR, -29); cal.timeInMillis }
            StatsRange.YEAR -> { cal.add(Calendar.DAY_OF_YEAR, -364); cal.timeInMillis }
            StatsRange.ALL -> 0L
        }
    }

    val filteredSegs = remember(segments, rangeStartMs) { segments.filter { it.startedAt >= rangeStartMs } }
    val totalMs = remember(filteredSegs) { filteredSegs.sumOf { it.durationMs } }
    val booksRead = remember(filteredSegs) { filteredSegs.map { it.bookId }.distinct().size }
    val readingDays = remember(filteredSegs) {
        filteredSegs.map { it.startedAt / 86_400_000L }.distinct().size
    }
    val finishedCount = remember(readingStates, rangeStartMs) {
        readingStates.count { it.finishedAt != null && it.finishedAt >= rangeStartMs }
    }
    val newNotesCount = remember(annotations, rangeStartMs) {
        annotations.count { it.createdAt >= rangeStartMs }
    }

    // 7-bucket distribution chart
    val chartBars = remember(filteredSegs, selectedRange) {
        val buckets = IntArray(7)
        val now = System.currentTimeMillis()
        val spanMs = when (selectedRange) {
            StatsRange.WEEK -> 7L * 86_400_000L
            StatsRange.MONTH -> 30L * 86_400_000L
            StatsRange.YEAR -> 365L * 86_400_000L
            StatsRange.ALL -> 365L * 86_400_000L
        }
        val bucketWidth = (spanMs / 7L).coerceAtLeast(1L)
        filteredSegs.forEach { seg ->
            val offset = (now - seg.startedAt).coerceIn(0L, spanMs - 1L)
            val idx = (6 - (offset / bucketWidth).toInt()).coerceIn(0, 6)
            buckets[idx] += (seg.durationMs / 60_000L).toInt().coerceAtLeast(1)
        }
        buckets.toList()
    }
    val maxBar = (chartBars.maxOrNull() ?: 1).coerceAtLeast(1)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.meBg)
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // Period switcher + total reading time card (DESIGN.md section 10)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(colors.card)
                .padding(16.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                StatsRange.entries.forEach { range ->
                    val selected = range == selectedRange
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(32.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (selected) (if (colors.isDark) Color(0xFF323338) else colors.paper) else Color.Transparent)
                            .clickable { selectedRange = range },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            range.label,
                            color = if (selected) colors.ink else colors.muted,
                            fontSize = 13.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                        )
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Text("全部设备 · 阅读时长", color = colors.muted, fontSize = 12.sp)
            Spacer(Modifier.height(4.dp))
            Text(
                text = formatDurationZh(totalMs),
                color = colors.ink,
                fontSize = 26.sp,
                fontWeight = FontWeight.SemiBold
            )

            Spacer(Modifier.height(16.dp))
            // Bar chart
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(74.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.Bottom
            ) {
                chartBars.forEach { value ->
                    val ratio = (value.toFloat() / maxBar).coerceIn(0.06f, 1f)
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height((68 * ratio).dp)
                            .clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp))
                            .background(if (value > 0) colors.accent else colors.surface)
                    )
                }
            }
        }

        // 4 metric tiles (2x2 grid)
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            StatTile("读过", "$booksRead 本", Modifier.weight(1f))
            StatTile("阅读天数", "$readingDays 天", Modifier.weight(1f))
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            StatTile("读完", "$finishedCount 本", Modifier.weight(1f))
            StatTile("新建笔记", "$newNotesCount 条", Modifier.weight(1f))
        }

        Spacer(Modifier.height(4.dp))

        // All Notes entry
        MeNavCard(
            title = "全部笔记",
            subtitle = "${annotations.size} 条划线与想法",
            onClick = onOpenNotebook
        )

        // Downloads & Offline entry
        MeNavCard(
            title = "本机文件",
            subtitle = "已导入 ${offlineBooks.size} 本 EPUB",
            onClick = onOpenDownloads
        )

        // Device & Connection entry
        val connSubtitle = when {
            syncState.syncing -> "正在同步…"
            syncState.status == com.cubereader.android.data.sync.ConnectionStatus.UNCONFIGURED -> "本机阅读"
            syncState.message != null -> syncState.message!!
            else -> "已连接 · 同步正常"
        }
        MeNavCard(
            title = "设备与连接",
            subtitle = connSubtitle,
            onClick = onOpenDeviceSettings
        )
    }
}

@Composable
private fun StatTile(label: String, value: String, modifier: Modifier) {
    val colors = LocalCubeColors.current
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(colors.card)
            .padding(16.dp)
    ) {
        Text(label, color = colors.muted, fontSize = 12.sp)
        Spacer(Modifier.height(6.dp))
        Text(value, color = colors.ink, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun MeNavCard(title: String, subtitle: String, onClick: () -> Unit) {
    val colors = LocalCubeColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(colors.card)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            Spacer(Modifier.height(3.dp))
            Text(subtitle, color = colors.muted, fontSize = 12.sp)
        }
        Icon(
            imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = colors.muted,
            modifier = Modifier.size(20.dp)
        )
    }
}
