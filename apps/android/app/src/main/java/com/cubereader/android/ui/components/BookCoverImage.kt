package com.cubereader.android.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.theme.LocalCubeColors
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun BookCoverImage(
    container: AppContainer,
    bookId: String,
    sha256: String,
    title: String,
    author: String?,
    hasCover: Boolean,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 4.dp
) {
    val colors = LocalCubeColors.current
    var coverFile by remember(bookId, sha256, hasCover) {
        mutableStateOf<File?>(
            if (hasCover) container.storage.coverFile(bookId, sha256).takeIf { it.exists() } else null
        )
    }

    LaunchedEffect(bookId, sha256, hasCover) {
        if (hasCover && coverFile == null) {
            coverFile = container.getOrFetchCoverFile(bookId, sha256, hasCover)
        }
    }

    val shape = RoundedCornerShape(cornerRadius)
    Box(
        modifier = modifier
            .aspectRatio(0.7f)
            .clip(shape)
            .background(if (colors.isDark) Color(0xFF1F2125) else Color(0xFFECEAE3))
            .border(0.5.dp, colors.line, shape)
    ) {
        if (coverFile != null) {
            AsyncImage(
                model = coverFile,
                contentDescription = title,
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
                    text = title,
                    color = colors.ink,
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                    fontWeight = FontWeight.Medium,
                    fontFamily = FontFamily.Serif,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis
                )
                if (!author.isNullOrBlank()) {
                    Text(
                        text = author,
                        color = colors.muted,
                        fontSize = 10.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.align(Alignment.BottomStart)
                    )
                }
            }
        }
    }
}

fun formatFileSize(bytes: Long): String {
    if (bytes <= 0) return "0 B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.getDefault(), "%.0f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024.0) return String.format(Locale.getDefault(), "%.1f MB", mb)
    return String.format(Locale.getDefault(), "%.2f GB", mb / 1024.0)
}

fun formatDurationZh(ms: Long): String {
    val totalMinutes = (ms / 60_000L).toInt()
    if (totalMinutes < 1) return if (ms > 0) "不足 1 分钟" else "0 分钟"
    val hours = totalMinutes / 60
    val minutes = totalMinutes % 60
    return if (hours > 0) "${hours} 小时 ${minutes} 分钟" else "${minutes} 分钟"
}

fun formatDateShort(ms: Long): String =
    SimpleDateFormat("yyyy-MM-dd", Locale.getDefault()).format(Date(ms))

fun formatDateTimeShort(ms: Long): String =
    SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(ms))
