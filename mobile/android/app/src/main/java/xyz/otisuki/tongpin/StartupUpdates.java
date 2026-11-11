package xyz.otisuki.tongpin;

import android.app.AlertDialog;
import android.os.Build;
import android.os.Handler;
import android.os.SystemClock;
import android.util.Log;
import android.widget.Toast;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Coordinates the one startup prompt and keeps resource activation outside an open room. */
final class StartupUpdates {
    private static final long STARTUP_TIMEOUT_MS = 2_500;
    private static final long MANUAL_TIMEOUT_MS = 5_000;
    private static final long CHECK_INTERVAL_MS = 6 * 60 * 60_000L;
    private static final long RETRY_INTERVAL_MS = 5 * 60_000L;

    private static final class Check {
        final boolean startup;
        final boolean manual;
        boolean localDone;
        boolean webDone;
        boolean apkDone = !AppUpdates.ENABLED;
        WebAssetUpdates.Boot local;
        WebAssetUpdates.Release web;
        int webFloor = WebAssetUpdates.BASELINE;
        AppUpdates.Release apk;

        Check(boolean startup, boolean manual) {
            this.startup = startup;
            this.manual = manual;
        }
    }

    private record Offer(AppUpdates.Release apk, WebAssetUpdates.Release web, boolean startup) {}

    private final MainActivity activity;
    private final LoadingPanel loading;
    private final Handler main;
    private final BooleanSupplier canPresent;
    private final Consumer<WebAssetUpdates.Bundle> openPage;
    private final AppUpdates apkUpdates;
    private final WebAssetUpdates webUpdates;
    private final ExecutorService worker = Executors.newFixedThreadPool(3);
    private boolean started;
    private boolean launching = true;
    private boolean closed;
    private boolean working;
    private long nextCheckAt;
    private int offeredApk;
    private int offeredWeb;
    private Check check;
    private Offer offer;
    private AlertDialog dialog;
    private WebAssetUpdates.Bundle active;
    private WebAssetUpdates.Bundle staged;
    private WebAssetUpdates.Bundle trial;

    StartupUpdates(MainActivity activity, LoadingPanel loading, Handler main, BooleanSupplier canPresent,
                   Consumer<WebAssetUpdates.Bundle> openPage, AppUpdates apkUpdates) {
        this.activity = activity;
        this.loading = loading;
        this.main = main;
        this.canPresent = canPresent;
        this.openPage = openPage;
        this.apkUpdates = apkUpdates;
        webUpdates = new WebAssetUpdates(activity);
    }

    void start() {
        if (closed || started) return;
        started = true;
        loading.updating("正在检查更新…");
        beginCheck(true, false);
    }

    void check(boolean manual) {
        if (closed || !started || (manual && !canPresent.getAsBoolean())) return;
        if (launching || check != null || offer != null || dialog != null || working || apkUpdates.busy()) {
            if (manual) toast("正在处理更新，请稍候。");
            return;
        }
        if (!manual && SystemClock.elapsedRealtime() < nextCheckAt) return;
        if (manual) toast("正在检查更新…");
        beginCheck(false, manual);
    }

    private void beginCheck(boolean startup, boolean manual) {
        Check job = new Check(startup, manual);
        check = job;
        main.postAtTime(() -> finishCheck(job), job,
            SystemClock.uptimeMillis() + (startup ? STARTUP_TIMEOUT_MS : MANUAL_TIMEOUT_MS));
        if (startup) {
            worker.execute(() -> {
                WebAssetUpdates.Boot result = null;
                try {
                    result = webUpdates.inspect();
                } catch (Exception error) {
                    logFailure("local", error);
                }
                WebAssetUpdates.Boot local = result;
                activity.runOnUiThread(() -> {
                    job.local = local;
                    job.localDone = true;
                    finishIfComplete(job);
                });
            });
        } else {
            job.localDone = true;
        }
        worker.execute(() -> {
            WebAssetUpdates.Release result = null;
            int floor = WebAssetUpdates.BASELINE;
            try {
                if (!startup) floor = webUpdates.floor();
                result = webUpdates.check();
            } catch (Exception error) {
                logFailure("manifest", error);
            }
            WebAssetUpdates.Release web = result;
            int webFloor = floor;
            activity.runOnUiThread(() -> {
                job.webFloor = webFloor;
                job.web = web;
                job.webDone = true;
                finishIfComplete(job);
            });
        });
        if (AppUpdates.ENABLED) {
            worker.execute(() -> {
                AppUpdates.Release result = null;
                try {
                    result = apkUpdates.readRelease();
                } catch (Exception error) {
                    logFailure("apk-manifest", error);
                }
                AppUpdates.Release apk = result;
                activity.runOnUiThread(() -> {
                    job.apk = apk;
                    job.apkDone = true;
                    finishIfComplete(job);
                });
            });
        }
    }

