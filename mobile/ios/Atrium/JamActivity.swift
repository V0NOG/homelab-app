import ActivityKit
import AppIntents
import Foundation

struct JamActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var title: String
        var artist: String
        var output: String
        var playing: Bool
        var position: Double
        var duration: Double
        var receivedAt: Date
        var artwork: String = ""
        var clockRunning: Bool? = nil
    }
    var sessionID: String
}

enum JamPlaybackClock {
    static func position(_ state: [String: Any]) -> Double {
        if let clock = state["playbackClock"] as? [String: Any],
           clock["entryId"] as? String == state["currentId"] as? String,
           let value = clock["position"] as? Double, let updated = clock["updatedAt"] as? Double {
            return max(0, value + ((clock["playing"] as? Bool ?? false) ? max(0, (state["serverNow"] as? Double ?? updated) - updated) : 0))
        }
        return max(0, (state["position"] as? Double ?? 0) + ((state["playing"] as? Bool ?? false) ?
            max(0, (state["serverNow"] as? Double ?? 0) - (state["updatedAt"] as? Double ?? 0)) : 0))
    }
}

struct JamControlIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Control Atrium Jam"
    static var openAppWhenRun = false
    @Parameter(title: "Jam") var sessionID: String
    @Parameter(title: "Action") var action: String
    init() {}
    init(sessionID: String, action: String) { self.sessionID = sessionID; self.action = action }
    func perform() async throws -> some IntentResult {
        #if !ATRIUM_WIDGET
        try await JamActivityController.perform(sessionID: sessionID, action: action)
        #endif
        return .result()
    }
}

#if !ATRIUM_WIDGET
import Security
import UIKit

