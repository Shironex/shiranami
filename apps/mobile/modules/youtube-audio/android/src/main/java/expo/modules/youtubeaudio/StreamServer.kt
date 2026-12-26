package expo.modules.youtubeaudio

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Lets the player stream a video without saving it. The player only takes a
 * url, and a YouTube link alone is not enough: it needs headers and ranges, is
 * sometimes refused, and expires during a long mix. So the player gets a
 * loopback url that stays the same, and the bytes behind it come from an
 * [AudioSource], which deals with all of that.
 *
 * Only this app can use it: it listens on the loopback address, and the path
 * holds a random secret made for this run.
 */
internal class StreamServer(private val newSource: (videoId: String) -> AudioSource) {
  private class Opened(val source: AudioSource) {
    /** The start of the file, read before playback is promised. */
    @Volatile
    var start: ByteArray? = null
  }

  private val secret = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
  /**
   * One thread per connection and one that accepts them. Any app on the phone
   * can connect, and the secret is only known after reading, so there is a limit.
   */
  private val threads = ThreadPoolExecutor(0, MAX_CONNECTIONS + 1, 60, TimeUnit.SECONDS, SynchronousQueue()) {
    Thread(it, "youtube-stream").apply { isDaemon = true }
  }
  private var socket: ServerSocket? = null

  /** The last few videos, so a seek or a replay keeps its link. */
  private val opened = object : LinkedHashMap<String, Opened>(8, 0.75f, true) {
    override fun removeEldestEntry(eldest: Map.Entry<String, Opened>) = size > KEPT_SOURCES
  }

  /** Makes sure the video plays, then answers with the url to play it from. */
  fun open(videoId: String): String {
    startOf(opened(videoId), Stop())
    return "http://127.0.0.1:${port()}/$secret/$videoId"
  }

  private fun opened(videoId: String) = synchronized(opened) {
    opened.getOrPut(videoId) { Opened(newSource(videoId)) }
  }

  private fun startOf(video: Opened, stop: Stop): ByteArray =
    video.start ?: video.source.bytes(0, START_BYTES, stop).also { video.start = it }

  @Synchronized
  private fun port(): Int {
    socket?.takeUnless { it.isClosed }?.let { return it.localPort }
    val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    socket = server
    threads.execute {
      try {
        while (true) hand(server.accept())
      } catch (_: IOException) {
        server.close()
      }
    }
    return server.localPort
  }

  private fun hand(client: Socket) {
    try {
      threads.execute { client.use(::serve) }
    } catch (_: RejectedExecutionException) {
      // Too many at once. Closed right away rather than left waiting; the player asks again.
      runCatching { client.close() }
    }
  }

  private fun serve(client: Socket) {
    try {
      client.soTimeout = REQUEST_TIMEOUT_MS
      val out = client.getOutputStream()
      val request = readRequest(client) ?: return out.head("400 Bad Request")
      val videoId = request.videoId(secret) ?: return out.head("404 Not Found")
      val stop = Stop()
      stopOnHangUp(client, stop)
      send(opened(videoId), request, out, stop)
    } catch (_: IOException) {
      // The player hung up, as it does on every seek.
    } catch (_: Exception) {
      // YouTube gave no more bytes, or something unforeseen, which must not end the app.
      // Closing early makes the player ask again, and report an error when that keeps failing.
    }
  }

  /**
   * Ends the wait for YouTube's bytes once the player has closed the connection,
   * so that it frees its place. The player sends nothing after its request, so
   * the read only returns when the connection is gone.
   */
  private fun stopOnHangUp(client: Socket, stop: Stop) {
    client.soTimeout = 0
    val input = client.getInputStream()
    thread(isDaemon = true, name = "youtube-stream-watch") {
      runCatching { while (input.read() >= 0) Unit }
      stop.request()
    }
  }

