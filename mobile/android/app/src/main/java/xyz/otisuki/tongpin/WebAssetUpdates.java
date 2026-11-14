package xyz.otisuki.tongpin;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.zip.CRC32;
import java.util.zip.ZipFile;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Verifies a complete immutable ZIP before any of its contents are exposed to the WebView. */
final class WebAssetUpdates {
    static final String TAG = "TongpinWebUpdate";
    static final int BASELINE = BuildConfig.WEB_BASELINE_REVISION;
    private static final String URL_ROOT = BuildConfig.SITE_ORIGIN + "/music/android-web-updates/";
    private static final int MAX_MANIFEST = 16_384;
    private static final int MAX_ARCHIVE = 16 * 1024 * 1024;
    private static final int MAX_EXPANDED = 32 * 1024 * 1024;
    private static final int MAX_ENTRY = 8 * 1024 * 1024;
    private static final int MAX_ENTRIES = 256;
    private static final Object STATE_LOCK = new Object();
    // A trial left by a process that died before readiness is rolled back on the next open.
    private static String liveTrial;

    record Release(int revision, String version, String archive, int bytes, String sha256,
                   String notes, String envelope) {}
    record Bundle(Release release, File archive, Set<String> files, String trial) {
        Bundle trial(String token) { return new Bundle(release, archive, files, token); }
    }
    record Boot(Bundle active, Bundle pending, int floor) {}
    private record State(Release active, Release previous, Release pending, String trial, int floor) {}

    private final Context context;
    private final File directory;
    private final File stateFile;
    private PublicKey key;

    WebAssetUpdates(Context context) {
        this.context = context.getApplicationContext();
        directory = new File(context.getNoBackupFilesDir(), "web-updates/" + BuildConfig.SITE_HOST + "-" + BuildConfig.VERSION_CODE);
        stateFile = new File(directory, "state.json");
    }

    Boot inspect() throws Exception {
        synchronized (STATE_LOCK) {
            State old = state();
            Release pending = old.pending();
            String trial = old.trial();
            if (trial != null && !trial.equals(liveTrial)) {
                Log.i(TAG, "rollback-interrupted: " + pending.revision());
                pending = null;
                trial = null;
            }
            Bundle active = tryOpen(old.active());
            Release previous = old.previous();
            if (active == null) {
                active = tryOpen(previous);
                previous = null;
            }
            Bundle staged = trial == null ? tryOpen(pending) : null;
            if (trial == null && staged == null) pending = null;
            if (Thread.currentThread().isInterrupted()) throw new IOException("Web update inspection stopped");
            State next = new State(release(active), previous, pending, trial, old.floor());
            if (!next.equals(old)) writeState(next);
            prune(next);
            return new Boot(active, staged, next.floor());
        }
    }

    int floor() {
        synchronized (STATE_LOCK) {
            return state().floor();
        }
    }

    Release check() throws Exception {
        HttpsURLConnection connection = connect("manifest.json", 2_300, 2_300);
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            transfer(input, output, MAX_MANIFEST, null, SystemClock.elapsedRealtime() + 2_500);
            return verify(new String(output.toByteArray(), StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
    }

    Bundle download(Release release) throws Exception {
        synchronized (STATE_LOCK) {
            State state = state();
            if (release.revision() <= state.floor() || state.trial() != null) throw new IOException("Superseded web update");
            ensureDirectory();
        }
        long deadline = SystemClock.elapsedRealtime() + 45_000;
        File temporary = File.createTempFile("download-", ".part", directory);
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            HttpsURLConnection connection = connect(release.archive(), 6_000, 6_000);
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(temporary)) {
                long size = connection.getContentLengthLong();
                if ((size != -1 && size != release.bytes()) || transfer(input, output, release.bytes(), digest, deadline) != release.bytes()) {
                    throw new IOException("Incomplete web archive");
                }
                output.getFD().sync();
            } finally {
                connection.disconnect();
            }
            verifyHash(release, digest.digest());
            Set<String> files = checkZip(temporary, deadline);
            synchronized (STATE_LOCK) {
                State old = state();
                if (release.revision() <= old.floor() || old.trial() != null || Thread.currentThread().isInterrupted()) {
                    throw new IOException("Superseded web update");
                }
                File finalArchive = new File(directory, release.archive());
                Files.move(temporary.toPath(), finalArchive.toPath(), StandardCopyOption.ATOMIC_MOVE);
                State next = new State(old.active(), old.previous(), release, null, release.revision());
                writeState(next);
                prune(next);
                Log.i(TAG, "staged: " + release.revision());
                return new Bundle(release, finalArchive, files, null);
            }
        } finally {
            temporary.delete();
        }
    }

