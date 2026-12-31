package xyz.otisuki.tongpin;

import androidx.annotation.RequiresApi;
import androidx.webkit.WebViewFeature;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.Spatializer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.webkit.JavaScriptReplyProxy;
import java.io.IOException;
import java.net.URI;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

// Only the active, trusted music document can own this decoder. A WebView
// media notification alone does not affect the attributes of its audio track.
@RequiresApi(33)
final class SpatialOutput {
    private static final AudioAttributes MUSIC = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .setIsContentSpatialized(false)
        .setSpatializationBehavior(AudioAttributes.SPATIALIZATION_BEHAVIOR_AUTO)
        .build();

    private final Context context;
    private final AudioManager manager;
    private final Runnable pauseLocal;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Spatializer watched;
    private JavaScriptReplyProxy route;
    private final Spatializer.OnSpatializerStateChangedListener routeListener =
        new Spatializer.OnSpatializerStateChangedListener() {
            @Override public void onSpatializerEnabledChanged(Spatializer output, boolean enabled) { reportRoute(); }
            @Override public void onSpatializerAvailableChanged(Spatializer output, boolean available) { reportRoute(); }
        };
    private MediaPlayer player;
    private JavaScriptReplyProxy reply;
    private AudioFocusRequest focus;
    private String session;
    private boolean ready;
    private boolean playing;
    private boolean buffering;
    private int seek;
    private int seekTarget;
    private int outstandingSeek;
    private float speed;
    private float actualSpeed;

    SpatialOutput(Context context, Runnable pauseLocal) {
        this.context = context.getApplicationContext();
        manager = this.context.getSystemService(AudioManager.class);
        this.pauseLocal = pauseLocal;
    }

    private static boolean allowed(String url) {
        try {
            URI uri = URI.create(url);
            String host = uri.getHost();
            return "https".equals(uri.getScheme()) && host != null && uri.getPort() == -1
                && uri.getRawUserInfo() == null && uri.getRawFragment() == null
                && (host.endsWith(".music.126.net") || host.equals("aqqmusic.tc.qq.com")
                    || host.equals("stream.qqmusic.qq.com") || host.endsWith(".stream.qqmusic.qq.com")
                    || host.equals("sharefs.kugou.com") || host.equals("sharefs.tx.kugou.com")
                    || host.equals("fsandroid.kugou.com") || host.equals("fsmobile.tx.kugou.com"));
        } catch (IllegalArgumentException invalid) { return false; }
    }

    void command(String data, JavaScriptReplyProxy channel) {
        if (data == null || data.length() > 10000) return;
        try {
            JSONObject message = new JSONObject(data);
            if ("watch".equals(message.optString("action"))) {
                if (watched == null) {
                    watched = manager.getSpatializer();
                    watched.addOnSpatializerStateChangedListener(context.getMainExecutor(), routeListener);
                }
                route = channel;
                reportRoute();
                return;
            }
            String id = message.optString("id");
            if (!id.matches("[a-z0-9-]{1,48}")) return;
            String action = message.optString("action");
            if ("load".equals(action)) {
                release();
                session = id;
                reply = channel;
                prepare(message.optString("url"));
                return;
            }
            if (!id.equals(session)) return;
            if ("release".equals(action)) { release(); return; }
            if (!ready) return;
            switch (action) {
                case "play" -> start();
                case "pause" -> pause();
                case "seek" -> {
                    seek = message.getInt("serial");
                    seekTarget = Math.max(0, Math.min(player.getDuration(), message.getInt("ms")));
                    if (outstandingSeek == 0) seekToTarget();
                }
                case "volume" -> {
                    float gain = (float) Math.max(0, Math.min(1, message.getDouble("value")));
                    player.setVolume(gain, gain);
                }
                case "rate" -> {
                    speed = (float) Math.max(.5, Math.min(2, message.getDouble("value")));
                    // MediaPlayer.setPlaybackParams can implicitly start a paused player.
                    if (playing) {
                        player.setPlaybackParams(player.getPlaybackParams().setSpeed(speed));
                        actualSpeed = speed;
                    }
                }
            }
        } catch (JSONException ignored) {
            // A malformed command must not affect the current track.
        } catch (IOException | RuntimeException unavailable) {
            fallback();
        }
    }

    private boolean available(Spatializer output) {
        return output != null && output.isAvailable() && output.isEnabled()
            && output.getImmersiveAudioLevel() != Spatializer.SPATIALIZER_IMMERSIVE_LEVEL_NONE;
    }

