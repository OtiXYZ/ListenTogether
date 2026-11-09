package xyz.otisuki.tongpin;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.webkit.CookieManager;
import java.security.GeneralSecurityException;
import java.security.PublicKey;

/** Runs after consent in the provider WebView process, outside the Tongpin page's cookie store. */
public final class NetEaseGrantActivity extends Activity {
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent input = getIntent();
        String flowId = input.getStringExtra("flowId");
        String nonce = input.getStringExtra("nonce");
        long expiresAt = input.getLongExtra("expiresAt", 0);
        long now = System.currentTimeMillis();
        if (savedInstanceState != null || !NetEaseGrant.isFlowId(flowId) || !NetEaseGrant.isNonce(nonce)
            || expiresAt <= now || expiresAt - now > 120_000) {
            fail("EXPIRED");
            return;
        }
        try {
            PublicKey pinnedKey = NetEaseGrant.pinnedKey();
            String cookie = musicCookie(CookieManager.getInstance().getCookie(NetEaseActivity.LOGIN_URL));
            if (cookie == null) {
                fail("COOKIE_MISSING");
                return;
            }
            if (!NetEaseGrant.isCookieValue(cookie)) {
                fail("COOKIE_INVALID");
                return;
            }
            String envelope = NetEaseGrant.seal(flowId, nonce, cookie, pinnedKey);
            if (System.currentTimeMillis() >= expiresAt) {
                fail("EXPIRED");
                return;
            }
            setResult(RESULT_OK, new Intent().putExtra("envelope", envelope));
            finish();
        } catch (GeneralSecurityException | RuntimeException failure) {
            fail("UNAVAILABLE");
        }
    }

    private void fail(String code) {
        setResult(RESULT_CANCELED, new Intent().putExtra("code", code));
        finish();
    }

    private static String musicCookie(String header) {
        if (header == null) return null;
        String found = null;
        for (String part : header.split(";")) {
            String cookie = part.replaceFirst("^ +", "");
            if (!cookie.startsWith("MUSIC_U=")) continue;
            if (found != null) return "";
            found = cookie.substring("MUSIC_U=".length());
        }
        return found;
    }
}
