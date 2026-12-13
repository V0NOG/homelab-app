import AudioToolbox
import AVFAudio
import MediaPlayer
import SwiftUI
import UIKit
import WebKit
import UserNotifications

@main
struct AtriumApp: App {
    @UIApplicationDelegateAdaptor(AtriumAppDelegate.self) private var delegate
    var body: some Scene {
        WindowGroup { AtriumHome() }
    }
}

final class AtriumAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        #if DEBUG
        if CommandLine.arguments.contains("--jam-activity-probe") {
            NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
                Task { @MainActor in await JamActivityController.probe() }
            }
        }
        #endif
        UNUserNotificationCenter.current().delegate = self
        if !UserDefaults.standard.bool(forKey: "atriumQuietDownloadsV1") {
            let center = UNUserNotificationCenter.current()
            center.getDeliveredNotifications { notifications in
                center.removeDeliveredNotifications(withIdentifiers: notifications
                    .filter { $0.request.content.threadIdentifier == "offline-downloads" }
                    .map { $0.request.identifier })
            }
            center.getPendingNotificationRequests { requests in
                center.removePendingNotificationRequests(withIdentifiers: requests
                    .filter { $0.content.threadIdentifier == "offline-downloads" }
                    .map { $0.identifier })
            }
            UserDefaults.standard.set(true, forKey: "atriumQuietDownloadsV1")
        }
        AtriumTransfers.shared.restore()
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // Atrium already shows a banner when its interface is open.
        completionHandler(.list)
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        AtriumTransfers.shared.handleEvents(identifier, completion: completionHandler)
    }
}

enum AtriumNotifications {
    static func post(id: String, title: String, detail: String, thread: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = detail
        content.threadIdentifier = thread
        // Download updates are informational. One passive entry per queue,
        // replaced after a quiet interval, never a buzz for every file.
        content.sound = nil
        content.interruptionLevel = .passive
        let identifier = "atrium-summary-" + thread
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
        center.add(UNNotificationRequest(identifier: identifier, content: content,
                                        trigger: UNTimeIntervalNotificationTrigger(timeInterval: 15, repeats: false)))
    }
}

