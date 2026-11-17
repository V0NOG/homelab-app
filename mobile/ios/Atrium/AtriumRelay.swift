import BackgroundTasks
import Foundation
import Network
import UniformTypeIdentifiers
import UIKit

enum RelayError: LocalizedError {
    case invalidServer, noLocalPorts
    var errorDescription: String? {
        switch self {
        case .invalidServer:
            #if targetEnvironment(simulator)
            "Enter an HTTPS address, a .local address, or http://localhost:8009 for Atrium on this Mac."
            #else
            "Enter an HTTPS address or your server’s .local address. On an iPhone, localhost points to the phone."
            #endif
        case .noLocalPorts:
            "Atrium has no room for another saved server address."
        }
    }
}

// Keep the web app on a stable loopback origin. Stream responses so long
// downloads, audio, byte ranges and server-sent events use bounded memory.
final class AtriumRelay {
    let origin: URL
    private let root: URL
    private let upstream: URL
    private let listener: NWListener
    private let queue = DispatchQueue(label: "AtriumRelay")
    private var connections: [ObjectIdentifier: RelayConnection] = [:]

    init(root: URL, upstream: URL, port: UInt16) throws {
        self.root = root
        if upstream.host == "localhost", var endpoint = URLComponents(url: upstream, resolvingAgainstBaseURL: false) {
            endpoint.host = "127.0.0.1"
            self.upstream = endpoint.url ?? upstream
        } else {
            self.upstream = upstream
        }
        origin = URL(string: "http://localhost:\(port)")!
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        listener = try NWListener(using: parameters)
    }

    static func serverURL(_ value: String) throws -> URL {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = trimmed.contains("://") ? trimmed : "https://" + trimmed
        guard var parts = URLComponents(string: input),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.path),
              parts.port.map({ (1...65535).contains($0) }) ?? true
        else { throw RelayError.invalidServer }

        switch host {
        case "localhost", "127.0.0.1":
            #if targetEnvironment(simulator)
            // The simulator shares the Mac's loopback. Keep relay ports
            // reserved so an upstream cannot point back at another relay.
            guard parts.scheme == "http", let port = parts.port, !(43820...43899).contains(port)
            else { throw RelayError.invalidServer }
            #else
            throw RelayError.invalidServer
            #endif
        case "::1", "[::1]":
            throw RelayError.invalidServer
        default:
            guard parts.scheme == "https" || (parts.scheme == "http" && host.hasSuffix(".local"))
            else { throw RelayError.invalidServer }
        }
        parts.path = ""
        parts.host = host
        guard let url = parts.url else { throw RelayError.invalidServer }
        return url
    }

    func start(completion: @escaping (Result<Void, Error>) -> Void) {
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                self?.listener.stateUpdateHandler = nil
                completion(.success(()))
            case .failed(let error):
                self?.listener.stateUpdateHandler = nil
                completion(.failure(error))
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { connection.cancel(); return }
            let key = ObjectIdentifier(connection)
            let client = RelayConnection(connection: connection, queue: queue, root: root,
                                         upstream: upstream, origin: origin) { [weak self] in
                self?.connections.removeValue(forKey: key)
            }
            connections[key] = client
            client.start()
        }
        listener.start(queue: queue)
    }

    func checkHealth() async -> Bool { await health(at: upstream, timeout: 9) }
    func checkLocalHealth() async -> Bool { await health(at: origin, timeout: 3) }

    private func health(at base: URL, timeout: TimeInterval) async -> Bool {
        struct Health: Decodable {
            let status: String
            let app: String
        }

        var request = URLRequest(url: base.appending(path: "health"))
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = timeout
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }

        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard response.url == request.url,
                  (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return false }
                data.append(byte)
            }
            let health = try JSONDecoder().decode(Health.self, from: data)
            return health.status == "ok" && health.app == "pimedia"
        } catch {
            return false
        }
    }

    func stop(completion: (() -> Void)? = nil) {
        queue.async {
            for client in Array(self.connections.values) { client.close() }
            if case .cancelled = self.listener.state {
                completion?()
                return
            }
            if let completion {
                self.listener.stateUpdateHandler = { [weak self] state in
                    if case .cancelled = state {
                        self?.listener.stateUpdateHandler = nil
                        completion()
                    }
                }
            }
            self.listener.cancel()
        }
    }

    deinit { listener.cancel() }
}

