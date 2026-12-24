package app.atsu11.reader

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.PowerManager
import app.reseam.runtime.Export
import moe.atsu.novel.NovelTts.Status

private const val NOTIFICATION = 0xA75011
private const val CHANNEL = "atsu11.playback"
private const val TOGGLE = "atsu11.TOGGLE"
private const val STOP = "atsu11.STOP"

// Android freezes or kills an app that is off the screen unless it runs a foreground service.
@Export
class PlaybackService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION, intent.getParcelableExtra(CHANNEL))
        return START_NOT_STICKY
    }
}

internal class Playback(
    private val activity: Activity,
    private val book: String?,
    private val play: () -> Unit,
    private val pause: () -> Unit,
    private val stop: () -> Unit
) {
    private val notifications = activity.getSystemService(NotificationManager::class.java)
    private val audio = activity.getSystemService(AudioManager::class.java)
    private val awake = activity.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "atsu11:playback").apply { setReferenceCounted(false) }
    private val service = Intent(activity, PlaybackService::class.java)
    private var started = false
    private var paused = false
    private var interrupted = false

    // Reader plays through Web Audio, which WebView doesn't request audio focus for.
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        )
        .setOnAudioFocusChangeListener { change ->
            if (change == AudioManager.AUDIOFOCUS_GAIN) {
                if (interrupted) play()
            } else if (!paused) {
                interrupted = change != AudioManager.AUDIOFOCUS_LOSS
                pause()
            }
        }
        .build()

    private val session = MediaSession(activity, CHANNEL).apply {
        setCallback(object : MediaSession.Callback() {
            override fun onPlay() = play()
            override fun onPause() = pause()
            override fun onStop() = stop()
        })
        isActive = true
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = when (intent.action) {
            TOGGLE -> if (paused) play() else pause()
            STOP -> stop()
            else -> pause()
        }
    }

    init {
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, "Read aloud", NotificationManager.IMPORTANCE_LOW)
        )
        activity.registerReceiver(receiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY).apply {
            addAction(TOGGLE)
            addAction(STOP)
        }, Context.RECEIVER_NOT_EXPORTED)
    }

    fun show(status: Status, chapter: String?) {
        paused = status == Status.Paused
        if (!paused) {
            interrupted = false
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return pause()
        } else if (!interrupted) {
            audio.abandonAudioFocusRequest(focus)
        }
        // Audio that plays keeps the processor awake by itself.
        if (status == Status.Loading) awake.acquire(60000) else awake.release()

        session.setMetadata(
            MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, chapter)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, book).build()
        )
        val state = when (status) {
            Status.Playing -> PlaybackState.STATE_PLAYING
            Status.Loading -> PlaybackState.STATE_BUFFERING
            else -> PlaybackState.STATE_PAUSED
        }
        session.setPlaybackState(
            PlaybackState.Builder().setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP
                ).build()
        )
        val notification = notification(chapter)
        if (started) return notifications.notify(NOTIFICATION, notification)
        started = true
        activity.startService(service.putExtra(CHANNEL, notification))
    }

    private fun notification(chapter: String?): Notification {
        val reader = Intent(activity.intent).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val icon = if (paused) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause
        return Notification.Builder(activity, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(chapter)
            .setContentText(book)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(
                PendingIntent.getActivity(activity, 0, reader, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            )
            .setDeleteIntent(broadcast(STOP))
            .addAction(
                Notification.Action.Builder(
                    Icon.createWithResource(activity, icon), if (paused) "Play" else "Pause", broadcast(TOGGLE)
                ).build()
            )
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0))
            .build()
    }

    private fun broadcast(action: String) = PendingIntent.getBroadcast(
        activity, 0, Intent(action).setPackage(activity.packageName), PendingIntent.FLAG_IMMUTABLE
    )

    fun close() {
        activity.unregisterReceiver(receiver)
        audio.abandonAudioFocusRequest(focus)
        awake.release()
        session.release()
        activity.stopService(service)
    }
}