    private void finishIfComplete(Check job) {
        if (job.localDone && job.webDone && job.apkDone) finishCheck(job);
    }

    private void finishCheck(Check job) {
        if (closed || check != job) return;
        main.removeCallbacksAndMessages(job);
        check = null;
        boolean success = job.apk != null || job.web != null;
        nextCheckAt = SystemClock.elapsedRealtime() + (success ? CHECK_INTERVAL_MS : RETRY_INTERVAL_MS);
        if (job.startup && job.local != null) {
            active = job.local.active();
            staged = job.local.pending();
        }
        AppUpdates.Release apk = job.apk;
        WebAssetUpdates.Release web = job.web;
        if (apk != null && apk.code() <= BuildConfig.VERSION_CODE) Log.i("TongpinUpdate", "up-to-date: " + BuildConfig.VERSION_CODE);
        if (web != null) Log.i(WebAssetUpdates.TAG, "manifest-verified: " + web.revision());
        int floor = job.startup ? (job.local == null ? Integer.MAX_VALUE : job.local.floor()) : job.webFloor;
        if (apk != null && (apk.code() <= BuildConfig.VERSION_CODE || apk.minSdk() > Build.VERSION.SDK_INT
                || (!job.manual && apk.code() <= offeredApk))) apk = null;
        if (web != null && (web.revision() <= floor || (!job.manual && web.revision() <= offeredWeb))) web = null;
        if (apk != null || web != null) {
            offer = new Offer(apk, web, job.startup);
            present();
        } else if (job.startup) {
            openStagedOrActive();
        } else if (job.manual) {
            if (staged != null) toast("网页更新将于下次打开同频时生效。");
            else toast(success ? "当前已是最新版本。" : "暂时无法检查更新，请稍后重试。");
        }
    }

    void present() {
        if (closed || offer == null || dialog != null || !canPresent.getAsBoolean() || apkUpdates.busy()) return;
        Offer next = offer;
        offer = null;
        // Prefer the compatible web update before offering a new native shell.
        boolean apk = next.apk() != null && next.web() == null;
        String notes = apk ? next.apk().notes() : next.web().notes();
        String version = apk ? next.apk().version() : next.web().version();
        if (apk) offeredApk = next.apk().code();
        else offeredWeb = next.web().revision();
        String message = apk ? "当前版本 " + BuildConfig.VERSION_NAME
            : next.startup() ? "下载完成后将打开新版网页。" : "下载完成后，下次打开同频时生效。";
        if (!notes.isBlank()) message += "\n\n" + notes;
        AlertDialog prompt = new AlertDialog.Builder(activity)
            .setTitle((apk ? "同频 " : "同频网页 ") + version + " 可更新")
            .setMessage(message)
            .setNegativeButton("稍后", null)
            .setPositiveButton(apk ? "下载并安装" : "更新网页", (ignored, button) -> {
                dismissDialog();
                if (apk) {
                    if (next.startup()) finishLaunch(active);
                    apkUpdates.requestDownload(next.apk());
                } else {
                    download(next.web(), next.startup());
                }
            }).create();
        show(prompt);
        prompt.setOnDismissListener(ignored -> {
            if (dialog != prompt) return;
            dialog = null;
            if (next.startup()) openStagedOrActive();
        });
    }

