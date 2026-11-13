package xyz.otisuki.tongpin;

import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

final class AppUpdates {
    static final boolean ENABLED = "music-direct.otisuki.xyz".equals(BuildConfig.SITE_HOST);
    private static final String TAG = "TongpinUpdate";
    private static final String DOWNLOADS = BuildConfig.SITE_ORIGIN + "/music/downloads/";
    private static final String APK_MIME = "application/vnd.android.package-archive";
    private static final String CACHE_DIRECTORY = "app-updates";
    private static final int INSTALL_PERMISSION_RESULT = 4;
    private static final int MAX_APK_BYTES = 64 * 1024 * 1024;
    private static final long DOWNLOAD_TIMEOUT_MS = 2 * 60_000L;
    static final Pattern VERSION_NAME = Pattern.compile("[0-9]{1,5}(?:\\.[0-9]{1,5}){2,3}");

    record Release(int code, String version, int minSdk, String apk, int bytes,
                           String sha256, String notes) {}

    private final MainActivity activity;
    private final BooleanSupplier focusedForeground;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private int downloadAttempt;
    private boolean closed;
    private Future<?> work;
    private AlertDialog dialog;
    private Release awaitingPermission;
    private Release pendingDownload;
    private File readyApk;

    AppUpdates(MainActivity activity, BooleanSupplier focusedForeground) {
        this.activity = activity;
        this.focusedForeground = focusedForeground;
    }

    boolean busy() {
        return work != null || dialog != null || awaitingPermission != null || pendingDownload != null || readyApk != null;
    }

    void present() {
        if (closed || !focusedForeground.getAsBoolean() || work != null || dialog != null || awaitingPermission != null) return;
        if (readyApk != null) {
            File apk = readyApk;
            readyApk = null;
            openInstaller(apk);
        } else if (pendingDownload != null) {
            Release release = pendingDownload;
            pendingDownload = null;
            startDownload(release);
        }
    }

