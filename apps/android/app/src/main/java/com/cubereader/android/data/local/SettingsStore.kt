package com.cubereader.android.data.local

import android.content.Context
import android.os.Build
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.cubereader.android.model.ReaderPreferences
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID

private val Context.dataStore by preferencesDataStore(name = "cubereader_prefs")

data class ConnectionConfig(
    val serverUrl: String = "",
    val authToken: String? = null,
    val authEnabled: Boolean = true,
    val deviceId: String = "",
    val deviceName: String = Build.MODEL ?: "Android"
) {
    val isConfigured: Boolean get() = serverUrl.isNotBlank()
}

data class AndroidReaderOptions(
    val volumeKeyPageTurn: Boolean = true,
    val keepScreenOn: Boolean = true,
    val brightness: Float? = null // null = follow system, 0.05f..1.0f = override
)

class SettingsStore(private val context: Context) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val AUTH_TOKEN = stringPreferencesKey("auth_token")
        val AUTH_ENABLED = booleanPreferencesKey("auth_enabled")
        val DEVICE_ID = stringPreferencesKey("device_id")
        val DEVICE_NAME = stringPreferencesKey("device_name")
        val READER_PREFS = stringPreferencesKey("reader_prefs_json")
        val VOLUME_KEYS = booleanPreferencesKey("volume_key_page_turn")
        val KEEP_SCREEN_ON = booleanPreferencesKey("keep_screen_on")
        val BRIGHTNESS = floatPreferencesKey("reader_brightness")
    }

    val connectionConfig: Flow<ConnectionConfig> = context.dataStore.data.map { prefs ->
        ConnectionConfig(
            serverUrl = prefs[Keys.SERVER_URL].orEmpty(),
            authToken = prefs[Keys.AUTH_TOKEN],
            authEnabled = prefs[Keys.AUTH_ENABLED] ?: true,
            deviceId = prefs[Keys.DEVICE_ID].orEmpty(),
            deviceName = prefs[Keys.DEVICE_NAME] ?: (Build.MODEL ?: "Android")
        )
    }

    val readerPreferences: Flow<ReaderPreferences> = context.dataStore.data.map { prefs ->
        val raw = prefs[Keys.READER_PREFS]
        if (raw.isNullOrBlank()) ReaderPreferences()
        else runCatching { json.decodeFromString<ReaderPreferences>(raw) }.getOrDefault(ReaderPreferences())
    }

    val readerOptions: Flow<AndroidReaderOptions> = context.dataStore.data.map { prefs ->
        AndroidReaderOptions(
            volumeKeyPageTurn = prefs[Keys.VOLUME_KEYS] ?: true,
            keepScreenOn = prefs[Keys.KEEP_SCREEN_ON] ?: true,
            brightness = prefs[Keys.BRIGHTNESS]
        )
    }

    suspend fun ensureDeviceId(): String {
        val current = context.dataStore.data.first()[Keys.DEVICE_ID]
        if (!current.isNullOrBlank()) return current
        val created = UUID.randomUUID().toString()
        context.dataStore.edit { prefs ->
            if (prefs[Keys.DEVICE_ID].isNullOrBlank()) {
                prefs[Keys.DEVICE_ID] = created
            }
            if (prefs[Keys.DEVICE_NAME].isNullOrBlank()) {
                prefs[Keys.DEVICE_NAME] = Build.MODEL ?: "Android"
            }
        }
        return context.dataStore.data.first()[Keys.DEVICE_ID] ?: created
    }

    suspend fun getConnectionSnapshot(): ConnectionConfig {
        ensureDeviceId()
        return connectionConfig.first()
    }

    suspend fun saveServerAndToken(serverUrl: String, token: String?, authEnabled: Boolean) {
        val normalized = normalizeServerUrl(serverUrl)
        ensureDeviceId()
        context.dataStore.edit { prefs ->
            prefs[Keys.SERVER_URL] = normalized
            prefs[Keys.AUTH_ENABLED] = authEnabled
            if (token != null) prefs[Keys.AUTH_TOKEN] = token else prefs.remove(Keys.AUTH_TOKEN)
        }
    }

    suspend fun clearToken() {
        context.dataStore.edit { prefs ->
            prefs.remove(Keys.AUTH_TOKEN)
        }
    }

    suspend fun saveReaderPreferences(preferences: ReaderPreferences) {
        context.dataStore.edit { prefs ->
            prefs[Keys.READER_PREFS] = json.encodeToString(preferences)
        }
    }

    suspend fun setVolumeKeyPageTurn(enabled: Boolean) {
        context.dataStore.edit { prefs -> prefs[Keys.VOLUME_KEYS] = enabled }
    }

    suspend fun setKeepScreenOn(enabled: Boolean) {
        context.dataStore.edit { prefs -> prefs[Keys.KEEP_SCREEN_ON] = enabled }
    }

    suspend fun setBrightness(value: Float?) {
        context.dataStore.edit { prefs ->
            if (value == null) prefs.remove(Keys.BRIGHTNESS)
            else prefs[Keys.BRIGHTNESS] = value.coerceIn(0.05f, 1.0f)
        }
    }

    companion object {
        fun normalizeServerUrl(raw: String): String {
            val trimmed = raw.trim().trimEnd('/')
            if (trimmed.isEmpty()) return ""
            return if (trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true)
            ) trimmed else "https://$trimmed"
        }
    }
}