private struct RelayRequest {
    let method: String
    let target: String
    let headers: [String: String]
    var length: Int? {
        guard let value = headers["content-length"] else { return 0 }
        return Int(value)
    }

    init?(_ data: Data) {
        guard let text = String(data: data, encoding: .utf8) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ")
        guard parts.count == 3, parts[0].allSatisfy({ $0.isASCII && $0.isUppercase }), parts[2].hasPrefix("HTTP/1.") else { return nil }
        method = String(parts[0])
        target = String(parts[1])
        var fields: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { return nil }
            let key = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if ["host", "content-length", "transfer-encoding"].contains(key), fields[key] != nil { return nil }
            fields[key] = value
        }
        headers = fields
    }
}

private final class RelayConnection: @unchecked Sendable {
    private let connection: NWConnection
    private let queue: DispatchQueue
    private let root: URL
    private let upstream: URL
    private let origin: URL
    private let onClose: () -> Void
    private var buffer = Data()
    private var closed = false
    private var session: URLSession?
    private var uploadURL: URL?
    private var upload: FileHandle?
    private var remaining = 0
    private var request: RelayRequest?

    init(connection: NWConnection, queue: DispatchQueue, root: URL, upstream: URL, origin: URL, onClose: @escaping () -> Void) {
        self.connection = connection
        self.queue = queue
        self.root = root
        self.upstream = upstream
        self.origin = origin
        self.onClose = onClose
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.close() }
        }
        connection.start(queue: queue)
        read()
    }

    private func read() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, ended, error in
            guard let self, !self.closed else { return }
            if error != nil { self.close(); return }
            if let data { self.buffer.append(data) }
            if self.request == nil {
                let delimiter = Data([13, 10, 13, 10])
                guard let end = self.buffer.range(of: delimiter) else {
                    if ended || self.buffer.count > 64 * 1024 { self.close() } else { self.read() }
                    return
                }
                guard end.lowerBound <= 64 * 1024,
                      let request = RelayRequest(self.buffer.prefix(upTo: end.lowerBound)),
                      request.headers["host"] == "localhost:\(self.origin.port!)",
                      request.headers["transfer-encoding"] == nil,
                      let length = request.length, length >= 0 else {
                    self.reply(status: 400); return
                }
                self.buffer.removeSubrange(..<end.upperBound)
                self.request = request
                self.remaining = length
            }
            guard let request = self.request else { self.close(); return }
            if self.remaining > 0 {
                if request.headers["expect"] != nil {
                    self.reply(status: 417); return
                }
                do {
                    if self.upload == nil {
                        let path = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
                        guard FileManager.default.createFile(atPath: path.path, contents: nil) else {
                            self.reply(status: 507); return
                        }
                        self.uploadURL = path
                        self.upload = try FileHandle(forWritingTo: path)
                    }
                    let count = min(self.remaining, self.buffer.count)
                    try self.upload?.write(contentsOf: self.buffer.prefix(count))
                    self.remaining -= count
                    self.buffer.removeAll(keepingCapacity: true)
                } catch {
                    self.reply(status: 507); return
                }
                if self.remaining > 0 {
                    if ended { self.close() } else { self.read() }
                    return
                }
                try? self.upload?.close()
                self.upload = nil
            }
            self.handle(request)
        }
    }

    private func handle(_ request: RelayRequest) {
        guard request.target.hasPrefix("/"), !request.target.hasPrefix("//"),
              let local = URL(string: request.target, relativeTo: origin)?.absoluteURL,
              local.host == origin.host, local.port == origin.port else {
            reply(status: 400)
            return
        }
        let path = local.path
        if path.hasPrefix("/__atrium-transfer/") || path.hasPrefix("/__atrium-progress/") {
            guard request.headers["x-atrium-transfer"] == "1",
                  request.headers["sec-fetch-site"].map({ $0 == "same-origin" }) != false,
                  request.headers["origin"].map({ $0 == origin.absoluteString }) != false else { reply(status: 403); return }
            if path.hasPrefix("/__atrium-progress/") {
                handleServerProgress(request, local: local)
            } else {
                handleTransfer(request, local: local)
            }
            return
        }
        if path == "/health" || path.hasPrefix("/api/") || path.hasPrefix("/downloads/") {
            if request.headers["sec-fetch-site"] == "cross-site" ||
                request.headers["origin"].map({ $0 != origin.absoluteString }) == true {
                reply(status: 403); return
            }
            forward(request, local: local)
            return
        }
        guard request.method == "GET" || request.method == "HEAD" else { reply(status: 405); return }
        let relative = path == "/" ? "index.html" : String(path.dropFirst())
        let file = root.appending(path: relative).resolvingSymlinksInPath().standardizedFileURL
        guard file.path.hasPrefix(root.resolvingSymlinksInPath().path + "/"),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            reply(status: 404); return
        }
        let type: String
        switch file.pathExtension {
        case "js": type = "application/javascript"
        case "css": type = "text/css"
        case "webmanifest": type = "application/manifest+json"
        default: type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
        var headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store",
                       "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"]
        if type == "text/html" { headers["Content-Security-Policy"] = Self.shellPolicy }
        reply(status: 200, headers: headers, body: request.method == "HEAD" ? Data() : data)
    }

    private func handleServerProgress(_ request: RelayRequest, local: URL) {
        guard request.method == "POST",
              let kind = AtriumServerDownloadKind(rawValue: String(local.path.dropFirst("/__atrium-progress/".count))),
              let query = URLComponents(url: local, resolvingAgainstBaseURL: false)?.queryItems,
              let id = query.first(where: { $0.name == "id" })?.value,
              kind.accepts(id),
              let title = query.first(where: { $0.name == "title" })?.value,
              let authorization = request.headers["authorization"], authorization.hasPrefix("Bearer ")
        else { reply(status: 400); return }
        if #available(iOS 26.0, *) {
            let server = upstream
            DispatchQueue.main.async {
                AtriumDownloadProgress.shared.beginServer(id, kind: kind, server: server, title: title, authorization: authorization)
            }
        }
        reply(status: 204)
    }

    private func handleTransfer(_ request: RelayRequest, local: URL) {
        let parts = local.path.split(separator: "/")
        guard parts.count == 2 || parts.count == 3, let id = UUID(uuidString: String(parts[1])) else { reply(status: 400); return }
        let transfers = AtriumTransfers.shared
        if request.method == "POST", parts.count == 2,
           let query = URLComponents(url: local, resolvingAgainstBaseURL: false)?.queryItems,
           let source = query.first(where: { $0.name == "source" })?.value,
           let title = query.first(where: { $0.name == "title" })?.value,
           let owner = request.headers["authorization"], owner.hasPrefix("Bearer ") {
            guard transfers.begin(id, source: source, upstream: upstream, title: title, authorization: owner) else { reply(status: 400); return }
        } else if request.method == "DELETE", parts.count == 2 {
            transfers.remove(id, upstream: upstream)
        } else if request.method == "GET", parts.count == 2 {
            guard let status = transfers.status(id, upstream: upstream),
                  let data = try? JSONEncoder().encode(status) else { reply(status: 404); return }
            reply(status: 200, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"], body: data)
            return
        } else if request.method == "GET", parts.count == 3, let offset = Int64(parts[2]), offset >= 0,
                  let data = transfers.read(id, offset: offset, upstream: upstream) {
            reply(status: 200, headers: ["Content-Type": "application/octet-stream", "Cache-Control": "no-store"], body: data)
            return
        } else { reply(status: 404); return }
        reply(status: 204)
    }

    private func forward(_ request: RelayRequest, local: URL) {
        guard var destination = URLComponents(url: upstream, resolvingAgainstBaseURL: false),
              let source = URLComponents(url: local, resolvingAgainstBaseURL: false) else {
            reply(status: 400); return
        }
        destination.percentEncodedPath = source.percentEncodedPath
        destination.percentEncodedQuery = source.percentEncodedQuery
        guard let url = destination.url else { reply(status: 400); return }
        var outgoing = URLRequest(url: url)
        outgoing.httpMethod = request.method
        let startupPaths = ["/health", "/api/v1/auth/me", "/api/v1/setup/status"]
        outgoing.timeoutInterval = startupPaths.contains(local.path) ? 8 : 600
        outgoing.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        // WebKit applies the cookie path before sending the request. Relay that
        // header for artwork and media that cannot send a Bearer header.
        let allowed = ["accept", "authorization", "cookie", "content-type", "range", "if-range", "if-none-match",
                       "if-modified-since", "last-event-id", "user-agent"]
        for key in allowed {
            if let value = request.headers[key] { outgoing.setValue(value, forHTTPHeaderField: key) }
        }
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForResource = 8 * 60 * 60
        config.httpShouldSetCookies = false
        let delegate = RelayResponse(client: self, upstream: upstream)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        self.session = session
        let task = uploadURL.map { session.uploadTask(with: outgoing, fromFile: $0) } ?? session.dataTask(with: outgoing)
        task.resume()
        watchDisconnect()
    }

    private func watchDisconnect() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { [weak self] _, _, ended, error in
            if error != nil || ended { self?.close() }
        }
    }

    func write(_ data: Data, done: @escaping (Bool) -> Void) {
        connection.send(content: data, completion: .contentProcessed { error in done(error == nil) })
    }

    func reply(status: Int, headers: [String: String] = [:], body: Data = Data()) {
        var headers = headers
        headers["Content-Length"] = headers["Content-Length"] ?? String(body.count)
        write(Self.head(status, headers) + body) { [weak self] _ in self?.close() }
    }

    static func head(_ status: Int, _ headers: [String: String]) -> Data {
        let fields = headers.map { "\($0.key): \($0.value)\r\n" }.joined()
        return Data("HTTP/1.1 \(status) Response\r\nConnection: close\r\n\(fields)\r\n".utf8)
    }

    func close() {
        guard !closed else { return }
        closed = true
        connection.cancel()
        session?.invalidateAndCancel()
        session = nil
        try? upload?.close()
        if let uploadURL { try? FileManager.default.removeItem(at: uploadURL) }
        onClose()
    }

    private static let shellPolicy = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-src 'self' blob:; media-src 'self' blob:; connect-src 'self' blob:; img-src 'self' https: data: blob:; base-uri 'none'; form-action 'self'"
}