    private void openStagedOrActive() {
        if (staged == null) finishLaunch(active);
        else applyBeforeOpen(staged);
    }

    private void download(WebAssetUpdates.Release release, boolean atStartup) {
        working = true;
        if (atStartup) loading.updating("正在下载并校验网页更新…");
        else show(new AlertDialog.Builder(activity).setTitle("正在更新同频网页")
            .setMessage("下载并校验后会在下次打开同频时生效。")
            .setCancelable(false).create());
        worker.execute(() -> {
            WebAssetUpdates.Bundle result = null;
            try {
                result = webUpdates.download(release);
            } catch (Exception error) {
                logFailure("download", error);
            }
            WebAssetUpdates.Bundle downloaded = result;
            activity.runOnUiThread(() -> {
                if (closed) return;
                working = false;
                dismissDialog();
                if (downloaded == null) toast("网页更新失败，已保留当前版本。");
                else if (!atStartup) {
                    staged = downloaded;
                    toast("网页已更新，下次打开同频时生效。");
                }
                if (atStartup) {
                    if (downloaded == null) finishLaunch(active);
                    else applyBeforeOpen(downloaded);
                }
            });
        });
    }

    private void applyBeforeOpen(WebAssetUpdates.Bundle bundle) {
        loading.updating("正在打开新版网页…");
        worker.execute(() -> {
            WebAssetUpdates.Bundle result = null;
            try {
                result = webUpdates.beginTrial(bundle);
            } catch (Exception error) {
                logFailure("trial", error);
            }
            WebAssetUpdates.Bundle selected = result;
            activity.runOnUiThread(() -> {
                if (closed) {
                    webUpdates.abandon(selected);
                    return;
                }
                trial = selected;
                if (selected != null) staged = null;
                finishLaunch(selected == null ? active : selected);
            });
        });
    }

    private void finishLaunch(WebAssetUpdates.Bundle bundle) {
        if (closed || !launching) return;
        launching = false;
        openPage.accept(bundle);
    }

    void pageReady(WebAssetUpdates.Bundle bundle) {
        if (closed || bundle == null || bundle.trial() == null) return;
        trial = null;
        worker.execute(() -> {
            try {
                webUpdates.ready(bundle);
            } catch (Exception error) {
                webUpdates.abandon(bundle);
                logFailure("commit", error);
            }
        });
    }

    void rollback(WebAssetUpdates.Bundle failed) {
        if (closed) return;
        loading.updating("正在恢复上一个可用网页…");
        working = true;
        worker.execute(() -> {
            WebAssetUpdates.Bundle result = null;
            try {
                result = webUpdates.rollback(failed);
            } catch (Exception error) {
                webUpdates.abandon(failed);
                logFailure("rollback", error);
            }
            WebAssetUpdates.Bundle fallback = result;
            activity.runOnUiThread(() -> {
                if (closed) return;
                trial = null;
                working = false;
                toast("新版网页未能启动，已切换到可用版本。");
                openPage.accept(fallback);
            });
        });
    }

    private void show(AlertDialog next) {
        dialog = next;
        if (next.getWindow() != null) next.getWindow().setWindowAnimations(R.style.UpdateDialogAnimation);
        next.show();
    }

    private void dismissDialog() {
        AlertDialog previous = dialog;
        dialog = null;
        if (previous != null) previous.dismiss();
    }

    private static void logFailure(String stage, Exception error) {
        Log.i(WebAssetUpdates.TAG, stage + "-failed: " + error.getClass().getSimpleName());
    }

    private void toast(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
    }

    void close() {
        closed = true;
        if (check != null) main.removeCallbacksAndMessages(check);
        dismissDialog();
        WebAssetUpdates.Bundle unfinished = trial;
        if (unfinished != null) worker.execute(() -> webUpdates.abandon(unfinished));
        worker.shutdown();
    }
}
