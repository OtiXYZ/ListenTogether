package xyz.otisuki.tongpin;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.SystemClock;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import javax.net.ssl.HttpsURLConnection;

final class RoomArtwork {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_SIDE = 320;
    private static final int TIMEOUT_MS = 3_000;

    private RoomArtwork() {}

    static Bitmap load(String href) {
        long deadline = SystemClock.elapsedRealtime() + 5_000;
        try {
            URI uri = URI.create(href);
            for (int hop = 0; hop < 3 && !expired(deadline); hop++) {
                String host = uri.getHost();
                if (!"https".equals(uri.getScheme()) || uri.getUserInfo() != null || uri.getPort() != -1
                    || host == null || !("y.gtimg.cn".equals(host) || "music.126.net".equals(host)
                        || host.endsWith(".music.126.net"))) return null;
                HttpsURLConnection request = (HttpsURLConnection) uri.toURL().openConnection();
                try {
                    request.setInstanceFollowRedirects(false);
                    request.setConnectTimeout(TIMEOUT_MS);
                    request.setReadTimeout(TIMEOUT_MS);
                    request.setRequestProperty("Referer", "y.gtimg.cn".equals(host) ? "https://y.qq.com/" : "https://music.163.com/");
                    int status = request.getResponseCode();
                    if (status >= 300 && status < 400) {
                        String redirect = request.getHeaderField("Location");
                        if (redirect == null) return null;
                        uri = uri.resolve(redirect);
                        continue;
                    }
                    String type = request.getContentType();
                    if (status != 200 || type == null || !type.startsWith("image/")
                        || request.getContentLengthLong() > MAX_BYTES) return null;
                    try (InputStream stream = request.getInputStream()) {
                        return readBitmap(stream, deadline);
                    }
                } finally {
                    request.disconnect();
                }
            }
        } catch (IOException | IllegalArgumentException unavailable) {
            // The system card can display the track while artwork is unavailable.
        }
        return null;
    }

    private static boolean expired(long deadline) {
        return Thread.currentThread().isInterrupted() || SystemClock.elapsedRealtime() >= deadline;
    }

    private static Bitmap readBitmap(InputStream stream, long deadline) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int count; !expired(deadline);) {
            count = stream.read(chunk);
            if (count == -1) return decode(buffer.toByteArray());
            if (buffer.size() + count > MAX_BYTES) return null;
            buffer.write(chunk, 0, count);
        }
        return null;
    }

    private static Bitmap decode(byte[] bytes) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (options.outWidth <= 0 || options.outHeight <= 0) return null;
        int side = Math.max(options.outWidth, options.outHeight);
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (side > (long) MAX_SIDE * options.inSampleSize) options.inSampleSize *= 2;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
    }
}
