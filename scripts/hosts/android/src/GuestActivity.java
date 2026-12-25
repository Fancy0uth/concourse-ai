package ai.livekit.guestdemo;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public final class GuestActivity extends Activity {
    private static final int CAPTURE = 311;
    private final AppLink policy = new AppLink(BuildSite.ORIGIN);
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private LinearLayout root;
    private WebView browser;
    private String link;
    private int epoch;
    private PermissionRequest prompt;
    private AlertDialog notice;
    private String[] grants;
    private boolean requesting;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(root);
        CookieManager.getInstance().setAcceptCookie(false);
        entry("");
    }

    private void entry(String reason) {
        clear();
        int gap = (int)(getResources().getDisplayMetrics().density * 20);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(gap,gap*2,gap,gap);
        TextView title = new TextView(this);
        title.setText("访客服务台");
        title.setTextSize(26);
        title.setTextColor(Color.rgb(16,77,68));
        box.addView(title);
        TextView hint = new TextView(this);
        hint.setPadding(0,gap,0,gap);
        hint.setText("粘贴管理员发布的 App 链接。仅连接 " + BuildSite.ORIGIN);
        box.addView(hint);
        EditText field = new EditText(this);
        field.setHint("App 服务窗口地址");
        field.setSingleLine(true);
        field.setSaveEnabled(false);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI |
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        box.addView(field);
        Button open = new Button(this);
        open.setText("进入服务台");
        box.addView(open);
        TextView status = new TextView(this);
        status.setText(reason);
        box.addView(status);
        root.addView(box);
        open.setOnClickListener(v->{
            String url = field.getText().toString().trim();
            if (!policy.accepts(url)) { status.setText("请核对 App 的站点与完整地址。"); return; }
            int current = ++epoch;
            open.setEnabled(false);
            status.setText("正在验证发布状态…");
            io.submit(()->{
                boolean ok = published(url);
                runOnUiThread(()->{
                    if (current!=epoch || isFinishing() || isDestroyed()) return;
                    if (ok) display(url);
                    else { open.setEnabled(true); status.setText("无法连接已发布的 App，请检查地址或网络。"); }
                });
            });
        });
    }

    private boolean published(String address) {
        try {
            String text = policy.readConfig(address);
            if (text == null) return false;
            JSONObject config = new JSONObject(text);
            return AppLink.published(config.opt("channel"),config.opt("generation"));
        } catch (Exception ignored) { return false; }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void display(String address) {
        link = address;
        root.removeAllViews();
        Button close = new Button(this);
        close.setText("退出并清除本机会话");
        close.setOnClickListener(v->entry("已退出。"));
        root.addView(close);
        WebView panel = new WebView(this);
        browser = panel;
        root.addView(panel,new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT,0,1));
        panel.setSaveEnabled(false);
        panel.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebSettings options = panel.getSettings();
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        options.setJavaScriptCanOpenWindowsAutomatically(false);
        options.setGeolocationEnabled(false);
        options.setDomStorageEnabled(true);
        options.setCacheMode(WebSettings.LOAD_NO_CACHE);
        options.setJavaScriptEnabled(true);
        panel.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r) {
                return !r.isForMainFrame() || !address.equals(r.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r) {
                String target = r.getUrl().toString();
                if (r.isForMainFrame() ? address.equals(target) : policy.resource(target)) return null;
                return new WebResourceResponse("text/plain","utf-8",null);
            }
            @Override public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError error) {
                if (r.isForMainFrame() && browser==v) v.post(()->{
                    if (browser==v) entry("连接已中断。");
                });
            }
            @Override public void onReceivedHttpError(WebView v,WebResourceRequest request,WebResourceResponse error) {
                if (request.isForMainFrame() && browser==v) v.post(()->{
                    if (browser==v) entry("服务窗口不可用，请核对发布状态或重新进入。");
                });
            }
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail) {
                if (browser==v) entry("页面进程已结束，请重新进入。");
                return true;
            }
        });
        panel.setWebChromeClient(new WebChromeClient(){
            @Override public void onPermissionRequest(PermissionRequest request) {
                if (browser!=panel || requesting || prompt!=null || !panel.hasWindowFocus() ||
                     !address.equals(panel.getUrl()) || !policy.origin(request.getOrigin().toString())) {
                    request.deny(); return;
                }
                List<String> permissions = new ArrayList<>();
                List<String> resources = new ArrayList<>();
                for (String type : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(type)) {
                        permissions.add(Manifest.permission.RECORD_AUDIO);
                        resources.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
                    } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(type)) {
                        permissions.add(Manifest.permission.CAMERA);
                        resources.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                    } else { request.deny(); return; }
                }
                if (permissions.isEmpty()) { request.deny(); return; }
                prompt = request;
                grants = resources.toArray(new String[0]);
                String detail = (permissions.contains(Manifest.permission.RECORD_AUDIO) ? "麦克风用于语音对话。" : "")
                        + (permissions.contains(Manifest.permission.CAMERA) ? "相机用于识别商品。" : "");
                notice = new AlertDialog.Builder(GuestActivity.this)
                    .setTitle("本次允许访问设备？").setMessage(detail+"拒绝后仍可使用文字。")
                    .setNegativeButton("仅文字",(d,w)->deny())
                    .setOnCancelListener(d->deny())
                    .setPositiveButton("继续",(d,w)->{
                        if (prompt!=request || browser!=panel) return;
                        String[] needed = permissions.stream()
                                .filter(p->checkSelfPermission(p)!=PackageManager.PERMISSION_GRANTED)
                                .toArray(String[]::new);
                        if (needed.length==0) grant();
                        else { requesting=true; requestPermissions(needed,CAPTURE); }
                    }).show();
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (request==prompt) { prompt=null; if (notice!=null) notice.dismiss(); }
            }
        });
        panel.loadUrl(address);
    }

    private void grant() {
        PermissionRequest r = prompt;
        if (r==null) return;
        if (browser==null || !link.equals(browser.getUrl()) || !policy.origin(r.getOrigin().toString())) {
            deny(); return;
        }
        prompt = null;
        r.grant(grants);
    }
    private void deny() {
        PermissionRequest r = prompt;
        prompt = null;
        if (r!=null) r.deny();
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] states) {
        super.onRequestPermissionsResult(code,permissions,states);
        if (code!=CAPTURE) return;
        requesting=false;
        if (prompt==null) return;
        if (states.length==0 || states.length!=permissions.length) { deny(); return; }
        for (int state : states) if (state!=PackageManager.PERMISSION_GRANTED) { deny(); return; }
        grant();
    }

    private void clear() {
        epoch++;
        deny();
        if (notice!=null) { notice.dismiss(); notice=null; }
        root.removeAllViews();
        WebView v=browser;
        browser=null;
        if (v!=null) {
            v.stopLoading();
            v.onPause();
            v.clearHistory();
            v.clearCache(true);
            v.destroy();
            WebStorage.getInstance().deleteAllData();
        }
        link=null;
    }
    @Override protected void onStop() {
        super.onStop();
        if (!isFinishing()) entry("已停止音视频，并清除本机访客窗口。");
    }
    @Override protected void onDestroy() {
        clear();
        io.shutdownNow();
        super.onDestroy();
    }
}
