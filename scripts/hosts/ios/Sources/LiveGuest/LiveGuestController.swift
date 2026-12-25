import Foundation
import UIKit
import WebKit

private final class RejectRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Present as a full-screen modal. The host owns its fixed HTTPS origin.
@MainActor
public final class LiveGuestController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let link: ServiceLink
    private let message = UILabel()
    private let stack = UIStackView()
    private var panel: WKWebView?
    private var checkTask: URLSessionDataTask?
    private var generation = 0

    public init(trustedOrigin: URL, address: URL) throws {
        link = try ServiceLink(origin: trustedOrigin, address: address)
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Use init(trustedOrigin:address:)") }

    public override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: area.topAnchor),
            stack.bottomAnchor.constraint(equalTo: area.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: area.trailingAnchor)
        ])
        let close = UIButton(type: .system)
        close.setTitle("退出并清除本机会话", for: .normal)
        close.addTarget(self, action: #selector(leave), for: .touchUpInside)
        close.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        close.setContentHuggingPriority(.required, for: .vertical)
        stack.addArrangedSubview(close)
        message.numberOfLines = 0
        message.textAlignment = .center
        message.text = "正在验证 App 发布状态…"
        stack.addArrangedSubview(message)
        NotificationCenter.default.addObserver(self, selector: #selector(suspendWindow),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
        verify()
    }

    private func verify() {
        let current = generation
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 12
        let session = URLSession(configuration: config, delegate: RejectRedirect(), delegateQueue: nil)
        let endpoint = link.address.appendingPathComponent("api").appendingPathComponent("config")
        let task = session.dataTask(with: endpoint) { [weak self] data, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode
            let bytes = data ?? Data()
            let valid: Bool
            if error == nil, code == 200, bytes.count < 65536,
               let json = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] {
                valid = (json["channel"] as? String) == "app" && (json["generation"] as? Int ?? 0) > 0
            } else {
                valid = false
            }
            DispatchQueue.main.async {
                guard let self = self, self.generation == current else { return }
                if valid { self.presentGuest() }
                else { self.message.text = "未取得已发布的 App，请核对站点和网络。" }
            }
        }
        checkTask = task
        task.resume()
        session.finishTasksAndInvalidate()
    }

    private func presentGuest() {
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .nonPersistent()
        settings.allowsInlineMediaPlayback = true
        settings.preferences.javaScriptCanOpenWindowsAutomatically = false
        let guest = WKWebView(frame: .zero, configuration: settings)
        guest.navigationDelegate = self
        guest.uiDelegate = self
        panel = guest
        message.isHidden = true
        stack.addArrangedSubview(guest)
        guest.load(URLRequest(url: link.address, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let permitted = webView === panel && action.targetFrame?.isMainFrame == true &&
            action.request.url?.absoluteString == link.address.absoluteString
        decisionHandler(permitted ? .allow : .cancel)
    }

    public func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                        decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let port = origin.port == 0 ? 443 : origin.port
        let allowed = webView === panel && view.window != nil && frame.isMainFrame &&
            webView.url?.absoluteString == link.address.absoluteString &&
            origin.protocol == "https" && origin.host == link.origin.host &&
            port == (link.origin.port ?? 443) && UIApplication.shared.applicationState == .active
        switch type {
        case .camera, .microphone:
            decisionHandler(allowed ? .prompt : .deny)
        default:
            decisionHandler(.deny)
        }
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === panel { suspendWindow() }
    }

    @objc private func suspendWindow() {
        generation += 1
        checkTask?.cancel()
        checkTask = nil
        panel?.stopLoading()
        panel?.uiDelegate = nil
        panel?.navigationDelegate = nil
        panel?.removeFromSuperview()
        panel = nil
        message.isHidden = false
        message.text = "访客窗口已关闭。请退出后重新进入。"
    }

    @objc private func leave() {
        suspendWindow()
        dismiss(animated: true)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || isMovingFromParent { suspendWindow() }
    }
}