    private void reportRoute() {
        if (route == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        try { route.postMessage(available(watched) ? "enabled" : "disabled"); }
        catch (RuntimeException detached) { close(); }
    }

    void close() {
        release();
        route = null;
        if (watched != null) {
            try { watched.removeOnSpatializerStateChangedListener(routeListener); }
            catch (RuntimeException detached) { /* Service or listener already gone. */ }
        }
        watched = null;
    }

    private void prepare(String url) throws IOException {
        if (!allowed(url)) { fallback(); return; }
        Spatializer spatializer = manager.getSpatializer();
        // Eligibility also depends on the decoded channel layout. Preserve
        // that layout and let the OS decide, including OEM stereo policies.
        if (!available(spatializer)) {
            fallback();
            return;
        }
        player = new MediaPlayer();
        player.setAudioAttributes(MUSIC);
        player.setOnPreparedListener(media -> {
            if (media != player) return;
            if (media.getDuration() <= 0) { fallback(); return; }
            ready = true;
            Log.d("SpatialOutput", "Native music route, head tracker available=" + spatializer.isHeadTrackerAvailable());
            send("ready", media.getDuration());
        });
        player.setOnErrorListener((media, what, extra) -> {
            if (media == player) fallback();
            return true;
        });
        player.setOnSeekCompleteListener(media -> {
            if (media != player) return;
            // MediaPlayer coalesces seeks. Acknowledge only the newest request.
            if (outstandingSeek != seek) {
                try { seekToTarget(); } catch (IllegalStateException failed) { fallback(); }
                return;
            }
            outstandingSeek = 0;
            send("seeked", media.getCurrentPosition());
        });
        player.setOnCompletionListener(media -> {
            if (media != player) return;
            playing = buffering = false;
            dropFocus();
            send("ended", media.getDuration());
        });
        player.setOnInfoListener((media, what, extra) -> {
            if (media != player || !ready || !playing) return false;
            if (what == MediaPlayer.MEDIA_INFO_BUFFERING_START || what == MediaPlayer.MEDIA_INFO_BUFFERING_END) {
                buffering = what == MediaPlayer.MEDIA_INFO_BUFFERING_START;
                send(buffering ? "waiting" : "playing", media.getCurrentPosition());
            }
            return false;
        });
        // Avoid passing signed query parameters to a different host after a redirect.
        player.setDataSource(context, Uri.parse(url), Map.of("android-allow-cross-domain-redirect", "0"));
        player.prepareAsync();
    }

    private void seekToTarget() {
        outstandingSeek = seek;
        player.seekTo(seekTarget, MediaPlayer.SEEK_CLOSEST);
    }

    private void start() {
        if (playing) {
            if (!buffering) send("playing", player.getCurrentPosition());
            return;
        }
        if (focus == null) {
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(MUSIC)
                .setOnAudioFocusChangeListener(change -> {
                    if (change < 0 && playing) {
                        try { pause(); } catch (IllegalStateException failed) { release(); }
                        pauseLocal.run();
                    }
                }, handler).build();
            if (manager.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                focus = null;
                send("blocked", 0);
                return;
            }
        }
        player.start();
        playing = true;
        if (speed != actualSpeed) {
            player.setPlaybackParams(player.getPlaybackParams().setSpeed(speed));
            actualSpeed = speed;
        }
        send("playing", player.getCurrentPosition());
        handler.removeCallbacks(tick);
        if (playing) handler.postDelayed(tick, 250);
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!playing) return;
            try {
                if (!buffering) send("time", player.getCurrentPosition());
            } catch (IllegalStateException failed) { fallback(); return; }
            if (playing) handler.postDelayed(this, 250);
        }
    };

    private void pause() {
        if (playing) player.pause();
        playing = buffering = false;
        dropFocus();
        send("paused", player.getCurrentPosition());
    }

    private void dropFocus() {
        handler.removeCallbacks(tick);
        if (focus != null) manager.abandonAudioFocusRequest(focus);
        focus = null;
    }

    private void send(String event, int ms) {
        try {
            if (reply == null) return;
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                reply.postMessage(new JSONObject().put("id", session).put("event", event)
                    .put("ms", ms).put("serial", seek).toString());
            } else release();
        } catch (JSONException | RuntimeException detached) { release(); }
    }

    private void fallback() {
        if (reply != null) send("fallback", 0);
        release();
    }

    private void release() {
        ready = playing = buffering = false;
        seek = outstandingSeek = 0;
        speed = actualSpeed = 1;
        session = null;
        reply = null;
        dropFocus();
        if (player != null) player.release();
        player = null;
    }
}
