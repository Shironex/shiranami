package expo.modules.youtubeaudio

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.concurrent.Executors

class Video : Record {
  @Field val id: String = ""
  @Field val title: String = ""
  @Field val uploader: String = ""
  @Field val duration: Double = 0.0
}

/** YouTube on the phone itself, for `index.ts`. The work is in [YtDlp], [Saves] and [StreamServer]. */
class YouTubeAudioModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Calls wait for the network, so each gets a thread instead of blocking the other modules. */
  private val threads = Executors.newCachedThreadPool()
  private val changed = { sendEvent(SAVES_CHANGED) }

  override fun definition() = ModuleDefinition {
    Name("YouTubeAudio")

    Events(SAVES_CHANGED)

    Constant("supported") { YtDlp.supported }

    AsyncFunction("search") { query: String, promise: Promise ->
      promise.answer { YtDlp.search(context, query).toString() }
    }
    AsyncFunction("openStream") { videoId: String, promise: Promise ->
      promise.answer { streams(context).open(checked(videoId)) }
    }
    AsyncFunction("ytDlpVersion") { promise: Promise ->
      promise.answer { YtDlp.version(context) }
    }
    AsyncFunction("updateYtDlp") { promise: Promise ->
      promise.answer { YtDlp.update(context) }
    }

    AsyncFunction("saves") { promise: Promise ->
      promise.answer { Saves.all(context).map(Save::toMap) }
    }
    AsyncFunction("save") { video: Video, promise: Promise ->
      promise.answer {
        Saves.save(context, Save(checked(video.id), video.title, video.uploader, video.duration))
      }
    }
    AsyncFunction("cancelSave") { videoId: String, promise: Promise ->
      promise.answer { Saves.cancel(context, checked(videoId)) }
    }
    AsyncFunction("forgetSave") { videoId: String, promise: Promise ->
      promise.answer { Saves.forget(context, checked(videoId)) }
    }

    OnCreate { Saves.onChange = changed }
    // Songs left in line by a restart of the phone, a force stop or a refused start.
    OnActivityEntersForeground {
      if (YtDlp.supported) appContext.reactContext?.let { threads.execute { Saves.ensureRunning(it) } }
    }
    OnDestroy {
      if (Saves.onChange === changed) Saves.onChange = null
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
        error.code == "network" && appContext.reactContext?.let(::isOnline) == false -> "offline"
        else -> error.code
      }
      reject(CodedException(code, error.message, error))
    }
  }

  private fun checked(videoId: String) =
    videoId.takeIf(::isVideoId) ?: throw Failure("unavailable", "not a video id")

  private companion object {
    const val SAVES_CHANGED = "onSavesChanged"
    private var server: StreamServer? = null

    /** One per process, so a reload of the JavaScript does not break what is playing. */
    @Synchronized
    fun streams(context: Context): StreamServer = server ?: run {
      val app = context.applicationContext
      val hosts = Hosts()
      StreamServer { videoId ->
        AudioSource(
          resolve = { itag, solve -> YtDlp.resolve(app, videoId, itag, solve) },
          open = hosts::openAudio
        )
      }.also { server = it }
    }
  }
}
