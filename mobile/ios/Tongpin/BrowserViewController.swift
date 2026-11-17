import UIKit
import WebKit

enum AppServer {
    static var remoteURL: URL {
        #if DEBUG && targetEnvironment(simulator)
        let arguments = ProcessInfo.processInfo.arguments
        if let index = arguments.firstIndex(of: "-TongpinServerURL"), arguments.count > index + 1,
           let override = URL(string: arguments[index + 1]),
           let components = URLComponents(url: override, resolvingAgainstBaseURL: false),
           components.scheme == "http", components.host == "127.0.0.1",
           let port = components.port, (1...65535).contains(port),
           components.user == nil, components.password == nil,
           components.query == nil, components.fragment == nil,
           components.path.hasSuffix("/"), isCleanPath(components.path) {
            return override
        }
        #endif
        return URL(string: "https://otisuki.xyz/music/")!
    }

    static func contains(_ url: URL, in base: URL) -> Bool {
        guard let candidate = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let origin = URLComponents(url: base, resolvingAgainstBaseURL: false),
              candidate.scheme == origin.scheme, candidate.host == origin.host,
              candidate.user == nil, candidate.password == nil,
              effectivePort(candidate) == effectivePort(origin),
              isCleanPath(candidate.path) else { return false }
        return candidate.path.hasPrefix(origin.path) || candidate.path == String(origin.path.dropLast())
    }

    private static func effectivePort(_ components: URLComponents) -> Int {
        components.port ?? (components.scheme == "https" ? 443 : 80)
    }

    private static func isCleanPath(_ path: String) -> Bool {
        let components = path.split(separator: "/")
        return !path.contains("\\") && !path.contains("%")
            && !components.contains(".") && !components.contains("..")
    }
}

@MainActor
final class BrowserViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let baseURL: URL
    private let webView: WKWebView
    private let progress = UIActivityIndicatorView(style: .medium)
    private let statusPanel = UIView()
    private let statusTitle = UILabel()
    private let statusDetail = UILabel()
    private let retryButton = UIButton(configuration: .tinted())
    private var mainNavigation: WKNavigation?
    private var hasLoadedPage = false

    init(baseURL: URL) {
        self.baseURL = baseURL
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        // Shared audio is unlocked by the player's existing tap-to-play flow.
        configuration.mediaTypesRequiringUserActionForPlayback = .audio
        configuration.userContentController.addUserScript(WKUserScript(
            source: """
            (() => {
              function markTongpinIOS() {
                if (!document.documentElement) return false;
                document.documentElement.setAttribute('data-tongpin-ios', '');
                return true;
              }
              if (markTongpinIOS()) return;
              const observer = new MutationObserver(() => {
                if (markTongpinIOS()) observer.disconnect();
              });
              observer.observe(document, { childList: true });
            })();
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        let webView = WKWebView(frame: .zero, configuration: configuration)
        self.webView = webView
        super.init(nibName: nil, bundle: nil)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        #if DEBUG && targetEnvironment(simulator)
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Use init(baseURL:)") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        configureStatusPanel()
        openHome()
    }

    private func configureStatusPanel() {
        statusPanel.backgroundColor = .systemBackground
        statusPanel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusPanel)
        statusPanel.accessibilityViewIsModal = true
        statusTitle.font = .preferredFont(forTextStyle: .title2)
        statusTitle.adjustsFontForContentSizeCategory = true
        statusTitle.textAlignment = .center
        statusTitle.textColor = .label
        statusTitle.numberOfLines = 0
        statusTitle.accessibilityTraits = .header
        statusDetail.font = .preferredFont(forTextStyle: .body)
        statusDetail.adjustsFontForContentSizeCategory = true
        statusDetail.textAlignment = .center
        statusDetail.textColor = .secondaryLabel
        statusDetail.numberOfLines = 0
        retryButton.configuration?.title = "重试"
        retryButton.addTarget(self, action: #selector(openHome), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [statusTitle, statusDetail, progress, retryButton])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        statusPanel.addSubview(stack)
        NSLayoutConstraint.activate([
            statusPanel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            statusPanel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            statusPanel.topAnchor.constraint(equalTo: view.topAnchor),
            statusPanel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            stack.centerXAnchor.constraint(equalTo: statusPanel.safeAreaLayoutGuide.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: statusPanel.safeAreaLayoutGuide.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: statusPanel.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: statusPanel.safeAreaLayoutGuide.trailingAnchor, constant: -24),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 380),
            retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
    }

    @objc private func openHome() {
        hasLoadedPage = false
        statusPanel.alpha = 1
        statusPanel.isHidden = false
        statusTitle.text = "同频"
        statusDetail.text = "正在连接服务器…"
        retryButton.isHidden = true
        progress.startAnimating()
        mainNavigation = webView.load(URLRequest(url: baseURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
    }

    private func showFailure() {
        hasLoadedPage = false
        statusPanel.layer.removeAllAnimations()
        statusPanel.alpha = 1
        statusPanel.isHidden = false
        statusTitle.text = "暂时无法打开同频"
        statusDetail.text = "请检查网络连接，然后重试。"
        progress.stopAnimating()
        retryButton.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: statusTitle)
    }

    private func hideStatusPanel() {
        guard !statusPanel.isHidden else { return }
        progress.stopAnimating()
        let duration = UIAccessibility.isReduceMotionEnabled ? 0 : 0.22
        UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
            self.statusPanel.alpha = 0
        } completion: { [weak self] finished in
            guard let self, finished, self.hasLoadedPage else { return }
            self.statusPanel.isHidden = true
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.targetFrame?.isMainFrame == false {
            return url.scheme == "https" || AppServer.contains(url, in: baseURL) ? .allow : .cancel
        }
        if AppServer.contains(url, in: baseURL) {
            if action.targetFrame == nil {
                webView.load(action.request)
                return .cancel
            }
            return .allow
        }
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
           let source = action.sourceFrame.request.url, AppServer.contains(source, in: baseURL),
           url.scheme == "https", url.host != nil, url.user == nil, url.password == nil {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        } else if action.targetFrame?.isMainFrame == true, !hasLoadedPage {
            showFailure()
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame else { return .allow }
        guard let url = response.response.url, AppServer.contains(url, in: baseURL) else {
            showFailure()
            return .cancel
        }
        guard (response.response as? HTTPURLResponse).map({ (200..<400).contains($0.statusCode) }) ?? false else {
            showFailure()
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        mainNavigation = navigation
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url, AppServer.contains(url, in: baseURL) else { return }
        hasLoadedPage = true
        hideStatusPanel()
        // The UI bundle is installed with the app. App updates are delivered by
        // TestFlight/App Store, so the page never hot-swaps executable assets.
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(navigation, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(navigation, error)
    }

    private func navigationFailed(_ navigation: WKNavigation?, _ error: Error) {
        let failure = error as NSError
        guard navigation === mainNavigation,
              !(failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled) else { return }
        showFailure()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        openHome()
    }
}
