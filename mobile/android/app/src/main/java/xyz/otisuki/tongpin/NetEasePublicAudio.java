package xyz.otisuki.tongpin;

import android.os.SystemClock;
import java.io.IOException;
import java.net.CookieHandler;
import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/** Checks only the fixed anonymous NetEase song route and its HTTPS audio CDN. */
final class NetEasePublicAudio {
    private static final int MAX_REDIRECTS = 3;
    private static final int MAX_LOCATION_LENGTH = 8_192;
    private static final int TIMEOUT_MS = 3_500;
    private static final int MAX_IO_WAIT_MS = 1_350;
    private static final Pattern TRACK_ID = Pattern.compile("[0-9]{1,24}");
    private static final Pattern FIRST_BYTE = Pattern.compile("bytes 0-0/[1-9][0-9]*", Pattern.CASE_INSENSITIVE);

    private NetEasePublicAudio() {}

    static boolean validTrackId(String value) {
        return value != null && TRACK_ID.matcher(value).matches();
    }

    private static URI nextAudioRoute(URI current, String location) {
        if (location == null || location.length() > MAX_LOCATION_LENGTH) return null;
        URI next = current.resolve(location);
        String host = next.getHost();
        String scheme = next.getScheme();
        String path = next.getRawPath();
        if (host == null || !host.toLowerCase(Locale.ROOT).endsWith(".music.126.net")
            || !("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
            || next.getRawUserInfo() != null || next.getRawFragment() != null
            || (next.getPort() != -1 && next.getPort() != 443)
            || path == null || !path.toLowerCase(Locale.ROOT).endsWith(".mp3")) return null;
        String exactRoute = next.toASCIIString();
        // Preserve the provider-signed path and query while never issuing HTTP.
        return URI.create("https:" + exactRoute.substring(exactRoute.indexOf(':') + 1));
    }

    static String resolve(String trackId) {
        // WebView cookies are separate. Decline the anonymous probe if a
        // process-wide URLConnection cookie handler has been installed.
        if (!validTrackId(trackId) || CookieHandler.getDefault() != null) return null;
        long deadline = SystemClock.elapsedRealtime() + TIMEOUT_MS;
        URI destination = URI.create("https://music.163.com/song/media/outer/url?id=" + trackId + ".mp3");
        try {
            for (int redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
                long remaining = deadline - SystemClock.elapsedRealtime();
                if (remaining <= 0 || Thread.currentThread().isInterrupted()) return null;
                int wait = (int) Math.min(remaining, MAX_IO_WAIT_MS);
                HttpsURLConnection connection = (HttpsURLConnection) destination.toURL().openConnection();
                try {
                    connection.setInstanceFollowRedirects(false);
                    connection.setUseCaches(false);
                    connection.setConnectTimeout(wait);
                    connection.setReadTimeout(wait);
                    connection.setRequestProperty("Accept", "audio/mpeg");
                    connection.setRequestProperty("Accept-Encoding", "identity");
                    connection.setRequestProperty("Range", "bytes=0-0");
                    int status = connection.getResponseCode();
                    if (SystemClock.elapsedRealtime() >= deadline || Thread.currentThread().isInterrupted()) return null;
                    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                        if (redirects == MAX_REDIRECTS) return null;
                        destination = nextAudioRoute(destination, connection.getHeaderField("Location"));
                        if (destination == null) return null;
                        continue;
                    }
                    String type = connection.getContentType();
                    if (type == null) return null;
                    String mime = type.split(";", 2)[0].trim();
                    if (!"audio/mpeg".equalsIgnoreCase(mime) && !"audio/mp3".equalsIgnoreCase(mime)) return null;
                    long length = connection.getContentLengthLong();
                    String range = connection.getHeaderField("Content-Range");
                    if ((status == 206 && range != null && FIRST_BYTE.matcher(range).matches() && (length == -1 || length == 1))
                        || (status == 200 && length > 0)) return destination.toASCIIString();
                    return null;
                } finally {
                    connection.disconnect();
                }
            }
        } catch (IOException | IllegalArgumentException unavailable) {
            return null;
        }
        return null;
    }
}
