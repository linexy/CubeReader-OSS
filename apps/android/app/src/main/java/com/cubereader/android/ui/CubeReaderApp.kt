package com.cubereader.android.ui

import android.net.Uri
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoStories
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.downloads.DownloadsScreen
import com.cubereader.android.ui.library.BookDetailScreen
import com.cubereader.android.ui.library.LibraryScreen
import com.cubereader.android.ui.notebook.NotebookScreen
import com.cubereader.android.ui.reader.ReaderScreen
import com.cubereader.android.ui.settings.DeviceConnectionScreen
import com.cubereader.android.ui.settings.MeScreen
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.flow.SharedFlow

@Composable
fun CubeReaderApp(
    container: AppContainer,
    pendingImportUri: Uri?,
    onImportConsumed: () -> Unit,
    volumeKeyEvents: SharedFlow<Int>,
    onReaderActiveChanged: (Boolean) -> Unit
) {
    val colors = LocalCubeColors.current
    val navController = rememberNavController()
    val ttsState by container.ttsManager.state.collectAsState()

    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route

    // Notify Activity whether volume keys should be intercepted for page turning
    LaunchedEffect(currentRoute) {
        onReaderActiveChanged(currentRoute?.startsWith("reader/") == true)
    }

    // If an external .epub intent arrives while on another tab, switch to shelf
    LaunchedEffect(pendingImportUri) {
        if (pendingImportUri != null && currentRoute != "shelf") {
            navController.navigate("shelf") { launchSingleTop = true }
        }
    }

    val showBottomBar = currentRoute in listOf("recent", "shelf", "me")

    Box(modifier = Modifier.fillMaxSize().background(colors.paper)) {
        NavHost(
            navController = navController,
            startDestination = "shelf",
            modifier = Modifier.fillMaxSize()
        ) {
            composable("recent") {
                LibraryScreen(
                    container = container,
                    recentOnly = true,
                    pendingImportUri = null,
                    onImportConsumed = {},
                    onOpenReader = { id -> navController.navigate("reader/$id") },
                    onOpenBookDetail = { id -> navController.navigate("book/$id") },
                    onOpenBookNotebook = { id -> navController.navigate("notebook?bookId=$id") }
                )
            }
            composable("shelf") {
                LibraryScreen(
                    container = container,
                    recentOnly = false,
                    pendingImportUri = pendingImportUri,
                    onImportConsumed = onImportConsumed,
                    onOpenReader = { id -> navController.navigate("reader/$id") },
                    onOpenBookDetail = { id -> navController.navigate("book/$id") },
                    onOpenBookNotebook = { id -> navController.navigate("notebook?bookId=$id") }
                )
            }
            composable("me") {
                MeScreen(
                    container = container,
                    onOpenNotebook = { navController.navigate("notebook") },
                    onOpenDownloads = { navController.navigate("downloads") },
                    onOpenDeviceSettings = { navController.navigate("settings/device") }
                )
            }
            composable("book/{id}") { entry ->
                val id = entry.arguments?.getString("id") ?: return@composable
                BookDetailScreen(
                    container = container,
                    bookId = id,
                    onBack = { navController.popBackStack() },
                    onOpenReader = { bId -> navController.navigate("reader/$bId") },
                    onOpenBookNotebook = { bId -> navController.navigate("notebook?bookId=$bId") },
                    onOpenDownloads = { navController.navigate("downloads") }
                )
            }
            composable(
                route = "reader/{id}?cfi={cfi}",
                arguments = listOf(
                    navArgument("id") { type = NavType.StringType },
                    navArgument("cfi") { type = NavType.StringType; nullable = true; defaultValue = null }
                )
            ) { entry ->
                val id = entry.arguments?.getString("id") ?: return@composable
                val cfi = entry.arguments?.getString("cfi")
                ReaderScreen(
                    container = container,
                    bookId = id,
                    initialJumpCfi = cfi,
                    volumeKeyEvents = volumeKeyEvents,
                    onBack = { navController.popBackStack() },
                    onOpenBookDetail = { bId -> navController.navigate("book/$bId") },
                    onOpenAllNotes = { navController.navigate("notebook") }
                )
            }
            composable(
                route = "notebook?bookId={bookId}",
                arguments = listOf(
                    navArgument("bookId") { type = NavType.StringType; nullable = true; defaultValue = null }
                )
            ) { entry ->
                val bId = entry.arguments?.getString("bookId")
                NotebookScreen(
                    container = container,
                    initialBookId = bId,
                    onBack = { navController.popBackStack() },
                    onJumpToReader = { bookId, cfi ->
                        navController.navigate("reader/$bookId?cfi=${Uri.encode(cfi)}")
                    }
                )
            }
            composable("downloads") {
                DownloadsScreen(
                    container = container,
                    onBack = { navController.popBackStack() },
                    onOpenReader = { id -> navController.navigate("reader/$id") }
                )
            }
            composable("settings/device") {
                DeviceConnectionScreen(
                    container = container,
                    onBack = { navController.popBackStack() },
                )
            }
        }

        // Bottom Area: Floating Mini Audiobook Bar + Bottom Navigation Bar
        if (showBottomBar) {
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
            ) {
                if (ttsState.active && ttsState.bookId != null) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.card)
                            .clickable { navController.navigate("reader/${ttsState.bookId}") }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                ttsState.bookTitle,
                                color = colors.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                ttsState.currentChapterTitle.ifBlank { "正在听书" },
                                color = colors.muted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        IconButton(onClick = { container.ttsManager.togglePlayPause() }, modifier = Modifier.size(36.dp)) {
                            Icon(
                                if (ttsState.isPlaying) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
                                contentDescription = "播放或暂停",
                                tint = colors.accent
                            )
                        }
                        IconButton(onClick = { container.ttsManager.stopAndRelease() }, modifier = Modifier.size(36.dp)) {
                            Icon(Icons.Outlined.Close, contentDescription = "结束听书", tint = colors.muted)
                        }
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.navBg)
                        .navigationBarsPadding()
                ) {
                    if (!colors.isDark) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(56.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BottomNavItem(
                            icon = Icons.Outlined.AutoStories,
                            label = "最近阅读",
                            selected = currentRoute == "recent",
                            onClick = {
                                navController.navigate("recent") {
                                    popUpTo("shelf") { saveState = true }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            }
                        )
                        BottomNavItem(
                            icon = Icons.Outlined.Book,
                            label = "书架",
                            selected = currentRoute == "shelf",
                            onClick = {
                                navController.navigate("shelf") {
                                    popUpTo("shelf") { saveState = true }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            }
                        )
                        BottomNavItem(
                            icon = Icons.Outlined.Person,
                            label = "我的",
                            selected = currentRoute == "me",
                            onClick = {
                                navController.navigate("me") {
                                    popUpTo("shelf") { saveState = true }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BottomNavItem(
    icon: ImageVector,
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val colors = LocalCubeColors.current
    val tint = if (selected) colors.accent else colors.muted
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 6.dp)
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(23.dp))
        Spacer(Modifier.height(2.dp))
        Text(label, color = tint, fontSize = 11.sp, fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal)
    }
}
