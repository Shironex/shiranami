package expo.modules.youtubeaudio

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream

/** A file on YouTube's audio host, with the ways it lets a phone down. */
internal class FakeHost(var data: ByteArray, var itag: String = "140") {
  /** What the next requests do instead of answering: an HTTP status, or an exception. */
  val trouble = ArrayDeque<Any>()
  /** Ends the next answers after this many bytes. */
  val cutAt = ArrayDeque<Int>()
  val requests = mutableListOf<LongRange>()
  val resolves = mutableListOf<Pair<String?, Boolean>>()
  var availableAt = 0L
  var expiresAt = 0L
  var beforeRead: () -> Unit = {}

  fun resolve(itag: String?, solve: Boolean): Link {
    resolves += itag to solve
    return Link("https://x.googlevideo.com/${resolves.size}", emptyMap(), availableAt, expiresAt, "m4a", this.itag, solve)
  }

  fun open(@Suppress("UNUSED_PARAMETER") link: Link, first: Long, last: Long): Answer {
    requests += first..last
    when (val next = trouble.removeFirstOrNull()) {
      is Exception -> throw next
      is Int -> return Answer(next, null, ByteArrayInputStream(ByteArray(0)))
    }
    if (first >= data.size) return Answer(416, "bytes */${data.size}", ByteArrayInputStream(ByteArray(0)))
    val end = minOf(last + 1, data.size.toLong()).toInt()
    val cut = cutAt.removeFirstOrNull()
    return Answer(206, "bytes $first-${end - 1}/${data.size}", Body(data.copyOfRange(first.toInt(), end), cut))
  }

  private inner class Body(bytes: ByteArray, private val cut: Int?) : InputStream() {
    private val inner = ByteArrayInputStream(bytes)
    private var given = 0

    override fun read(): Int = throw UnsupportedOperationException()

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      beforeRead()
      if (cut != null && given >= cut) throw IOException("connection reset")
      val count = inner.read(buffer, offset, minOf(length, (cut ?: Int.MAX_VALUE) - given))
      if (count > 0) given += count
      return count
    }
  }

  fun source(itag: String? = null, total: Long = 0, now: () -> Long = { 1000 }) =
    AudioSource(::resolve, ::open, itag, total, now)
}

internal fun bytes(size: Int) = ByteArray(size) { (it * 31 + it / 251).toByte() }

internal fun AudioSource.all(from: Long = 0, limit: Long = Long.MAX_VALUE / 2, stop: Stop = Stop()): ByteArray {
  val out = java.io.ByteArrayOutputStream()
  read(from, limit, stop) { bytes, count -> out.write(bytes, 0, count) }
  return out.toByteArray()
}
