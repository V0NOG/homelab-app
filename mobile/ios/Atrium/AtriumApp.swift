import SwiftUI
import WebKit

@main
struct AtriumApp: App {
    var body: some Scene {
        WindowGroup { AtriumHome() }
    }
}

private struct AtriumHome: View {
    @AppStorage("atriumServer") private var savedServer = ""
    @State private var address = ""
    @State private var relay: AtriumRelay?
    @State private var page: URL?
    @State private var error: String?
    @State private var settings = false
    @State private var connecting = false
    @State private var serverUnavailable = false
    @State private var pageRevision = 0

    var body: some View {
        Group {
            if let page {
                AtriumWebView(url: page, changeServer: showSettings)
                    .ignoresSafeArea()
                    .id(pageRevision)
                    .safeAreaInset(edge: .top, spacing: 0) {
                        if serverUnavailable { recoveryBanner }
                    }
            } else {
                connect
            }
        }
        .task {
            if !savedServer.isEmpty {
                address = savedServer
                start(savedServer, restoring: true)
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
            Text(savedServer).font(.caption).foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.middle)
            HStack {
                Button("Retry") { start(savedServer) }
                    .disabled(connecting)
                Button("Change server", action: showSettings)
            }
            .buttonStyle(.bordered)
            .font(.subheadline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.regularMaterial)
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
                Text("Connect to Atrium").font(.largeTitle.bold())
                Text("Enter your Atrium server address to open your library.")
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
                Button(connecting ? "Opening…" : "Open Atrium") { start(address) }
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
            let reachable = await candidate.checkHealth()
            connecting = false
            if reachable || restoring {
                if relay !== candidate { relay?.stop() }
                relay = candidate
                savedServer = server.absoluteString
                page = candidate.origin
                pageRevision += 1
                serverUnavailable = !reachable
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

private struct AtriumWebView: UIViewRepresentable {
    let url: URL
    let changeServer: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(origin: url, changeServer: changeServer) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.limitsNavigationsToAppBoundDomains = true
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.applicationNameForUserAgent = "AtriumIOS/1.0"
        config.userContentController.add(context.coordinator, name: "atriumServerSettings")
        config.userContentController.add(context.coordinator, name: "atriumYouTubeSignIn")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
        private let origin: URL
        private let changeServer: () -> Void
        private weak var view: WKWebView?
        private var downloads: [ObjectIdentifier: URL] = [:]

        init(origin: URL, changeServer: @escaping () -> Void) {
            self.origin = origin
            self.changeServer = changeServer
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let source = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, source.host == origin.host, source.port == origin.port else { return }
            if message.name == "atriumServerSettings" {
                changeServer()
            } else if message.name == "atriumYouTubeSignIn", let value = message.body as? String,
                      let url = URL(string: value), url.scheme == "https", url.host == "accounts.google.com" {
                UIApplication.shared.open(url)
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
            controller.present(share, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }
    }
}

struct AtriumPreview: PreviewProvider {
    static var previews: some View { AtriumHome() }
}
