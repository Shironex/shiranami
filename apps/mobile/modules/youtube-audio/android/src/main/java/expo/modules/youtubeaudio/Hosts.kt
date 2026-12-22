package expo.modules.youtubeaudio

import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request

/** Audio comes from here; which server differs per link. */
internal fun isAudioHost(host: String) = host.endsWith(".googlevideo.com")

private fun isCoverHost(host: String) = host == "i.ytimg.com"

/** A client that reaches only https hosts that pass [allowed], redirects included. */
private fun OkHttpClient.Builder.only(allowed: (String) -> Boolean) = addNetworkInterceptor { chain ->
  val url = chain.request().url
  if (!url.isHttps || !allowed(url.host)) throw Failure("failed", "an unexpected host: ${url.host}")
  chain.proceed(chain.request())
}

/** Requests to YouTube's audio and cover hosts. [cancel] ends the ones that are running. */
internal class Hosts {
  private val base = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(20, TimeUnit.SECONDS)
    .build()
  private val audio = base.newBuilder().only(::isAudioHost).build()
  private val covers = base.newBuilder().only(::isCoverHost).build()

  fun openAudio(link: Link, first: Long, last: Long): Answer {
    val request = Request.Builder().url(link.url)
    link.headers.forEach { (name, value) -> request.header(name, value) }
    request.header("Range", "bytes=$first-$last").header("Accept-Encoding", "identity")
    val response = audio.newCall(request.build()).execute()
    return Answer(response.code, response.header("Content-Range"), response.body!!.byteStream())
  }

  fun saveCover(videoId: String, target: File) {
    val request = Request.Builder().url("https://i.ytimg.com/vi/$videoId/hqdefault.jpg").build()
    val part = File(target.path + ".part")
    try {
      covers.newCall(request).execute().use { response ->
        val body = response.body
        if (!response.isSuccessful || body == null || body.contentLength() > MAX_COVER_BYTES) {
          throw IOException("no cover: ${response.code}")
        }
        part.outputStream().use { out -> body.byteStream().copyTo(out) }
      }
      if (!part.renameTo(target)) throw IOException("the cover could not be moved")
    } finally {
      part.delete()
    }
  }

  fun cancel() = base.dispatcher.cancelAll()

  private companion object {
    const val MAX_COVER_BYTES = 5L * 1024 * 1024
  }
}
