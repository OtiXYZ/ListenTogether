package xyz.otisuki.tongpin;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

public final class NetEaseActivity extends Activity {
    static final String LOGIN_URL = "https://music.163.com/";
    private static final String LOGIN_PAGE_URL = LOGIN_URL + "m/login";
    private static final String SITE_HOST = "music.163.com";
    private static final String MOBILE_HOME_HOST = "y.music.163.com";
    private static final String TAG = "TongpinNetEase";
    private static final long SLOW_LOAD_MS = 10_000;
    private static final long LOAD_TIMEOUT_MS = 28_000;
    private static final long PROBE_DELAY_MS = 350;
    private static final String PAGE_CONTENT = """
        (() => {
            const text = document.getElementById('j-app')?.innerText?.trim() || document.body?.innerText?.trim();
            if (!text) return 0;
            return text.includes('手机号登录') ? 2 : 1;
        })()
        """;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable probe = this::checkPageContent;
    private final Runnable slow = () -> showSlowLoad();
    private final Runnable timeout = () -> showFailure("登录页加载超时，请重试。", "timeout", 0);
    private WebView web;
    private LoadingPanel loading;
    private boolean opening;
    private long navigation;
    private long startedAt;
    private Uri documentUri;
    private boolean reportedScriptError;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        ShellUi.applyOrientation(this);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        ShellUi ui = new ShellUi(this, "网易云音乐 · 官网", "返回同频");
        ui.action.setOnClickListener(view -> finish());
        web = ShellUi.newBrowser(ui.browser);
        loading = new LoadingPanel(this, "正在打开网易云登录页…", this::openLogin);
        ui.browser.addView(loading, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setWebViewClient(new TrustedWebClient() {
            @Override boolean trusted(Uri uri) {
                return httpsHost(uri, SITE_HOST);
            }

            @Override void externalLink(Uri uri) {
                Toast.makeText(NetEaseActivity.this, "请在当前网易云官网页面完成登录。", Toast.LENGTH_SHORT).show();
            }

            @Override void blockedDocument(WebView view) {
                if (opening) {
                    showFailure("网易云登录页无法打开，请重试。", "blocked", 0);
                } else if (!isFinishing()) {
                    loading.failed("网易云页面跳转未完成，可返回同频或重试登录。");
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame() && returnFromLoginLanding(request.getUrl())) return true;
                boolean blocked = super.shouldOverrideUrlLoading(view, request);
                if (blocked && !request.hasGesture()) blockedDocument(view);
                return blocked;
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                Uri uri = Uri.parse(url);
                if (returnFromLoginLanding(uri)) {
                    view.stopLoading();
                    return;
                }
                documentUri = uri;
                startOpening();
                diagnostic("started", 0);
                super.onPageStarted(view, url, favicon);
            }

            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                returnFromLoginLanding(Uri.parse(url));
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                if (opening) diagnostic("committed", 0);
                scheduleProbe(view, url);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (opening) diagnostic("finished", 0);
                scheduleProbe(view, url);
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showFailure("无法连接网易云登录页，请重试。", "network-error", error.getErrorCode());
                } else {
                    reportScriptError(request.getUrl(), error.getErrorCode());
                }
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame()) {
                    showFailure("网易云登录页暂时不可用，请重试。", "http-error", error.getStatusCode());
                } else {
                    reportScriptError(request.getUrl(), error.getStatusCode());
                }
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                super.onReceivedSslError(view, handler, error);
                Uri uri = Uri.parse(error.getUrl());
                if (uri.equals(documentUri)) {
                    showFailure("无法安全连接网易云登录页，请检查网络后重试。", "tls-error", error.getPrimaryError());
                } else {
                    reportScriptError(uri, error.getPrimaryError());
                }
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                destroyBrowser();
                finish();
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
        }
        openLogin();
    }

    private boolean returnFromLoginLanding(Uri destination) {
        // The official login page navigates to /m after its own sign-in check.
        // A landing is a UI handoff. Authorization still needs explicit consent and server verification.
        if (!TrustedWebClient.httpsHost(documentUri, SITE_HOST)) return false;
        String loginPath = documentUri.getEncodedPath();
        if (loginPath == null || !(loginPath.equals("/m/login") || loginPath.startsWith("/m/login/"))) return false;
        if (!TrustedWebClient.httpsHost(destination, SITE_HOST)
            && !TrustedWebClient.httpsHost(destination, MOBILE_HOME_HOST)) return false;
        String path = destination.getEncodedPath();
        if (!("/m".equals(path) || "/m/".equals(path))
            || destination.getEncodedQuery() != null || destination.getEncodedFragment() != null) return false;
        if (!isFinishing()) {
            endOpening();
            diagnostic("return-to-tongpin", 0);
            setResult(RESULT_OK);
            finish();
        }
        return true;
    }

    private void openLogin() {
        if (web == null) return;
        endOpening();
        web.stopLoading();
        documentUri = Uri.parse(LOGIN_PAGE_URL);
        reportedScriptError = false;
        startOpening();
        web.loadUrl(LOGIN_PAGE_URL);
    }

    private void startOpening() {
        if (!opening) startedAt = SystemClock.elapsedRealtime();
        opening = true;
        navigation++;
        main.removeCallbacks(probe);
        main.removeCallbacks(slow);
        main.removeCallbacks(timeout);
        long elapsed = SystemClock.elapsedRealtime() - startedAt;
        if (elapsed < SLOW_LOAD_MS) {
            loading.connecting();
            main.postDelayed(slow, SLOW_LOAD_MS - elapsed);
        }
        main.postDelayed(timeout, Math.max(0, LOAD_TIMEOUT_MS - elapsed));
    }

    private void scheduleProbe(WebView view, String url) {
        Uri uri = Uri.parse(url);
        if (!opening || view != web || !uri.equals(documentUri)
            || !TrustedWebClient.httpsHost(uri, SITE_HOST)) return;
        main.removeCallbacks(probe);
        main.post(probe);
    }

    private void checkPageContent() {
        WebView page = web;
        if (!opening || page == null) return;
        String url = page.getUrl();
        if (url == null) {
            main.postDelayed(probe, PROBE_DELAY_MS);
            return;
        }
        if (!TrustedWebClient.httpsHost(Uri.parse(url), SITE_HOST)) return;
        long attempt = navigation;
        page.evaluateJavascript(PAGE_CONTENT, result -> {
            if (!opening || page != web || attempt != navigation) return;
            if (!"1".equals(result) && !"2".equals(result)) {
                main.removeCallbacks(probe);
                main.postDelayed(probe, PROBE_DELAY_MS);
                return;
            }
            endOpening();
            loading.setVisibility(View.GONE);
            diagnostic("2".equals(result) ? "login-ready" : "page-ready", 0);
        });
    }

    private void showSlowLoad() {
        if (!opening) return;
        loading.waiting();
        diagnostic("slow", 0);
    }

    private void reportScriptError(Uri uri, int code) {
        if (!opening || reportedScriptError || !"s3.music.126.net".equals(uri.getHost())) return;
        reportedScriptError = true;
        diagnostic("script-error", code);
    }

    private void showFailure(String message, String phase, int code) {
        if (!opening || web == null) return;
        endOpening();
        web.stopLoading();
        loading.failed(message);
        diagnostic(phase, code);
    }

    private void endOpening() {
        opening = false;
        main.removeCallbacks(probe);
        main.removeCallbacks(slow);
        main.removeCallbacks(timeout);
    }

    private void diagnostic(String phase, int code) {
        Log.i(TAG, "phase=" + phase + " elapsedMs=" + (SystemClock.elapsedRealtime() - startedAt) + " code=" + code);
    }

    @Override protected void onStop() {
        super.onStop();
        CookieManager.getInstance().flush();
    }

    @SuppressLint("GestureBackNavigation") // API 28–32 use this override. API 33+ registers the platform callback.
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private void destroyBrowser() {
        endOpening();
        if (web != null) {
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
    }

    @Override protected void onDestroy() {
        destroyBrowser();
        super.onDestroy();
    }
}
