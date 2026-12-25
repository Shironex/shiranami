package expo.modules.youtubeaudio

import android.content.Context
import android.os.Build
import android.os.Process
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * yt-dlp in the app's own process. One per process and not tied to the app's
 * screen, so a save goes on without it. Every call runs on one thread (an
 * update swaps the loaded yt-dlp, which must not happen under another call) and
 * answers with a JSON string from `youtube_audio.py`.
 */
internal object YtDlp {
  val supported: Boolean
    get() = Process.is64Bit() && Build.SUPPORTED_ABIS.first() == "arm64-v8a"

  private val worker = Executors.newSingleThreadExecutor { Thread(it, "yt-dlp") }
  @Volatile
  private var module: PyObject? = null

  fun search(context: Context, query: String): JSONObject = ask(context, "search", query)

  /**
   * Installs a newer yt-dlp if there is one and returns the version in use. The
   * download runs next to other calls; only the switch, a second or two, waits
   * in line with them.
   */
  @Synchronized
  fun update(context: Context): String {
    val python = onWorker { python(context.applicationContext) }
    val fetched = unpack(python.callAttr("fetch_update").toString())
    if (!fetched.isNull("version")) ask(context, "use_update", fetched.getString("version"))
    return version(context)
  }

  fun resolve(context: Context, videoId: String, itag: String?, solve: Boolean): Link {
    val answer = ask(context, "resolve_audio", videoId, itag, solve)
    val headers = answer.getJSONObject("headers")
    return Link(
      url = answer.getString("url"),
      headers = headers.keys().asSequence().associateWith { headers.getString(it) },
      availableAt = answer.getLong("availableAt"),
      expiresAt = answer.getLong("expiresAt"),
      ext = answer.getString("ext"),
      itag = answer.getString("itag"),
      solved = answer.getBoolean("solved")
    )
  }

  /**
   * The version in use. Python says which one it loaded. Before that, the same
   * rule as `_active` there gives the one it will try, without starting it.
   */
  fun version(context: Context): String {
    if (module != null) {
      val loaded = ask(context, "loaded_version")
      if (!loaded.isNull("version")) return loaded.getString("version")
    }
    val folder = File(context.filesDir, "yt-dlp")
    val downloaded = runCatching { File(folder, "active").readText().trim() }.getOrNull()
    val newer = downloaded != null && isNewer(downloaded, BuildConfig.YT_DLP_VERSION)
    return if (newer && File(folder, downloaded!!).isDirectory) downloaded else BuildConfig.YT_DLP_VERSION
  }

  /** Blocks until yt-dlp has answered. Throws a [Failure] with its reason. */
  private fun ask(context: Context, name: String, vararg args: Any?): JSONObject {
    if (!supported) throw Failure("failed", "not supported on this phone")
    return unpack(onWorker { python(context.applicationContext).callAttr(name, *args).toString() })
  }

  private fun <T> onWorker(job: () -> T): T = try {
    worker.submit(Callable { job() }).get()
  } catch (error: ExecutionException) {
    throw Failure("failed", error.cause?.message ?: "Python did not start")
  }

  private fun unpack(text: String): JSONObject {
    val answer = JSONObject(text)
    if (!answer.getBoolean("ok")) throw Failure(answer.getString("code"), answer.getString("message"))
    return answer
  }

  /** Started on first use: an app that never touches YouTube pays nothing. */
  private fun python(context: Context): PyObject = module ?: run {
    if (!Python.isStarted()) Python.start(AndroidPlatform(context))
    // Android lets an app execute files only from its native library folder,
    // so QuickJS ships there under a library name.
    val quickJs = File(context.applicationInfo.nativeLibraryDir, "libqjs.so")
    Python.getInstance().getModule("youtube_audio").also {
      it.callAttr("configure", context.filesDir.path, quickJs.path, BuildConfig.YT_DLP_VERSION)
      module = it
    }
  }
}

internal fun isVideoId(text: String) = Regex("[A-Za-z0-9_-]{11}").matches(text)

/** Compares yt-dlp versions, which are dates such as 2026.12.06. Anything else is not newer. */
internal fun isNewer(version: String, than: String): Boolean {
  if (!Regex("""\d{4}(\.\d{1,6}){2,3}""").matches(version)) return false
  val left = version.split('.').map(String::toInt)
  val right = than.split('.').map(String::toInt)
  for (i in 0 until maxOf(left.size, right.size)) {
    val difference = left.getOrElse(i) { 0 } - right.getOrElse(i) { 0 }
    if (difference != 0) return difference > 0
  }
  return false
}
