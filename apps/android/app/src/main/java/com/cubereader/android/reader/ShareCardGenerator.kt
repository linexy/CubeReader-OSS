package com.cubereader.android.reader

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object ShareCardGenerator {
    private const val WIDTH = 1080
    private const val MAX_HEIGHT = 2400
    private const val PADDING_X = 84f
    private const val PAPER_COLOR = "#ecebe5"
    private const val QUOTE_MARK_COLOR = "#c9c6bc"
    private const val INK_COLOR = "#272b32"
    private const val MUTED_COLOR = "#6f747c"
    private const val LINE_COLOR = "#d5d2c8"

    fun paginateQuote(quote: String, maxCharsPerCard: Int = 340): List<String> {
        val cleaned = quote.trim()
        if (cleaned.length <= maxCharsPerCard) return listOf(cleaned)
        val pages = mutableListOf<String>()
        var cursor = 0
        while (cursor < cleaned.length) {
            val remaining = cleaned.length - cursor
            if (remaining <= maxCharsPerCard) {
                pages.add(cleaned.substring(cursor).trim())
                break
            }
            val candidateEnd = cursor + maxCharsPerCard
            val breakAt = cleaned.lastIndexOfAny(charArrayOf('。', '！', '？', '\n', '；', '.', '!', '?'), candidateEnd)
            val end = if (breakAt > cursor + maxCharsPerCard / 2) breakAt + 1 else candidateEnd
            pages.add(cleaned.substring(cursor, end).trim())
            cursor = end
        }
        return pages.filter { it.isNotEmpty() }
    }

    fun renderCard(
        quote: String,
        bookTitle: String,
        bookAuthor: String?,
        dateMillis: Long,
        coverBitmap: Bitmap?,
        pageIndex: Int = 0,
        totalPages: Int = 1
    ): Bitmap {
        val contentWidth = (WIDTH - PADDING_X * 2).toInt()
        val quotePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(INK_COLOR)
            textSize = 48f
            typeface = Typeface.SERIF
        }
        val quoteLayout = StaticLayout.Builder.obtain(quote, 0, quote.length, quotePaint, contentWidth)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(22f, 1.0f)
            .build()

        val footerHeight = 260f
        val topSectionHeight = 170f
        val bottomQuoteSpace = 110f
        val totalHeight = (topSectionHeight + quoteLayout.height + bottomQuoteSpace + footerHeight + 90f)
            .toInt()
            .coerceIn(720, MAX_HEIGHT)

        val bitmap = Bitmap.createBitmap(WIDTH, totalHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.parseColor(PAPER_COLOR))

        // Opening quotation mark
        val markPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(QUOTE_MARK_COLOR)
            textSize = 132f
            typeface = Typeface.SERIF
        }
        canvas.drawText("“", PADDING_X - 10f, 152f, markPaint)

        // Quote body
        canvas.save()
        canvas.translate(PADDING_X, topSectionHeight)
        quoteLayout.draw(canvas)
        canvas.restore()

        // Closing quotation mark
        val closingY = topSectionHeight + quoteLayout.height + 92f
        val closingWidth = markPaint.measureText("”")
        canvas.drawText("”", WIDTH - PADDING_X - closingWidth + 10f, closingY, markPaint)

        // Divider line
        val dividerY = totalHeight - footerHeight - 36f
        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(LINE_COLOR)
            strokeWidth = 2f
        }
        canvas.drawLine(PADDING_X, dividerY, WIDTH - PADDING_X, dividerY, linePaint)

        // Cover on bottom-right (7:10 ratio)
        val coverW = 132f
        val coverH = 188f
        val coverLeft = WIDTH - PADDING_X - coverW
        val coverTop = dividerY + 38f
        val coverRect = RectF(coverLeft, coverTop, coverLeft + coverW, coverTop + coverH)
        if (coverBitmap != null) {
            canvas.drawBitmap(coverBitmap, Rect(0, 0, coverBitmap.width, coverBitmap.height), coverRect, Paint(Paint.FILTER_BITMAP_FLAG))
            val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.5f
                color = Color.argb(30, 0, 0, 0)
            }
            canvas.drawRect(coverRect, border)
        } else {
            val placeholderBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#dcd9ce") }
            canvas.drawRect(coverRect, placeholderBg)
            val placeholderText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.parseColor(INK_COLOR)
                textSize = 20f
                typeface = Typeface.SERIF
            }
            val miniLayout = StaticLayout.Builder.obtain(bookTitle.take(20), 0, bookTitle.take(20).length, placeholderText, (coverW - 18f).toInt())
                .setMaxLines(4)
                .build()
            canvas.save()
            canvas.translate(coverLeft + 9f, coverTop + 20f)
            miniLayout.draw(canvas)
            canvas.restore()
        }

        // Metadata on bottom-left
        val metaMaxWidth = (coverLeft - PADDING_X - 32f).toInt().coerceAtLeast(300)
        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(INK_COLOR)
            textSize = if (bookTitle.length > 26) 32f else 38f
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
        }
        val titleLayout = StaticLayout.Builder.obtain(bookTitle, 0, bookTitle.length, titlePaint, metaMaxWidth)
            .setMaxLines(2)
            .build()
        canvas.save()
        canvas.translate(PADDING_X, coverTop + 12f)
        titleLayout.draw(canvas)
        canvas.restore()

        val metaPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(MUTED_COLOR)
            textSize = 28f
            typeface = Typeface.SANS_SERIF
        }
        val dateStr = SimpleDateFormat("yyyy.MM.dd", Locale.getDefault()).format(Date(dateMillis))
        val pageBadge = if (totalPages > 1) "  ·  ${pageIndex + 1}/$totalPages" else ""
        val subtitleY = coverTop + 24f + titleLayout.height + 30f
        if (!bookAuthor.isNullOrBlank()) {
            canvas.drawText(bookAuthor.take(28), PADDING_X, subtitleY, metaPaint)
            canvas.drawText("$dateStr$pageBadge · CubeReader", PADDING_X, subtitleY + 42f, metaPaint)
        } else {
            canvas.drawText("$dateStr$pageBadge · CubeReader", PADDING_X, subtitleY, metaPaint)
        }

        return bitmap
    }

    fun saveToGallery(context: Context, bitmap: Bitmap, fileName: String): Boolean {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "$fileName.png")
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/CubeReader")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val resolver = context.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
        return try {
            resolver.openOutputStream(uri)?.use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            } ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            true
        } catch (_: Exception) {
            resolver.delete(uri, null, null)
            false
        }
    }

    fun shareBitmap(context: Context, bitmap: Bitmap, fileName: String) {
        val dir = File(context.cacheDir, "share_cards").apply { mkdirs() }
        val file = File(dir, "$fileName.png")
        FileOutputStream(file).use { out -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, out) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享书摘"))
    }
}
