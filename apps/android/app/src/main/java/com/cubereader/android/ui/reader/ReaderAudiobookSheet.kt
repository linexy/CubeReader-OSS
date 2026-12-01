package com.cubereader.android.ui.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Forward10
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Replay10
import androidx.compose.material.icons.outlined.SkipNext
import androidx.compose.material.icons.outlined.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.di.AppContainer
import com.cubereader.android.model.TtsPresets
import com.cubereader.android.ui.components.BookCoverImage
import com.cubereader.android.ui.theme.LocalCubeColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReaderAudiobookSheet(
    container: AppContainer,
    hasCover: Boolean,
    onJumpToOriginal: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = LocalCubeColors.current
    val tts by container.ttsManager.state.collectAsState()
    var subPanel by remember { mutableStateOf<String?>(null) } // null | "voice" | "rate" | "timer" | "chapters"

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.card) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 22.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("听书", color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = {
                    container.ttsManager.stopAndRelease()
                    onDismiss()
                }) {
                    Text("结束听书", color = colors.danger, fontSize = 13.sp)
                }
            }

            Spacer(Modifier.height(10.dp))

            if (tts.bookId != null) {
                BookCoverImage(
                    container = container,
                    bookId = tts.bookId!!,
                    sha256 = tts.bookSha256,
                    title = tts.bookTitle,
                    author = tts.bookAuthor,
                    hasCover = hasCover,
                    modifier = Modifier.width(120.dp)
                )
            }

            Spacer(Modifier.height(14.dp))
            Text(
                text = tts.bookTitle,
                color = colors.ink,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                fontFamily = FontFamily.Serif,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = tts.currentChapterTitle.ifBlank { "准备中…" },
                color = colors.muted,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )

            if (tts.currentSentenceText.isNotBlank()) {
                Spacer(Modifier.height(10.dp))
                Text(
                    text = tts.currentSentenceText,
                    color = colors.ink.copy(alpha = 0.82f),
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth()
                )
            }

            if (tts.error != null) {
                Spacer(Modifier.height(8.dp))
                Text(tts.error!!, color = colors.danger, fontSize = 12.sp, textAlign = TextAlign.Center)
            }

            Spacer(Modifier.height(16.dp))
            LinearProgressIndicator(
                progress = { tts.chapterProgress },
                modifier = Modifier.fillMaxWidth(),
                color = colors.action
            )
            Spacer(Modifier.height(4.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    "第 ${tts.currentSentenceIndex + 1} / ${tts.totalSentencesInChapter.coerceAtLeast(1)} 句",
                    color = colors.muted,
                    fontSize = 11.sp
                )
                val timerText = when {
                    tts.sleepEndOfChapter -> "本章结束后暂停"
                    tts.sleepTimerEndMs != null -> {
                        val mins = ((tts.sleepTimerEndMs!! - System.currentTimeMillis()) / 60_000L).coerceAtLeast(1)
                        "${mins} 分钟后暂停"
                    }
                    else -> ""
                }
                Text(timerText, color = colors.accent, fontSize = 11.sp)
            }

            Spacer(Modifier.height(14.dp))

            // Transport controls
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = { container.ttsManager.previousChapter() }) {
                    Icon(Icons.Outlined.SkipPrevious, contentDescription = "上一章", tint = colors.ink)
                }
                IconButton(onClick = { container.ttsManager.seekBySeconds(-15) }) {
                    Icon(Icons.Outlined.Replay10, contentDescription = "快退 15 秒", tint = colors.ink)
                }
                Box(
                    modifier = Modifier
                        .size(60.dp)
                        .clip(CircleShape)
                        .background(colors.action)
                        .clickable { container.ttsManager.togglePlayPause() },
                    contentAlignment = Alignment.Center
                ) {
                    if (tts.isBuffering) {
                        CircularProgressIndicator(color = Color.White, modifier = Modifier.size(24.dp), strokeWidth = 2.5.dp)
                    } else {
                        Icon(
                            imageVector = if (tts.isPlaying) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
                            contentDescription = if (tts.isPlaying) "暂停" else "播放",
                            tint = Color.White,
                            modifier = Modifier.size(30.dp)
                        )
                    }
                }
                IconButton(onClick = { container.ttsManager.seekBySeconds(15) }) {
                    Icon(Icons.Outlined.Forward10, contentDescription = "快进 15 秒", tint = colors.ink)
                }
                IconButton(onClick = { container.ttsManager.nextChapter() }) {
                    Icon(Icons.Outlined.SkipNext, contentDescription = "下一章", tint = colors.ink)
                }
            }

            Spacer(Modifier.height(16.dp))

            // Secondary action pills
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                TextButton(onClick = {
                    tts.currentSentenceCfi?.let {
                        onJumpToOriginal(it)
                        onDismiss()
                    }
                }) { Text("原文", color = colors.ink, fontSize = 13.sp) }
                TextButton(onClick = { subPanel = if (subPanel == "voice") null else "voice" }) {
                    Text("音色", color = if (subPanel == "voice") colors.accent else colors.ink, fontSize = 13.sp)
                }
                TextButton(onClick = { subPanel = if (subPanel == "rate") null else "rate" }) {
                    Text("${tts.rate}x", color = if (subPanel == "rate") colors.accent else colors.ink, fontSize = 13.sp)
                }
                TextButton(onClick = { subPanel = if (subPanel == "timer") null else "timer" }) {
                    Text("定时", color = if (subPanel == "timer") colors.accent else colors.ink, fontSize = 13.sp)
                }
                TextButton(onClick = { subPanel = if (subPanel == "chapters") null else "chapters" }) {
                    Text("目录", color = if (subPanel == "chapters") colors.accent else colors.ink, fontSize = 13.sp)
                }
            }

            // Expandable sub-panel
            when (subPanel) {
                "voice" -> {
                    HorizontalDivider(color = colors.line)
                    LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 200.dp)) {
                        items(tts.availableVoices) { v ->
                            val selected = v.id == tts.voice
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        container.ttsManager.setVoice(v.id)
                                        subPanel = null
                                    }
                                    .padding(vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(v.name, color = if (selected) colors.accent else colors.ink, fontSize = 14.sp)
                                Text(v.group.ifBlank { v.language }, color = colors.muted, fontSize = 12.sp)
                            }
                        }
                    }
                }
                "rate" -> {
                    HorizontalDivider(color = colors.line)
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        TtsPresets.rates.forEach { r ->
                            val selected = tts.rate == r
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(36.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(if (selected) colors.accent.copy(alpha = 0.14f) else colors.surface)
                                    .border(1.dp, if (selected) colors.accent else Color.Transparent, RoundedCornerShape(8.dp))
                                    .clickable {
                                        container.ttsManager.setRate(r)
                                        subPanel = null
                                    },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("${r}x", color = if (selected) colors.accent else colors.ink, fontSize = 12.sp)
                            }
                        }
                    }
                }
                "timer" -> {
                    HorizontalDivider(color = colors.line)
                    val options = listOf(null to "关闭定时", 15 to "15 分钟", 30 to "30 分钟", 60 to "60 分钟", -1 to "本章结束后")
                    Column(modifier = Modifier.fillMaxWidth()) {
                        options.forEach { (mins, label) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        container.ttsManager.setSleepTimerMinutes(mins)
                                        subPanel = null
                                    }
                                    .padding(vertical = 10.dp)
                            ) {
                                Text(label, color = colors.ink, fontSize = 14.sp)
                            }
                        }
                    }
                }
                "chapters" -> {
                    HorizontalDivider(color = colors.line)
                    LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp)) {
                        items(tts.chapters) { ch ->
                            val selected = ch.index == tts.currentChapterIndex
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        container.ttsManager.selectChapter(ch.index)
                                        subPanel = null
                                    }
                                    .padding(vertical = 10.dp)
                            ) {
                                Text(
                                    text = ch.title,
                                    color = if (selected) colors.accent else colors.ink,
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
        }
    }
}
