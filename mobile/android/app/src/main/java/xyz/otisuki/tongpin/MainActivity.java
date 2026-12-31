package xyz.otisuki.tongpin;

import android.annotation.SuppressLint;
import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Objects;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String SITE_HOST = BuildConfig.SITE_HOST;
    private static final String SITE_ORIGIN = BuildConfig.SITE_ORIGIN;
    private static final String SITE_PATH = "/music/";
    private static final String SITE_URL = SITE_ORIGIN + SITE_PATH;
    private static final String LOAD_TAG = "TongpinLoad";
    private static final long LOAD_TIMEOUT_MS = 12_000;
    private static final long PROBE_INTERVAL_MS = 1_000;
    private static final int GRANT_RESULT = 1;
    private static final int LOGIN_RESULT = 2;
    private static final int FILE_PICKER_RESULT = 3;
    private static final int RECOGNITION_MIC = 18;
    private PermissionRequest microphone;
    private boolean microphonePrompt;
    private boolean grantedBeforeResume;
    private static final String IMAGE_MIME = "image/*";
    private static final String AUDIO_MIME = "audio/*";
    // WebView batches cookie writes. A newly signed-in process can die before
    // the first batch. Flush off the UI thread, retaining at most one pending
    // flush for the whole app, with no reference to an Activity or WebView.
    private static final ExecutorService COOKIE_WRITER = new ThreadPoolExecutor(
        0, 1, 15, TimeUnit.SECONDS, new ArrayBlockingQueue<>(1), new ThreadPoolExecutor.DiscardPolicy());
    private final Handler mainThread = new Handler(Looper.getMainLooper());
    private final ExecutorService publicAudioWorker = new ThreadPoolExecutor(0, 2, 15, TimeUnit.SECONDS, new SynchronousQueue<>());
    private AppUpdates updates;
    private StartupUpdates startupUpdates;
    private BundledWebAssets bundledAssets;
    private WebAssetUpdates.Bundle selectedWeb;
    private boolean checkingWebReadiness;
    private FrameLayout surface;
    private int displayRotation;
    private LoadingPanel loading;
    private WebView web;
    private String pageReadiness;
    private SpatialOutput spatialOutput;
    private String pendingInvite;
    private long inviteSequence;
    private PageLoad pageLoad;
    private long nextPageId;
    private int diagnosticsLeft = 48;
    private AlertDialog consent;
    private PendingGrant pending;
    private PendingGrant grantInFlight;
    private boolean resumed;
    private boolean loginInFlight;
    private boolean filePickerInFlight;
    private ValueCallback<Uri[]> filePickerCallback;
    private String filePickerMime;
    private int safeTop;
    private int safeBottom;
    private RoomMediaService roomMedia;
    private JSONObject mediaState;
    private boolean mediaBound;
    private final ServiceConnection mediaConnection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            roomMedia = ((RoomMediaService.LocalBinder) binder).service();
            roomMedia.setCommandHandler(MainActivity.this::runMediaCommand);
            if (mediaState != null) roomMedia.update(mediaState);
        }

        @Override public void onServiceDisconnected(ComponentName name) {
            roomMedia = null;
        }
    };

    private record PendingGrant(String requestId, String flowId, String nonce, long expiresAt,
                                JavaScriptReplyProxy reply) {}

    private final class PageLoad {
        final WebView view;
        final long id;
        final long startedAt = SystemClock.elapsedRealtime();
        final Runnable probeAgain = () -> probePage(this);
        Uri location = Uri.parse(SITE_URL);
        boolean started;
        boolean committed;
        boolean done;
        boolean probing;
        boolean backPending;

        PageLoad(WebView view, long id) {
            this.view = view;
            this.id = id;
        }
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        ShellUi.applyOrientation(this);
        if (state == null) receiveInvite(getIntent());
        else {
            pendingInvite = state.getString("pendingRoomInvite");
            inviteSequence = state.getLong("roomInviteSequence");
        }
        updates = new AppUpdates(this, this::focusedForeground);
        surface = ShellUi.mainSurface(this, this::updateWebInsets);
        displayRotation = getWindowManager().getDefaultDisplay().getRotation();
        loading = new LoadingPanel(this, this::startWebLoad);
        startupUpdates = new StartupUpdates(this, loading, mainThread, this::canPresentUpdates, this::openWebBundle, updates);
        surface.addView(loading, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
        }
        // Give the local panel a frame before initializing the WebView provider.
        surface.postOnAnimation(() -> surface.postOnAnimation(startupUpdates::start));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receiveInvite(intent);
        if (pageLoad != null && pageLoad.done) deliverInvite();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("pendingRoomInvite", pendingInvite);
        state.putLong("roomInviteSequence", inviteSequence);
    }

    private void receiveInvite(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (uri == null || !uri.isHierarchical()) return;
        String path = uri.getEncodedPath();
        boolean legacyInvite = "/music/join.html".equals(path)
            && (TrustedWebClient.httpsHost(uri, "otisuki.xyz") || TrustedWebClient.httpsHost(uri, "music-direct.otisuki.xyz"));
        boolean musicInvite = "/join.html".equals(path) && TrustedWebClient.httpsHost(uri, "music.otisuki.xyz");
        boolean webLink = legacyInvite || musicInvite;
        boolean appLink = "tongpin".equals(uri.getScheme()) && "room".equals(uri.getEncodedAuthority())
            && (uri.getPath() == null || uri.getPath().isEmpty());
        if (!webLink && !appLink) return;
        String parameters = webLink && uri.getEncodedFragment() != null ? uri.getEncodedFragment() : uri.getEncodedQuery();
        pendingInvite = parameters != null && parameters.length() <= 2048 ? parameters : "code=";
        inviteSequence++;
    }

    private void deliverInvite() {
        if (pendingInvite == null || !connectorPage()) return;
        web.evaluateJavascript("window.TongpinOpenRoomInvite?.(" + JSONObject.quote(pendingInvite)
            + "," + inviteSequence + ")", null);
    }

    private void openWebBundle(WebAssetUpdates.Bundle bundle) {
        selectedWeb = bundle;
        checkingWebReadiness = bundle != null;
        Log.i(WebAssetUpdates.TAG, "opening: " + (bundle == null ? WebAssetUpdates.BASELINE : bundle.release().revision()));
        startWebLoad();
    }

    private boolean rollbackUnreadyWebBundle() {
        if (!checkingWebReadiness) return false;
        checkingWebReadiness = false;
        destroyBrowser();
        startupUpdates.rollback(selectedWeb);
        return true;
    }

    private void startWebLoad() {
        if (isFinishing() || isDestroyed()) return;
        destroyBrowser();
        loading.connecting();
        final BundledWebAssets assets;
        try {
            if (pageReadiness == null) pageReadiness = readAsset("page-readiness.js");
            assets = new BundledWebAssets(getAssets(), SITE_HOST, SITE_PATH, selectedWeb);
            bundledAssets = assets;
            web = ShellUi.newBrowser(surface);
            if (Build.VERSION.SDK_INT >= 35) {
                // Vote for the high rate while the WebView draws; Android can still idle the display.
                web.setRequestedFrameRate(View.REQUESTED_FRAME_RATE_CATEGORY_HIGH);
            }
        } catch (IOException | RuntimeException unavailable) {
            diagnostic(null, "webview-unavailable", 0);
            if (!rollbackUnreadyWebBundle()) loading.failed("网页组件暂时无法启动，请重试。");
            return;
        }
        loading.bringToFront();
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (web == null || web.getWebChromeClient() != this || microphone != null || microphonePrompt
                        || !resumed || !connectorPage() || !TrustedWebClient.httpsHost(request.getOrigin(), SITE_HOST)
                        || resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
                    request.deny();
                    return;
                }
                microphone = request;
                checkRecognitionConsent(request);
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (microphone == request) {
                    microphone = null;
                    grantedBeforeResume = false;
                }
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                      FileChooserParams params) {
                String[] acceptedTypes = params.getAcceptTypes();
                if (view != web || !resumed || !connectorPage() || filePickerInFlight
                        || params.isCaptureEnabled() || acceptedTypes.length != 1) return false;
                boolean image = IMAGE_MIME.equalsIgnoreCase(acceptedTypes[0])
                    && params.getMode() == FileChooserParams.MODE_OPEN;
                boolean audio = AUDIO_MIME.equalsIgnoreCase(acceptedTypes[0])
                    && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                if (!image && !audio) return false;
                filePickerCallback = callback;
                filePickerMime = image ? IMAGE_MIME : AUDIO_MIME;
                filePickerInFlight = true;
                if (image && Build.VERSION.SDK_INT >= 33 && launchFilePicker(new Intent(MediaStore.ACTION_PICK_IMAGES))) {
                    return true;
                }
                if (launchFilePicker(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, audio))) {
                    return true;
                }
                filePickerInFlight = false;
                completeFilePicker(null);
                Toast.makeText(MainActivity.this, "无法打开系统文件选择器。", Toast.LENGTH_SHORT).show();
                return true;
            }
        });
        web.setWebViewClient(new TrustedWebClient() {
            @Override boolean trusted(Uri uri) {
                return sitePage(uri);
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse local = assets.intercept(request);
                return local != null ? local : super.shouldInterceptRequest(view, request);
            }

            @Override void externalLink(Uri uri) {
                if (!"https".equals(uri.getScheme()) || uri.getHost() == null) return;
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    intent.addCategory(Intent.CATEGORY_BROWSABLE);
                    startActivity(intent);
                } catch (ActivityNotFoundException unavailable) {
                    Toast.makeText(MainActivity.this, "找不到可打开链接的浏览器。", Toast.LENGTH_SHORT).show();
                }
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (view != web) return;
                denyMicrophone();
                clearPending();
                completeFilePicker(null);
                if (Build.VERSION.SDK_INT >= 33 && spatialOutput != null) spatialOutput.close();
                clearMedia();
                if (pageLoad == null || pageLoad.started) beginPage(view);
                pageLoad.started = true;
                pageLoad.location = Uri.parse(url);
                diagnostic(pageLoad, "started", 0);
                super.onPageStarted(view, url, favicon);
            }

            @Override void blockedDocument(WebView view) {
                if (view == web) failPage(pageLoad, "blocked", 0, "网页地址异常，请重试。");
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                PageLoad page = matchingLoad(view, Uri.parse(url));
                if (page == null || page.done || !sitePage(page.location)) return;
                page.committed = true;
                diagnostic(page, "committed", 0);
                probePage(page);
            }

            @Override public void onPageFinished(WebView view, String url) {
                PageLoad page = matchingLoad(view, Uri.parse(url));
                if (page != null) diagnostic(page, "finished", 0);
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                PageLoad page = matchingLoad(view, request.getUrl());
                if (page != null) failPage(page, "network-error", error.getErrorCode(), "暂时无法连接同频，请检查网络后重试。");
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (!request.isForMainFrame()) return;
                PageLoad page = matchingLoad(view, request.getUrl());
                if (page != null) failPage(page, "http-error", error.getStatusCode(), "同频服务器暂时无法响应，请重试。");
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                super.onReceivedSslError(view, handler, error);
                PageLoad page = matchingLoad(view, Uri.parse(error.getUrl()));
                if (page != null) failPage(page, "tls-error", error.getPrimaryError(), "无法建立安全连接，请检查网络后重试。");
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view == web) {
                    diagnostic(pageLoad, "renderer-gone", detail.didCrash() ? 1 : 0);
                    if (!rollbackUnreadyWebBundle()) {
                        destroyBrowser();
                        loading.failed("网页组件已停止，请重试。");
                    }
                }
                return true;
            }
        });
        try {
            installConnector();
        } catch (RuntimeException unsupported) {
            diagnostic(null, "connector-unavailable", 0);
        }
        beginPage(web);
        web.loadUrl(SITE_URL);
    }

    private boolean launchFilePicker(Intent intent) {
        try {
            startActivityForResult(intent.setType(filePickerMime), FILE_PICKER_RESULT);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }

    private Uri[] filePickerSelection(int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null || filePickerMime == null || !connectorPage()) return null;
        boolean audio = AUDIO_MIME.equals(filePickerMime);
        ClipData items = data.getClipData();
        int count = items == null ? 1 : items.getItemCount();
        if (count < 1 || count > (audio ? 32 : 1)) return null;
        Uri[] selection = new Uri[count];
        try {
            for (int index = 0; index < count; index++) {
                Uri uri = items == null ? data.getData() : items.getItemAt(index).getUri();
                if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                        || checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        != PackageManager.PERMISSION_GRANTED) return null;
                String type = getContentResolver().getType(uri);
                if (type == null || !type.startsWith(audio ? "audio/" : "image/")) return null;
                selection[index] = uri;
            }
            return selection;
        } catch (SecurityException | IllegalArgumentException unavailable) {
            return null;
        }
    }

    private void completeFilePicker(Uri[] selection) {
        ValueCallback<Uri[]> callback = filePickerCallback;
        filePickerCallback = null;
        filePickerMime = null;
        if (callback != null) callback.onReceiveValue(selection);
    }

    private void installConnector() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            String adapter = "";
            try {
                adapter = readAsset("netease-bridge.js");
            } catch (IOException unavailable) {
                diagnostic(null, "connector-asset-unavailable", 0);
            }
            WebViewCompat.addWebMessageListener(web, "TongpinNative", Collections.singleton(SITE_ORIGIN), this::onBridgeMessage);
            if (Build.VERSION.SDK_INT >= 33) {
                if (spatialOutput != null) spatialOutput.close();
                spatialOutput = new SpatialOutput(this, () -> runMediaCommand("pause-local", 0));
                WebViewCompat.addWebMessageListener(web, "TongpinSpatial", Collections.singleton(SITE_ORIGIN),
                    (source, message, sourceOrigin, mainFrame, reply) -> {
                        if (source == web && mainFrame && TrustedWebClient.httpsHost(sourceOrigin, SITE_HOST)
                            && connectorPage() && message.getType() == WebMessageCompat.TYPE_STRING) {
                            spatialOutput.command(message.getData(), reply);
                        }
                    });
            }
            String origin = JSONObject.quote(SITE_ORIGIN);
            String androidMode = "if (window.top === window && location.origin === " + origin
                + " && location.pathname === '/music/') { Object.defineProperty(window, 'TongpinAndroidShell', { value: " + origin
                + " }); Object.defineProperty(window, 'TongpinAndroidUpdates', { value: true });"
                + " Object.defineProperty(window, 'TongpinAndroidOfflineAudio', { value: true });"
                + " Object.defineProperty(window, 'TongpinAndroidVersion', { value: " + JSONObject.quote(BuildConfig.VERSION_NAME)
                + " }); }\n";
            String script = pageReadiness + "(true," + origin + ");\n" + androidMode + adapter;
            WebViewCompat.addDocumentStartJavaScript(web, script, Collections.singleton(SITE_ORIGIN));
        }
    }

    private String readAsset(String name) throws IOException {
        try (InputStream input = getAssets().open(name); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int read; (read = input.read(chunk)) != -1;) output.write(chunk, 0, read);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static boolean sitePage(Uri uri) {
        return TrustedWebClient.httpsHost(uri, SITE_HOST) && SITE_PATH.equals(uri.getEncodedPath());
    }

    private boolean connectorPage() {
        Uri uri = web == null || web.getUrl() == null ? null : Uri.parse(web.getUrl());
        return sitePage(uri);
    }

    private void beginPage(WebView view) {
        if (pageLoad != null) mainThread.removeCallbacksAndMessages(pageLoad);
        PageLoad page = new PageLoad(view, ++nextPageId);
        pageLoad = page;
        ShellUi.setPlayerBarAppearance(getWindow(), false);
        loading.connecting();
        // Keep the WebView attached without drawing it behind the native panel.
        view.setVisibility(View.INVISIBLE);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        diagnostic(page, "loading", 0);
        mainThread.postAtTime(() -> {
            if (!currentLoad(page) || page.done) return;
            diagnostic(page, "timeout", 0);
            if (rollbackUnreadyWebBundle()) return;
            loading.waiting();
            // The same request and DOM listener can still complete after the timeout.
            probePage(page);
        }, page, SystemClock.uptimeMillis() + LOAD_TIMEOUT_MS);
    }

    private boolean currentLoad(PageLoad page) {
        return page != null && pageLoad == page && page.view == web;
    }

    private PageLoad matchingLoad(WebView source, Uri uri) {
        return currentLoad(pageLoad) && pageLoad.view == source && pageLoad.location.equals(uri) ? pageLoad : null;
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        int rotation = getWindowManager().getDefaultDisplay().getRotation();
        if (rotation != displayRotation && web != null && web.isAttachedToWindow()
                && pageLoad != null && pageLoad.done && connectorPage()) {
            ShellUi.retainRotationFrame(this, web, surface, displayRotation);
        }
        displayRotation = rotation;
        // The Activity and WebView survive rotation. Request the new window's
        // taskbar and cutout measurements without reloading the player.
        surface.requestApplyInsets();
    }

    private void updateWebInsets(int top, int bottom) {
        if (top == safeTop && bottom == safeBottom) return;
        safeTop = top;
        safeBottom = bottom;
        if (pageLoad != null && pageLoad.committed && connectorPage()) {
            pageLoad.view.evaluateJavascript(webInsetScript(), null);
        }
    }

    private String webInsetScript() {
        return "{const root=document.documentElement;const scale=window.devicePixelRatio||1;"
            + "root.style.setProperty('--tp-safe-top'," + safeTop + "/scale+'px');"
            + "root.style.setProperty('--tp-safe-bottom'," + safeBottom + "/scale+'px');}\n";
    }

    private void probePage(PageLoad page) {
        if (!currentLoad(page) || page.done || !page.committed || page.probing || !resumed || !connectorPage()) return;
        mainThread.removeCallbacks(page.probeAgain);
        page.probing = true;
        page.view.evaluateJavascript(webInsetScript() + pageReadiness + "(false," + JSONObject.quote(SITE_ORIGIN) + ")", state -> {
            if (!currentLoad(page) || page.done || !connectorPage()) return;
            if ("1".equals(state)) {
                diagnostic(page, "dom-ready", 0);
                page.view.postVisualStateCallback(page.id, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long id) {
                        if (!currentLoad(page) || page.done || !connectorPage()) return;
                        page.done = true;
                        mainThread.removeCallbacksAndMessages(page);
                        page.view.setVisibility(View.VISIBLE);
                        page.view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
                        if (checkingWebReadiness) {
                            checkingWebReadiness = false;
                            startupUpdates.pageReady(selectedWeb);
                        }
                        loading.dismiss();
                        deliverInvite();
                        diagnostic(page, "ready", 0);
                    }
                });
            } else {
                page.probing = false;
                if (resumed) {
                    mainThread.postAtTime(page.probeAgain, page, SystemClock.uptimeMillis() + PROBE_INTERVAL_MS);
                }
            }
        });
    }

    private void failPage(PageLoad page, String phase, int code, String message) {
        if (!currentLoad(page) || page.done) return;
        page.done = true;
        mainThread.removeCallbacksAndMessages(page);
        diagnostic(page, phase, code);
        if (!rollbackUnreadyWebBundle()) loading.failed(message);
    }

    private void diagnostic(PageLoad page, String phase, int code) {
        if (diagnosticsLeft <= 0) return;
        diagnosticsLeft--;
        long elapsed = page == null ? 0 : SystemClock.elapsedRealtime() - page.startedAt;
        Log.i(LOAD_TAG, "phase=" + phase + " page=" + (page == null ? 0 : page.id) + " elapsedMs=" + elapsed + " code=" + code);
    }

    private void onBridgeMessage(WebView source, WebMessageCompat message, Uri sourceOrigin,
                                 boolean mainFrame, JavaScriptReplyProxy reply) {
        if (source != web || !mainFrame || !TrustedWebClient.httpsHost(sourceOrigin, SITE_HOST) || !connectorPage()
            || message.getType() != WebMessageCompat.TYPE_STRING) return;
        String data = message.getData();
        if (data == null || data.length() > 2048) return;
        try {
            JSONObject json = new JSONObject(data);
            if ("TONGPIN_MEDIA_STATE".equals(json.opt("type"))) {
                if (Integer.valueOf(1).equals(json.opt("version"))) updateMedia(json);
                return;
            }
            if ("TONGPIN_INVITE_HANDLED".equals(json.opt("type")) && json.optLong("sequence", -1) == inviteSequence) {
                pendingInvite = null;
                setIntent(new Intent(this, MainActivity.class));
                return;
            }
            if (data.length() > 640) return;
            if ("TONGPIN_EXIT".equals(json.opt("type"))) {
                if (json.length() == 2 && Integer.valueOf(1).equals(json.opt("version"))) finish();
                return;
            }
            if ("TONGPIN_APP_UPDATE_CHECK".equals(json.opt("type"))) {
                if (json.length() == 2 && Integer.valueOf(1).equals(json.opt("version"))) startupUpdates.check(true);
                return;
            }
            if ("TONGPIN_PAGE_READY".equals(json.opt("type"))) {
                if (json.length() == 2 && Integer.valueOf(1).equals(json.opt("version"))) probePage(pageLoad);
                return;
            }
            if ("TONGPIN_ROOM_READY".equals(json.opt("type"))) {
                if (json.length() == 2 && Integer.valueOf(1).equals(json.opt("version"))) {
                    diagnostic(pageLoad, "room-ready", 0);
                    CookieManager cookies = CookieManager.getInstance();
                    COOKIE_WRITER.execute(() -> {
                        try {
                            cookies.flush();
                        } catch (RuntimeException ignored) {
                            Log.w(LOAD_TAG, "Cookie flush unavailable");
                        }
                    });
                }
                return;
            }
            if ("TONGPIN_SYSTEM_BARS".equals(json.opt("type"))) {
                if (json.length() == 3 && Integer.valueOf(1).equals(json.opt("version")) && json.opt("immersive") instanceof Boolean player) {
                    ShellUi.setPlayerBarAppearance(getWindow(), player);
                }
                return;
            }
            if ("TONGPIN_NETEASE_OPEN_LOGIN".equals(json.opt("type"))) {
                if (json.length() == 2 && Integer.valueOf(1).equals(json.opt("version"))) openProviderLogin();
                return;
            }
            if ("TONGPIN_RESOLVE_NETEASE_PUBLIC_AUDIO".equals(json.opt("type"))) {
                resolveNetEasePublicAudio(json, reply);
                return;
            }
            String requestId = json.optString("requestId", null);
            if (!NetEaseGrant.isFlowId(requestId)) return;
            String flowId = json.optString("flowId", null);
            String nonce = json.optString("nonce", null);
            Object expiry = json.opt("expiresAt");
            long now = System.currentTimeMillis();
            long expiresAt = expiry instanceof Long time ? time : 0;
            if (json.length() != 7 || !"TONGPIN_NETEASE_CONNECT".equals(json.opt("type"))
                || !Integer.valueOf(1).equals(json.opt("version")) || !NetEaseGrant.KEY_ID.equals(json.opt("keyId"))
                || !NetEaseGrant.isFlowId(flowId) || !NetEaseGrant.isNonce(nonce) || expiresAt <= now || expiresAt - now > 120_000) {
                respond(reply, requestId, null, "INVALID_REQUEST");
                return;
            }
            if (pending != null || grantInFlight != null) {
                respond(reply, requestId, null, "BUSY");
                return;
            }
            if (!focusedForeground()) {
                respond(reply, requestId, null, "UNAVAILABLE");
                return;
            }
            PendingGrant item = new PendingGrant(requestId, flowId, nonce, expiresAt, reply);
            pending = item;
            consent = new AlertDialog.Builder(this)
                .setTitle("连接网易云登录状态")
                .setMessage("确认后，同频只读取 App 内网易云官网的 MUSIC_U 登录凭据，并加密提交到 " + SITE_HOST
                    + "，连接当前同频会话。请只连接你自己的网易云账号。")
                .setNegativeButton("取消", (dialog, which) -> complete(item, null, "PERMISSION_DENIED"))
                .setPositiveButton("确认连接", (dialog, which) -> requestGrant(item))
                .setOnCancelListener(dialog -> complete(item, null, "CANCELLED"))
                .show();
            mainThread.postAtTime(() -> complete(item, null, "EXPIRED"), item,
                android.os.SystemClock.uptimeMillis() + expiresAt - now);
        } catch (JSONException malformed) {
            // No well-formed request ID to reply to.
        }
    }

    private void resolveNetEasePublicAudio(JSONObject request, JavaScriptReplyProxy reply) {
        if (!(request.opt("requestId") instanceof String requestId) || !NetEaseGrant.isFlowId(requestId)) return;
        PageLoad page = pageLoad;
        if (request.length() != 4 || !Integer.valueOf(1).equals(request.opt("version"))
            || !(request.opt("trackId") instanceof String trackId) || !NetEasePublicAudio.validTrackId(trackId)) {
            replyWithPublicAudio(page, reply, requestId, null);
            return;
        }
        try {
            publicAudioWorker.execute(() -> {
                String url = NetEasePublicAudio.resolve(trackId);
                mainThread.post(() -> replyWithPublicAudio(page, reply, requestId, url));
            });
        } catch (RejectedExecutionException busy) {
            replyWithPublicAudio(page, reply, requestId, null);
        }
    }

    private void replyWithPublicAudio(PageLoad page, JavaScriptReplyProxy reply, String requestId, String url) {
        if (!currentLoad(page) || !connectorPage()) return;
        try {
            reply.postMessage(new JSONObject()
                .put("type", "TONGPIN_NETEASE_PUBLIC_AUDIO_RESULT")
                .put("requestId", requestId)
                .put("url", url == null ? JSONObject.NULL : url).toString());
        } catch (JSONException | IllegalStateException ignored) {
            // The page may already have navigated away.
        }
    }

    private void updateMedia(JSONObject state) {
        if ("none".equals(state.opt("status"))) {
            clearMedia();
            return;
        }
        mediaState = state;
        if (!mediaBound) {
            mediaBound = bindService(new Intent(this, RoomMediaService.class), mediaConnection, Context.BIND_AUTO_CREATE);
        }
        if (roomMedia != null) roomMedia.update(state);
    }

    private void runMediaCommand(String action, long positionMs) {
        if (mediaState == null || !connectorPage()) return;
        web.evaluateJavascript("window.TongpinMediaCommand?.(" + JSONObject.quote(action) + "," + positionMs + ");", null);
    }

    private void clearMedia() {
        mediaState = null;
        if (roomMedia != null) {
            roomMedia.clear();
            roomMedia.setCommandHandler(null);
            roomMedia = null;
        }
        if (mediaBound) {
            unbindService(mediaConnection);
            mediaBound = false;
        }
    }

    private boolean focusedForeground() {
        return resumed && hasWindowFocus() && !isFinishing() && !isDestroyed();
    }

    private boolean canPresentUpdates() {
        return focusedForeground() && !loginInFlight && !filePickerInFlight && pending == null && grantInFlight == null;
    }

    private void openProviderLogin() {
        if (!focusedForeground() || loginInFlight || pending != null || grantInFlight != null) return;
        loginInFlight = true;
        try {
            startActivityForResult(new Intent(this, NetEaseActivity.class), LOGIN_RESULT);
        } catch (ActivityNotFoundException unavailable) {
            loginInFlight = false;
            Toast.makeText(this, "暂时无法打开网易云官网。", Toast.LENGTH_SHORT).show();
        }
    }

    private void requestGrant(PendingGrant item) {
        if (pending != item) return;
        if (!connectorPage()) {
            clearPending();
            return;
        }
        if (System.currentTimeMillis() >= item.expiresAt()) {
            complete(item, null, "EXPIRED");
            return;
        }
        grantInFlight = item;
        Intent intent = new Intent(this, NetEaseGrantActivity.class)
            .putExtra("flowId", item.flowId())
            .putExtra("nonce", item.nonce())
            .putExtra("expiresAt", item.expiresAt());
        try {
            startActivityForResult(intent, GRANT_RESULT);
        } catch (ActivityNotFoundException unavailable) {
            grantInFlight = null;
            complete(item, null, "UNAVAILABLE");
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (updates.onActivityResult(requestCode)) return;
        if (requestCode == FILE_PICKER_RESULT) {
            filePickerInFlight = false;
            if (filePickerCallback != null) completeFilePicker(filePickerSelection(resultCode, data));
            return;
        }
        if (requestCode == LOGIN_RESULT) {
            loginInFlight = false;
            if (resultCode == RESULT_OK) {
                Toast.makeText(this, "请在音乐账号中点「连接官网登录」。", Toast.LENGTH_LONG).show();
            }
            return;
        }
        if (requestCode != GRANT_RESULT) return;
        PendingGrant item = grantInFlight;
        grantInFlight = null;
        if (item == null || pending != item) return;
        String envelope = resultCode == RESULT_OK && data != null ? data.getStringExtra("envelope") : null;
        String code = data == null ? null : data.getStringExtra("code");
        complete(item, envelope, Objects.toString(code, "UNAVAILABLE"));
    }

    private void complete(PendingGrant item, String envelope, String code) {
        if (pending != item) return;
        clearPending();
        if (!connectorPage()) return;
        if (System.currentTimeMillis() >= item.expiresAt()) respond(item.reply(), item.requestId(), null, "EXPIRED");
        else respond(item.reply(), item.requestId(), envelope, code);
    }

    private static void respond(JavaScriptReplyProxy reply, String requestId, String envelope, String code) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        try {
            JSONObject response = new JSONObject().put("requestId", requestId);
            if (envelope != null) response.put("envelope", new JSONObject(envelope));
            else response.put("error", new JSONObject().put("code", code));
            reply.postMessage(response.toString());
        } catch (JSONException | IllegalStateException unavailable) {
            // The active document may have disappeared before its response.
        }
    }

    private void clearPending() {
        if (pending != null) mainThread.removeCallbacksAndMessages(pending);
        pending = null;
        if (consent != null) {
            consent.dismiss();
            consent = null;
        }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if (grantedBeforeResume && microphone != null) {
            grantedBeforeResume = false;
            checkRecognitionConsent(microphone);
        }
        startupUpdates.check(false);
        if (roomMedia != null) roomMedia.refreshForeground();
        probePage(pageLoad);
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            ShellUi.hideMainNavigation(getWindow());
            if (updates != null) updates.present();
            if (startupUpdates != null) startupUpdates.present();
        }
    }

    @Override protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override protected void onStop() {
        super.onStop();
        denyMicrophone();
        if (pending != null && pending != grantInFlight) complete(pending, null, "CANCELLED");
    }

    @SuppressLint("GestureBackNavigation") // API 28–32 use this override. API 33+ registers the platform callback.
    @Override public void onBackPressed() {
        PageLoad page = pageLoad;
        if (!currentLoad(page) || !page.done || !connectorPage()) {
            super.onBackPressed();
            return;
        }
        if (page.backPending) return;
        page.backPending = true;
        page.view.evaluateJavascript("window.dispatchEvent(new Event('tongpin:back', { cancelable: true }))", unhandled -> {
            page.backPending = false;
            if (currentLoad(page) && resumed && connectorPage() && "true".equals(unhandled)) {
                super.onBackPressed();
            }
        });
    }

    private void checkRecognitionConsent(PermissionRequest request) {
        web.evaluateJavascript("!!document.querySelector('dialog.song-recognition[open][data-waiting-for-mic=true]') && !document.hidden", active -> {
            if (request != microphone) return;
            if (!"true".equals(active) || !resumed || !connectorPage()) {
                denyMicrophone();
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                microphone = null;
                request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                microphonePrompt = true;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, RECOGNITION_MIC);
            }
        });
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != RECOGNITION_MIC) return;
        microphonePrompt = false;
        if (microphone == null) return;
        if (results.length != 1 || results[0] != PackageManager.PERMISSION_GRANTED || web == null) {
            denyMicrophone();
            return;
        }
        // PermissionActivity can return just before our next onResume.
        if (resumed) checkRecognitionConsent(microphone);
        else grantedBeforeResume = true;
    }

    private void denyMicrophone() {
        grantedBeforeResume = false;
        PermissionRequest pendingMic = microphone;
        microphone = null;
        if (pendingMic != null) pendingMic.deny();
    }

    private void destroyBrowser() {
        denyMicrophone();
        clearPending();
        completeFilePicker(null);
        if (Build.VERSION.SDK_INT >= 33 && spatialOutput != null) spatialOutput.close();
        clearMedia();
        if (pageLoad != null) mainThread.removeCallbacksAndMessages(pageLoad);
        pageLoad = null;
        if (web != null) {
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        if (bundledAssets != null) {
            bundledAssets.close();
            bundledAssets = null;
        }
    }

    @Override protected void onDestroy() {
        publicAudioWorker.shutdownNow();
        startupUpdates.close();
        updates.close();
        destroyBrowser();
        grantInFlight = null;
        super.onDestroy();
    }
}
