import Foundation
import Network
import UniformTypeIdentifiers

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

    func checkHealth() async -> Bool {
        struct Health: Decodable {
            let status: String
            let app: String
        }

        let address = URL(string: "http://127.0.0.1:\(origin.port!)/health")!
        var request = URLRequest(url: address)
        request.setValue("localhost:\(origin.port!)", forHTTPHeaderField: "Host")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 5
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 5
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

    func stop() {
        listener.cancel()
        queue.async {
            for client in Array(self.connections.values) { client.close() }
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
        outgoing.timeoutInterval = startupPaths.contains(local.path) ? 4 : 600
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
