package com.cubereader.android.audio

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.cubereader.android.data.local.BookEntity
import com.cubereader.android.data.local.CubeReaderDatabase
import com.cubereader.android.data.local.FileStorageManager
import com.cubereader.android.data.local.ListeningPositionEntity
import com.cubereader.android.model.ReaderTtsChapter
import com.cubereader.android.model.ReaderTtsChapterInfo
import com.cubereader.android.model.TtsVoiceInfoDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class TtsUiState(
    val active: Boolean = false,
    val bookId: String? = null,
    val bookTitle: String = "",
    val bookAuthor: String? = null,
    val bookSha256: String = "",
    val chapters: List<ReaderTtsChapterInfo> = emptyList(),
    val currentChapterIndex: Int = 0,
    val currentChapterTitle: String = "",
    val currentSentenceIndex: Int = 0,
    val totalSentencesInChapter: Int = 0,
    val currentSentenceText: String = "",
    val currentSentenceCfi: String? = null,
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val voice: String = "",
    val availableVoices: List<TtsVoiceInfoDto> = emptyList(),
    val rate: Float = 1.0f,
    val sleepTimerEndMs: Long? = null,
    val sleepEndOfChapter: Boolean = false,
    val error: String? = null
) {
    val chapterProgress: Float
        get() = if (totalSentencesInChapter <= 0) 0f
        else ((currentSentenceIndex + 1).toFloat() / totalSentencesInChapter).coerceIn(0f, 1f)
}

