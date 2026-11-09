package xyz.otisuki.tongpin;

import android.app.Application;
import android.webkit.WebView;

public final class TongpinApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        if (getProcessName().equals(getPackageName() + ":netease")) {
            WebView.setDataDirectorySuffix("netease");
        }
    }
}