private enum AtriumServerDownloadKind: String {
    case torrent, music

    func accepts(_ id: String) -> Bool {
        let pattern = self == .torrent ? #"^[a-fA-F0-9]{16}$"# : #"^[a-zA-Z0-9_-]{1,200}$"#
        return id.range(of: pattern, options: .regularExpression) != nil
    }

    var route: String { self == .torrent ? "torrents" : "music" }

    func notificationState(_ state: String) -> String {
        if self == .torrent { return state }
        return state.uppercased()
    }
}

@available(iOS 26.0, *)
private final class AtriumDownloadProgress {
    // Accessed on the main queue. The existing background URLSession owns
    // each file transfer and its persistent state.
    static let shared = AtriumDownloadProgress()
    private var requests: [UUID: String] = [:]
    private var tasks: [UUID: BGContinuedProcessingTask] = [:]
    private var monitors: [UUID: Task<Void, Never>] = [:]
    private var serverJobs: [ServerJob: UUID] = [:]

    private struct ServerJob: Hashable {
        let server: URL
        let id: String
        let kind: AtriumServerDownloadKind
    }

    private struct Status: Decodable {
        let state: String
        let percent: Double

        var label: String {
            switch state {
            case "importing": "Importing into your library"
            case "paused": "Paused on your server"
            case "queued": "Queued on your server"
            default: "Downloading on your server"
            }
        }

