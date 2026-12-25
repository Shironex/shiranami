package expo.modules.youtubeaudio

import java.io.Closeable
import java.io.IOException
import java.io.InputStream

/** A link to a video's audio, as yt-dlp resolved it. Times are Unix seconds, 0 when unknown. */
internal class Link(
  val url: String,
  /** Headers the audio host expects next to the url. */
  val headers: Map<String, String>,
  /** Before this the url answers 403: YouTube waits for as long as an ad would take. */
  val availableAt: Long,
  val expiresAt: Long,
  val ext: String,
  /** YouTube's number for the format, such as 140 (m4a) or 251 (Opus). */
  val itag: String,
  /** Whether QuickJS had to solve a challenge for it. */
  val solved: Boolean
)

/** What the audio host sent back for a range. */
internal class Answer(
  val status: Int,
  val contentRange: String?,
  val body: InputStream
) : Closeable by body

/** YouTube turned the link down. */
private class Refused(val link: Link) : Exception()

/**
 * One video's audio, readable from any position for as long as needed. Links
 * expire after some hours and YouTube now and then refuses one it just handed
 * out; both are replaced here, in the same format, so bytes read before and
 * after belong to one file.
 *
 * Saving and streaming both read through this. Several threads may.
 */
internal class AudioSource(
  private val resolve: (itag: String?, solve: Boolean) -> Link,
  private val open: (link: Link, first: Long, last: Long) -> Answer,
  /** The format and size of a half finished save, to continue the same file. */
  itag: String? = null,
  total: Long = 0,
  private val now: () -> Long = { System.currentTimeMillis() / 1000 },
  private val retryMs: Long = 1000
) {
  @Volatile
  var itag: String? = itag
    private set

  /** The whole file in bytes; 0 until the first answer. */
  @Volatile
  var total: Long = total
    private set

  @Volatile
  var ext: String = "m4a"
    private set

  private var link: Link? = null
  /** Whether the wait before [link] opens is over. */
  private var waited = false

  /**
   * Reads up to [limit] bytes from [from] and hands them to [sink] in order.
   * Returns how many; fewer than asked for only at the end of the file. A break
   * goes on from where it was, a few times, before it counts as a [Failure].
   */
  fun read(from: Long, limit: Long, stop: Stop, sink: (ByteArray, Int) -> Unit): Long {
    var done = 0L
    var refused = 0
    var broken = 0
    while (done < limit && (total == 0L || from + done < total)) {
      stop.check()
      val before = done
      try {
        readRange(currentLink(stop), from + done, limit - done, stop) { bytes, count ->
          sink(bytes, count)
          done += count
        }
        if (done == before) throw IOException("an empty answer")
      } catch (error: Refused) {
        refused = if (done > before) 1 else refused + 1
        if (refused > MAX_REFUSED) throw Failure("failed", "YouTube refused every link")
        replace(error.link)
        continue
      } catch (error: IOException) {
        // Cancelling closes the connection, which also ends up here.
        stop.check()
        broken = if (done > before) 1 else broken + 1
        if (broken > MAX_BROKEN) throw Failure("network", error.message ?: "the connection broke")
        stop.sleep(retryMs shl (broken - 1))
        continue
      }
      refused = 0
      broken = 0
    }
    return done
  }

  private fun readRange(link: Link, first: Long, size: Long, stop: Stop, sink: (ByteArray, Int) -> Unit) {
    val end = if (total > 0) minOf(first + size, total) else first + size
    open(link, first, end - 1).use { answer ->
      when (answer.status) {
        206 -> checkRange(answer.contentRange, first)
        401, 403, 404, 410 -> throw Refused(link)
        429 -> throw Failure("rate_limited", "the audio host answered 429")
        in 500..599 -> throw IOException("the audio host answered ${answer.status}")
        else -> throw Failure("failed", "the audio host answered ${answer.status} to a range")
      }
      val buffer = ByteArray(BUFFER_BYTES)
      var left = minOf(end, total) - first
      while (left > 0) {
        stop.check()
        val count = answer.body.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
        if (count < 0) return
        sink(buffer, count)
        left -= count
      }
    }
  }

  /** Learns the size from `bytes 0-99/1234`, and refuses bytes of another file or place. */
  @Synchronized
  private fun checkRange(header: String?, first: Long) {
    val match = header?.let { CONTENT_RANGE.matchEntire(it.trim()) }
    val size = match?.groupValues?.get(2)?.toLongOrNull() ?: 0
    if (match == null || size <= 0 || match.groupValues[1].toLongOrNull() != first) {
      throw Failure("failed", "an unusable range answer: $header")
    }
    if (total > 0 && size != total) throw Failure(CHANGED, "the file is now $size bytes, not $total")
    total = size
  }

  /** Threads that need a new link at the same time wait for one and share it. */
  @Synchronized
  private fun currentLink(stop: Stop): Link {
    val known = link?.takeIf { it.expiresAt == 0L || now() < it.expiresAt - EXPIRY_MARGIN_SECONDS }
    val current = known ?: use(resolve(itag, false))
    // Once per link, and with a limit: a phone clock that runs behind must not stall it.
    // A stop leaves the link for the next reader, which waits out the rest.
    if (!waited) {
      val wait = (current.availableAt - now()).coerceAtMost(MAX_WAIT_SECONDS)
      if (wait > 0) stop.sleep(wait * 1000)
      waited = true
    }
    return current
  }

  /** YouTube's quick route gave the refused link, so the next one comes through QuickJS. */
  @Synchronized
  private fun replace(refused: Link) {
    if (link === refused) use(resolve(itag, true))
  }

  private fun use(next: Link): Link {
    if (itag != null && next.itag != itag) throw Failure(CHANGED, "got format ${next.itag}, not $itag")
    itag = next.itag
    ext = next.ext.takeIf { Regex("[a-z0-9]{1,5}").matches(it) } ?: "m4a"
    link = next
    waited = false
    return next
  }

  companion object {
    /** The file on YouTube is not the one a half finished save has. Never shown. */
    const val CHANGED = "changed"

    private const val MAX_REFUSED = 2
    private const val MAX_BROKEN = 4
    private const val MAX_WAIT_SECONDS = 15L
    private const val EXPIRY_MARGIN_SECONDS = 60L
    private const val BUFFER_BYTES = 64 * 1024
    private val CONTENT_RANGE = Regex("""bytes (\d+)-\d+/(\d+)""")
  }
}
