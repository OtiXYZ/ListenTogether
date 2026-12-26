package xyz.otisuki.tongpin;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;

public final class RoomMediaService extends Service {
    private static final String CHANNEL = "room_playback";
    private static final int NOTIFICATION = 1;

    interface CommandHandler {
        void run(String command, long positionMs);
    }

    final class LocalBinder extends Binder {
        RoomMediaService service() { return RoomMediaService.this; }
    }

    private record Track(String title, String artist, String album, long duration, String artwork) {}

    private final Handler mainThread = new Handler(Looper.getMainLooper());
    private final ExecutorService artworkWorker = Executors.newSingleThreadExecutor();
    private final Runnable demote = () -> {
        if (!isPlaying()) leaveForeground();
    };
    private NotificationManager notifications;
    private MediaSession session;
    private Track track;
    private Bitmap cover;
    private Future<?> artworkRequest;
    private long artworkGeneration;
    private CommandHandler commandHandler;
    private Notification notification;
    private int state;
    private long actions;
    private boolean foreground;
    private boolean listeningForRouteLoss;
    private final BroadcastReceiver routeLoss = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                dispatch("pause-local", 0);
            }
        }
    };

    // WebView owns audio focus. Only watch for an output becoming noisy
    // while this session is playing or about to start the next song.
    private void listenForRouteLoss(boolean active) {
        if (active == listeningForRouteLoss) return;
        if (active) {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(routeLoss, filter, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(routeLoss, filter);
        } else {
            unregisterReceiver(routeLoss);
        }
        listeningForRouteLoss = active;
    }

    @Override public void onCreate() {
        super.onCreate();
        notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL, "同频播放", NotificationManager.IMPORTANCE_LOW));
    }

    @Override public IBinder onBind(Intent intent) { return new LocalBinder(); }

    void setCommandHandler(CommandHandler handler) { commandHandler = handler; }

    private void openSession() {
        session = new MediaSession(this, "TongpinRoom");
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        session.setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE));
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { dispatch("play", 0); }
            @Override public void onPause() { dispatch("pause", 0); }
            @Override public void onSkipToNext() { dispatch("next", 0); }
            @Override public void onSkipToPrevious() { dispatch("previous", 0); }
            @Override public void onSeekTo(long position) { dispatch("seek", position); }
        }, mainThread);
    }

    void update(JSONObject payload) {
        int nextState = switch (payload.optString("status")) {
            case "playing" -> PlaybackState.STATE_PLAYING;
            case "buffering" -> PlaybackState.STATE_BUFFERING;
            case "paused" -> PlaybackState.STATE_PAUSED;
            default -> PlaybackState.STATE_NONE;
        };
        if (nextState == PlaybackState.STATE_NONE) return;
        long duration = Math.max(0, payload.optLong("durationMs"));
        long position = Math.max(0, payload.optLong("positionMs"));
        if (duration > 0) position = Math.min(position, duration);
        long nextActions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE;
        if (payload.optBoolean("canNext")) nextActions |= PlaybackState.ACTION_SKIP_TO_NEXT;
        if (payload.optBoolean("canPrevious")) nextActions |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
        if (duration > 0 && payload.optBoolean("canSeek")) nextActions |= PlaybackState.ACTION_SEEK_TO;
        String artwork = payload.optString("artwork");
        Track nextTrack = new Track(payload.optString("title", "同频"), payload.optString("artist"),
            payload.optString("album"), duration, artwork.length() <= 1000 ? artwork : "");

        if (session == null) openSession();
        boolean trackChanged = !nextTrack.equals(track);
        boolean refreshNotification = trackChanged || state != nextState || actions != nextActions;
        state = nextState;
        actions = nextActions;
        listenForRouteLoss(isPlaying());
        if (trackChanged) {
            boolean artworkChanged = track == null || !nextTrack.artwork().equals(track.artwork());
            track = nextTrack;
            if (artworkChanged) loadArtwork(track.artwork());
            publishTrackMetadata();
        }
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
            .setState(state, position, state == PlaybackState.STATE_PLAYING ? 1f : 0f, SystemClock.elapsedRealtime()).build());
        if (!session.isActive()) session.setActive(true);
        if (!refreshNotification) return;
        notification = buildNotification();
        mainThread.removeCallbacks(demote);
        if (isPlaying() && !foreground && promote()) return;
        if (!isPlaying()) leaveForeground();
        postMediaNotification();
    }

    private void publishTrackMetadata() {
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, track.title())
            .putString(MediaMetadata.METADATA_KEY_ARTIST, track.artist())
            .putString(MediaMetadata.METADATA_KEY_ALBUM, track.album());
        if (track.duration() > 0) metadata.putLong(MediaMetadata.METADATA_KEY_DURATION, track.duration());
        if (cover != null) metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
        session.setMetadata(metadata.build());
    }

    private void loadArtwork(String href) {
        clearArtwork();
        if (href.isEmpty()) return;
        long generation = artworkGeneration;
        artworkRequest = artworkWorker.submit(() -> {
            Bitmap image = RoomArtwork.load(href);
            if (image == null) return;
            mainThread.post(() -> {
                if (session == null || artworkGeneration != generation) return;
                cover = image;
                publishTrackMetadata();
                notification = buildNotification();
                postMediaNotification();
            });
        });
    }

    private void clearArtwork() {
        artworkGeneration++;
        if (artworkRequest != null) artworkRequest.cancel(true);
        artworkRequest = null;
        cover = null;
    }

    @SuppressLint("NotificationPermission") // Android exempts notifications tied to a MediaSession.
    private void postMediaNotification() {
        notifications.notify(NOTIFICATION, notification);
    }

    private boolean isPlaying() {
        return state == PlaybackState.STATE_PLAYING || state == PlaybackState.STATE_BUFFERING;
    }

    private Notification buildNotification() {
        Notification.MediaStyle style = new Notification.MediaStyle().setMediaSession(session.getSessionToken());
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_media_notification)
            .setContentTitle(track.title()).setContentText(track.artist())
            .setContentIntent(session.getController().getSessionActivity())
            .setOnlyAlertOnce(true).setShowWhen(false).setOngoing(isPlaying())
            .setVisibility(Notification.VISIBILITY_PUBLIC).setStyle(style);
        if (cover != null) builder.setLargeIcon(cover);
        boolean previous = (actions & PlaybackState.ACTION_SKIP_TO_PREVIOUS) != 0;
        boolean next = (actions & PlaybackState.ACTION_SKIP_TO_NEXT) != 0;
        if (previous) builder.addAction(action("previous", android.R.drawable.ic_media_previous, "上一首"));
        builder.addAction(isPlaying()
            ? action("pause", android.R.drawable.ic_media_pause, "暂停")
            : action("play", android.R.drawable.ic_media_play, "播放"));
        if (next) builder.addAction(action("next", android.R.drawable.ic_media_next, "下一首"));
        style.setShowActionsInCompactView(previous && next ? new int[]{0, 1, 2}
            : previous || next ? new int[]{0, 1} : new int[]{0});
        return builder.build();
    }

    private Notification.Action action(String command, int icon, String label) {
        Intent intent = new Intent(this, RoomMediaService.class).setAction(command);
        PendingIntent pending = PendingIntent.getService(this, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), label, pending).build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.getAction() != null) dispatch(intent.getAction(), 0);
        stopSelf(startId); // The service lives with the bound WebView.
        return START_NOT_STICKY;
    }

    private void dispatch(String command, long position) {
        if (commandHandler == null || session == null) return;
        switch (command) {
            case "play" -> {
                if (isPlaying()) return;
                if (promote()) {
                    mainThread.removeCallbacks(demote);
                    mainThread.postDelayed(demote, 10_000);
                }
            }
            case "pause", "pause-local" -> { if (!isPlaying()) return; }
            case "next" -> { if ((actions & PlaybackState.ACTION_SKIP_TO_NEXT) == 0) return; }
            case "previous" -> { if ((actions & PlaybackState.ACTION_SKIP_TO_PREVIOUS) == 0) return; }
            case "seek" -> {
                if ((actions & PlaybackState.ACTION_SEEK_TO) == 0) return;
                position = Math.max(0, Math.min(position, track.duration()));
            }
            default -> { return; }
        }
        commandHandler.run(command, position);
    }

    void refreshForeground() {
        if (isPlaying() && !foreground && notification != null) promote();
    }

    private boolean promote() {
        try {
            startForeground(NOTIFICATION, notification);
            foreground = true;
        } catch (IllegalStateException | SecurityException foregroundStartDenied) {
            return false;
        }
        return true;
    }

    private void leaveForeground() {
        if (!foreground) return;
        stopForeground(STOP_FOREGROUND_DETACH);
        foreground = false;
    }

    void clear() {
        mainThread.removeCallbacks(demote);
        listenForRouteLoss(false);
        clearArtwork();
        if (session != null) session.release();
        session = null;
        track = null;
        notification = null;
        state = PlaybackState.STATE_NONE;
        actions = 0;
        leaveForeground();
        notifications.cancel(NOTIFICATION);
    }

    @Override public void onDestroy() {
        clear();
        artworkWorker.shutdownNow();
        commandHandler = null;
        super.onDestroy();
    }
}
