package expo.modules.youtubeaudio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import kotlin.concurrent.thread

/** The notification while songs are being saved: which one, how far, and Cancel. */
internal object SaveNotification {
  const val ID = 60_701
  private const val CHANNEL = "youtube-saves"

  fun build(context: Context, saves: List<Save>): Notification {
    createChannel(context)
    val waiting = saves.filter { it.pending }
    val now = waiting.firstOrNull()
    val more = waiting.size - 1
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, CHANNEL)
    else @Suppress("DEPRECATION") Notification.Builder(context)
    builder
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentTitle(now?.title ?: "Saving songs")
      .setContentText(listOfNotNull(now?.let(::line), "$more more".takeIf { more > 0 }).joinToString(" · "))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setContentIntent(openApp(context))
    if (now != null) {
      val known = now.state == SaveState.SAVING && now.total > 0
      builder.setProgress(100, percent(now), !known)
      builder.addAction(action(context, if (more > 0) "Skip this one" else "Cancel", now.id))
      if (more > 0) builder.addAction(action(context, "Cancel all", null))
    }
    // Android 12 otherwise holds it back for 10 seconds.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    return builder.build()
  }

  fun update(context: Context, saves: List<Save>) {
    if (saves.none { it.pending }) return
    manager(context).notify(ID, build(context, saves))
  }

  fun remove(context: Context) = manager(context).cancel(ID)

  private fun percent(save: Save) = if (save.total > 0) (save.written * 100 / save.total).toInt() else 0

  private fun line(save: Save) = when (save.state) {
    SaveState.OFFLINE -> "Waiting for a connection"
    SaveState.SAVING -> "Saving ${percent(save)}%"
    else -> "Getting ready"
  }

  private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

  private fun createChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    manager(context).createNotificationChannel(
      NotificationChannel(CHANNEL, "Saving songs", NotificationManager.IMPORTANCE_LOW)
    )
  }

  private fun openApp(context: Context): PendingIntent? =
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }

  /** Cancels one song, or all of them without an id. */
  private fun action(context: Context, label: String, id: String?): Notification.Action {
    // The data makes the intents differ; Android ignores extras when it compares them.
    val intent = Intent(context, SaveCancelReceiver::class.java).setData(Uri.fromParts("save", id ?: "all", null))
    val pending = PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    return Notification.Action.Builder(null, label, pending).build()
  }
}

class SaveCancelReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.data?.schemeSpecificPart ?: return
    val finished = goAsync()
    thread {
      if (id == "all") Saves.cancelAll(context) else Saves.cancel(context, id)
      finished.finish()
    }
  }
}
