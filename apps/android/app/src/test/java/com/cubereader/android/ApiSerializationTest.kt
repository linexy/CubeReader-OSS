package com.cubereader.android

import com.cubereader.android.model.ApiDataEnvelope
import com.cubereader.android.model.ApiErrorEnvelope
import com.cubereader.android.model.BootstrapResponseDto
import com.cubereader.android.model.DeviceTokenLoginResponseDto
import com.cubereader.android.model.SyncResponseDto
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiSerializationTest {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = true
    }

    @Test
    fun decodesDeviceTokenLoginResponse() {
        val raw = """
            {
              "data": {
                "enabled": true,
                "authenticated": true,
                "token": "cr_abc123",
                "tokenId": "11111111-1111-4111-8111-111111111111",
                "expiresAt": 1900000000000
              }
            }
        """.trimIndent()
        val parsed = json.decodeFromString(
            ApiDataEnvelope.serializer(DeviceTokenLoginResponseDto.serializer()),
            raw
        )
        assertTrue(parsed.data.authenticated)
        assertEquals("cr_abc123", parsed.data.token)
    }

    @Test
    fun decodesBootstrapAndSyncResponses() {
        val bootRaw = """
            {
              "data": {
                "protocolVersion": 1,
                "syncEpoch": "22222222-2222-4222-8222-222222222222",
                "serverHeadSeq": 5,
                "books": [],
                "readingStates": [],
                "annotations": [],
                "recoveryItems": []
              }
            }
        """.trimIndent()
        val boot = json.decodeFromString(
            ApiDataEnvelope.serializer(BootstrapResponseDto.serializer()),
            bootRaw
        ).data
        assertEquals(1, boot.protocolVersion)
        assertEquals(5L, boot.serverHeadSeq)

        val syncRaw = """
            {
              "data": {
                "protocolVersion": 1,
                "syncEpoch": "22222222-2222-4222-8222-222222222222",
                "mutationResults": [],
                "changes": [],
                "nextServerSeq": 5,
                "serverHeadSeq": 5,
                "hasMore": false
              }
            }
        """.trimIndent()
        val sync = json.decodeFromString(
            ApiDataEnvelope.serializer(SyncResponseDto.serializer()),
            syncRaw
        ).data
        assertFalse(sync.hasMore)
        assertEquals(5L, sync.nextServerSeq)
    }

    @Test
    fun decodesApiErrorEnvelope() {
        val raw = """{"error":{"code":"AUTH_REQUIRED","message":"请登录以连接书库","details":null}}"""
        val err = json.decodeFromString(ApiErrorEnvelope.serializer(), raw)
        assertEquals("AUTH_REQUIRED", err.error.code)
        assertEquals("请登录以连接书库", err.error.message)
    }
}
