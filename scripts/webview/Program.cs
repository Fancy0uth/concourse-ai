using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveX.App;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length is not (2 or 3) || (args.Length == 3 && args[2] is not ("--probe" or "--probe-live")))
            return 2;
        var probe = args.Length == 3;
        if (!Uri.TryCreate(args[0], UriKind.Absolute, out var url) ||
            !Regex.IsMatch(url.AbsolutePath, @"^/p/[\w-]{24}$", RegexOptions.ECMAScript) ||
            url.UserInfo.Length != 0 || url.Query.Length != 0 || url.Fragment.Length != 0 ||
            (url.Scheme != "https" && !(url.Scheme == "http" && url.Host == "127.0.0.1")) ||
            (probe && url.Host != "127.0.0.1"))
            return 2;
        ApplicationConfiguration.Initialize();
        using var window = new ServiceWindow(url, args[1], probe, args.Last() == "--probe-live");
        Application.Run(window);
        return window.Result;
    }
}

internal sealed class ServiceWindow : Form
{
    private readonly WebView2 panel = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    private readonly Uri address;
    private readonly string profile;
    private readonly bool probe;
    private readonly bool withVideo;
    private string stage = "startup";
    internal int Result { get; private set; } = 1;
    protected override bool ShowWithoutActivation => probe;

