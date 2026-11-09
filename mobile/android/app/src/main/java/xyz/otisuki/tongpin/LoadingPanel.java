package xyz.otisuki.tongpin;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

final class LoadingPanel extends FrameLayout {
    private final TextView status;
    private final ProgressBar progress;
    private final Button retry;
    private final String openingText;

    LoadingPanel(Activity activity, Runnable onRetry) {
        this(activity, "正在打开同频…", onRetry);
    }

    LoadingPanel(Activity activity, String openingText, Runnable onRetry) {
        super(activity);
        this.openingText = openingText;
        setBackgroundColor(ShellUi.ROOM_SURFACE);
        setClickable(true);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER);
        int side = ShellUi.dp(activity, 24);
        card.setPadding(side, side, side, side);
        addView(card, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        ImageView mark = new ImageView(activity);
        mark.setImageResource(R.drawable.ic_tongpin);
        int iconSize = ShellUi.dp(activity, 46);
        card.addView(mark, new LinearLayout.LayoutParams(iconSize, iconSize));

        TextView title = new TextView(activity);
        title.setText("同频");
        title.setTextSize(22);
        title.setTextColor(0xff222b27);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLayout.topMargin = ShellUi.dp(activity, 12);
        card.addView(title, titleLayout);

        status = new TextView(activity);
        status.setTextColor(0xff53634f);
        status.setTextSize(15);
        status.setGravity(Gravity.CENTER);
        status.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout.LayoutParams statusLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusLayout.topMargin = ShellUi.dp(activity, 8);
        card.addView(status, statusLayout);

        progress = new ProgressBar(activity);
        progress.setIndeterminateTintList(ColorStateList.valueOf(0xff45684b));
        progress.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        int progressSize = ShellUi.dp(activity, 26);
        LinearLayout.LayoutParams progressLayout = new LinearLayout.LayoutParams(progressSize, progressSize);
        progressLayout.topMargin = ShellUi.dp(activity, 16);
        card.addView(progress, progressLayout);

        retry = new Button(activity);
        retry.setText("重试");
        retry.setAllCaps(false);
        retry.setOnClickListener(view -> onRetry.run());
        LinearLayout.LayoutParams retryLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ShellUi.dp(activity, 48));
        retryLayout.topMargin = ShellUi.dp(activity, 12);
        card.addView(retry, retryLayout);
        connecting();
    }

    void connecting() {
        show(openingText, true, false);
    }

    void updating(String message) {
        show(message, true, false);
    }

    void dismiss() {
        animate().alpha(0f).setDuration(180).withEndAction(() -> setVisibility(GONE)).start();
    }

    void waiting() {
        show("连接用时较长，可以继续等待或重试。", true, true);
    }

    void failed(String reason) {
        show(reason, false, true);
    }

    private void show(String text, boolean loading, boolean canRetry) {
        animate().cancel();
        setAlpha(1f);
        status.setText(text);
        progress.setVisibility(loading ? VISIBLE : GONE);
        retry.setVisibility(canRetry ? VISIBLE : GONE);
        setVisibility(VISIBLE);
    }
}
