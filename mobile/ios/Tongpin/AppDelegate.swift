import AVFAudio
import SwiftUI
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // WebKit activates the audio route when playback begins. Configuring its
        // category here does not take the existing audio route at launch.
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var localAppServer: LocalAppServer?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        let launch = UIViewController()
        launch.view.backgroundColor = .systemBackground
        let indicator = UIActivityIndicatorView(style: .large)
        indicator.translatesAutoresizingMaskIntoConstraints = false
        indicator.startAnimating()
        launch.view.addSubview(indicator)
        NSLayoutConstraint.activate([
            indicator.centerXAnchor.constraint(equalTo: launch.view.centerXAnchor),
            indicator.centerYAnchor.constraint(equalTo: launch.view.centerYAnchor),
        ])
        window.rootViewController = launch
        self.window = window
        window.makeKeyAndVisible()
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                guard let assets = Bundle.main.url(forResource: "WebAssets", withExtension: nil) else {
                    throw URLError(.fileDoesNotExist)
                }
                let server = LocalAppServer(assetsURL: assets, remoteBaseURL: AppServer.remoteURL)
                let localURL = try await server.start()
                self.localAppServer = server
                window.rootViewController = UIHostingController(rootView: NativeAppView(baseURL: localURL) {
                    try await server.recover()
                })
            } catch {
                let failure = UILabel()
                failure.text = "同频暂时无法启动，请重新打开 App。"
                failure.textColor = .secondaryLabel
                failure.textAlignment = .center
                failure.numberOfLines = 0
                failure.translatesAutoresizingMaskIntoConstraints = false
                launch.view.addSubview(failure)
                NSLayoutConstraint.activate([
                    failure.centerXAnchor.constraint(equalTo: launch.view.centerXAnchor),
                    failure.centerYAnchor.constraint(equalTo: launch.view.centerYAnchor),
                    failure.leadingAnchor.constraint(greaterThanOrEqualTo: launch.view.leadingAnchor, constant: 24),
                    failure.trailingAnchor.constraint(lessThanOrEqualTo: launch.view.trailingAnchor, constant: -24),
                ])
            }
        }
    }
}
