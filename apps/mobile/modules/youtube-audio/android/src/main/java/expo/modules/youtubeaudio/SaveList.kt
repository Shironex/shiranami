package expo.modules.youtubeaudio

import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Names are also what `index.ts` sees, in lower case. */
internal enum class SaveState { QUEUED, OFFLINE, PREPARING, SAVING, SAVED, FAILED }

/** One song on its way to the library. */
internal data class Save(
  val id: String,
  val title: String,
  val uploader: String,
  val duration: Double,
  val state: SaveState = SaveState.QUEUED,
  /** A [Failure] code, when it failed. */
  val error: String? = null,
  val written: Long = 0,
  /** Bytes, 0 until YouTube says. */
  val total: Long = 0,
  /** The format of the half finished file, so it can be continued. */
  val itag: String? = null,
  /** Where the finished song and its cover are. */
  val file: String? = null,
  val cover: String? = null,
  /**
   * Tells this entry from a later one for the same video: a song that was
   * cancelled and put in line again must not get the old one's results.
   */
  val ticket: Long = tickets.incrementAndGet()
) {
  val pending get() = state != SaveState.SAVED && state != SaveState.FAILED

  fun toMap(): Map<String, Any?> = mapOf(
    "id" to id, "title" to title, "uploader" to uploader, "duration" to duration,
    "state" to state.name.lowercase(), "error" to error, "written" to written.toDouble(),
    "total" to total.toDouble(), "itag" to itag, "file" to file, "cover" to cover
  )

  private companion object {
    val tickets = AtomicLong()
  }
}

/**
 * The songs being saved, in order, kept on disk so they outlive the process. A
 * finished one stays until the app's JavaScript has put it in the library.
 */
internal class SaveList(private val file: File) {
  /** Called after every change, on the thread that made it. */
  @Volatile
  var onChange: () -> Unit = {}

  private var saves: List<Save> = load()

  @Synchronized
  fun all(): List<Save> = saves

  @Synchronized
  fun find(id: String): Save? = saves.find { it.id == id }

  /** Whether this very entry is still there, and not a later one for the same video. */
  @Synchronized
  fun holds(save: Save) = saves.any { it.ticket == save.ticket }

  /** The next one to work on. */
  @Synchronized
  fun next(): Save? = saves.find { it.pending }

  /** Adds a song, or puts a failed one back in line. One already there stays as it is. */
  fun add(save: Save) = change { list ->
    val known = list.find { it.id == save.id }
    if (known != null && known.state != SaveState.FAILED) list else list.filter { it.id != save.id } + save
  }

  /** Takes a song out if [which] says so of its entry as it is now. Returns that entry, or null. */
  fun remove(id: String, which: (Save) -> Boolean): Save? {
    var removed: Save? = null
    change { list ->
      removed = list.find { it.id == id && which(it) }
      list.filter { it !== removed }
    }
    return removed
  }

  /** Changes one song. Returns false, and does nothing, when it was cancelled meanwhile. */
  fun update(save: Save, edit: (Save) -> Save): Boolean {
    var found = false
    change { list -> list.map { if (it.ticket == save.ticket) edit(it).also { found = true } else it } }
    return found
  }

  fun updatePending(edit: (Save) -> Save) = change { list -> list.map { if (it.pending) edit(it) else it } }

  /** Like [update] for the byte count alone, which is not worth a write to disk. */
  fun progress(save: Save, written: Long, total: Long) {
    synchronized(this) {
      saves = saves.map { if (it.ticket == save.ticket) it.copy(written = written, total = total) else it }
    }
    changed()
  }

  private fun change(edit: (List<Save>) -> List<Save>) {
    synchronized(this) {
      val next = edit(saves)
      if (next == saves) return
      saves = next
      store()
    }
    changed()
  }

  /** Showing a change can fail in its own ways, such as a refused notification. The save goes on. */
  private fun changed() {
    try {
      onChange()
    } catch (_: Exception) {
      // The next change shows this one too.
    }
  }

  private fun store() {
    try {
      val text = JSONArray(saves.map { JSONObject(it.toMap()) }).toString()
      file.parentFile?.mkdirs()
      val next = File(file.path + ".new")
      next.outputStream().use { out ->
        out.write(text.toByteArray())
        out.fd.sync()
      }
      if (!next.renameTo(file)) throw IOException("rename failed")
    } catch (_: Exception) {
      // A full disk, or a value JSON has no form for. The list still works in memory, and the save itself will say so.
    }
  }

  /** What was under way when the process ended waits in line again. A damaged list counts as empty. */
  private fun load(): List<Save> = try {
    val list = JSONArray(file.readText())
    (0 until list.length()).map { read(list.getJSONObject(it)) }.filter { isVideoId(it.id) }
  } catch (_: IOException) {
    emptyList()
  } catch (_: JSONException) {
    emptyList()
  } catch (_: IllegalArgumentException) {
    emptyList()
  }

  private fun read(item: JSONObject): Save {
    fun text(name: String) = if (item.isNull(name)) null else item.getString(name)
    val save = Save(
      id = item.getString("id"), title = item.getString("title"), uploader = item.getString("uploader"),
      duration = item.getDouble("duration"), state = SaveState.valueOf(item.getString("state").uppercase()),
      error = text("error"), written = item.getLong("written"), total = item.getLong("total"),
      itag = text("itag"), file = text("file"), cover = text("cover")
    )
    return if (save.pending && save.state != SaveState.OFFLINE) save.copy(state = SaveState.QUEUED) else save
  }
}