  private fun send(video: Opened, request: Request, out: OutputStream, stop: Stop) {
    val start = startOf(video, stop)
    val source = video.source
    val total = source.total
    val from = request.from
    if (from >= total) return out.head("416 Range Not Satisfiable", "Content-Range: bytes */$total")
    // The smaller one first: a last byte of Long.MAX_VALUE has no next.
    val end = minOf(request.last ?: (total - 1), total - 1) + 1
    out.head(
      if (request.ranged) "206 Partial Content" else "200 OK",
      "Content-Type: ${TYPES[source.ext] ?: "audio/mpeg"}",
      "Content-Length: ${end - from}",
      "Accept-Ranges: bytes",
      *(if (request.ranged) arrayOf("Content-Range: bytes $from-${end - 1}/$total") else emptyArray())
    )
    if (request.headOnly) return
    var at = from
    if (at < start.size) {
      val count = minOf(start.size.toLong(), end) - at
      out.write(start, at.toInt(), count.toInt())
      at += count
    }
    // Whole pieces, held in memory: the player stops reading for a minute at a
    // time once it has buffered enough, and YouTube drops a connection left waiting.
    while (at < end) {
      val piece = source.bytes(at, minOf(PIECE_BYTES, end - at), stop)
      out.write(piece)
      at += piece.size
    }
    out.flush()
  }

  private fun AudioSource.bytes(from: Long, limit: Long, stop: Stop): ByteArray {
    val piece = ByteArrayOutputStream(limit.toInt())
    read(from, limit, stop) { bytes, count -> piece.write(bytes, 0, count) }
    return piece.toByteArray()
  }

  private fun OutputStream.head(status: String, vararg headers: String) {
    val lines = listOf("HTTP/1.1 $status", *headers, "Connection: close", "", "")
    write(lines.joinToString("\r\n").toByteArray(Charsets.ISO_8859_1))
  }

  private class Request(val path: String, val headOnly: Boolean, val from: Long, val last: Long?, val ranged: Boolean) {
    fun videoId(secret: String): String? {
      val parts = path.split('/')
      if (parts.size != 3 || !MessageDigest.isEqual(parts[1].toByteArray(), secret.toByteArray())) return null
      return parts[2].takeIf(::isVideoId)
    }
  }

  private fun readRequest(client: Socket): Request? {
    val input = client.getInputStream().buffered()
    val head = StringBuilder()
    // The socket's own limit starts over with every byte, so a slow sender could keep its place.
    val until = System.nanoTime() + REQUEST_TIMEOUT_MS * 1_000_000L
    while (!head.endsWith("\r\n\r\n")) {
      val next = input.read()
      if (next < 0 || head.length > MAX_HEAD_CHARS || System.nanoTime() > until) return null
      head.append(next.toChar())
    }
    val lines = head.lines()
    val (method, path) = lines[0].split(' ').takeIf { it.size == 3 } ?: return null
    if (method != "GET" && method != "HEAD") return null
    val range = lines.firstOrNull { it.startsWith("range:", ignoreCase = true) }
      ?.let { RANGE.matchEntire(it.substringAfter(':').trim()) }
    val from = range?.groupValues?.get(1)?.toLongOrNull() ?: 0
    val last = range?.groupValues?.get(2)?.toLongOrNull()
    if (last != null && last < from) return null
    return Request(path, method == "HEAD", from, last, range != null)
  }

  private companion object {
    const val KEPT_SOURCES = 4
    /** The player has one or two open, a few more while it seeks. */
    const val MAX_CONNECTIONS = 16
    /** About 15 seconds of audio: enough to start, quick to get. */
    const val START_BYTES = 256L * 1024
    /** About a minute of audio. */
    const val PIECE_BYTES = 1024L * 1024
    const val REQUEST_TIMEOUT_MS = 10_000
    const val MAX_HEAD_CHARS = 8 * 1024
    val RANGE = Regex("""bytes=(\d+)-(\d*)""")
    val TYPES = mapOf("m4a" to "audio/mp4", "webm" to "audio/webm", "mp4" to "video/mp4")
  }
}
