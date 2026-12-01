package com.cubereader.android.ui.settings

import androidx.compose.material3.OutlinedTextField
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import com.cubereader.android.data.local.SettingsStore
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.cubereader.android.data.local.AndroidReaderOptions
import com.cubereader.android.data.local.ConnectionConfig
import com.cubereader.android.di.AppContainer
import com.cubereader.android.ui.components.formatDateTimeShort
import com.cubereader.android.ui.theme.LocalCubeColors
import kotlinx.coroutines.launch

@Composable
fun DeviceConnectionScreen(
    container: AppContainer,
    onBack: () -> Unit,
) {
    val colors = LocalCubeColors.current
    val scope = rememberCoroutineScope()

    val conn by container.settingsStore.connectionConfig.collectAsState(initial = ConnectionConfig())
    val readerOpts by container.settingsStore.readerOptions.collectAsState(initial = AndroidReaderOptions())
    val syncState by container.syncEngine.state.collectAsState()

    var url by remember(conn.serverUrl) { mutableStateOf(conn.serverUrl) }
    var token by remember(conn.authToken) { mutableStateOf(conn.authToken.orEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.meBg)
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
            Text("设备与连接", color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // Connection & Sync Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.card)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("阅读进度同步", color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                OutlinedTextField(value = url, onValueChange = { url = it; error = null },
                    singleLine = true, label = { Text("服务器地址（留空关闭）") }, modifier = Modifier.fillMaxWidth())
                if (url.isNotBlank()) {
                    OutlinedTextField(value = token, onValueChange = { token = it; error = null },
                        singleLine = true, label = { Text("同步令牌（按服务器要求填写）") },
                        visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth())
                }
                Text("同一 EPUB 可在设备间续读，书籍文件和笔记保存在本机。", color = colors.muted, fontSize = 13.sp)
                (error ?: syncState.message)?.let { Text(it, color = colors.danger, fontSize = 13.sp) }
                syncState.lastSyncedAt?.let { InfoRow("最近同步", formatDateTimeShort(it)) }
                Button(enabled = !syncState.syncing, onClick = {
                    val normalized = SettingsStore.normalizeServerUrl(url)
                    val address = normalized.toHttpUrlOrNull()
                    if (normalized.isNotEmpty() && (address == null || address.username.isNotEmpty() ||
                            address.password.isNotEmpty() || address.query != null || address.fragment != null)) {
                        error = "请输入有效的 HTTP 或 HTTPS 服务器地址"
                    } else if (normalized.isNotEmpty() && token.isNotBlank() && address?.isHttps != true) {
                        error = "使用同步令牌时需要 HTTPS"
                    } else scope.launch {
                        val credential = token.trim().takeIf { normalized.isNotEmpty() && it.isNotEmpty() }
                        container.syncEngine.configure(normalized, credential)
                    }
                }) { Text(if (syncState.syncing) "同步中…" else if (url.isBlank()) "保存" else "保存并同步") }
            }

            // Hardware / Reading Preferences Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.card)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("Android 阅读增强", color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("音量键翻页", color = colors.ink, fontSize = 14.sp)
                        Text("在阅读页按音量上/下键切换上下页", color = colors.muted, fontSize = 12.sp)
                    }
                    Switch(
                        checked = readerOpts.volumeKeyPageTurn,
                        onCheckedChange = { v -> scope.launch { container.settingsStore.setVolumeKeyPageTurn(v) } }
                    )
                }
                HorizontalDivider(color = colors.line)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("阅读时屏幕常亮", color = colors.ink, fontSize = 14.sp)
                        Text("正文阅读期间阻止自动熄屏", color = colors.muted, fontSize = 12.sp)
                    }
                    Switch(
                        checked = readerOpts.keepScreenOn,
                        onCheckedChange = { v -> scope.launch { container.settingsStore.setKeepScreenOn(v) } }
                    )
                }
            }

        }
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    val colors = LocalCubeColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label, color = colors.muted, fontSize = 13.sp)
        Text(value, color = colors.ink, fontSize = 13.sp)
    }
}
