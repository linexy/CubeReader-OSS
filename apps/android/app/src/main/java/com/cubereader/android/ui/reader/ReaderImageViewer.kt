package com.cubereader.android.ui.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.cubereader.android.model.ReaderImageData
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun ReaderImageViewer(
    image: ReaderImageData,
    onDismiss: () -> Unit
) {
    var scale by remember(image.src) { mutableFloatStateOf(1f) }
    var offset by remember(image.src) { mutableStateOf(Offset.Zero) }
    var containerSize by remember { mutableStateOf(IntSize.Zero) }

    val isDataUrl = image.src.startsWith("data:", ignoreCase = true)
    var decodedBitmap by remember(image.src) { mutableStateOf<Bitmap?>(null) }
    var decodeFailed by remember(image.src) { mutableStateOf(false) }

    LaunchedEffect(image.src) {
        if (!isDataUrl) return@LaunchedEffect
        decodeFailed = false
        decodedBitmap = withContext(Dispatchers.IO) {
            runCatching {
                val commaIdx = image.src.indexOf(',')
                if (commaIdx <= 0) return@runCatching null
                val header = image.src.substring(0, commaIdx)
                val payload = image.src.substring(commaIdx + 1)
                val bytes = if (header.contains(";base64", ignoreCase = true)) {
                    Base64.decode(payload, Base64.DEFAULT)
                } else {
                    android.net.Uri.decode(payload).toByteArray(Charsets.UTF_8)
                }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }.getOrNull()
        }
        if (decodedBitmap == null) decodeFailed = true
    }

    fun clampOffset(candidate: Offset, currentScale: Float): Offset {
        if (currentScale <= 1f || containerSize == IntSize.Zero) return Offset.Zero
        val maxX = (containerSize.width * (currentScale - 1f)) / 2f
        val maxY = (containerSize.height * (currentScale - 1f)) / 2f
        return Offset(
            x = candidate.x.coerceIn(-maxX, maxX),
            y = candidate.y.coerceIn(-maxY, maxY)
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.96f))
            .onSizeChanged { containerSize = it }
            .pointerInput(image.src) {
                detectTapGestures(
                    onTap = { onDismiss() },
                    onDoubleTap = {
                        if (scale > 1.05f) {
                            scale = 1f
                            offset = Offset.Zero
                        } else {
                            scale = 2.5f
                            offset = Offset.Zero
                        }
                    }
                )
            }
            .pointerInput(image.src) {
                detectTransformGestures { _, pan, zoom, _ ->
                    val nextScale = (scale * zoom).coerceIn(1f, 5f)
                    if (nextScale <= 1.02f) {
                        scale = 1f
                        offset = Offset.Zero
                    } else {
                        scale = nextScale
                        offset = clampOffset(offset + pan, nextScale)
                    }
                }
            },
        contentAlignment = Alignment.Center
    ) {
        val transformModifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            }

        when {
            isDataUrl && decodedBitmap != null -> {
                Image(
                    bitmap = decodedBitmap!!.asImageBitmap(),
                    contentDescription = image.alt.ifBlank { "书中图片" },
                    contentScale = ContentScale.Fit,
                    modifier = transformModifier
                )
            }
            isDataUrl && decodeFailed -> {
                Text(
                    text = "图片无法预览",
                    color = Color.White.copy(alpha = 0.72f),
                    fontSize = 14.sp
                )
            }
            isDataUrl -> {
                CircularProgressIndicator(color = Color.White.copy(alpha = 0.85f))
            }
            else -> {
                AsyncImage(
                    model = image.src,
                    contentDescription = image.alt.ifBlank { "书中图片" },
                    contentScale = ContentScale.Fit,
                    modifier = transformModifier
                )
            }
        }

        val caption = image.alt.trim()
        if (caption.isNotEmpty() && caption != "书中图片") {
            Text(
                text = caption,
                color = Color.White.copy(alpha = 0.78f),
                fontSize = 12.sp,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .padding(horizontal = 24.dp, vertical = 18.dp)
            )
        }
    }
}