    Bundle beginTrial(Bundle candidate) throws Exception {
        synchronized (STATE_LOCK) {
            State old = state();
            if (!candidate.release().equals(old.pending()) || old.trial() != null) throw new IOException("Superseded staged update");
            String token = UUID.randomUUID().toString();
            writeState(new State(old.active(), old.previous(), old.pending(), token, old.floor()));
            liveTrial = token;
            Log.i(TAG, "trial: " + candidate.release().revision());
            return candidate.trial(token);
        }
    }

    void abandon(Bundle trial) {
        if (trial == null || trial.trial() == null) return;
        synchronized (STATE_LOCK) {
            if (trial.trial().equals(liveTrial)) liveTrial = null;
        }
    }

    void ready(Bundle bundle) throws Exception {
        if (bundle.trial() == null) return;
        synchronized (STATE_LOCK) {
            State old = state();
            if (!bundle.trial().equals(old.trial())) return;
            State next = new State(old.pending(), old.active(), null, null, old.floor());
            writeState(next);
            liveTrial = null;
            prune(next);
            Log.i(TAG, "active: " + bundle.release().revision());
        }
    }

    Bundle rollback(Bundle failed) throws Exception {
        synchronized (STATE_LOCK) {
            State old = state();
            State next = old;
            if (failed.trial() != null && failed.trial().equals(old.trial())) {
                next = new State(old.active(), old.previous(), null, null, old.floor());
                liveTrial = null;
            } else if (failed.release().equals(old.active())) {
                next = new State(old.previous(), null, old.pending(), old.trial(), old.floor());
            }
            Bundle fallback = tryOpen(next.active());
            if (fallback == null) {
                fallback = tryOpen(next.previous());
                next = new State(release(fallback), null, next.pending(), next.trial(), next.floor());
            }
            if (!next.equals(old)) writeState(next);
            prune(next);
            Log.i(TAG, "rollback: " + failed.release().revision() + " -> " + revision(fallback));
            return fallback;
        }
    }