    internal ServiceWindow(Uri address, string profile, bool probe, bool withVideo)
    {
        this.address = address;
        this.profile = profile;
        this.probe = probe;
        this.withVideo = withVideo;
        Text = "Concourse AI · 客户服务";
        MinimumSize = new Size(350,530);
        ClientSize = new Size(420,820);
        StartPosition = FormStartPosition.CenterScreen;
        if (probe)
        {
            ShowInTaskbar = false;
            Opacity = 0;
            FormBorderStyle = FormBorderStyle.None;
        }
        Controls.Add(panel);
        Shown += async (_, _) =>
        {
            try
            {
                var bounds = Screen.FromControl(this).WorkingArea;
                var ideal = LogicalToDeviceUnits(new Size(400,780));
                ClientSize = new Size(Math.Min(ideal.Width,bounds.Width-40),Math.Min(ideal.Height,bounds.Height-64));
                if (!probe) CenterToScreen();
                await OpenAsync();
                Result = 0;
                if (probe) Close();
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"WebView2 operation failed at {stage} ({e.GetType().Name}).");
                if (!probe) MessageBox.Show("无法载入这个 App 渠道。请核对入口、网络与 WebView2 运行时。","Concourse AI");
                Close();
            }
        };
    }

    private async Task OpenAsync()
    {
        stage = "app channel";
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            { Timeout = TimeSpan.FromSeconds(12) };
        using var response = await http.GetAsync(address.AbsoluteUri + "/api/config");
        response.EnsureSuccessStatusCode();
        using var config = JsonDocument.Parse(await response.Content.ReadAsStreamAsync());
        if (config.RootElement.GetProperty("channel").GetString() != "app") throw new InvalidDataException();
        stage = "runtime";
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(profile, "wv2"));
        await panel.EnsureCoreWebView2Async(env);
        var core = panel.CoreWebView2;
        core.IsMuted = probe;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.NavigationStarting += (_, e) => e.Cancel = !SamePage(e.Uri);
        core.FrameNavigationStarting += (_, e) => e.Cancel = true;
        core.DownloadStarting += (_, e) => e.Cancel = true;
        core.PermissionRequested += (_, e) =>
        {
            if (probe || !SamePage(core.Source) || e.PermissionKind != CoreWebView2PermissionKind.Microphone)
                e.State = CoreWebView2PermissionState.Deny;
        };
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            // Only the account link for this same published service may open
            // in the system browser. No staff credentials enter the WebView.
            var account = address.GetLeftPart(UriPartial.Authority) + "/?entry=" + address.AbsolutePath[3..] + "#subscription";
            if (!probe && e.IsUserInitiated && SamePage(core.Source) && account == e.Uri)
                Process.Start(new ProcessStartInfo(account) { UseShellExecute = true });
        };
        Console.WriteLine("WebView2 " + env.BrowserVersionString);
        await NavigateAsync(core, false);
        if (!probe) return;
        await ProbeAsync(core);
    }

    private bool SamePage(string uri) => uri == address.AbsoluteUri;

    private async Task NavigateAsync(CoreWebView2 core, bool again)
    {
        stage = again ? "restore" : "navigation";
        var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Complete(object? _, CoreWebView2NavigationCompletedEventArgs e) => loaded.TrySetResult(e.IsSuccess);
        core.NavigationCompleted += Complete;
        try
        {
            if (again) core.Reload(); else core.Navigate(address.AbsoluteUri);
            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(18)) || !SamePage(core.Source))
                throw new InvalidDataException();
        }
        finally { core.NavigationCompleted -= Complete; }
    }

    // Only used on a temporary, loopback-only fixture. All JavaScript is static
    // and interacts with the rendered controls. No bearer or cookie is read.
    private async Task UntilAsync(string step, string expression, int seconds = 18)
    {
        stage = step;
        var elapsed = Stopwatch.StartNew();
        var core = panel.CoreWebView2;
        while (elapsed.Elapsed.TotalSeconds < seconds)
        {
            if (!SamePage(core.Source)) throw new InvalidDataException();
            if (await core.ExecuteScriptAsync(expression) == "true") return;
            await Task.Delay(100);
        }
        throw new TimeoutException();
    }

    private async Task CaptureAsync(string file)
    {
        await using var stream = File.Create(Path.Combine(profile,file));
        await panel.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
    }

    private async Task ProbeAsync(CoreWebView2 core)
    {
        await UntilAsync("app rendered","!!document.querySelector('.lx-guest.app input[aria-label=发送消息]')");
        await UntilAsync("layout","document.documentElement.scrollWidth <= innerWidth+1");
        await UntilAsync("write question","""
          (() => {
            const field = document.querySelector('input[aria-label=发送消息]');
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '雨伞借还柜的解锁口令是什么？');
            field.dispatchEvent(new Event('input', {bubbles:true}));
            return true;
          })()
          """);
        await UntilAsync("submit","""
          (() => {
            const send=document.querySelector('button[aria-label=发送]:enabled');
            if (!send) return false;
            send.click();
            return true;
          })()
          """);
        const string answer = @"document.querySelector('[role=log]')?.innerText.includes('蓝鲸七号') && document.body.innerText.includes('T2 旅客服务手册')";
        await UntilAsync("PDF reference",answer);
        await NavigateAsync(core,true);
        await UntilAsync("retained answer",answer);
        if (withVideo)
        {
            const string play = """
              (() => {
                const button=[...document.querySelectorAll('.lx-modes button:enabled')].find(b=>b.textContent==='视频');
                if (!button) return false;
                button.click();
                return true;
              })()
              """;
            await UntilAsync("enable video",play);
            await UntilAsync("decoded WebRTC frames","""
              (() => {
                const video=document.querySelector('video');
                return !!video && !video.hidden && video.srcObject instanceof MediaStream &&
                  video.srcObject.getVideoTracks()[0]?.readyState === 'live' &&
                  video.videoWidth>0 && video.getVideoPlaybackQuality().totalVideoFrames>=10;
              })()
              """,35);
            await CaptureAsync("video.png");
            Console.WriteLine("DECODED");
            await UntilAsync("return to text","""
              (() => {
                const button=[...document.querySelectorAll('.lx-modes button:enabled')].find(b=>b.textContent==='文字');
                if (!button) return false;
                button.click();
                return true;
              })()
              """);
        }
        await UntilAsync("handoff","""
          (() => {
            const button=[...document.querySelectorAll('footer button:enabled')].find(b=>b.textContent==='转人工' && b.getClientRects().length);
            if (!button) return false;
            button.click();
            return true;
          })()
          """);
        await UntilAsync("inbox","document.body.innerText.includes('等待坐席')");
        Console.WriteLine("WAITING");
        await UntilAsync("human reply","document.querySelector('.lx-chat.operator')?.innerText.includes('随身携带接力卡')");
        await CaptureAsync("conversation.png");
        Console.WriteLine("REPLIED");
        await UntilAsync("withdrawal","document.body.innerText.includes('当前会话已失效') && !document.body.innerText.includes('蓝鲸七号')");
        Console.WriteLine("REVOKED");
    }
}
