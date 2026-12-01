package com.cubereader.android.ui.reader

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.material.icons.rounded.WbSunny
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

enum class ReaderHudTab {
    TOC,
    NOTES,
    PROGRESS,
    APPEARANCE,
    TYPOGRAPHY
}

@Immutable
data class ReaderChromePalette(
    val panelBg: Color,
    val sheetBg: Color,
    val cardBg: Color,
    val trackBg: Color,
    val trackActiveBg: Color,
    val pillBg: Color,
    val thumbBg: Color,
    val ink: Color,
    val muted: Color,
    val accent: Color,
    val divider: Color,
    val handle: Color,
    val isDark: Boolean
)

@Composable
fun rememberReaderChromePalette(theme: String): ReaderChromePalette = remember(theme) {
    when (theme) {
        "dark" -> ReaderChromePalette(
            panelBg = Color(0xFF1A1A1D),
            sheetBg = Color(0xFF111113),
            cardBg = Color(0xFF1E1E22),
            trackBg = Color(0xFF28282D),
            trackActiveBg = Color(0xFF34353C),
            pillBg = Color(0xFF26262B),
            thumbBg = Color(0xFF3E3F46),
            ink = Color(0xFFE6E7EA),
            muted = Color(0xFF8E929B),
            accent = Color(0xFF43A7EF),
            divider = Color(0xFF2A2B30),
            handle = Color(0xFF3F4148),
            isDark = true
        )
        "sepia" -> ReaderChromePalette(
            panelBg = Color(0xFFF3ECD8),
            sheetBg = Color(0xFFEAE1CA),
            cardBg = Color(0xFFF8F2E2),
            trackBg = Color(0xFFE5DBBF),
            trackActiveBg = Color(0xFFDAD0B3),
            pillBg = Color(0xFFE8DEC6),
            thumbBg = Color(0xFFFBF7EC),
            ink = Color(0xFF3A3429),
            muted = Color(0xFF827864),
            accent = Color(0xFF1B88EE),
            divider = Color(0xFFDFD5BA),
            handle = Color(0xFFC8BCA0),
            isDark = false
        )
        else -> ReaderChromePalette(
            panelBg = Color(0xFFFFFFFF),
            sheetBg = Color(0xFFF4F5F7),
            cardBg = Color(0xFFFFFFFF),
            trackBg = Color(0xFFF0F1F4),
            trackActiveBg = Color(0xFFE5E7EC),
            pillBg = Color(0xFFF4F5F7),
            thumbBg = Color(0xFFFFFFFF),
            ink = Color(0xFF1F2329),
            muted = Color(0xFF868B94),
            accent = Color(0xFF1B88EE),
            divider = Color(0xFFECEEF2),
            handle = Color(0xFFD5D8DF),
            isDark = false
        )
    }
}

/**
 * WeRead-style thick capsule slider with soft-shadowed floating thumb,
 * optional label inside the thumb, and optional left/right tap endpoints.
 */