// The widget receives presentation data only. Authentication stays in the
// app's Keychain; LiveActivityIntent executes these commands in the app process.
@MainActor
enum JamActivityController {
    private static var credentials: [String: String]?
    private static var artwork = ""
    private static var entryID = ""
    private static var latestState: (String, JamActivityAttributes.ContentState)?
    private static var artworkTask: Task<Void, Never>?
    private static var artworkRequestKey = ""
    private static var artworkAttemptAt = Date.distantPast
    private static var updateTask: Task<Void, Never>?
    private static var endTask: Task<Void, Never>?
    private static var updating = false
    private static var pending: (String, JamActivityAttributes.ContentState)?
    private static let service = "com.v0nog.atrium.jam-remote"
    static var didChange: (() -> Void)?
    static var didStatus: ((String) -> Void)?
    private static var lastStatus = ""
    private static var statusHistory: [[String: Any]] = []
    private static let foregroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
        Task { @MainActor in
            if let next = pending { enqueue(next.0, next.1) }
        }
    }

    private static func status(_ phase: String, detail: String = "") {
        guard phase != lastStatus || !detail.isEmpty else { return }
        lastStatus = phase
        let entry: [String: Any] = ["phase": phase, "detail": String(detail.prefix(240)),
            "time": Date().timeIntervalSince1970, "activities": Activity<JamActivityAttributes>.activities.count,
            "enabled": ActivityAuthorizationInfo().areActivitiesEnabled,
            "foreground": UIApplication.shared.applicationState == .active,
            "artworkCharacters": artwork.count]
        statusHistory.append(entry)
        statusHistory = Array(statusHistory.suffix(12))
        var record = entry
        record["history"] = statusHistory
        if let data = try? JSONSerialization.data(withJSONObject: record),
           let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            try? data.write(to: directory.appendingPathComponent("jam-activity-status.json"), options: .atomic)
        }
        didStatus?(phase)
    }

    static func publish(origin: URL, token: String, sessionID: String, state: [String: Any], position: Double) {
        // Use the chosen server directly: a background App Intent may run
        // before the app's local web relay has restarted.
        _ = foregroundObserver
        guard let configured = UserDefaults.standard.string(forKey: "atriumServer"),
              let server = try? AtriumRelay.serverURL(configured) else { status("unavailable", detail: "No configured server"); return }
        let saved = ["origin": server.absoluteString, "token": token, "sessionID": sessionID]
        if credentials != saved { credentials = saved; save(saved) }
        let rows = state["queue"] as? [[String: Any]] ?? []
        guard let row = rows.first(where: { $0["id"] as? String == state["currentId"] as? String }) else { clear(); return }
        let entry = row["id"] as? String ?? ""
        if entryID != entry || latestState?.0 != sessionID {
            artworkTask?.cancel(); artworkTask = nil; artworkRequestKey = ""
            entryID = entry; artwork = ""
        }
        let devices = state["devices"] as? [[String: Any]] ?? []
        let output = devices.first { $0["id"] as? String == state["outputDeviceId"] as? String }
        let label = state["multiDevice"] as? Bool == true ? "All connected devices"
            : [output?["name"] as? String, output?["label"] as? String].compactMap { $0 }.joined(separator: " · ")
        let content = JamActivityAttributes.ContentState(title: String((row["title"] as? String ?? "Atrium Jam").prefix(160)),
            artist: String((row["artist"] as? String ?? "").prefix(120)), output: String(label.prefix(100)),
            playing: state["playing"] as? Bool ?? false, position: max(0, position),
            duration: row["duration"] as? Double ?? 0, receivedAt: Date(), artwork: artwork, clockRunning: (state["playbackClock"] as? [String: Any])?["playing"] as? Bool)
        latestState = (sessionID, content)
        fetchArtwork(server: server, token: token, sessionID: sessionID, entry: entry)
        if lastStatus == "active", let previous = Activity<JamActivityAttributes>.activities.first(where: { $0.attributes.sessionID == sessionID })?.content.state,
           previous.title == content.title, previous.artist == content.artist, previous.output == content.output,
           previous.playing == content.playing, previous.clockRunning == content.clockRunning, previous.duration == content.duration, previous.artwork == content.artwork,
           abs(previous.position + ((previous.clockRunning ?? previous.playing) ? Date().timeIntervalSince(previous.receivedAt) : 0) - content.position) < 1 {
            return
        }
        enqueue(sessionID, content)
    }

    #if DEBUG
    static func probe() async {
        if !Activity<JamActivityAttributes>.activities.isEmpty { status("probe-existing"); return }
        let state = JamActivityAttributes.ContentState(title: "Atrium Jam check", artist: "", output: "", playing: false,
            position: 0, duration: 1, receivedAt: Date())
        do {
            let activity = try Activity.request(attributes: JamActivityAttributes(sessionID: String(repeating: "0", count: 24)),
                content: ActivityContent(state: state, staleDate: nil))
            status("probe-created")
            await activity.end(nil, dismissalPolicy: .immediate)
            status("probe-ended")
        } catch {
            let failure = error as NSError
            status("probe-failed", detail: "\(failure.domain):\(failure.code) \(failure.localizedDescription)")
        }
    }
    #endif

    static func setArtwork(_ image: UIImage, sessionID: String, forEntry trackID: String) {
        guard credentials?["sessionID"] == sessionID, entryID == trackID,
              var state = latestState?.0 == sessionID ? latestState?.1 : nil else { return }
        do {
            // Keep a sharp cover where it fits. Try smaller/leaner encodings
            // instead of silently discarding all covers over one fixed budget.
            for size in [112, 96, 80, 64, 48] {
                let pixels = CGSize(width: size, height: size)
                let format = UIGraphicsImageRendererFormat()
                format.scale = 1
                let thumb = UIGraphicsImageRenderer(size: pixels, format: format).image { _ in
                    image.draw(in: CGRect(origin: .zero, size: pixels))
                }
                for quality in [0.65, 0.45, 0.3, 0.18] {
                    guard let data = thumb.jpegData(compressionQuality: quality) else { continue }
                    state.artwork = data.base64EncodedString()
                    guard let encoded = try? JSONEncoder().encode(state), encoded.count <= 3500 else { continue }
                    artwork = state.artwork
                    latestState = (sessionID, state)
                    enqueue(sessionID, state)
                    status("active", detail: "Artwork stored")
                    return
                }
            }
        }
    }

    // Native intents run while WKWebView is suspended. Fetch each new track's
    // artwork here too, rather than waiting for a web/Now Playing refresh.
    private static func fetchArtwork(server: URL, token: String, sessionID: String, entry: String) {
        guard artwork.isEmpty else { return }
        let key = sessionID + ":" + entry
        if artworkRequestKey == key {
            if artworkTask != nil || Date().timeIntervalSince(artworkAttemptAt) < 3 { return }
        }
        artworkTask?.cancel()
        artworkRequestKey = key
        artworkAttemptAt = Date()
        artworkTask = Task { @MainActor in
            defer { if artworkRequestKey == key { artworkTask = nil } }
            let url = server.appendingPathComponent("api/v1/music/jams/\(sessionID)/cover/\(entry)")
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            components.queryItems = [URLQueryItem(name: "large", value: "true")]
            var request = URLRequest(url: components.url!, timeoutInterval: 10)
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                guard !Task.isCancelled, artworkRequestKey == key,
                      (response as? HTTPURLResponse)?.statusCode == 200,
                      let image = UIImage(data: data) else { return }
                setArtwork(image, sessionID: sessionID, forEntry: entry)
            } catch {
                // A later publish retries failures; cancellation never restores
                // an older track's cover after a rapid skip or Jam change.
            }
        }
    }

    private static func enqueue(_ id: String, _ state: JamActivityAttributes.ContentState) {
        pending = (id, state)
        guard !updating else { return }
        updating = true
        updateTask = Task { @MainActor in
            defer { updating = false }
            while let next = pending {
                pending = nil
                let (sessionID, state) = next
                let deadline = state.playing && state.duration > state.position
                    ? state.receivedAt.addingTimeInterval(state.duration - state.position + 15) : nil
                let content = ActivityContent(state: state, staleDate: deadline)
                let existing = Activity<JamActivityAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
                for other in existing where other.attributes.sessionID != sessionID { await other.end(nil, dismissalPolicy: .immediate) }
                guard credentials?["sessionID"] == sessionID else { continue }
                if let activity = existing.first(where: { $0.attributes.sessionID == sessionID }) {
                    await activity.update(content)
                    status("active")
                } else if !ActivityAuthorizationInfo().areActivitiesEnabled {
                    status("disabled")
                } else if UIApplication.shared.applicationState != .active {
                    // Preserve the request across activation, rather than dropping
                    // it when the handoff arrives while iOS is changing app state.
                    pending = next
                    status("waiting")
                    break
                } else {
                    do {
                        _ = try Activity.request(attributes: JamActivityAttributes(sessionID: sessionID), content: content)
                        status("active")
                    } catch {
                        let failure = error as NSError
                        status("failed", detail: "\(failure.domain):\(failure.code) \(failure.localizedDescription)")
                    }
                }
            }
        }
    }

    static func clear() {
        artworkTask?.cancel(); artworkTask = nil; artworkRequestKey = ""
        pending = nil; credentials = nil; artwork = ""; entryID = ""; latestState = nil
        status("idle")
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
        let running = Activity<JamActivityAttributes>.activities
        endTask = Task { for activity in running { await activity.end(nil, dismissalPolicy: .immediate) } }
    }

    private static func save(_ value: [String: String]) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service]
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData] = data
            item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(item as CFDictionary, nil)
        }
    }

    private static func load() -> [String: String]? {
        if let credentials { return credentials }
        var result: CFTypeRef?
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service,
                                    kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode([String: String].self, from: data)
    }

    static func perform(sessionID: String, action: String) async throws {
        let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Jam lock-screen control")
        defer { if backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(backgroundTask) } }
        guard ["play", "pause", "next", "previous", "refresh"].contains(action),
              let saved = load(), saved["sessionID"] == sessionID,
              let address = saved["origin"], let base = try? AtriumRelay.serverURL(address), let token = saved["token"] else {
            throw URLError(.userAuthenticationRequired)
        }
        let url = base.appendingPathComponent("api/v1/music/jams/\(sessionID)")
        func request(_ endpoint: URL) -> URLRequest {
            var req = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            return req
        }
        func decode(_ data: Data, _ response: URLResponse) throws -> [String: Any] {
            guard let status = (response as? HTTPURLResponse)?.statusCode, status == 200,
                  let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let session = object["session"] as? [String: Any] else {
                if [401, 403, 404, 410].contains((response as? HTTPURLResponse)?.statusCode ?? 0) { clear() }
                throw URLError(.badServerResponse)
            }
            return session
        }
        do {
        let (data, response) = try await URLSession.shared.data(for: request(url))
        var state = try decode(data, response)
        if action == "refresh" {
            credentials = saved
            publish(origin: base, token: token, sessionID: sessionID, state: state, position: JamPlaybackClock.position(state))
            await artworkTask?.value
            await updateTask?.value
            didChange?()
            return
        }
        if action == "next", state["autoplay"] as? Bool == true {
            let ready = (state["queue"] as? [[String: Any]] ?? []).filter { $0["status"] as? String == "ready" }
            if let index = ready.firstIndex(where: { $0["id"] as? String == state["currentId"] as? String }), index + 1 >= ready.count {
                var refill = request(url.appendingPathComponent("playback-option"))
                refill.httpMethod = "POST"
                refill.timeoutInterval = 20
                refill.setValue("application/json", forHTTPHeaderField: "Content-Type")
                refill.httpBody = try JSONSerialization.data(withJSONObject: ["option": "autoplay", "enabled": true])
                let (songs, reply) = try await URLSession.shared.data(for: refill)
                state = try decode(songs, reply)
            }
        }
        let rows = (state["queue"] as? [[String: Any]] ?? []).filter { $0["status"] as? String == "ready" }
        guard let index = rows.firstIndex(where: { $0["id"] as? String == state["currentId"] as? String }) else { return }
        var entry = state["currentId"] as? String ?? ""
        let wasPlaying = state["playing"] as? Bool ?? false
        var playing = wasPlaying
        var position = JamPlaybackClock.position(state)
        switch action {
        case "play": playing = true
        case "pause": playing = false
        case "next":
            guard index + 1 < rows.count else { return }
            entry = rows[index + 1]["id"] as? String ?? entry; position = 0; playing = true
        case "previous":
            if position < 4 && index > 0 { entry = rows[index - 1]["id"] as? String ?? entry }
            position = 0
        default: return
        }
        var command = request(url.appendingPathComponent("playback"))
        command.httpMethod = "POST"
        command.setValue("application/json", forHTTPHeaderField: "Content-Type")
        command.httpBody = try JSONSerialization.data(withJSONObject: ["entryId": entry, "playing": playing,
            "position": position, "expectedRevision": state["revision"] as? Int ?? 0])
        let (result, reply) = try await URLSession.shared.data(for: command)
        let updated = try decode(result, reply)
        let clock = JamPlaybackClock.position(updated)
        guard load()?["sessionID"] == sessionID else { return }
        publish(origin: base, token: token, sessionID: sessionID, state: updated, position: clock)
        // Keep the native command's background assertion until artwork and the
        // ActivityKit update finish; the web view may remain fully suspended.
        await artworkTask?.value
        await updateTask?.value
        didChange?()
        } catch {
            // A refresh/control after remote End Jam receives 410. Finish
            // dismissing the Activity before releasing background execution.
            await endTask?.value
            throw error
        }
    }
}
#endif