        var completion: (success: Bool, title: String)? {
            switch state {
            case "done": (true, "Added to your library")
            case "review": (true, "Download ready for review")
            case "failed": (false, "Download needs attention")
            case "cancelled": (false, "Download cancelled")
            default: nil
            }
        }
    }

    func begin(_ id: UUID, server: URL, title: String) {
        guard let transfer = AtriumTransfers.shared.status(id, upstream: server),
              !transfer.complete, transfer.error == nil else { return }
        _ = schedule(id, title: title, subtitle: "Saving offline in Atrium") {
            guard let current = AtriumTransfers.shared.status(id, upstream: server),
                  !current.complete, current.error == nil else {
                self.finish(id, success: false)
                return
            }
            self.update(id, transfer: current)
        }
    }

    func beginServer(_ id: String, kind: AtriumServerDownloadKind, server: URL, title: String, authorization: String) {
        let job = ServerJob(server: server, id: id, kind: kind)
        guard serverJobs[job] == nil else { return }
        let monitorID = UUID()
        serverJobs[job] = monitorID
        if !schedule(monitorID, title: title, subtitle: "Queued on your server", onStart: {
            self.monitors[monitorID] = Task { @MainActor in
                await self.monitor(job, id: monitorID, authorization: authorization, title: title)
            }
        }) {
            serverJobs.removeValue(forKey: job)
        }
    }

