package xyz.otisuki.tongpin;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.zip.ZipFile;

/** Serves one immutable bundle at the site's origin so the WebView keeps its normal session. */
final class BundledWebAssets implements AutoCloseable {
    private static final String ROOT = "tongpin-web";
    private static final String MAIN = "music.html";
    private static final String NAME = "[A-Za-z0-9][A-Za-z0-9_-]*(?:\\.[A-Za-z0-9_-]+)*";
    private static final Pattern ROOT_FILE = Pattern.compile(NAME + "\\.(?:js|css)");
    private static final Pattern ICON = Pattern.compile("assets/" + NAME + "\\.svg");
    private static final Pattern FONT_FILE = Pattern.compile("fonts/" + NAME + "\\.(?:woff2|txt)");
    private static final Pattern PLAYBACK_PREVIEW = Pattern.compile("playback-previews/" + NAME + "\\.webp");
    private static final String FOLIA_ENTRY = "folia/index.html";
    private static final Pattern FOLIA_FILE = Pattern.compile("folia/" + NAME + "\\.(?:js|css|json|txt)");
    private static final Pattern FOLIA_ASSET = Pattern.compile(
        "folia/assets/" + NAME + "\\.(?:js|css|json|txt|svg|png|jpe?g|webp|woff2?|wasm)");
    private static final Map<String, String> HEADERS;

    static {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        HEADERS = Collections.unmodifiableMap(headers);
    }

    private final AssetManager assets;
    private final String host;
    private final String mount;
    private final Set<String> files;
    private final ZipFile zip;

    BundledWebAssets(AssetManager assets, String host, String mount, WebAssetUpdates.Bundle update) throws IOException {
        this.assets = assets;
        this.host = host;
        this.mount = mount;
        files = update == null ? packagedFiles(assets) : update.files();
        zip = update == null ? null : new ZipFile(update.archive());
    }

    static Set<String> packagedFiles(AssetManager assets) throws IOException {
        Set<String> paths = new HashSet<>();
        paths.add(MAIN);
        add(paths, assets, "");
        add(paths, assets, "assets/");
        add(paths, assets, "playback-previews/");
        add(paths, assets, "vendor/");
        add(paths, assets, "folia/");
        add(paths, assets, "folia/assets/");
        return paths;
    }

    static Set<String> requiredUpdateFiles(AssetManager assets) throws IOException {
        Set<String> paths = packagedFiles(assets);
        // Rendered Folia files have content hashes in their names, which change in every new bundle.
        paths.removeIf(path -> path.startsWith("folia/assets/"));
        return paths;
    }

    private static void add(Set<String> paths, AssetManager assets, String dir) throws IOException {
        String folder = dir.isEmpty() ? ROOT : ROOT + "/" + dir.substring(0, dir.length() - 1);
        for (String name : assets.list(folder)) {
            String path = dir + name;
            if (validArchivePath(path)) paths.add(path);
        }
    }

    static boolean validArchivePath(String path) {
        return !FONT_FILE.matcher(path).matches() && mimeType(path) != null;
    }

    private static String mimeType(String path) {
        if (path.length() > 128) return null;
        if (MAIN.equals(path) || "open-source.html".equals(path) || FOLIA_ENTRY.equals(path)) return "text/html";
        if ("AGPL-3.0.txt".equals(path) || "vendor/qrcode.LICENSE.txt".equals(path)) return "text/plain";
        if ("vendor/qrcode.js".equals(path)) return "text/javascript";
        if ("assets/qq-group.png".equals(path)) return "image/png";
        if (FONT_FILE.matcher(path).matches()) return path.endsWith(".woff2") ? "font/woff2" : "text/plain";
        if (ROOT_FILE.matcher(path).matches()) return path.endsWith(".js") ? "text/javascript" : "text/css";
        if (PLAYBACK_PREVIEW.matcher(path).matches()) return "image/webp";
        if (FOLIA_FILE.matcher(path).matches() || FOLIA_ASSET.matcher(path).matches()) {
            return switch (path.substring(path.lastIndexOf('.') + 1)) {
                case "js" -> "text/javascript";
                case "css" -> "text/css";
                case "json" -> "application/json";
                case "txt" -> "text/plain";
                case "svg" -> "image/svg+xml";
                case "png" -> "image/png";
                case "jpg", "jpeg" -> "image/jpeg";
                case "webp" -> "image/webp";
                case "woff" -> "font/woff";
                case "woff2" -> "font/woff2";
                case "wasm" -> "application/wasm";
                default -> null;
            };
        }
        return ICON.matcher(path).matches() ? "image/svg+xml" : null;
    }

    WebResourceResponse intercept(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!"GET".equals(request.getMethod()) || !TrustedWebClient.httpsHost(uri, host)) return null;
        String path = uri.getEncodedPath();
        if (path == null || !path.startsWith(mount) || request.isForMainFrame() != mount.equals(path)) return null;
        String file = request.isForMainFrame() ? MAIN : path.substring(mount.length());
        String mime = mimeType(file);
        if (mime == null || (!request.isForMainFrame() && MAIN.equals(file))) return null;
        // The offline fonts ship with the APK and its licenses. Shared web updates
        // must also fit older clients which have a smaller archive size limit.
        boolean bundledFont = FONT_FILE.matcher(file).matches();
        if (!bundledFont && !files.contains(file)) return zip == null ? null : error(404, "Asset absent from bundle");
        try {
            InputStream input = zip == null || bundledFont ? assets.open(ROOT + "/" + file, AssetManager.ACCESS_STREAMING)
                : zip.getInputStream(zip.getEntry(file));
            if (input != null) return new WebResourceResponse(mime, "UTF-8", 200, "OK", HEADERS, input);
        } catch (IOException | IllegalStateException missing) {
            // A retired WebView may still be finishing a resource request.
        }
        return error(500, "Bundled asset unavailable");
    }

    private static WebResourceResponse error(int status, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason, HEADERS, new ByteArrayInputStream(new byte[0]));
    }

    @Override public void close() {
        try {
            if (zip != null) zip.close();
        } catch (IOException ignored) { }
    }
}
