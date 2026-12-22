package expo.modules.youtubeaudio

import android.annotation.SuppressLint
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat

/**
 * What keeps the app's process alive while [Saves] works, with the screen off
 * or the app swiped away. Both show the notification and neither touches the
 * playback service: that one is expo-audio's, with its own notification.
 *
 * Android 14 added jobs for exactly this, "user-initiated data transfer". They
 * have no daily limit (a data sync service gets 6 hours a day from Android 15
 * on), wait for a network by themselves and are started again when the process
 * dies. Older versions get a data sync foreground service, which has no such
 * limit there.
 */
internal object SaveHost {
  private const val TAG = "YouTubeSaves"
  private const val FIRST_JOB_ID = 60_700
  private const val JOB_IDS = 100
  /** The shortest wait Android allows. */
  private const val RETRY_AFTER_MS = 10_000L
  private var nextJob = 0

  /** Jobs whose work has begun. One that is about to end cannot take in new songs. */
  private val begun = mutableSetOf<Int>()

  @Synchronized
  fun start(context: Context) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) schedule(context)
      else ContextCompat.startForegroundService(context, Intent(context, SaveForegroundService::class.java))
    } catch (error: RuntimeException) {
      // Android refuses this while the app is not on screen. The songs stay in
      // line, and the next time the app is opened starts it again.
      Log.w(TAG, "the save could not start", error)
    }
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun schedule(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    val service = ComponentName(context, SaveJobService::class.java)
    val waiting = scheduler.allPendingJobs.any { it.service == service && it.id !in begun }
    if (waiting) return
    // A new id each time: scheduling the id of a job that is just ending would stop it.
    val id = FIRST_JOB_ID + nextJob++ % JOB_IDS
    begun -= id
    val job = JobInfo.Builder(id, service)
      .setUserInitiated(true)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setBackoffCriteria(RETRY_AFTER_MS, JobInfo.BACKOFF_POLICY_LINEAR)
      .build()
    if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "the save job was refused")
  }

  @Synchronized
  fun jobBegins(id: Int) {
    begun += id
  }

  /** The system starts this job again later, so it waits once more. */
  @Synchronized
  fun jobWaits(id: Int) {
    begun -= id
  }
}

@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class SaveJobService : JobService() {
  private val stops = mutableMapOf<Int, () -> Unit>()

  override fun onStartJob(params: JobParameters): Boolean {
    SaveHost.jobBegins(params.jobId)
    setNotification(
      params, SaveNotification.ID, SaveNotification.build(this, Saves.all(this)),
      JOB_END_NOTIFICATION_POLICY_REMOVE
    )
    stops[params.jobId] = Saves.run(this) { done ->
      if (!done) SaveHost.jobWaits(params.jobId)
      jobFinished(params, !done)
      SaveNotification.remove(this)
    }
    return true
  }

  /** The network went, or the system needs the job to end. True asks for a new start. */
  override fun onStopJob(params: JobParameters): Boolean {
    stops.remove(params.jobId)?.invoke()
    SaveHost.jobWaits(params.jobId)
    return params.stopReason != JobParameters.STOP_REASON_USER
  }
}

class SaveForegroundService : Service() {
  private val stops = mutableListOf<() -> Unit>()
  private var awake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      val notification = SaveNotification.build(this, Saves.all(this))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(SaveNotification.ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(SaveNotification.ID, notification)
      }
    } catch (error: RuntimeException) {
      // Android 12 and 13 may refuse it when they restart the service themselves.
      Log.w("YouTubeSaves", "no foreground service now", error)
      stopSelf()
      return START_NOT_STICKY
    }
    keepAwake()
    // The number of the newest start: stopping with an older one does nothing,
    // so a song added as a run ends still gets its own.
    stops += Saves.run(this) { stopSelf(startId) }
    return START_STICKY
  }

  // Released in onDestroy, and the limit covers a run that never ends.
  @SuppressLint("WakelockTimeout")
  private fun keepAwake() {
    if (awake != null) return
    awake = getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "shiranami:youtube-save")
      .apply { acquire(MAX_AWAKE_MS) }
  }

  override fun onDestroy() {
    stops.forEach { it() }
    awake?.takeIf { it.isHeld }?.release()
  }

  private companion object {
    const val MAX_AWAKE_MS = 6 * 60 * 60_000L
  }
}
