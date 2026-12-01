package com.cubereader.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

data class CubeColorTokens(
    val paper: Color,
    val shelfBg: Color,
    val meBg: Color,
    val surface: Color,
    val card: Color,
    val ink: Color,
    val muted: Color,
    val accent: Color,
    val action: Color,
    val line: Color,
    val danger: Color,
    val navBg: Color,
    val isDark: Boolean
)

val LightCubeColors = CubeColorTokens(
    paper = Color(0xFFFFFFFF),
    shelfBg = Color(0xFFF7F7F9),
    meBg = Color(0xFFF2F6F6),
    surface = Color(0xFFF4F5F7),
    card = Color(0xFFFFFFFF),
    ink = Color(0xFF272B32),
    muted = Color(0xFF737983),
    accent = Color(0xFF1676C8),
    action = Color(0xFF1472C4),
    line = Color(0xFFE9EBEE),
    danger = Color(0xFFBF3F42),
    navBg = Color(0xFFFAFAFA),
    isDark = false
)

val DarkCubeColors = CubeColorTokens(
    paper = Color(0xFF000000),
    shelfBg = Color(0xFF000000),
    meBg = Color(0xFF000000),
    surface = Color(0xFF1B1C1F),
    card = Color(0xFF1C1C1E),
    ink = Color(0xFFE4E5E7),
    muted = Color(0xFF989BA3),
    accent = Color(0xFF43A7EF),
    action = Color(0xFF1472C4),
    line = Color(0xFF2B2D32),
    danger = Color(0xFFF08C90),
    navBg = Color(0xFF141416),
    isDark = true
)

val LocalCubeColors = staticCompositionLocalOf { LightCubeColors }

@Composable
fun CubeReaderTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val tokens = if (darkTheme) DarkCubeColors else LightCubeColors
    val m3Scheme = if (darkTheme) {
        darkColorScheme(
            primary = tokens.accent,
            onPrimary = Color.White,
            background = tokens.paper,
            onBackground = tokens.ink,
            surface = tokens.card,
            onSurface = tokens.ink,
            surfaceVariant = tokens.surface,
            onSurfaceVariant = tokens.muted,
            outline = tokens.line,
            error = tokens.danger
        )
    } else {
        lightColorScheme(
            primary = tokens.action,
            onPrimary = Color.White,
            background = tokens.paper,
            onBackground = tokens.ink,
            surface = tokens.card,
            onSurface = tokens.ink,
            surfaceVariant = tokens.surface,
            onSurfaceVariant = tokens.muted,
            outline = tokens.line,
            error = tokens.danger
        )
    }

    CompositionLocalProvider(LocalCubeColors provides tokens) {
        MaterialTheme(
            colorScheme = m3Scheme,
            content = content
        )
    }
}