    private func schedule(_ id: UUID, title: String, subtitle: String, onStart: @escaping () -> Void) -> Bool {
        guard UIApplication.shared.applicationState == .active, requests[id] == nil,
              let bundle = Bundle.main.bundleIdentifier else { return false }
        let identifier = "\(bundle).download.\(UUID().uuidString)"
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            guard let task = task as? BGContinuedProcessingTask, self.requests[id] == identifier else {
                task.setTaskCompleted(success: false)
                return
            }
            self.tasks[id] = task
            task.progress.totalUnitCount = 100
            task.expirationHandler = { [weak self, weak task] in
                DispatchQueue.main.async {
                    guard let self, let task, self.tasks[id] === task else { return }
                    // iOS can expire this status card independently of the transfer.
                    self.finish(id, success: false)
                }
            }
            onStart()
        }
        guard registered else { return false }
        requests[id] = identifier
        let name = title.isEmpty ? "Atrium download" : String(title.prefix(72))
        let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: name, subtitle: subtitle)
        request.strategy = .queue
        do {
            try BGTaskScheduler.shared.submit(request)
            return true
        } catch {
            requests.removeValue(forKey: id)
            return false
        }
    }

    @MainActor
    private func monitor(_ job: ServerJob, id: UUID, authorization: String, title: String) async {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        var request = URLRequest(url: job.server.appending(path: "api/v1/\(job.kind.route)/queue/\(job.id)/progress"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        var misses = 0
        while !Task.isCancelled, let task = tasks[id] {
            do {
                let (data, response) = try await session.data(for: request)
                guard !Task.isCancelled, tasks[id] === task else { return }
                if let response = response as? HTTPURLResponse, [401, 403, 404].contains(response.statusCode) {
                    finish(id, success: false)
                    return
                }
                guard response.url == request.url, (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw URLError(.badServerResponse)
                }
                let status = try JSONDecoder().decode(Status.self, from: data)
                if let completion = status.completion {
                    if UIApplication.shared.applicationState != .active, status.state != "cancelled" {
                        let key = "queue:\(job.kind.rawValue):\(job.id):\(job.kind.notificationState(status.state))"
                        AtriumNotifications.post(id: key, title: completion.title,
                                                 detail: String(title.prefix(180)), thread: "server-downloads")
                    }
                    finish(id, success: completion.success)
                    return
                }
                let percent = Int64(min(99, max(0, status.percent)))
                task.progress.completedUnitCount = percent
                if task.subtitle != status.label { task.updateTitle(task.title, subtitle: status.label) }
                misses = 0
            } catch {
                misses += 1
                if misses > 3 {
                    finish(id, success: false)
                    return
                }
            }
            try? await Task.sleep(for: .seconds(5))
        }
    }

    func update(_ id: UUID, transfer: AtriumTransfers.Transfer) {
        guard let task = tasks[id] else { return }
        if let percent = transfer.percent {
            task.progress.completedUnitCount = max(task.progress.completedUnitCount, percent)
        } else if transfer.size > 0 {
            let bytes = ByteCountFormatter.string(fromByteCount: transfer.size, countStyle: .file)
            task.updateTitle(task.title, subtitle: "\(bytes) downloaded")
        }
    }

    func finish(_ id: UUID, success: Bool) {
        guard let identifier = requests.removeValue(forKey: id) else { return }
        monitors.removeValue(forKey: id)?.cancel()
        if let server = serverJobs.first(where: { $0.value == id })?.key { serverJobs.removeValue(forKey: server) }
        guard let task = tasks.removeValue(forKey: id) else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
            return
        }
        task.expirationHandler = nil
        if success { task.progress.completedUnitCount = 100 }
        task.setTaskCompleted(success: success)
    }
}