    private Bundle tryOpen(Release release) {
        if (release == null) return null;
        try {
            File archive = new File(directory, release.archive());
            if (archive.length() != release.bytes()) throw new IOException("Missing or incomplete web archive");
            long deadline = SystemClock.elapsedRealtime() + 2_000;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = Files.newInputStream(archive.toPath())) {
                if (transfer(input, null, release.bytes(), digest, deadline) != release.bytes()) throw new IOException("Truncated web archive");
            }
            verifyHash(release, digest.digest());
            return new Bundle(release, archive, checkZip(archive, deadline), null);
        } catch (Exception invalid) {
            Log.i(TAG, "invalid-local: " + release.revision() + " " + invalid.getClass().getSimpleName());
            return null;
        }
    }

    private Set<String> checkZip(File archive, long deadline) throws IOException {
        Set<String> names = new HashSet<>();
        Set<String> files = new HashSet<>();
        byte[] buffer = new byte[16_384];
        int total = 0;
        try (ZipFile zip = new ZipFile(archive)) {
            if (zip.size() == 0 || zip.size() > MAX_ENTRIES) throw new IOException("Invalid web archive entry count");
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                String name = entry.getName();
                if (!names.add(name)) throw new IOException("Duplicate web archive entry");
                if (("assets/".equals(name) || "vendor/".equals(name)) && entry.getSize() == 0) continue;
                if (!BundledWebAssets.validArchivePath(name) || entry.getSize() < 1 || entry.getSize() > MAX_ENTRY) {
                    throw new IOException("Invalid web archive entry");
                }
                CRC32 crc = new CRC32();
                int size = 0;
                try (InputStream input = zip.getInputStream(entry)) {
                    for (int count; (count = input.read(buffer)) != -1;) {
                        size += count;
                        total += count;
                        if (size > entry.getSize() || total > MAX_EXPANDED) throw new IOException("Expanded web archive exceeds limit");
                        checkDeadline(deadline);
                        crc.update(buffer, 0, count);
                    }
                }
                if (size != entry.getSize() || crc.getValue() != entry.getCrc()) throw new IOException("Corrupt web archive entry");
                files.add(name);
            }
        }
        if (!files.containsAll(BundledWebAssets.requiredUpdateFiles(context.getAssets()))) throw new IOException("Incomplete web bundle");
        return Collections.unmodifiableSet(files);
    }

    private Release verify(String envelope) throws Exception {
        if (envelope.length() > MAX_MANIFEST) throw new IOException("Oversized web manifest");
        JSONObject signed = new JSONObject(envelope);
        if (signed.length() != 2) throw new IOException("Invalid signature envelope");
        byte[] payload = base64Url(signed.getString("payload"));
        byte[] signature = base64Url(signed.getString("signature"));
        Signature verifier = Signature.getInstance("SHA256withRSA");
        verifier.initVerify(key());
        verifier.update(payload);
        if (!verifier.verify(signature)) throw new IOException("Invalid web signature");
        JSONObject manifest = new JSONObject(StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(payload)).toString());
        if (manifest.length() != 10 || !Integer.valueOf(1).equals(manifest.get("schema"))
                || !BuildConfig.SITE_HOST.equals(manifest.get("siteHost"))
                || !(manifest.get("webRevision") instanceof Integer revision) || revision < BASELINE
                || !(manifest.get("minAppVersionCode") instanceof Integer minimum) || minimum < 1 || minimum > BuildConfig.VERSION_CODE
                || !(manifest.get("maxAppVersionCode") instanceof Integer maximum) || maximum < BuildConfig.VERSION_CODE
                || !(manifest.get("size") instanceof Integer bytes) || bytes < 1 || bytes > MAX_ARCHIVE
                || !(manifest.get("versionName") instanceof String version) || !AppUpdates.VERSION_NAME.matcher(version).matches()
                || !(manifest.get("sha256") instanceof String digest) || !digest.matches("[0-9a-f]{64}")
                || !(manifest.get("archive") instanceof String archive) || !archive.equals("Tongpin-Web-" + revision + "-" + digest.substring(0, 16) + ".zip")
                || !(manifest.get("notes") instanceof String notes) || notes.length() > 600) {
            throw new IOException("Invalid or incompatible web manifest");
        }
        return new Release(revision, version, archive, bytes, digest, notes, envelope);
    }

    private synchronized PublicKey key() throws Exception {
        if (key != null) return key;
        try (InputStream input = context.getAssets().open("web-update-public-key.txt");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            transfer(input, output, 4096, null, SystemClock.elapsedRealtime() + 2_000);
            byte[] encoded = Base64.getDecoder().decode(new String(output.toByteArray(), StandardCharsets.US_ASCII).trim());
            key = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(encoded));
            return key;
        }
    }

    private static byte[] base64Url(String input) throws IOException {
        if (!input.matches("[A-Za-z0-9_-]+")) throw new IOException("Invalid signature encoding");
        return Base64.getUrlDecoder().decode(input);
    }

    private static void verifyHash(Release release, byte[] digest) throws IOException {
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) expected[i] = (byte) Integer.parseInt(release.sha256().substring(i * 2, i * 2 + 2), 16);
        if (!MessageDigest.isEqual(digest, expected)) throw new IOException("Invalid web archive hash");
    }

    private State state() {
        if (!stateFile.isFile()) return new State(null, null, null, null, BASELINE);
        try {
            if (stateFile.length() > MAX_MANIFEST * 4) throw new IOException("Oversized web update state");
            JSONObject saved = new JSONObject(new String(Files.readAllBytes(stateFile.toPath()), StandardCharsets.UTF_8));
            Release active = saved.has("active") ? verify(saved.getString("active")) : null;
            Release previous = saved.has("previous") ? verify(saved.getString("previous")) : null;
            Release pending = saved.has("pending") ? verify(saved.getString("pending")) : null;
            String trial = pending == null ? null : saved.optString("trial", null);
            int floor = Math.max(Math.max(revision(active), revision(previous)), Math.max(revision(pending), saved.getInt("floor")));
            return new State(active, previous, pending, trial, floor);
        } catch (Exception invalid) {
            Log.i(TAG, "invalid-state: " + invalid.getClass().getSimpleName());
            return new State(null, null, null, null, BASELINE);
        }
    }

    private void writeState(State state) throws Exception {
        ensureDirectory();
        JSONObject saved = new JSONObject().put("floor", state.floor()).put("trial", state.trial());
        if (state.active() != null) saved.put("active", state.active().envelope());
        if (state.previous() != null) saved.put("previous", state.previous().envelope());
        if (state.pending() != null) saved.put("pending", state.pending().envelope());
        File temporary = File.createTempFile("state-", ".part", directory);
        try {
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                output.write(saved.toString().getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
            }
            Files.move(temporary.toPath(), stateFile.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            temporary.delete();
        }
    }

    private void ensureDirectory() throws IOException {
        if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Missing web update directory");
    }

    private void prune(State state) {
        Set<String> keep = new HashSet<>();
        if (state.active() != null) keep.add(state.active().archive());
        if (state.previous() != null) keep.add(state.previous().archive());
        if (state.pending() != null) keep.add(state.pending().archive());
        File[] archives = directory.listFiles(file -> file.getName().startsWith("Tongpin-Web-") && !keep.contains(file.getName()));
        if (archives != null) for (File file : archives) file.delete();
        long cutoff = System.currentTimeMillis() - 60 * 60_000;
        File[] interrupted = directory.listFiles(file -> file.getName().endsWith(".part") && file.lastModified() < cutoff);
        if (interrupted != null) for (File file : interrupted) file.delete();
    }

    private static Release release(Bundle bundle) { return bundle == null ? null : bundle.release(); }
    private static int revision(Bundle bundle) { return revision(release(bundle)); }
    private static int revision(Release release) { return release == null ? BASELINE : release.revision(); }

    private static HttpsURLConnection connect(String file, int connectTimeout, int readTimeout) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(URL_ROOT + file).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(connectTimeout);
        connection.setReadTimeout(readTimeout);
        connection.setRequestProperty("Cache-Control", "no-cache");
        connection.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (connection.getResponseCode() == 200) return connection;
            throw new IOException("Web update unavailable");
        } catch (IOException failure) {
            connection.disconnect();
            throw failure;
        }
    }

    private static int transfer(InputStream input, OutputStream output, int limit, MessageDigest digest, long deadline) throws IOException {
        byte[] buffer = new byte[16_384];
        int size = 0;
        for (int count; (count = input.read(buffer)) != -1;) {
            size += count;
            if (size > limit) throw new IOException("Web update exceeds limit");
            checkDeadline(deadline);
            if (output != null) output.write(buffer, 0, count);
            if (digest != null) digest.update(buffer, 0, count);
        }
        checkDeadline(deadline);
        return size;
    }

    private static void checkDeadline(long deadline) throws IOException {
        if (Thread.currentThread().isInterrupted() || SystemClock.elapsedRealtime() > deadline) throw new IOException("Web update stopped");
    }
}