@Composable
fun WeReadCapsuleSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    palette: ReaderChromePalette,
    modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    enabled: Boolean = true,
    height: Dp = 34.dp,
    thumbWidth: Dp = 30.dp,
    thumbLabel: String? = null,
    onValueChangeFinished: (() -> Unit)? = null,
    leadingContent: (@Composable BoxScope.() -> Unit)? = null,
    trailingContent: (@Composable BoxScope.() -> Unit)? = null,
    onLeadingClick: (() -> Unit)? = null,
    onTrailingClick: (() -> Unit)? = null
) {
    val density = LocalDensity.current
    var trackWidthPx by remember { mutableIntStateOf(0) }
    val thumbWidthPx = with(density) { thumbWidth.toPx() }
    val paddingPx = with(density) { 2.dp.toPx() }

    val rangeSpan = (valueRange.endInclusive - valueRange.start).coerceAtLeast(0.0001f)
    val fraction = ((value - valueRange.start) / rangeSpan).coerceIn(0f, 1f)

    val latestOnValueChange by rememberUpdatedState(onValueChange)
    val latestOnFinished by rememberUpdatedState(onValueChangeFinished)
    val latestEnabled by rememberUpdatedState(enabled)
    var currentFraction by remember { mutableFloatStateOf(fraction) }
    currentFraction = fraction

    fun xToValue(x: Float): Float {
        val usable = (trackWidthPx - thumbWidthPx - paddingPx * 2f).coerceAtLeast(1f)
        val f = ((x - paddingPx - thumbWidthPx / 2f) / usable).coerceIn(0f, 1f)
        return valueRange.start + f * rangeSpan
    }

    val shape = RoundedCornerShape(height / 2)
    val thumbHeight = height - 4.dp
    val usablePx = (trackWidthPx - thumbWidthPx - paddingPx * 2f).coerceAtLeast(0f)
    val thumbOffsetX = (paddingPx + usablePx * fraction).roundToInt()

    Box(
        modifier = modifier
            .height(height)
            .clip(shape)
            .background(palette.trackBg)
            .onSizeChanged { trackWidthPx = it.width }
            .pointerInput(valueRange, onLeadingClick, onTrailingClick) {
                detectTapGestures { offset ->
                    if (!latestEnabled) return@detectTapGestures
                    val edgeZone = with(density) { 34.dp.toPx() }
                    if (onLeadingClick != null && offset.x <= edgeZone) {
                        onLeadingClick()
                        return@detectTapGestures
                    }
                    if (onTrailingClick != null && offset.x >= trackWidthPx - edgeZone) {
                        onTrailingClick()
                        return@detectTapGestures
                    }
                    latestOnValueChange(xToValue(offset.x))
                    latestOnFinished?.invoke()
                }
            }
            .pointerInput(valueRange) {
                detectHorizontalDragGestures(
                    onDragStart = { offset ->
                        if (latestEnabled) latestOnValueChange(xToValue(offset.x))
                    },
                    onHorizontalDrag = { change, _ ->
                        if (latestEnabled) {
                            change.consume()
                            latestOnValueChange(xToValue(change.position.x))
                        }
                    },
                    onDragEnd = {
                        if (latestEnabled) latestOnFinished?.invoke()
                    },
                    onDragCancel = {
                        if (latestEnabled) latestOnFinished?.invoke()
                    }
                )
            }
    ) {
        // Subtle active fill behind thumb
        val fillWidthDp = with(density) { (thumbOffsetX + thumbWidthPx / 2f).coerceAtLeast(0f).toDp() }
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .width(fillWidthDp)
                .background(palette.trackActiveBg.copy(alpha = if (enabled) 0.7f else 0.35f))
        )

        // Leading & trailing labels/icons
        if (leadingContent != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .padding(start = 11.dp),
                contentAlignment = Alignment.Center,
                content = leadingContent
            )
        }
        if (trailingContent != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 11.dp),
                contentAlignment = Alignment.Center,
                content = trailingContent
            )
        }

        // Elevated circular / pill thumb
        Box(
            modifier = Modifier
                .align(Alignment.CenterStart)
                .offset { IntOffset(thumbOffsetX, 0) }
                .size(width = thumbWidth, height = thumbHeight)
                .shadow(
                    elevation = if (palette.isDark) 2.dp else 3.dp,
                    shape = RoundedCornerShape(thumbHeight / 2),
                    ambientColor = Color.Black.copy(alpha = 0.14f),
                    spotColor = Color.Black.copy(alpha = 0.18f)
                )
                .clip(RoundedCornerShape(thumbHeight / 2))
                .background(if (enabled) palette.thumbBg else palette.thumbBg.copy(alpha = 0.6f)),
            contentAlignment = Alignment.Center
        ) {
            if (thumbLabel != null) {
                Text(
                    text = thumbLabel,
                    color = if (enabled) palette.ink else palette.muted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
fun WeReadCompactSwitch(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    palette: ReaderChromePalette,
    modifier: Modifier = Modifier
) {
    val thumbOffset by animateDpAsState(
        targetValue = if (checked) 16.dp else 0.dp,
        label = "switchThumb"
    )
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier = modifier
            .size(width = 38.dp, height = 22.dp)
            .clip(CircleShape)
            .background(if (checked) palette.accent else palette.trackActiveBg)
            .clickable(
                interactionSource = interactionSource,
                indication = null
            ) { onCheckedChange(!checked) }
            .padding(2.dp),
        contentAlignment = Alignment.CenterStart
    ) {
        Box(
            modifier = Modifier
                .offset(x = thumbOffset)
                .size(18.dp)
                .shadow(1.5.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.16f))
                .clip(CircleShape)
                .background(Color.White)
        )
    }
}

@Composable
fun WeReadActionPill(
    label: String,
    palette: ReaderChromePalette,
    modifier: Modifier = Modifier,
    showChevron: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    Row(
        modifier = modifier
            .height(34.dp)
            .clip(RoundedCornerShape(17.dp))
            .background(palette.pillBg)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = label,
            color = if (enabled) palette.ink else palette.muted.copy(alpha = 0.55f),
            fontSize = 12.sp,
            fontWeight = FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        if (showChevron) {
            Spacer(Modifier.width(1.dp))
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = if (enabled) palette.muted else palette.muted.copy(alpha = 0.4f),
                modifier = Modifier.size(14.dp)
            )
        }
    }
}

