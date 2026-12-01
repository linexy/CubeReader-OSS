package com.cubereader.android

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import com.cubereader.android.ui.CubeReaderApp
import com.cubereader.android.ui.theme.CubeReaderTheme
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val volumeKeyEvents = MutableSharedFlow<Int>(extraBufferCapacity = 8)
    private var readerActive = false
    private var volumePageTurnEnabled = true
    private var pendingImportUri by mutableStateOf<Uri?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val container = (application as CubeReaderApplication).container
        pendingImportUri = extractEpubUri(intent)

        lifecycleScope.launch {
            container.settingsStore.readerOptions.collect { opts ->
                volumePageTurnEnabled = opts.volumeKeyPageTurn
            }
        }

        setContent {
            CubeReaderTheme {
                CubeReaderApp(
                    container = container,
                    pendingImportUri = pendingImportUri,
                    onImportConsumed = { pendingImportUri = null },
                    volumeKeyEvents = volumeKeyEvents,
                    onReaderActiveChanged = { active -> readerActive = active }
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val container = (application as CubeReaderApplication).container
        lifecycleScope.launch {
            if (container.settingsStore.getConnectionSnapshot().isConfigured) {
                container.syncEngine.scheduleSync(500L)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        extractEpubUri(intent)?.let { pendingImportUri = it }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (readerActive && volumePageTurnEnabled) {
            if (event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                if (event.action == KeyEvent.ACTION_DOWN) volumeKeyEvents.tryEmit(+1)
                return true
            }
            if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP) {
                if (event.action == KeyEvent.ACTION_DOWN) volumeKeyEvents.tryEmit(-1)
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @Suppress("DEPRECATION")
    private fun extractEpubUri(intent: Intent?): Uri? {
        if (intent == null) return null
        return when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
            }
            else -> null
        }
    }
}
