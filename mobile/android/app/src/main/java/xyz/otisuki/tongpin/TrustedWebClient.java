package xyz.otisuki.tongpin;

import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.util.Collections;

/** Applies navigation policy to top-level documents, leaving HTTPS media and site resources to WebView. */
abstract class TrustedWebClient extends WebViewClient {
    abstract boolean trusted(Uri uri);

    void externalLink(Uri uri) {}

    void documentStarting(WebView view) {}

    void blockedDocument(WebView view) {}

    static boolean httpsHost(Uri uri, String host) {
        if (uri == null || !"https".equals(uri.getScheme())) return false;
        String authority = uri.getEncodedAuthority();
        return host.equals(authority) || (host + ":443").equals(authority);
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        if (!request.isForMainFrame() || trusted(request.getUrl())) return false;
        if (request.hasGesture()) externalLink(request.getUrl());
        return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (!request.isForMainFrame() || trusted(request.getUrl())) return null;
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
        documentStarting(view);
        if (!trusted(Uri.parse(url))) {
            view.stopLoading();
            blockedDocument(view);
        }
    }

    @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        handler.cancel();
    }
}
