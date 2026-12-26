package expo.modules.youtubeaudio

/**
 * Why something could not be done. The codes are the ones `index.ts` lists
 * (YouTubeFailure). Not an IOException on purpose: those are tried again.
 */
internal class Failure(val code: String, message: String) : Exception(message)

/** The work was asked to stop. Not a failure to show. */
internal class Stopped : Exception()

/** A request to stop, checked between steps, that also cuts waits short. */
internal class Stop {
  @get:Synchronized
  var requested = false
    private set

  @Synchronized
  fun request() {
    requested = true
    (this as Object).notifyAll()
  }

  @Synchronized
  fun check() {
    if (requested) throw Stopped()
  }

  @Synchronized
  fun sleep(millis: Long) {
    val end = System.nanoTime() + millis * 1_000_000
    while (true) {
      check()
      val left = (end - System.nanoTime()) / 1_000_000
      if (left <= 0) return
      (this as Object).wait(left)
    }
  }
}