final class AtriumTransfers: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let shared = AtriumTransfers()
    private static let identifier = "com.v0nog.atrium.offline-downloads"
    struct Transfer: Codable {
        let server: URL
        let title: String
        let video: Bool
        var size: Int64 = 0
        var total: Int64 = 0
        var headers: [String: String] = [:]
        var complete = false
        var error: String?

        var percent: Int64? {
            guard total > 0 else { return nil }
            return Int64(min(99, Double(max(0, size)) / Double(total) * 100))
        }
    }

    private let lock = NSLock()
    private let directory = URL.applicationSupportDirectory.appending(path: "AtriumTransfers", directoryHint: .isDirectory)
    private var pending: [UUID: Transfer] = [:]
    private var completion: (() -> Void)?
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.httpShouldSetCookies = false
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    override private init() {
        super.init()
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                  attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        if let data = try? Data(contentsOf: directory.appending(path: "index.json")),
           let saved = try? JSONDecoder().decode([UUID: Transfer].self, from: data) { pending = saved }
        var noBackup = URLResourceValues()
        noBackup.isExcludedFromBackup = true
        var folder = directory
        try? folder.setResourceValues(noBackup)
    }

    private func persist() {
        try? JSONEncoder().encode(pending).write(to: directory.appending(path: "index.json"),
                                                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    private func file(_ id: UUID) -> URL { directory.appending(path: id.uuidString) }

    func restore() {
        let activeSession = lock.withLock { session }
        activeSession.getAllTasks { tasks in
            let active = Set(tasks.compactMap { UUID(uuidString: $0.taskDescription ?? "") })
            self.lock.withLock {
                for id in Array(self.pending.keys) where self.pending[id]?.complete == false && !active.contains(id) {
                    self.pending[id]?.error = "iOS interrupted the transfer. Retry while connected."
                }
                self.persist()
            }
        }
    }

    func handleEvents(_ identifier: String, completion: @escaping () -> Void) {
        guard identifier == Self.identifier else { completion(); return }
        lock.withLock { self.completion = completion; _ = session }
    }

    func begin(_ id: UUID, source: String, upstream: URL, title: String, authorization: String) -> Bool {
        guard source.hasPrefix("/api/v1/"), !source.hasPrefix("//"),
              let url = URL(string: source, relativeTo: upstream)?.absoluteURL,
              url.scheme == upstream.scheme, url.host == upstream.host, url.port == upstream.port,
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath else { return false }
        let song = path.range(of: #"^/api/v1/navidrome/tracks/[^/]+/stream$"#, options: .regularExpression) != nil
        let video = path.hasPrefix("/api/v1/files/browser-video/") || path.range(of: #"^/api/v1/youtube/offline/jobs/[\w-]+/file$"#, options: .regularExpression) != nil
        guard song || video else { return false }
        return lock.withLock {
            if let existing = pending[id] { return existing.server == upstream }
            var request = URLRequest(url: url)
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
            let task = session.downloadTask(with: request)
            task.taskDescription = id.uuidString
            pending[id] = Transfer(server: upstream, title: String(title.prefix(180)), video: video)
            persist()
            task.resume()
            // URLSession already handles background transfers. Per-file
            // continued-processing cards alert repeatedly during albums/sync.
            // The web Downloads queue owns progress and its batch summary.
            return true
        }
    }

    func status(_ id: UUID, upstream: URL) -> Transfer? {
        lock.withLock { pending[id]?.server == upstream ? pending[id] : nil }
    }

    func read(_ id: UUID, offset: Int64, upstream: URL) -> Data? {
        guard let transfer = status(id, upstream: upstream), transfer.complete, offset < transfer.size,
              let handle = try? FileHandle(forReadingFrom: file(id)) else { return nil }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: UInt64(offset))
            return try handle.read(upToCount: 4 * 1024 * 1024)
        } catch { return nil }
    }

    func remove(_ id: UUID, upstream: URL) {
        let activeSession: URLSession? = lock.withLock {
            guard pending[id]?.server == upstream else { return nil }
            pending.removeValue(forKey: id)
            try? FileManager.default.removeItem(at: file(id))
            persist()
            return session
        }
        guard let activeSession else { return }
        if #available(iOS 26.0, *) {
            DispatchQueue.main.async { AtriumDownloadProgress.shared.finish(id, success: false) }
        }
        activeSession.getAllTasks { tasks in tasks.filter { $0.taskDescription == id.uuidString }.forEach { $0.cancel() } }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let id = UUID(uuidString: task.taskDescription ?? ""), let server = lock.withLock({ pending[id]?.server }),
              let url = request.url, url.scheme == server.scheme, url.host == server.host, url.port == server.port else {
            completionHandler(nil); return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let id = UUID(uuidString: downloadTask.taskDescription ?? "") else { return }
        let progress = lock.withLock { () -> Transfer? in
            guard var transfer = pending[id] else { return nil }
            let previous = transfer
            transfer.size = totalBytesWritten
            transfer.total = totalBytesExpectedToWrite
            pending[id] = transfer
            let changed = previous.percent != transfer.percent
                || (transfer.percent == nil && previous.size / 1_048_576 != transfer.size / 1_048_576)
            return changed ? transfer : nil
        }
        if #available(iOS 26.0, *), let progress {
            DispatchQueue.main.async { AtriumDownloadProgress.shared.update(id, transfer: progress) }
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = UUID(uuidString: downloadTask.taskDescription ?? "") else { return }
        lock.withLock {
            guard var transfer = pending[id] else { return }
            let response = downloadTask.response as? HTTPURLResponse
            let type = response?.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            do {
                guard let response, response.statusCode == 200,
                      type.hasPrefix(transfer.video ? "video/" : "audio/"),
                      let size = try location.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0 else {
                    throw URLError(.badServerResponse)
                }
                try FileManager.default.moveItem(at: location, to: file(id))
                try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                                      ofItemAtPath: file(id).path)
                transfer.size = Int64(size)
                transfer.total = Int64(size)
                transfer.complete = true
                for name in ["Content-Type", "X-PiMedia-Video-Codecs", "X-PiMedia-Video-Height"] {
                    transfer.headers[name] = response.value(forHTTPHeaderField: name)
                }
            } catch {
                try? FileManager.default.removeItem(at: file(id))
                transfer.error = "The server could not finish this download. Retry while connected."
            }
            pending[id] = transfer
            persist()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = UUID(uuidString: task.taskDescription ?? "") else { return }
        let transfer = lock.withLock { () -> Transfer? in
            if error != nil, pending[id]?.complete == false { pending[id]?.error = "The connection interrupted this download. Retry while connected." }
            persist()
            return pending[id]
        }
        guard let transfer else { return }
        DispatchQueue.main.async {
            if #available(iOS 26.0, *) { AtriumDownloadProgress.shared.finish(id, success: transfer.complete) }
            // Receiving the file is not the end of the offline job: WebKit
            // still imports it. Notify once from the completed queue instead.
        }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let handler = lock.withLock { let current = completion; completion = nil; return current }
        if let handler { DispatchQueue.main.async { handler() } }
    }
}

private final class RelayResponse: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private weak var client: RelayConnection?
    private let upstream: URL
    private var started = false
    private var chunked = false

    init(client: RelayConnection, upstream: URL) {
        self.client = client
        self.upstream = upstream
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let url = request.url, url.scheme == upstream.scheme, url.host == upstream.host, url.port == upstream.port else {
            completionHandler(nil); return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        guard let response = response as? HTTPURLResponse, let client else { completionHandler(.cancel); return }
        started = true
        let allowed = ["content-type", "content-range", "content-disposition", "accept-ranges", "etag",
                       "last-modified", "cache-control", "content-security-policy", "x-content-type-options"]
        var headers: [String: String] = [:]
        for (name, value) in response.allHeaderFields {
            guard let name = name as? String, let value = value as? String,
                  allowed.contains(name.lowercased()) || name.lowercased().hasPrefix("x-pimedia-"),
                  !value.contains("\r"), !value.contains("\n") else { continue }
            headers[name] = value
        }
        if (response.value(forHTTPHeaderField: "Content-Encoding") ?? "identity").lowercased() == "identity",
           let length = response.value(forHTTPHeaderField: "Content-Length"), Int64(length) != nil {
            headers["Content-Length"] = length
        }
        if let location = response.value(forHTTPHeaderField: "Location"),
           let resolved = URL(string: location, relativeTo: response.url)?.absoluteURL,
           resolved.scheme == "https" || (resolved.scheme == upstream.scheme && resolved.host == upstream.host && resolved.port == upstream.port) {
            headers["Location"] = resolved.absoluteString
        }
        chunked = dataTask.originalRequest?.httpMethod != "HEAD" &&
            response.statusCode != 204 && response.statusCode != 304 && headers["Content-Length"] == nil
        if chunked { headers["Transfer-Encoding"] = "chunked" }
        client.write(RelayConnection.head(response.statusCode, headers)) { sent in
            completionHandler(sent ? .allow : .cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let client else { dataTask.cancel(); return }
        guard !data.isEmpty else { return }
        let output = chunked ? Data("\(String(data.count, radix: 16))\r\n".utf8) + data + Data([13, 10]) : data
        let sent = DispatchSemaphore(value: 0)
        client.write(output) { ok in
            if !ok { dataTask.cancel() }
            sent.signal()
        }
        if sent.wait(timeout: .now() + 30) == .timedOut { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let client else { return }
        client.finishForward(started: started, failure: error != nil, chunked: chunked)
    }
}

private extension RelayConnection {
    func finishForward(started: Bool, failure: Bool, chunked: Bool) {
        queue.async {
            if failure && !started { self.reply(status: 503) }
            else if chunked && !failure {
                self.write(Data("0\r\n\r\n".utf8)) { _ in self.close() }
            } else { self.close() }
        }
    }
}
