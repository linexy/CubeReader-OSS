package com.cubereader.android.audio

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.cubereader.android.model.TtsVoiceInfoDto
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

internal class LocalSpeech(context: Context) {
    private val ready = CompletableDeferred<Int>()
    private val pending = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
    private val queue = Mutex()
    private val engine = TextToSpeech(context.applicationContext) { ready.complete(it) }.apply {
        setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) {}
            override fun onDone(id: String) { pending.remove(id)?.complete(Unit) }
            @Deprecated("Android callback")
            override fun onError(id: String) {
                pending.remove(id)?.completeExceptionally(IllegalStateException("离线语音合成失败"))
            }
        })
    }

    suspend fun voices(): List<TtsVoiceInfoDto> {
        check(ready.await() == TextToSpeech.SUCCESS) { "请在系统设置中安装并启用离线文字转语音引擎" }
        val result = engine.voices.orEmpty().filter {
            !it.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
        }.sortedWith(compareBy({ it.locale.language != Locale.getDefault().language }, { it.name }))
        check(result.isNotEmpty()) { "请在系统文字转语音设置中下载离线语音包" }
        return result.map { TtsVoiceInfoDto(it.name, it.name, it.locale.displayName) }
    }

    suspend fun render(text: String, voice: String, file: File) {
        val id = UUID.randomUUID().toString()
        val done = CompletableDeferred<Unit>()
        pending[id] = done
        try {
            queue.withLock {
                val selected = engine.voices.firstOrNull { it.name == voice && !it.isNetworkConnectionRequired }
                    ?: error("所选离线语音不可用")
                check(engine.setVoice(selected) == TextToSpeech.SUCCESS &&
                    engine.synthesizeToFile(text, Bundle(), file, id) == TextToSpeech.SUCCESS) { "无法使用本机语音朗读" }
            }
            withTimeout(60000) { done.await() }
        } finally {
            pending.remove(id)
        }
    }
}
