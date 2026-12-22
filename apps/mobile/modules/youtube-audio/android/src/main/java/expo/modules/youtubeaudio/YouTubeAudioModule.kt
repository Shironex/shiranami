package expo.modules.youtubeaudio

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/** YouTube on the phone itself, for `index.ts`. The work is in [YtDlp]. */
class YouTubeAudioModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Calls wait for the network, so each gets a thread instead of blocking the other modules. */
  private val threads = Executors.newCachedThreadPool()

  override fun definition() = ModuleDefinition {
    Name("YouTubeAudio")

    Constant("supported") { YtDlp.supported }

    AsyncFunction("search") { query: String, promise: Promise ->
      promise.answer { YtDlp.search(context, query).toString() }
    }
    AsyncFunction("ytDlpVersion") { promise: Promise ->
      promise.answer { YtDlp.version(context) }
    }
    OnDestroy {
      threads.shutdown()
    }
  }

  /** Runs [job] on its own thread. A [Failure] arrives in JavaScript with its code. */
  private fun Promise.answer(job: () -> Any?) = threads.execute {
    try {
      resolve(job().takeUnless { it == Unit })
    } catch (error: Throwable) {
      val code = when {
        error !is Failure -> "failed"
        else -> error.code
      }
      reject(CodedException(code, error.message, error))
    }
  }
}
