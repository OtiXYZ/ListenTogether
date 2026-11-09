package xyz.otisuki.tongpin;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.os.Build;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

final class ShellUi {
    static final int PAPER = 0xfff6f5f0;
    static final int ROOM_SURFACE = 0xfffafbf7;
    private static final int INK = 0xff222b27;
    private static final int ACCENT = 0xffa93c21;

    final FrameLayout browser;
    final Button action;

    ShellUi(Activity activity, String label, String actionLabel) {
        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(PAPER);
        if (Build.VERSION.SDK_INT >= 35) {
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                int bars = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
                android.graphics.Insets padding = insets.getInsets(bars);
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
                return WindowInsets.CONSUMED;
            });
        } else {
            activity.getWindow().setStatusBarColor(PAPER);
            activity.getWindow().setNavigationBarColor(PAPER);
        }

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(activity, 16), 0, dp(activity, 8), 0);
        TextView title = new TextView(activity);
        title.setText(label);
        title.setTextColor(INK);
        title.setTextSize(16);
        title.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        action = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        action.setAllCaps(false);
        action.setText(actionLabel);
        action.setTextColor(ACCENT);
        action.setMinHeight(dp(activity, 48));
        action.setBackgroundTintList(ColorStateList.valueOf(0xfff8dfd5));
        header.addView(action, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(activity, 48)));
        root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(activity, 52)));

        ViewGroup divider = new FrameLayout(activity);
        divider.setBackgroundColor(0xffe5ded4);
        root.addView(divider, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(activity, 1)));

        browser = new FrameLayout(activity);
        root.addView(browser, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        activity.setContentView(root);
    }

    interface VerticalInsets {
        void changed(int top, int bottom);
    }

    static FrameLayout mainSurface(Activity activity, VerticalInsets webInsets) {
        Window window = activity.getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        } else {
            View decor = window.getDecorView();
            decor.setSystemUiVisibility(decor.getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        WindowManager.LayoutParams attributes = window.getAttributes();
        attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        window.setAttributes(attributes);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        window.setNavigationBarDividerColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        FrameLayout surface = new FrameLayout(activity);
        surface.setBackgroundColor(ROOM_SURFACE);
        surface.setOnApplyWindowInsetsListener((view, insets) -> {
            // Keep the dock in its original position even with navigation hidden.
            // Only the keyboard changes the usable height of the WebView.
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
                view.setPadding(bars.left, 0, bars.right, keyboard);
                webInsets.changed(bars.top, keyboard == 0 ? bars.bottom : 0);
                return WindowInsets.CONSUMED;
            }
            DisplayCutout cutout = insets.getDisplayCutout();
            int bottom = insets.getSystemWindowInsetBottom();
            boolean keyboard = bottom > insets.getStableInsetBottom();
            view.setPadding(
                Math.max(insets.getStableInsetLeft(), cutout == null ? 0 : cutout.getSafeInsetLeft()),
                0,
                Math.max(insets.getStableInsetRight(), cutout == null ? 0 : cutout.getSafeInsetRight()),
                keyboard ? bottom : 0);
            webInsets.changed(
                Math.max(insets.getStableInsetTop(), cutout == null ? 0 : cutout.getSafeInsetTop()),
                keyboard ? 0 : Math.max(insets.getStableInsetBottom(), cutout == null ? 0 : cutout.getSafeInsetBottom()));
            return insets.consumeSystemWindowInsets().consumeDisplayCutout();
        });
        activity.setContentView(surface);
        hideMainNavigation(window);
        return surface;
    }

    static void hideMainNavigation(Window window) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.navigationBars());
            }
        } else {
            View decor = window.getDecorView();
            decor.setSystemUiVisibility(decor.getSystemUiVisibility() | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    static void setPlayerBarAppearance(Window window, boolean player) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(player ? 0 : light, light);
            }
        } else {
            View decor = window.getDecorView();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility((decor.getSystemUiVisibility() & ~light) | (player ? 0 : light));
        }
    }

    static WebView newBrowser(FrameLayout browser) {
        // Modern WebView otherwise enables its remote inspector in debug builds.
        WebView.setWebContentsDebuggingEnabled(false);
        WebView web = new WebView(browser.getContext());
        web.setBackgroundColor(Color.WHITE);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        browser.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return web;
    }

    static int dp(Activity activity, int size) {
        return Math.round(size * activity.getResources().getDisplayMetrics().density);
    }
}