    void requestDownload(Release release) {
        dismissDialog();
        if (activity.getPackageManager().canRequestPackageInstalls()) {
            startDownload(release);
            return;
        }
        show(new AlertDialog.Builder(activity)
            .setTitle("允许同频安装更新")
            .setMessage("首次更新需要在系统设置中允许同频安装应用。开启后返回同频，继续下载。")
            .setNegativeButton("取消", null)
            .setPositiveButton("前往设置", (prompt, button) -> {
                awaitingPermission = release;
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.fromParts("package", activity.getPackageName(), null));
                try {
                    activity.startActivityForResult(settings, INSTALL_PERMISSION_RESULT);
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    awaitingPermission = null;
                    toast("无法打开安装权限设置。可从同频网页下载安装包。");
                }
            }));
    }

    boolean onActivityResult(int requestCode) {
        if (requestCode != INSTALL_PERMISSION_RESULT) return false;
        Release release = awaitingPermission;
        awaitingPermission = null;
        if (release != null && activity.getPackageManager().canRequestPackageInstalls()) pendingDownload = release;
        present();
        return true;
    }

    private void startDownload(Release release) {
        final int attempt = ++downloadAttempt;
        show(new AlertDialog.Builder(activity)
            .setTitle("正在下载同频 " + release.version())
            .setMessage("校验通过后会打开系统安装界面。")
            .setCancelable(false)
            .setNegativeButton("取消", (prompt, button) -> {
                downloadAttempt++;
                if (work != null) work.cancel(true);
                work = null;
            }));
        work = worker.submit(() -> {
            File apk = null;
            try {
                apk = download(release);
            } catch (Exception error) {
                if (!Thread.currentThread().isInterrupted()) Log.i(TAG, "download-failed: " + error.getClass().getSimpleName());
            }
            File verified = apk;
            activity.runOnUiThread(() -> finishDownload(attempt, verified));
        });
    }

    private void finishDownload(int attempt, File apk) {
        if (closed || attempt != downloadAttempt) {
            if (apk != null) apk.delete();
            return;
        }
        work = null;
        readyApk = apk;
        dismissDialog();
        if (apk == null) toast("更新下载或校验失败，请重新检查更新。");
        else present();
    }

    private void openInstaller(File apk) {
        PackageManager packages = activity.getPackageManager();
        if (!packages.canRequestPackageInstalls()) {
            toast("请允许同频安装应用后重新检查更新。");
            return;
        }
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", apk);
        Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, APK_MIME)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        List<ResolveInfo> installers = packages.queryIntentActivities(install,
            PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_SYSTEM_ONLY);
        if (!installers.isEmpty()) {
            var installer = installers.get(0).activityInfo;
            install.setComponent(new ComponentName(installer.packageName, installer.name));
            try {
                activity.startActivity(install);
                Log.i(TAG, "installer-opened");
                return;
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                Log.i(TAG, "installer-unavailable");
            }
        }
        toast("系统安装器无法打开。可从同频网页下载安装包。");
    }

    Release readRelease() throws Exception {
        HttpsURLConnection connection = connect("android-update.json", 2_300, 2_300);
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            transfer(input, output, 16_384, null, SystemClock.elapsedRealtime() + 5_000);
            JSONObject json = new JSONObject(output.toString(StandardCharsets.UTF_8.name()));
            if (!Integer.valueOf(1).equals(json.get("schema")) || !activity.getPackageName().equals(json.get("packageName"))
                    || !BuildConfig.SITE_HOST.equals(json.get("siteHost"))
                    || !(json.get("versionCode") instanceof Integer code) || code < 1
                    || !(json.get("minSdk") instanceof Integer minSdk) || minSdk < 1 || minSdk > 1_000
                    || !(json.get("size") instanceof Integer bytes) || bytes < 1 || bytes > MAX_APK_BYTES
                    || !(json.get("versionName") instanceof String version) || !VERSION_NAME.matcher(version).matches()
                    || !(json.get("sha256") instanceof String digest) || !digest.matches("[0-9a-f]{64}")
                    || !(json.get("apk") instanceof String apk) || !apk.equals("Tongpin-Android-" + code + "-" + digest.substring(0, 16) + ".apk")
                    || !(json.get("notes") instanceof String notes) || notes.length() > 600) {
                throw new IOException("Invalid update manifest");
            }
            return new Release(code, version, minSdk, apk, bytes, digest, notes);
        } finally {
            connection.disconnect();
        }
    }

    private File download(Release release) throws Exception {
        File directory = new File(activity.getCacheDir(), CACHE_DIRECTORY);
        if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Missing update cache");
        File[] expired = directory.listFiles(file -> file.getName().startsWith("update-")
            && file.lastModified() < System.currentTimeMillis() - 24 * 60 * 60_000L);
        if (expired != null) for (File file : expired) file.delete();
        File apk = File.createTempFile("update-", ".apk", directory);
        boolean verified = false;
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            HttpsURLConnection connection = connect(release.apk(), 8_000, 10_000);
            try (InputStream input = connection.getInputStream(); OutputStream output = new FileOutputStream(apk)) {
                long size = connection.getContentLengthLong();
                if (size != -1 && size != release.bytes()) throw new IOException("Invalid download size");
                int count = transfer(input, output, release.bytes(), digest, SystemClock.elapsedRealtime() + DOWNLOAD_TIMEOUT_MS);
                if (count != release.bytes()) throw new IOException("Incomplete APK");
            } finally {
                connection.disconnect();
            }
            byte[] expected = new byte[32];
            for (int i = 0; i < expected.length; i++) expected[i] = (byte) Integer.parseInt(release.sha256().substring(i * 2, i * 2 + 2), 16);
            if (!MessageDigest.isEqual(digest.digest(), expected)) throw new IOException("APK checksum mismatch");
            verifyArchive(apk, release);
            verified = true;
            Log.i(TAG, "apk-verified: " + release.code());
            return apk;
        } finally {
            if (!verified) apk.delete();
        }
    }

    private void verifyArchive(File apk, Release release) throws Exception {
        PackageManager packages = activity.getPackageManager();
        PackageInfo current = packages.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        PackageInfo archive = packages.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
        Signature[] signers = current.signingInfo == null ? null : current.signingInfo.getApkContentsSigners();
        if (archive == null || !current.packageName.equals(archive.packageName)
                || archive.getLongVersionCode() <= current.getLongVersionCode()
                || archive.getLongVersionCode() != release.code() || !release.version().equals(archive.versionName)
                || archive.applicationInfo == null || archive.applicationInfo.minSdkVersion != release.minSdk()
                || signers == null || signers.length == 0 || archive.signingInfo == null
                || !Arrays.equals(signers, archive.signingInfo.getApkContentsSigners())) {
            throw new IOException("Incompatible or unsigned APK");
        }
    }

    private static HttpsURLConnection connect(String file, int connectTimeout, int readTimeout) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(DOWNLOADS + file).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(connectTimeout);
        connection.setReadTimeout(readTimeout);
        connection.setRequestProperty("Cache-Control", "no-cache");
        connection.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (connection.getResponseCode() == 200) return connection;
            throw new IOException("Update download unavailable");
        } catch (IOException failure) {
            connection.disconnect();
            throw failure;
        }
    }

    private static int transfer(InputStream input, OutputStream output, int limit, MessageDigest digest, long deadline) throws IOException {
        byte[] buffer = new byte[16_384];
        int size = 0;
        for (int read; (read = input.read(buffer)) != -1;) {
            size += read;
            if (size > limit || Thread.currentThread().isInterrupted() || SystemClock.elapsedRealtime() > deadline) {
                throw new IOException("Update transfer stopped");
            }
            output.write(buffer, 0, read);
            if (digest != null) digest.update(buffer, 0, read);
        }
        return size;
    }

    private void show(AlertDialog.Builder builder) {
        AlertDialog next = builder.create();
        dialog = next;
        next.setOnDismissListener(ignored -> {
            if (dialog == next) dialog = null;
        });
        if (next.getWindow() != null) next.getWindow().setWindowAnimations(R.style.UpdateDialogAnimation);
        next.show();
    }

    private void dismissDialog() {
        if (dialog != null) dialog.dismiss();
        dialog = null;
    }

    private void toast(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }

    void close() {
        closed = true;
        worker.shutdownNow();
        dismissDialog();
        if (readyApk != null) readyApk.delete();
    }
}