class TtsPlaybackManager(
    private val context: Context,
    private val db: CubeReaderDatabase,
    private val storage: FileStorageManager
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val speech by lazy { LocalSpeech(context) }
    private var controller: MediaController? = null
    private var chapterLoader: (suspend (Int) -> ReaderTtsChapter?)? = null
    private val chapterCache = ConcurrentHashMap<Int, ReaderTtsChapter>()
    private val inflightSynth = ConcurrentHashMap<String, kotlinx.coroutines.Deferred<File>>()

    private var playbackJob: Job? = null
    private var sleepTimerJob: Job? = null

    private val _state = MutableStateFlow(TtsUiState())
    val state: StateFlow<TtsUiState> = _state.asStateFlow()

    private val playerListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            _state.update { it.copy(isPlaying = isPlaying) }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            when (playbackState) {
                Player.STATE_BUFFERING -> _state.update { it.copy(isBuffering = true) }
                Player.STATE_READY -> _state.update { it.copy(isBuffering = false) }
                Player.STATE_ENDED -> {
                    val snap = _state.value
                    if (snap.active) {
                        scope.launch { advanceNextSentence() }
                    }
                }
                else -> Unit
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            _state.update {
                it.copy(
                    isPlaying = false,
                    isBuffering = false,
                    error = "音频播放失败：${error.message ?: "请重试"}"
                )
            }
        }
    }

    private suspend fun ensureController(): MediaController {
        controller?.takeIf { it.isConnected }?.let { return it }
        val token = SessionToken(context, ComponentName(context, TtsPlaybackService::class.java))
        val future = MediaController.Builder(context, token).buildAsync()
        val created = suspendCancellableCoroutine<MediaController> { cont ->
            future.addListener({
                try {
                    cont.resume(future.get())
                } catch (e: Exception) {
                    cont.resumeWithException(e)
                }
            }, context.mainExecutor)
        }
        created.addListener(playerListener)
        controller = created
        return created
    }

    fun attachChapterLoader(loader: suspend (Int) -> ReaderTtsChapter?) {
        chapterLoader = loader
    }

    suspend fun startListening(
        book: BookEntity,
        chapters: List<ReaderTtsChapterInfo>,
        startChapterIndex: Int,
        startSentenceIndex: Int,
        loader: suspend (Int) -> ReaderTtsChapter?
    ) {
        chapterLoader = loader
        chapterCache.clear()
        val saved = withContext(Dispatchers.IO) { db.listeningPositionDao().getByBook(book.id) }
        val useSaved = saved != null && saved.bookSha256 == book.sha256 && startChapterIndex < 0
        val targetChapter = if (useSaved) saved!!.chapterIndex else startChapterIndex.coerceAtLeast(0)
        val targetSentence = if (useSaved) saved!!.sentenceIndex else startSentenceIndex.coerceAtLeast(0)
        val voice = saved?.voice ?: _state.value.voice
        val rate = saved?.rate ?: _state.value.rate

        val voices = try {
            speech.voices()
        } catch (error: IllegalStateException) {
            _state.update { it.copy(error = error.message) }
            return
        }
        val selected = voices.firstOrNull { it.id == voice } ?: voices.first()

        _state.value = TtsUiState(
            active = true,
            bookId = book.id,
            bookTitle = book.title,
            bookAuthor = book.author,
            bookSha256 = book.sha256,
            chapters = chapters,
            currentChapterIndex = targetChapter,
            currentSentenceIndex = targetSentence,
            voice = selected.id,
            availableVoices = voices,
            rate = rate,
            isBuffering = true,
            error = null
        )

        playPosition(targetChapter, targetSentence)
    }

    fun togglePlayPause() {
        val ctrl = controller
        val snap = _state.value
        if (!snap.active) return
        if (ctrl != null && ctrl.isConnected && ctrl.mediaItemCount > 0) {
            if (ctrl.isPlaying) {
                ctrl.pause()
            } else {
                ctrl.play()
            }
        } else {
            playPosition(snap.currentChapterIndex, snap.currentSentenceIndex)
        }
    }

    fun seekBySeconds(deltaSeconds: Int) {
        val ctrl = controller ?: return
        if (!ctrl.isConnected) return
        val duration = ctrl.duration.takeIf { it > 0 } ?: return
        val next = (ctrl.currentPosition + deltaSeconds * 1000L).coerceIn(0L, duration)
        ctrl.seekTo(next)
    }

    fun previousSentence() {
        val snap = _state.value
        if (!snap.active) return
        if (snap.currentSentenceIndex > 0) {
            playPosition(snap.currentChapterIndex, snap.currentSentenceIndex - 1)
        } else {
            previousChapter()
        }
    }

    fun nextSentence() {
        val snap = _state.value
        if (!snap.active) return
        scope.launch { advanceNextSentence() }
    }

    fun selectChapter(chapterIndex: Int) {
        val snap = _state.value
        if (!snap.active) return
        playPosition(chapterIndex, 0)
    }

    fun previousChapter() {
        val snap = _state.value
        val pos = snap.chapters.indexOfFirst { it.index == snap.currentChapterIndex }
        if (pos > 0) {
            playPosition(snap.chapters[pos - 1].index, 0)
        }
    }

    fun nextChapter() {
        val snap = _state.value
        val pos = snap.chapters.indexOfFirst { it.index == snap.currentChapterIndex }
        if (pos >= 0 && pos + 1 < snap.chapters.size) {
            playPosition(snap.chapters[pos + 1].index, 0)
        }
    }

    fun setVoice(voiceId: String) {
        val snap = _state.value
        if (snap.voice == voiceId) return
        _state.update { it.copy(voice = voiceId, error = null) }
        if (snap.active) {
            playPosition(snap.currentChapterIndex, snap.currentSentenceIndex)
        }
    }

    fun setRate(rate: Float) {
        val clamped = rate.coerceIn(0.5f, 2.5f)
        _state.update { it.copy(rate = clamped) }
        controller?.takeIf { it.isConnected }?.setPlaybackParameters(PlaybackParameters(clamped))
        persistListeningPosition()
    }

    fun setSleepTimerMinutes(minutes: Int?) {
        sleepTimerJob?.cancel()
        if (minutes == null) {
            _state.update { it.copy(sleepTimerEndMs = null, sleepEndOfChapter = false) }
            return
        }
        if (minutes == -1) {
            _state.update { it.copy(sleepTimerEndMs = null, sleepEndOfChapter = true) }
            return
        }
        val endMs = System.currentTimeMillis() + minutes * 60_000L
        _state.update { it.copy(sleepTimerEndMs = endMs, sleepEndOfChapter = false) }
        sleepTimerJob = scope.launch {
            delay(minutes * 60_000L)
            controller?.pause()
            _state.update { it.copy(sleepTimerEndMs = null, isPlaying = false) }
        }
    }

    fun stopAndRelease() {
        playbackJob?.cancel()
        sleepTimerJob?.cancel()
        controller?.takeIf { it.isConnected }?.stop()
        controller?.takeIf { it.isConnected }?.clearMediaItems()
        val snap = _state.value
        persistListeningPosition()
        _state.value = TtsUiState(voice = snap.voice, rate = snap.rate, availableVoices = snap.availableVoices)
    }

    private fun playPosition(chapterIndex: Int, sentenceIndex: Int) {
        playbackJob?.cancel()
        playbackJob = scope.launch {
            _state.update { it.copy(isBuffering = true, error = null) }
            try {
                val chapter = resolveNonEmptyChapter(chapterIndex)
                if (chapter == null) {
                    _state.update {
                        it.copy(isPlaying = false, isBuffering = false, error = "已到达全书末尾")
                    }
                    return@launch
                }
                val safeIdx = sentenceIndex.coerceIn(0, (chapter.sentences.size - 1).coerceAtLeast(0))
                val sentence = chapter.sentences[safeIdx]

                _state.update {
                    it.copy(
                        currentChapterIndex = chapter.index,
                        currentChapterTitle = chapter.title,
                        currentSentenceIndex = safeIdx,
                        totalSentencesInChapter = chapter.sentences.size,
                        currentSentenceText = sentence.text,
                        currentSentenceCfi = sentence.cfi,
                        isBuffering = true,
                        error = null
                    )
                }
                persistListeningPosition()

                // Prefetch next 2 sentences in background
                prefetchUpcoming(chapter, safeIdx)

                val wavFile = fetchOrSynthesize(sentence.text)
                val ctrl = ensureController()
                val snap = _state.value
                val metadata = MediaMetadata.Builder()
                    .setTitle(snap.bookTitle)
                    .setArtist(snap.bookAuthor ?: "CubeReader")
                    .setSubtitle(chapter.title)
                    .build()
                val mediaItem = MediaItem.Builder()
                    .setUri(Uri.fromFile(wavFile))
                    .setMediaMetadata(metadata)
                    .build()

                ctrl.setMediaItem(mediaItem)
                ctrl.setPlaybackParameters(PlaybackParameters(snap.rate))
                ctrl.prepare()
                ctrl.play()
                _state.update { it.copy(isBuffering = false, isPlaying = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        isPlaying = false,
                        isBuffering = false,
                        error = e.message ?: "本机语音合成失败，请检查离线语音包"
                    )
                }
            }
        }
    }

    private suspend fun advanceNextSentence() {
        val snap = _state.value
        val chapter = chapterCache[snap.currentChapterIndex] ?: resolveNonEmptyChapter(snap.currentChapterIndex)
        if (chapter == null) {
            _state.update { it.copy(isPlaying = false) }
            return
        }
        val nextSentence = snap.currentSentenceIndex + 1
        if (nextSentence < chapter.sentences.size) {
            playPosition(chapter.index, nextSentence)
        } else {
            if (snap.sleepEndOfChapter) {
                _state.update { it.copy(isPlaying = false, sleepEndOfChapter = false) }
                return
            }
            val pos = snap.chapters.indexOfFirst { it.index == chapter.index }
            if (pos >= 0 && pos + 1 < snap.chapters.size) {
                playPosition(snap.chapters[pos + 1].index, 0)
            } else {
                _state.update { it.copy(isPlaying = false, error = "全书朗读已完成") }
            }
        }
    }

    private suspend fun resolveNonEmptyChapter(startChapterIndex: Int): ReaderTtsChapter? {
        val chapters = _state.value.chapters
        val startPos = chapters.indexOfFirst { it.index == startChapterIndex }.let { if (it < 0) 0 else it }
        for (i in startPos until chapters.size) {
            val info = chapters[i]
            val cached = chapterCache[info.index]
            if (cached != null && cached.sentences.isNotEmpty()) return cached
            val loaded = chapterLoader?.invoke(info.index) ?: continue
            chapterCache[info.index] = loaded
            if (loaded.sentences.isNotEmpty()) return loaded
        }
        return null
    }

    private fun prefetchUpcoming(chapter: ReaderTtsChapter, currentIndex: Int) {
        val end = minOf(chapter.sentences.size, currentIndex + 3)
        for (idx in (currentIndex + 1) until end) {
            val text = chapter.sentences[idx].text
            scope.launch(Dispatchers.IO) {
                runCatching { fetchOrSynthesize(text) }
            }
        }
    }

    private suspend fun fetchOrSynthesize(text: String): File = withContext(Dispatchers.IO) {
        val snap = _state.value
        val bookId = snap.bookId ?: throw IllegalStateException("未选择听书书籍")
        val cacheKey = FileStorageManager.sha256OfBytes("${snap.bookSha256}|${snap.voice}|$text".toByteArray())
        val cached = storage.ttsAudioFile(cacheKey)
        if (cached.exists() && cached.length() > 44) {
            cached.setLastModified(System.currentTimeMillis())
            return@withContext cached
        }
        val deferred = inflightSynth.computeIfAbsent(cacheKey) {
            scope.async(Dispatchers.IO) {
                val tmp = storage.createTempFile("tts_", ".wav")
                try {
                    speech.render(text, snap.voice, tmp)
                    java.nio.file.Files.move(tmp.toPath(), cached.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
                } finally {
                    tmp.delete()
                }
                storage.pruneTtsCache()
                cached
            }
        }
        try {
            deferred.await()
        } finally {
            inflightSynth.remove(cacheKey, deferred)
        }
    }

    private fun persistListeningPosition() {
        val snap = _state.value
        val bookId = snap.bookId ?: return
        scope.launch(Dispatchers.IO) {
            db.listeningPositionDao().upsert(
                ListeningPositionEntity(
                    bookId = bookId,
                    bookSha256 = snap.bookSha256,
                    chapterIndex = snap.currentChapterIndex,
                    sentenceIndex = snap.currentSentenceIndex,
                    voice = snap.voice,
                    rate = snap.rate,
                    updatedAt = System.currentTimeMillis()
                )
            )
        }
    }
}