private struct AtriumHome: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var systemTheme
    @AppStorage("atriumServer") private var savedServer = ""
    @State private var address = ""
    @State private var relay: AtriumRelay?
    @State private var page: URL?
    @State private var error: String?
    @State private var settings = false
    @State private var connecting = false
    @State private var serverUnavailable = false
    @State private var recoveryDismissed = false
    @State private var retrying = false
    @State private var recoveringRelay = false
    @State private var relayRecoveryRevision = 0
    @State private var relayRecoveryTask: Task<Void, Never>?
    @State private var refreshRevision = 0
    @State private var pageRevision = 0
    @State private var interfaceState: InterfaceState = .loading
    @State private var webTheme: ColorScheme?
    @State private var pendingInvite: (jam: String, invite: String)?

    private var backdrop: Color {
        (webTheme ?? systemTheme) == .dark ? .black : Color(red: 0.95, green: 0.95, blue: 0.97)
    }

    var body: some View {
        Group {
            if let page {
                ZStack(alignment: .top) {
                    AtriumWebView(url: page, serverAddress: savedServer, refreshRevision: refreshRevision, backgroundPlayback: scenePhase != .active, changeServer: showSettings,
                                  connectionChanged: { state in
                        if self.page == page { updateConnection(state) }
                    }, interfaceChanged: { state in
                        if self.page == page { interfaceState = state }
                    }, appearanceChanged: { theme in
                        if self.page == page { webTheme = theme }
                    })
                    .ignoresSafeArea(edges: UIDevice.current.userInterfaceIdiom == .pad ? [] : .all)
                    .id(pageRevision)

                    if interfaceState != .ready {
                        VStack(spacing: 12) {
                            if interfaceState == .loading {
                                ProgressView()
                                Text("Opening Atrium…")
                            } else {
                                Text("Atrium couldn’t open").font(.headline)
                                Text("Retry the local connection or check the server address.")
                                    .foregroundStyle(.secondary)
                                HStack {
                                    Button("Retry", action: retryConnection).disabled(retrying)
                                    Button("Change server", action: showSettings)
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .multilineTextAlignment(.center)
                        .padding(20)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(backdrop)
                        .environment(\.colorScheme, webTheme ?? systemTheme)
                    } else if serverUnavailable && !recoveryDismissed {
                        recoveryBanner
                            .frame(maxWidth: 480)
                            .padding(.top, 62)
                            .padding(.horizontal, 16)
                            .transition(reduceMotion ? .opacity : .offset(y: -16).combined(with: .opacity))
                    }
                }
                .background(backdrop.ignoresSafeArea())
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.24), value: serverUnavailable && !recoveryDismissed)
            } else {
                connect
            }
        }
        .task {
            if pendingInvite == nil && !savedServer.isEmpty {
                address = savedServer
                start(savedServer, restoring: true)
            }
        }
        .onOpenURL(perform: openInvite)
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && page != nil {
                serverUnavailable = false
                refreshRevision += 1
                recoverRelayIfNeeded()
            } else if phase == .background {
                relayRecoveryTask?.cancel()
                relayRecoveryTask = nil
                relayRecoveryRevision += 1
                recoveringRelay = false
            }
        }
        .sheet(isPresented: $settings, onDismiss: { error = nil }) {
            NavigationStack {
                connect
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { settings = false }
                        }
                    }
            }
        }
    }

    private var recoveryBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Can’t reach Atrium").font(.subheadline.bold())
            HStack {
                Button(retrying ? "Checking…" : "Retry", action: retryConnection)
                    .disabled(retrying)
                Button("Change server", action: showSettings)
            }
            .buttonStyle(.bordered)
            .font(.subheadline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(.regularMaterial, in: .rect(cornerRadius: 22))
        .overlay(alignment: .topTrailing) {
            Button { recoveryDismissed = true } label: {
                Image(systemName: "xmark").font(.footnote.weight(.semibold))
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss offline notice")
        }
        .gesture(DragGesture(minimumDistance: 16).onEnded { gesture in
            if gesture.translation.height < -28 && abs(gesture.translation.width) < -gesture.translation.height {
                recoveryDismissed = true
            }
        })
    }

    private func retryConnection() {
        guard !retrying, !connecting else { return }
        guard let current = relay else {
            if !savedServer.isEmpty { start(savedServer, restoring: true) }
            return
        }
        retrying = true
        Task { @MainActor in
            let reachable = await current.checkHealth()
            guard relay === current else { retrying = false; return }
            guard reachable else {
                retrying = false
                updateConnection("offline")
                if interfaceState == .ready { refreshRevision += 1 }
                return
            }
            // Rebind the same localhost origin to recover a stale relay while
            // retaining the browser's credentials, settings and saved media.
            current.stop {
                DispatchQueue.main.async {
                    guard relay === current else { retrying = false; return }
                    relay = nil
                    retrying = false
                    start(savedServer, restoring: true)
                }
            }
        }
    }

    private func recoverRelayIfNeeded() {
        guard !recoveringRelay, !retrying, !connecting, let current = relay else { return }
        relayRecoveryTask?.cancel()
        relayRecoveryRevision += 1
        let revision = relayRecoveryRevision
        recoveringRelay = true
        relayRecoveryTask = Task { @MainActor in
            defer { if relayRecoveryRevision == revision { recoveringRelay = false } }
            while !Task.isCancelled && relay === current && scenePhase == .active {
                let healthy = await current.checkLocalHealth()
                guard !Task.isCancelled, relay === current, scenePhase == .active else { return }
                if healthy {
                    serverUnavailable = false
                    recoveryDismissed = false
                    refreshRevision += 1
                    return
                }
                if await current.checkHealth() {
                    guard !Task.isCancelled else { return }
                    retryConnection()
                    return
                }
                guard !Task.isCancelled else { return }
                serverUnavailable = true
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func updateConnection(_ state: String) {
        if state == "checking" || state == "offline" && scenePhase != .active { return }
        serverUnavailable = state == "offline"
        if !serverUnavailable { recoveryDismissed = false }
        else { recoverRelayIfNeeded() }
    }

    private var serverExample: String {
        #if targetEnvironment(simulator)
        "http://localhost:8009"
        #else
        "http://MacBook-Pro.local:8009"
        #endif
    }

    private var connect: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image("AtriumMark")
                    .resizable()
                    .frame(width: 92, height: 92)
                    .clipShape(.rect(cornerRadius: 26))
                    .accessibilityHidden(true)
                Text(settings ? "Server Connection" : "Connect to Atrium").font(.largeTitle.bold())
                Text(settings ? "Enter the address of the Atrium server you want to use." : "Enter your Atrium server address to open your library.")
                    .foregroundStyle(.secondary)
                TextField("Server address", text: $address, prompt: Text(serverExample))
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding()
                    .background(.regularMaterial, in: .rect(cornerRadius: 16))
                #if targetEnvironment(simulator)
                Button("Use Atrium on this Mac") {
                    address = serverExample
                    start(address)
                }
                .disabled(connecting)
                #endif
                if let error {
                    Text(error).font(.callout).foregroundStyle(.red)
                }
                Button(connecting ? "Connecting…" : settings ? "Connect" : "Open Atrium") { start(address) }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .disabled(connecting || address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .multilineTextAlignment(.center)
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }

    private func showSettings() {
        address = savedServer
        settings = true
    }

    private func openInvite(_ link: URL) {
        guard link.scheme == "atrium", link.host == "join",
              let components = URLComponents(url: link, resolvingAgainstBaseURL: false),
              let serverText = components.queryItems?.first(where: { $0.name == "server" })?.value,
              let jam = components.queryItems?.first(where: { $0.name == "jam" })?.value,
              jam.range(of: "^[a-f0-9]{24}$", options: .regularExpression) != nil,
              let invite = components.queryItems?.first(where: { $0.name == "invite" })?.value,
              (20...100).contains(invite.count) else { return }
        do {
            let server = try AtriumRelay.serverURL(serverText)
            pendingInvite = (jam, invite)
            address = server.absoluteString
            start(server.absoluteString)
        } catch {
            self.error = "This Jam invite uses an invalid server address."
        }
    }

    private func start(_ value: String, restoring: Bool = false) {
        guard !connecting else { return }
        do {
            let server = try AtriumRelay.serverURL(value)
            error = nil
            connecting = true
            if let relay, server.absoluteString == savedServer {
                verify(relay, server: server)
                return
            }
            guard let root = Bundle.main.resourceURL?.appending(path: "Web"),
                  FileManager.default.fileExists(atPath: root.appending(path: "index.html").path) else {
                connecting = false
                error = "The Atrium interface is missing. Rebuild the app in Xcode."
                return
            }
            let next = try AtriumRelay(root: root, upstream: server, port: port(for: server))
            next.start { result in
                DispatchQueue.main.async {
                    switch result {
                    case .success:
                        verify(next, server: server, restoring: restoring)
                    case .failure(let issue):
                        connecting = false
                        error = issue.localizedDescription
                    }
                }
            }
        } catch {
            connecting = false
            self.error = error.localizedDescription
        }
    }

    private func verify(_ candidate: AtriumRelay, server: URL, restoring: Bool = false) {
        Task { @MainActor in
            // The bundled UI can open immediately on a restored server.
            // Its connection check runs independently of loading the shell.
            let reachable = restoring ? true : await candidate.checkHealth()
            connecting = false
            if reachable {
                let changed = relay !== candidate
                let navigationChanged = page?.scheme != candidate.origin.scheme || page?.host != candidate.origin.host || page?.port != candidate.origin.port
                if changed { relay?.stop() }
                relay = candidate
                savedServer = server.absoluteString
                var destination = candidate.origin
                let hasInvite = pendingInvite != nil
                if let pendingInvite, var parts = URLComponents(url: destination, resolvingAgainstBaseURL: false) {
                    parts.queryItems = [URLQueryItem(name: "jam", value: pendingInvite.jam)]
                    parts.fragment = "invite=" + pendingInvite.invite
                    destination = parts.url ?? destination
                    self.pendingInvite = nil
                }
                page = destination
                if navigationChanged || hasInvite {
                    interfaceState = .loading
                    pageRevision += 1
                    recoveryDismissed = false
                }
                if !navigationChanged && !hasInvite { refreshRevision += 1 }
                updateConnection("online")
                settings = false
            } else {
                if relay !== candidate { candidate.stop() }
                if settings || page == nil {
                    error = "Couldn’t reach an Atrium server at \(server.absoluteString). Check the address and port."
                } else {
                    serverUnavailable = true
                }
            }
        }
    }

    private func port(for server: URL) throws -> UInt16 {
        // Each server keeps its own browser origin, including credentials,
        // downloads, service worker and settings.
        let defaults = UserDefaults.standard
        let ports = defaults.dictionary(forKey: "atriumPorts") as? [String: Int] ?? [:]
        if let saved = ports[server.absoluteString], let port = UInt16(exactly: saved) {
            return port
        }
        guard let port = (43820...43899).first(where: { !ports.values.contains($0) }) else {
            throw RelayError.noLocalPorts
        }
        var updated = ports
        updated[server.absoluteString] = port
        defaults.set(updated, forKey: "atriumPorts")
        return UInt16(port)
    }
}

private enum InterfaceState { case loading, ready, failed }

private struct AtriumWebView: UIViewRepresentable {
    let url: URL
    let serverAddress: String
    let refreshRevision: Int
    let backgroundPlayback: Bool
    let changeServer: () -> Void
    let connectionChanged: (String) -> Void
    let interfaceChanged: (InterfaceState) -> Void
    let appearanceChanged: (ColorScheme) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(origin: url, refreshRevision: refreshRevision, changeServer: changeServer,
                    connectionChanged: connectionChanged, interfaceChanged: interfaceChanged,
                    appearanceChanged: appearanceChanged)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.limitsNavigationsToAppBoundDomains = true
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsPictureInPictureMediaPlayback = true
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        config.applicationNameForUserAgent = isPad ? "AtriumIOS/1.0 AtriumPad" : "AtriumIOS/1.0"
        if isPad {
            config.userContentController.addUserScript(WKUserScript(
                source: "window.ATRIUM_NATIVE_IPAD = true",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        // The bundled page runs on loopback, but Jam invitations must name
        // the selected server (often a Tailscale HTTPS hostname).
        if let encoded = try? JSONSerialization.data(withJSONObject: [serverAddress]),
           let literal = String(data: encoded, encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(
                source: "window.ATRIUM_SERVER_ORIGIN = \(literal)[0]",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        config.userContentController.add(context.coordinator, name: "atriumJamNowPlaying")
        config.userContentController.add(context.coordinator, name: "atriumHaptics")
        config.userContentController.add(context.coordinator, name: "atriumSound")
        config.userContentController.add(context.coordinator, name: "atriumAppearance")
        config.userContentController.add(context.coordinator, name: "atriumServerSettings")
        config.userContentController.add(context.coordinator, name: "atriumConnection")
        config.userContentController.add(context.coordinator, name: "atriumYouTubeSignIn")
        config.userContentController.add(context.coordinator, name: "atriumNotifications")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "atriumNotificationPermission")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.loadInterface(in: view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if context.coordinator.backgroundPlayback != backgroundPlayback {
            context.coordinator.backgroundPlayback = backgroundPlayback
            if context.coordinator.interfaceReady {
                let event = backgroundPlayback ? "atrium:will-background" : "atrium:did-foreground"
                view.evaluateJavaScript("window.dispatchEvent(new Event('\(event)'))")
            }
        }
        guard context.coordinator.refreshRevision != refreshRevision else { return }
        context.coordinator.refreshRevision = refreshRevision
        if context.coordinator.interfaceReady {
            view.evaluateJavaScript("window.dispatchEvent(new Event('atrium:resync'))")
        } else {
            context.coordinator.loadInterface(in: view)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKDownloadDelegate {
        private let origin: URL
        private let changeServer: () -> Void
        private let connectionChanged: (String) -> Void
        private let interfaceChanged: (InterfaceState) -> Void
        private let appearanceChanged: (ColorScheme) -> Void
        private var interfaceTimeout: DispatchWorkItem?
        private var interfaceNavigation: WKNavigation?
        private(set) var interfaceReady = false
        var refreshRevision: Int
        var backgroundPlayback = false
        private weak var view: WKWebView?
        private var jamNowPlaying: AtriumJamNowPlaying?
        private var downloads: [ObjectIdentifier: URL] = [:]

        init(origin: URL, refreshRevision: Int, changeServer: @escaping () -> Void,
             connectionChanged: @escaping (String) -> Void, interfaceChanged: @escaping (InterfaceState) -> Void,
             appearanceChanged: @escaping (ColorScheme) -> Void) {
            self.origin = origin
            self.refreshRevision = refreshRevision
            self.changeServer = changeServer
            self.connectionChanged = connectionChanged
            self.interfaceChanged = interfaceChanged
            self.appearanceChanged = appearanceChanged
        }

        func loadInterface(in view: WKWebView) {
            self.view = view
            interfaceTimeout?.cancel()
            interfaceReady = false
            let navigation = view.load(URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
            interfaceNavigation = navigation
            let deadline = DispatchWorkItem { [weak self, weak view] in
                self?.finishInterface(.failed)
                view?.stopLoading()
            }
            interfaceTimeout = deadline
            DispatchQueue.main.async { [weak self] in
                if self?.interfaceNavigation === navigation, self?.interfaceTimeout != nil { self?.interfaceChanged(.loading) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: deadline)
        }

        private func finishInterface(_ state: InterfaceState) {
            interfaceTimeout?.cancel()
            interfaceTimeout = nil
            interfaceNavigation = nil
            interfaceReady = state == .ready
            interfaceChanged(state)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if interfaceNavigation === navigation { finishInterface(.ready) }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if interfaceNavigation === navigation { finishInterface(.failed) }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if interfaceNavigation === navigation { finishInterface(.failed) }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let source = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, source.host == origin.host, source.port == origin.port else { return }
            if message.name == "atriumJamNowPlaying", let payload = message.body as? [String: Any] {
                Task { @MainActor in
                    JamActivityController.didStatus = { [weak self] phase in
                        guard let data = try? JSONSerialization.data(withJSONObject: ["status": phase]),
                              let json = String(data: data, encoding: .utf8) else { return }
                        self?.view?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('atrium:jam-native-status', {detail: \(json)}))")
                    }
                }
                if payload["clear"] as? Bool == true {
                    jamNowPlaying = nil
                    Task { @MainActor in JamActivityController.clear() }
                } else {
                    if jamNowPlaying == nil {
                        jamNowPlaying = AtriumJamNowPlaying(origin: origin) { [weak self] in
                            self?.view?.evaluateJavaScript("window.dispatchEvent(new Event('atrium:jam-remote-update'))")
                        }
                    }
                    jamNowPlaying?.update(payload)
                }
            } else if message.name == "atriumHaptics", let kind = message.body as? String {
                AtriumFeedback.haptic(kind)
            } else if message.name == "atriumSound", let name = message.body as? String {
                AtriumFeedback.play(name)
            } else if message.name == "atriumAppearance", let value = message.body as? String, ["light", "dark"].contains(value) {
                appearanceChanged(value == "light" ? .light : .dark)
                if interfaceNavigation != nil { finishInterface(.ready) }
            } else if message.name == "atriumServerSettings" {
                changeServer()
            } else if message.name == "atriumConnection", let state = message.body as? String,
                      ["checking", "online", "offline"].contains(state) {
                connectionChanged(state)
            } else if message.name == "atriumNotifications" {
                if message.body as? String == "clear" {
                    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                } else if let alert = message.body as? [String: String],
                          let id = alert["id"], !id.isEmpty, id.count <= 240,
                          let title = alert["title"], !title.isEmpty, title.count <= 80,
                          let detail = alert["detail"], !detail.isEmpty, detail.count <= 180 {
                    AtriumNotifications.post(id: "queue:" + id, title: title, detail: detail,
                                             thread: alert["offline"] == "1" ? "offline-downloads" : "server-downloads")
                }
            } else if message.name == "atriumYouTubeSignIn", let value = message.body as? String,
                      let url = URL(string: value), url.scheme == "https", url.host == "accounts.google.com" {
                UIApplication.shared.open(url)
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            let source = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, source.host == origin.host, source.port == origin.port,
                  let action = message.body as? String, action == "status" || action == "allow" else {
                replyHandler(nil, "Invalid notification permission request")
                return
            }
            Task { @MainActor in
                let center = UNUserNotificationCenter.current()
                var status = await center.notificationSettings().authorizationStatus
                if action == "allow" {
                    if status == .denied, let settings = URL(string: UIApplication.openSettingsURLString) {
                        _ = await UIApplication.shared.open(settings)
                        status = await center.notificationSettings().authorizationStatus
                    } else if status == .notDetermined {
                        _ = try? await center.requestAuthorization(options: [.alert, .sound])
                        status = await center.notificationSettings().authorizationStatus
                    }
                }
                switch status {
                case .authorized, .provisional, .ephemeral: replyHandler("granted", nil)
                case .denied: replyHandler("denied", nil)
                case .notDetermined: replyHandler("default", nil)
                @unknown default: replyHandler("unsupported", nil)
                }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { decisionHandler(.cancel); return }
            view = webView
            if (url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port) ||
                (url.scheme == "blob" && url.absoluteString.hasPrefix("blob:" + origin.absoluteString + "/")) {
                decisionHandler(action.shouldPerformDownload ? .download : .allow)
            } else if action.targetFrame?.isMainFrame == false,
                      ["about", "blob"].contains(url.scheme ?? "") {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated, url.scheme == "https" || url.scheme == "http" {
                    UIApplication.shared.open(url)
                }
            }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard let url = action.request.url, url.scheme == "https" || url.scheme == "http" else { return nil }
            if url.host == origin.host, url.port == origin.port, url.scheme == origin.scheme {
                webView.load(action.request)
            } else {
                UIApplication.shared.open(url)
            }
            return nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            let response = navigationResponse.response as? HTTPURLResponse
            if navigationResponse.isForMainFrame, interfaceNavigation != nil, (response?.statusCode ?? 200) >= 400 {
                finishInterface(.failed)
                decisionHandler(.cancel)
                return
            }
            let attachment = response?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true
            decisionHandler(attachment ? .download : .allow)
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            view = webView
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            view = webView
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
            let name = (suggestedFilename as NSString).lastPathComponent
            guard !name.isEmpty, name != ".", name != "..", name != "/" else { completionHandler(nil); return }
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                let destination = directory.appending(path: name)
                downloads[ObjectIdentifier(download)] = destination
                completionHandler(destination)
            } catch { completionHandler(nil) }
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
            guard var controller = view?.window?.rootViewController else {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                return
            }
            while let presented = controller.presentedViewController { controller = presented }
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            share.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            if let popover = share.popoverPresentationController {
                let bounds = controller.view.bounds
                popover.sourceView = controller.view
                popover.sourceRect = CGRect(x: bounds.midX, y: bounds.midY, width: 1, height: 1)
                popover.permittedArrowDirections = []
            }
            controller.present(share, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            loadInterface(in: webView)
        }
    }
}

struct AtriumPreview: PreviewProvider {
    static var previews: some View { AtriumHome() }
}


// Keeps remote Jam controls available without playing its audio on this phone.
// Commands use URLSession so they can finish while the web view is suspended.
private final class AtriumJamNowPlaying {
    private let origin: URL
    private let didChange: () -> Void
    private var token = ""
    private var sessionID = ""
    private var session: [String: Any] = [:]
    private var receivedAt = Date()
    private var position: Double = 0
    private var targets: [(MPRemoteCommand, Any)] = []
    private var artworkKey = ""
    private var artworkLoadingKey = ""
    private var artworkAttemptAt = Date.distantPast
    private var artworkAttemptKey = ""
    private var handoffUntil = Date().addingTimeInterval(1)

    init(origin: URL, didChange: @escaping () -> Void) {
        self.origin = origin
        self.didChange = didChange
        let center = MPRemoteCommandCenter.shared()
        for (command, name) in [(center.playCommand, "play"), (center.pauseCommand, "pause"),
                                (center.togglePlayPauseCommand, "toggle"),
                                (center.nextTrackCommand, "next"), (center.previousTrackCommand, "previous"),
                                (center.changePlaybackPositionCommand, "seek")] {
            let target = command.addTarget { [weak self] event in
                DispatchQueue.main.async {
                    self?.send(name, seek: (event as? MPChangePlaybackPositionCommandEvent)?.positionTime)
                }
                return .success
            }
            targets.append((command, target))
        }
        try? AVAudioSession.sharedInstance().setActive(true)
        UIApplication.shared.beginReceivingRemoteControlEvents()
    }

    deinit {
        for (command, target) in targets { command.removeTarget(target) }
        UIApplication.shared.endReceivingRemoteControlEvents()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    func update(_ payload: [String: Any]) {
        guard let id = payload["sessionId"] as? String, id.count == 24,
              id.allSatisfy({ $0.isHexDigit }), let token = payload["token"] as? String,
              !token.isEmpty, let state = payload["session"] as? [String: Any] else { return }
        self.token = token
        sessionID = id
        apply(state, position: payload["position"] as? Double)
    }

    private func apply(_ state: [String: Any], position: Double? = nil) {
        if session["outputDeviceId"] as? String != state["outputDeviceId"] as? String ||
            session["multiDevice"] as? Bool != state["multiDevice"] as? Bool {
            handoffUntil = Date().addingTimeInterval(1)
        }
        session = state
        receivedAt = Date()
        self.position = position ?? JamPlaybackClock.position(state)
        let rows = state["queue"] as? [[String: Any]] ?? []
        guard let row = rows.first(where: { $0["id"] as? String == state["currentId"] as? String }) else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: row["title"] as? String ?? "Atrium Jam",
            MPMediaItemPropertyArtist: row["artist"] as? String ?? "",
            MPMediaItemPropertyAlbumTitle: row["album"] as? String ?? "",
            MPMediaItemPropertyPlaybackDuration: row["duration"] as? Double ?? 0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: self.position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0
        ]
        if let art = MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork],
           artworkKey == row["id"] as? String { info[MPMediaItemPropertyArtwork] = art }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        let token = self.token, id = sessionID, clock = self.position
        Task { @MainActor in
            JamActivityController.didChange = self.didChange
            JamActivityController.publish(origin: self.origin, token: token, sessionID: id, state: state, position: clock)
        }
        let commands = MPRemoteCommandCenter.shared()
        commands.playCommand.isEnabled = true
        commands.pauseCommand.isEnabled = true
        commands.togglePlayPauseCommand.isEnabled = true
        commands.changePlaybackPositionCommand.isEnabled = true
        let ready = rows.filter { $0["status"] as? String == "ready" }
        let index = ready.firstIndex { $0["id"] as? String == state["currentId"] as? String } ?? -1
        commands.previousTrackCommand.isEnabled = index >= 0
        commands.nextTrackCommand.isEnabled = index >= 0 && (index + 1 < ready.count || state["autoplay"] as? Bool == true)
        guard let entry = row["id"] as? String, artworkKey != entry, artworkLoadingKey != entry else { return }
        if artworkAttemptKey == entry && Date().timeIntervalSince(artworkAttemptAt) < 3 { return }
        artworkAttemptAt = Date()
        artworkAttemptKey = entry
        artworkLoadingKey = entry
        let url = origin.appendingPathComponent("api/v1/music/jams/\(sessionID)/cover/\(entry)")
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "large", value: "true")]
        var request = URLRequest(url: components.url!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self, self.artworkLoadingKey == entry else { return }
                self.artworkLoadingKey = ""
                guard (response as? HTTPURLResponse)?.statusCode == 200, let data, let image = UIImage(data: data),
                      self.session["currentId"] as? String == entry else { return }
                self.artworkKey = entry
                var current = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
                current[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                Task { @MainActor in JamActivityController.setArtwork(image, sessionID: self.sessionID, forEntry: entry) }
                MPNowPlayingInfoCenter.default().nowPlayingInfo = current
            }
        }.resume()
    }

    private var playing: Bool { session["playing"] as? Bool ?? false }

    private func send(_ action: String, seek: Double?) {
        guard !token.isEmpty, !sessionID.isEmpty else { return }
        if ["pause", "toggle"].contains(action), Date() < handoffUntil { return }
        if action == "next", session["autoplay"] as? Bool == true {
            let id = sessionID
            Task { @MainActor in try? await JamActivityController.perform(sessionID: id, action: "next") }
            return
        }
        let task = UIApplication.shared.beginBackgroundTask(withName: "Jam remote control")
        var request = URLRequest(url: origin.appendingPathComponent("api/v1/music/jams/\(sessionID)"))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 10
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self, (response as? HTTPURLResponse)?.statusCode == 200, let data,
                      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let state = object["session"] as? [String: Any] else {
                    if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
                    return
                }
                self.apply(state)
                self.perform(action, seek: seek, task: task)
            }
        }.resume()
    }

    private func perform(_ action: String, seek: Double?, task: UIBackgroundTaskIdentifier) {
        let ready = (session["queue"] as? [[String: Any]] ?? []).filter { $0["status"] as? String == "ready" }
        guard let index = ready.firstIndex(where: { $0["id"] as? String == session["currentId"] as? String }) else {
            if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
            return
        }
        var entry = session["currentId"] as? String ?? ""
        var play = playing
        var time = position + (playing ? Date().timeIntervalSince(receivedAt) : 0)
        switch action {
        case "play": play = true
        case "pause": play = false
        case "toggle": play.toggle()
        case "seek": time = max(0, min(ready[index]["duration"] as? Double ?? time, seek ?? time))
        case "next":
            guard index + 1 < ready.count else {
                if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
                return
            }
            entry = ready[index + 1]["id"] as? String ?? entry
            time = 0
            play = true
        case "previous":
            if time <= 4 && index > 0 { entry = ready[index - 1]["id"] as? String ?? entry }
            time = 0
        default: break
        }
        var request = URLRequest(url: origin.appendingPathComponent("api/v1/music/jams/\(sessionID)/playback"))
        request.httpMethod = "POST"
        request.timeoutInterval = 10
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["entryId": entry, "playing": play, "position": time, "expectedRevision": session["revision"] as? Int ?? 0])
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
                guard let self, (response as? HTTPURLResponse)?.statusCode == 200, let data,
                      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let state = object["session"] as? [String: Any] else { return }
                self.apply(state)
                self.didChange()
            }
        }.resume()
    }
}

/// Haptics and short interface sounds requested by the web feedback layer
/// (frontend/js/feedback-fx.js). Sounds are system sounds: they follow the
/// silent switch and mix with, rather than interrupt, any audio playing.
enum AtriumFeedback {
    private static var sounds: [String: SystemSoundID] = [:]
    private static let allowed: Set<String> = ["confirm", "warning", "error", "notify", "done", "video", "music", "book", "offline", "sent"]

    static func haptic(_ kind: String) {
        switch kind {
        case "selection": UISelectionFeedbackGenerator().selectionChanged()
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        default: break
        }
    }

    static func play(_ name: String) {
        guard allowed.contains(name) else { return }
        if let id = sounds[name] {
            AudioServicesPlaySystemSound(id)
            return
        }
        guard let url = Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "Web/sounds") else { return }
        var id: SystemSoundID = 0
        guard AudioServicesCreateSystemSoundID(url as CFURL, &id) == kAudioServicesNoError else { return }
        sounds[name] = id
        AudioServicesPlaySystemSound(id)
    }
}
