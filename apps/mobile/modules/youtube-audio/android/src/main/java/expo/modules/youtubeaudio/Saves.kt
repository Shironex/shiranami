package expo.modules.youtubeaudio

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.File
import java.util.concurrent.Executors

/**
 * The app's one save queue, wired to the phone. It lives as long as the
 * process, not the screen: SaveJobService (Android 14 and newer) or
 * SaveForegroundService (older) keeps the process there while [run] works, and
 * starts it again after the system ended it.
 */
internal object Saves {
  private var opened: Pair<SaveList, SaveRunner>? = null
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "youtube-save") }

  /** Whether a run is under way; guarded by this object. */
  private var running = false

  /** Tells the app's JavaScript, while there is any. */
  @Volatile
  var onChange: (() -> Unit)? = null

  fun all(context: Context) = list(context).all()

  fun save(context: Context, save: Save) {
    // The work starts once there is a network, so until then nothing else would say so.
    val state = if (isOnline(context)) SaveState.QUEUED else SaveState.OFFLINE
    synchronized(this) { list(context).add(save.copy(state = state)) }
    ensureRunning(context)
  }

  fun cancel(context: Context, id: String) = runner(context).cancel(id)

  fun cancelAll(context: Context) = runner(context).cancelAll()

  /** The song is in the library now, or its failure was read. */
  fun forget(context: Context, id: String) {
    val save = list(context).find(id) ?: return
    if (!save.pending) list(context).remove(id)
  }

  /** Starts the background work unless it runs or nothing waits. The app has to be on screen. */
  fun ensureRunning(context: Context) {
    val idle = synchronized(this) { !running && list(context).next() != null }
    if (idle) SaveHost.start(context.applicationContext)
  }

  /**
   * Works through the queue on its own thread, then calls [ended] with whether
   * all of it is done. Answers with a function that stops it early.
   */
  fun run(context: Context, ended: (done: Boolean) -> Unit): () -> Unit {
    val stop = Stop()
    val app = context.applicationContext
    val runner = runner(app)
    worker.execute {
      synchronized(this) { running = true }
      var done: Boolean
      do {
        done = runner.run(stop)
        // A song added in this moment is either seen here or starts a new run.
        val again = synchronized(this) {
          (done && list(app).next() != null).also { if (!it) running = false }
        }
      } while (again)
      ended(done)
    }
    return { runner.stop(stop) }
  }

  private fun list(context: Context) = open(context).first

  private fun runner(context: Context) = open(context).second

  @Synchronized
  private fun open(context: Context): Pair<SaveList, SaveRunner> = opened ?: run {
    val app = context.applicationContext
    val files = app.filesDir
    val list = SaveList(File(files, "youtube-saves.json"))
    val runner = SaveRunner(list, File(files, "tracks"), File(files, "art"), Phone(app))
    list.onChange = {
      onChange?.invoke()
      if (synchronized(this) { running }) SaveNotification.update(app, list.all())
    }
    (list to runner).also { opened = it }
  }

  private class Phone(private val context: Context) : SavePhone {
    private val hosts = Hosts()

    override fun source(save: Save) = AudioSource(
      resolve = { itag, solve -> YtDlp.resolve(context, save.id, itag, solve) },
      open = hosts::openAudio,
      itag = save.itag,
      total = save.total
    )

    override fun saveCover(videoId: String, target: File) = hosts.saveCover(videoId, target)

    override fun online() = isOnline(context)

    override fun freeBytes() = context.filesDir.usableSpace

    override fun cancelRequests() = hosts.cancel()
  }
}

internal fun isOnline(context: Context): Boolean {
  val networks = context.getSystemService(ConnectivityManager::class.java)
  val network = networks.getNetworkCapabilities(networks.activeNetwork)
  return network?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
}