@Composable
fun WeReadDragHandle(palette: ReaderChromePalette) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 10.dp, bottom = 10.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .size(width = 36.dp, height = 4.dp)
                .clip(CircleShape)
                .background(palette.handle)
        )
    }
}

@Composable
fun WeReadFloatingListenButton(
    isPlaying: Boolean,
    palette: ReaderChromePalette,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .size(46.dp)
            .shadow(6.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.2f))
            .clip(CircleShape)
            .background(
                if (isPlaying) palette.accent
                else Color(0xFF4B4E54).copy(alpha = 0.90f)
            )
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = "听",
            color = Color.White,
            fontSize = 18.sp,
            fontWeight = FontWeight.Medium
        )
    }
}

/**
 * Persistent 5-icon WeRead bottom tab bar:
 * 1. 目录/搜索  2. 笔记  3. 进度  4. 亮度/主题  5. 字体/排版
 */
@Composable
fun WeReadBottomTabBar(
    activeTab: ReaderHudTab,
    palette: ReaderChromePalette,
    onSelectTab: (ReaderHudTab) -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.panelBg)
            .navigationBarsPadding()
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = palette.divider)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // 1. TOC (3 clean horizontal bars)
            WeReadTabItem(
                selected = activeTab == ReaderHudTab.TOC,
                onClick = { onSelectTab(ReaderHudTab.TOC) }
            ) { selected ->
                val tint = if (selected) palette.accent else palette.ink.copy(alpha = 0.72f)
                Canvas(modifier = Modifier.size(22.dp)) {
                    val stroke = 2.dp.toPx()
                    val x0 = size.width * 0.14f
                    val x1 = size.width * 0.86f
                    listOf(0.24f, 0.50f, 0.76f).forEach { yFrac ->
                        drawLine(
                            color = tint,
                            start = Offset(x0, size.height * yFrac),
                            end = Offset(x1, size.height * yFrac),
                            strokeWidth = stroke,
                            cap = StrokeCap.Round
                        )
                    }
                }
            }

            // 2. Notes (Feather/Quill inside circle, filled blue circle when active)
            WeReadTabItem(
                selected = activeTab == ReaderHudTab.NOTES,
                onClick = { onSelectTab(ReaderHudTab.NOTES) }
            ) { selected ->
                val strokeColor = if (selected) Color.White else palette.ink.copy(alpha = 0.72f)
                Canvas(modifier = Modifier.size(23.dp)) {
                    val radius = size.minDimension * 0.45f
                    if (selected) {
                        drawCircle(color = palette.accent, radius = radius)
                    } else {
                        drawCircle(
                            color = palette.ink.copy(alpha = 0.72f),
                            radius = radius,
                            style = Stroke(width = 1.7.dp.toPx())
                        )
                    }
                    // Minimal feather/nib curve inside circle
                    val w = size.width
                    val h = size.height
                    val nibPath = Path().apply {
                        moveTo(w * 0.34f, h * 0.68f)
                        cubicTo(w * 0.36f, h * 0.42f, w * 0.50f, h * 0.30f, w * 0.68f, h * 0.30f)
                        cubicTo(w * 0.66f, h * 0.50f, w * 0.54f, h * 0.64f, w * 0.34f, h * 0.68f)
                    }
                    drawPath(
                        path = nibPath,
                        color = strokeColor,
                        style = Stroke(width = 1.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                    )
                    drawLine(
                        color = strokeColor,
                        start = Offset(w * 0.32f, h * 0.70f),
                        end = Offset(w * 0.56f, h * 0.46f),
                        strokeWidth = 1.3.dp.toPx(),
                        cap = StrokeCap.Round
                    )
                }
            }

            // 3. Progress (-○- icon, filled blue circle when active)
            WeReadTabItem(
                selected = activeTab == ReaderHudTab.PROGRESS,
                onClick = { onSelectTab(ReaderHudTab.PROGRESS) }
            ) { selected ->
                val tint = if (selected) palette.accent else palette.ink.copy(alpha = 0.72f)
                Canvas(modifier = Modifier.size(24.dp)) {
                    val cy = size.height / 2f
                    val r = size.minDimension * 0.28f
                    val stroke = 1.8.dp.toPx()
                    drawLine(
                        color = tint,
                        start = Offset(size.width * 0.06f, cy),
                        end = Offset(size.width * 0.22f, cy),
                        strokeWidth = stroke,
                        cap = StrokeCap.Round
                    )
                    drawLine(
                        color = tint,
                        start = Offset(size.width * 0.78f, cy),
                        end = Offset(size.width * 0.94f, cy),
                        strokeWidth = stroke,
                        cap = StrokeCap.Round
                    )
                    if (selected) {
                        drawCircle(color = palette.accent, radius = r + 1.dp.toPx(), center = Offset(size.width / 2f, cy))
                    } else {
                        drawCircle(
                            color = tint,
                            radius = r,
                            center = Offset(size.width / 2f, cy),
                            style = Stroke(width = stroke)
                        )
                    }
                }
            }

            // 4. Brightness & Theme (Sun icon)
            WeReadTabItem(
                selected = activeTab == ReaderHudTab.APPEARANCE,
                onClick = { onSelectTab(ReaderHudTab.APPEARANCE) }
            ) { selected ->
                Icon(
                    imageVector = if (selected) Icons.Rounded.WbSunny else Icons.Outlined.WbSunny,
                    contentDescription = "亮度与主题",
                    tint = if (selected) palette.accent else palette.ink.copy(alpha = 0.72f),
                    modifier = Modifier.size(22.dp)
                )
            }

            // 5. Typography ("A" icon)
            WeReadTabItem(
                selected = activeTab == ReaderHudTab.TYPOGRAPHY,
                onClick = { onSelectTab(ReaderHudTab.TYPOGRAPHY) }
            ) { selected ->
                Text(
                    text = "A",
                    color = if (selected) palette.accent else palette.ink.copy(alpha = 0.76f),
                    fontSize = 21.sp,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal
                )
            }
        }
    }
}

@Composable
private fun WeReadTabItem(
    selected: Boolean,
    onClick: () -> Unit,
    content: @Composable (Boolean) -> Unit
) {
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier = Modifier
            .size(width = 60.dp, height = 46.dp)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick
            ),
        contentAlignment = Alignment.Center
    ) {
        content(selected)
    }
}
