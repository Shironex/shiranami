package expo.modules.youtubeaudio

import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** What the runner needs from the phone. */
internal interface SavePhone {
  fun source(save: Save): AudioSource
  fun saveCover(videoId: String, target: File)
  fun online(): Boolean
  fun freeBytes(): Long
  /** Ends requests that are running, so a stop takes effect at once. */
  fun cancelRequests()
}

/**
 * Works through a [SaveList], one song at a time. It needs no screen and no
 * JavaScript: SaveJobService or SaveForegroundService keeps the process alive
 * around it, and the list and the partial files carry it over a restart.
 *
 * Files, all inside the app's own folder: `tracks/yt-<id>.part` while a song
 * comes in, `tracks/yt-<id>.<ext>` when it is whole, `art/yt-<id>.jpg`.
 */
internal class SaveRunner(
  private val list: SaveList,
  private val tracks: File,
  private val art: File,
  private val phone: SavePhone,
  private val offlineLimitMs: Long = 10 * 60_000,
  private val offlinePollMs: Long = 3_000,
  private val progressEveryMs: Long = 500
) {
  /** The song being worked on: its own stop, for a cancel, and the run it is part of. */
  private class Current(val save: Save, val stop: Stop, val run: Stop)

  private var current: Current? = null

  /**
   * Returns true when nothing is left to save, false when it gave up for now
   * (stopped, or offline for long) and the rest still waits.
   */
  fun run(stop: Stop): Boolean {
    removeStrayParts()
    while (true) {
      val save = list.next() ?: return true
      try {
        stop.check()
        if (!waitUntilOnline(save, stop)) return false
        work(save, stop)
      } catch (_: Stopped) {
        // Only this song was cancelled. It may be back in line already, so the list cannot tell.
        if (!stop.requested || !list.holds(save)) continue
        // The system stops a job as soon as its network goes, before a read fails.
        val state = if (online()) SaveState.QUEUED else SaveState.OFFLINE
        list.update(save) { it.copy(state = state) }
        return false
      } finally {
        // No other song is worked on now, so a part here is this entry's own.
        if (!list.holds(save)) part(save.id).delete()
      }
    }
  }

  /** Stops the run for now; the songs stay in line. */
  fun stop(run: Stop) {
    run.request()
    interrupt { it.run === run }
  }

  /**
   * Takes a waiting song out of the line. A finished one stays: its file is
   * whole and on its way into the library.
   */
  @Synchronized
  fun cancel(id: String) {
    val cancelled = list.remove(id) { it.pending } ?: return
    // A song that is being worked on cleans up after itself. Under one lock, so
    // the same song put in line again cannot start in between and lose its part.
    if (!interrupt { it.save.ticket == cancelled.ticket }) part(id).delete()
  }

  @Synchronized
  private fun interrupt(which: (Current) -> Boolean): Boolean {
    val working = current?.takeIf(which) ?: return false
    working.stop.request()
    phone.cancelRequests()
    return true
  }

  fun cancelAll() = list.all().filter { it.pending }.asReversed().forEach { cancel(it.id) }

  private fun work(save: Save, run: Stop) {
    val stop = Stop()
    synchronized(this) { current = Current(save, stop, run) }
    try {
      run.check()
      if (!list.update(save) { it.copy(state = SaveState.PREPARING, error = null) }) throw Stopped()
      download(save, stop)
    } catch (stopped: Stopped) {
      throw stopped
    } catch (failure: Failure) {
      stop.check()
      fail(save, failure)
    } catch (error: Exception) {
      // Not foreseen. One song must not take the app, or the rest of the line, with it.
      // Every kind: Android's JSONException, for one, is not a RuntimeException.
      stop.check()
      fail(save, Failure("failed", error.toString()))
    } finally {
      synchronized(this) { current = null }
    }
  }

  private fun fail(save: Save, failure: Failure) {
    val waits = failure.code == "network" && !online()
    if (waits) {
      // Offline, not broken: what is there stays, and the run waits for the network.
      list.update(save) { it.copy(state = SaveState.OFFLINE) }
      return
    }
    part(save.id).delete()
    if (failure.code in FOR_ALL) {
      // YouTube is turning this phone away. Asking for the rest would make it worse.
      list.all().filter { it.pending }.forEach { part(it.id).delete() }
      list.updatePending { it.failed(failure.code) }
    } else {
      list.update(save) { it.failed(failure.code) }
    }
  }

  private fun Save.failed(code: String) =
    copy(state = SaveState.FAILED, error = code, written = 0, total = 0, itag = null)

  private fun download(save: Save, stop: Stop) {
    tracks.mkdirs()
    checkSpace(0)
    val part = part(save.id)
    // Only a part whose format is known can be continued.
    if (save.itag == null || save.total <= 0 || part.length() >= save.total) part.delete()
    var source = phone.source(if (part.exists()) save else save.copy(itag = null, total = 0))
    try {
      fill(save, part, source, stop)
    } catch (failure: Failure) {
      if (failure.code != AudioSource.CHANGED || !part.exists()) throw failure
      // YouTube replaced the file since the first half came in: start over, once.
      part.delete()
      source = phone.source(save.copy(itag = null, total = 0))
      fill(save, part, source, stop)
    }

    stop.check()
    val target = File(tracks, "yt-${save.id}.${source.ext}")
    if (!part.renameTo(target)) throw Failure("storage", "the song could not be moved into place")
    val cover = File(art, "yt-${save.id}.jpg")
    // Best effort: without it the song shows the placeholder art.
    val hasCover = try {
      art.mkdirs()
      if (!cover.exists()) phone.saveCover(save.id, cover)
      true
    } catch (_: IOException) {
      false
    } catch (_: Failure) {
      false
    }
    val size = target.length()
    val kept = list.update(save) {
      it.copy(
        state = SaveState.SAVED, written = size, total = size,
        file = target.path, cover = cover.path.takeIf { hasCover }
      )
    }
    // Cancelled while the cover came in: the song goes too.
    if (!kept) {
      target.delete()
      throw Stopped()
    }
  }

  private fun fill(save: Save, part: File, source: AudioSource, stop: Stop) {
    var written = part.length()
    var noted = false
    var shownAt = 0L
    storing { FileOutputStream(part, true) }.use { out ->
      do {
        val got = source.read(written, PIECE_BYTES, stop) { bytes, count ->
          if (!noted) {
            // The first bytes are here, so the size is known: worth keeping for a restart.
            noted = true
            checkSpace(source.total - written)
            list.update(save) { it.copy(state = SaveState.SAVING, itag = source.itag, total = source.total) }
          }
          storing { out.write(bytes, 0, count) }
          written += count
          val now = System.nanoTime() / 1_000_000
          if (now - shownAt >= progressEveryMs) {
            shownAt = now
            list.progress(save, written, source.total)
          }
        }
      } while (got > 0 && written < source.total)
      storing { out.fd.sync() }
    }
    if (written != source.total) throw Failure("failed", "got $written of ${source.total} bytes")
  }

  /** Runs a write. Its IOException must not look like a broken connection, which is tried again. */
  private fun <T> storing(write: () -> T): T {
    return try {
      write()
    } catch (error: IOException) {
      throw Failure(if (phone.freeBytes() < SPARE_BYTES) "no_space" else "storage", error.message ?: "write failed")
    }
  }

  private fun checkSpace(needed: Long) {
    if (phone.freeBytes() < needed + SPARE_BYTES) throw Failure("no_space", "$needed bytes do not fit")
  }

  private fun waitUntilOnline(save: Save, stop: Stop): Boolean {
    var waited = 0L
    while (!online()) {
      if (waited >= offlineLimitMs) return false
      if (waited == 0L) list.update(save) { it.copy(state = SaveState.OFFLINE) }
      stop.sleep(offlinePollMs)
      waited += offlinePollMs
      if (!list.holds(save)) return true
    }
    return true
  }

  /** Some phones throw here now and then. The download itself then shows whether there is a network. */
  private fun online() = try {
    phone.online()
  } catch (_: RuntimeException) {
    true
  }

  private fun part(id: String) = File(tracks, "yt-$id.part")

  /** Parts of songs that are no longer in line, such as one cancelled as the process died. */
  private fun removeStrayParts() {
    tracks.listFiles().orEmpty().forEach { file ->
      val (id, extension) = PART_NAME.matchEntire(file.name)?.destructured ?: return@forEach
      // Release 0.2.0 put the extension in the name, and nothing goes on with those.
      if (extension.isNotEmpty() || list.find(id)?.pending != true) file.delete()
    }
  }

  companion object {
    /** YouTube slows one long request to playback speed; pieces of this size are not. */
    private const val PIECE_BYTES = 8L * 1024 * 1024
    /** Never fill the phone to the last byte. */
    const val SPARE_BYTES = 50L * 1024 * 1024
    private val FOR_ALL = setOf("bot_check", "rate_limited")
    private val PART_NAME = Regex("yt-([A-Za-z0-9_-]{11})(\\.[a-z0-9]{1,5})?\\.part")
  }
}
