package com.cubereader.android.data.remote

import com.cubereader.android.data.local.ConnectionConfig
import com.cubereader.android.model.ApiDataEnvelope
import com.cubereader.android.model.ApiErrorEnvelope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.cubereader.android.model.MobilePosition
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.ConnectionPool
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(
    val code: String,
    val status: Int,
    override val message: String,
    val syncEpoch: String? = null
) : IOException(message)

class ConnectionException(
    override val message: String = "暂时无法连接服务器，已保存的书架仍可查看",
    cause: Throwable? = null
) : IOException(message, cause)

data class ApiResponse<T>(
    val data: T,
    val syncEpoch: String?,
    val status: Int
)

class CubeReaderApiClient(
    val okHttpClient: OkHttpClient = defaultClient()
) {
    val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = true
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    private fun buildUrl(baseUrl: String, path: String, query: Map<String, String> = emptyMap()): String {
        val cleanBase = baseUrl.trimEnd('/')
        if (cleanBase.isEmpty()) throw ConnectionException("请先配置服务器地址")
        val httpUrl = "$cleanBase$path".toHttpUrlOrNull()
            ?: throw ConnectionException("服务器地址格式无效：$baseUrl")
        if (query.isEmpty()) return httpUrl.toString()
        val builder = httpUrl.newBuilder()
        query.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        return builder.build().toString()
    }

    private fun Request.Builder.withHeaders(cfg: ConnectionConfig, syncEpoch: String? = null): Request.Builder {
        header("X-CubeReader-Client", "android")
        if (!cfg.authToken.isNullOrBlank()) {
            header("Authorization", "Bearer ${cfg.authToken}")
        }
        if (!syncEpoch.isNullOrBlank()) {
            header("X-Sync-Epoch", syncEpoch)
        }
        return this
    }

    private suspend fun <T> executeJson(
        request: Request,
        serializer: KSerializer<T>,
        client: OkHttpClient = okHttpClient
    ): ApiResponse<T> = withContext(Dispatchers.IO) {
        val response = try {
            client.newCall(request).execute()
        } catch (firstError: IOException) {
            val isStaleSocket = firstError is java.io.EOFException ||
                firstError.message?.contains("unexpected end of stream", ignoreCase = true) == true
            if (isStaleSocket) {
                client.connectionPool.evictAll()
                try {
                    client.newCall(request.newBuilder().header("Connection", "close").build()).execute()
                } catch (retryError: IOException) {
                    throw ConnectionException("无法连接服务器：${retryError.message ?: "网络异常"}", retryError)
                }
            } else {
                throw ConnectionException("无法连接服务器：${firstError.message ?: "网络异常"}", firstError)
            }
        }
        response.use { res ->
            val epoch = res.header("X-Sync-Epoch")
            val bodyStr = res.body?.string().orEmpty()
            if (!res.isSuccessful) {
                val parsedErr = runCatching {
                    json.decodeFromString(ApiErrorEnvelope.serializer(), bodyStr)
                }.getOrNull()
                if (parsedErr != null) {
                    throw ApiException(
                        code = parsedErr.error.code,
                        status = res.code,
                        message = parsedErr.error.message,
                        syncEpoch = epoch
                    )
                }
                throw ApiException(
                    code = "INTERNAL_ERROR",
                    status = res.code,
                    message = "服务器返回错误 (${res.code})",
                    syncEpoch = epoch
                )
            }
            val envelope = json.decodeFromString(ApiDataEnvelope.serializer(serializer), bodyStr)
            ApiResponse(envelope.data, epoch, res.code)
        }
    }

    suspend fun exchangeProgress(cfg: ConnectionConfig, sha256: String?, position: MobilePosition?): MobilePosition? {
        val payload = if (sha256 == null) "null" else buildJsonObject {
            put("sha256", sha256)
            put("position", json.encodeToJsonElement(position))
        }.toString()
        val req = Request.Builder().url(buildUrl(cfg.serverUrl, "/api/v1/progress"))
            .post(payload.toRequestBody(jsonMediaType)).withHeaders(cfg).build()
        return executeJson(req, MobilePosition.serializer().nullable).data
    }

    companion object {
        fun sanitizeUploadFilename(raw: String): String {
            val base = raw.trim().substringAfterLast('/').substringAfterLast('\\')
                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                .trim('_')
            val withoutExt = base.removeSuffix(".epub").removeSuffix(".EPUB").take(64).ifBlank { "book" }
            return "$withoutExt.epub"
        }

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectionPool(ConnectionPool(5, 3, TimeUnit.SECONDS))
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}
