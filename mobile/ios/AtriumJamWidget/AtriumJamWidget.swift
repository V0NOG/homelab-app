import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct AtriumJamWidgets: WidgetBundle {
    var body: some Widget { AtriumJamActivity() }
}

struct AtriumJamActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: JamActivityAttributes.self) { context in
            JamLockScreen(context: context)
                .activityBackgroundTint(Color.black.opacity(0.22))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { JamArt(state: context.state).frame(width: 44, height: 44) }
                DynamicIslandExpandedRegion(.trailing) { JamRefresh(id: context.attributes.sessionID) }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(context.state.title).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                        Text(context.state.artist).font(.system(size: 13)).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
                    }.padding(.top, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        JamProgress(state: context.state)
                        JamControls(id: context.attributes.sessionID, playing: context.state.playing)
                    }
                }
            } compactLeading: {
                JamArt(state: context.state).frame(width: 26, height: 26)
            } compactTrailing: {
                Image(systemName: context.state.playing ? "waveform" : "pause.fill").font(.system(size: 16, weight: .medium)).foregroundStyle(.blue)
            } minimal: {
                JamArt(state: context.state).frame(width: 22, height: 22)
            }
        }
    }
}

private struct JamLockScreen: View {
    var context: ActivityViewContext<JamActivityAttributes>
    var body: some View {
        card
    }
    private var card: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                JamArt(state: context.state).frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 3) {
                    Text(context.state.title).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                    Text(context.state.artist).font(.system(size: 13)).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
                    Text(context.isStale ? "Open Atrium to refresh" : context.state.output)
                        .font(.system(size: 11)).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
                }
                Spacer(minLength: 4)
                JamRefresh(id: context.attributes.sessionID)
            }
            JamProgress(state: context.state)
            JamControls(id: context.attributes.sessionID, playing: context.state.playing)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .foregroundStyle(.white)
    }
}

private struct JamArt: View {
    var state: JamActivityAttributes.ContentState
    var body: some View {
        Group {
            if let data = Data(base64Encoded: state.artwork), let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(0.12))
                    .overlay { Image(systemName: "music.note").font(.title2).foregroundStyle(.white.opacity(0.65)) }
            }
        }.clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

private struct JamProgress: View {
    var state: JamActivityAttributes.ContentState
    var position: Double { state.duration > 0 ? min(max(0, state.position), state.duration) : max(0, state.position) }
    var start: Date { state.receivedAt.addingTimeInterval(-position) }
    var end: Date { start.addingTimeInterval(max(state.duration, position + 1)) }
    var body: some View {
        VStack(spacing: 4) {
            Group {
                if state.clockRunning ?? state.playing {
                    ProgressView(timerInterval: start...end, countsDown: false).labelsHidden()
                } else {
                    ProgressView(value: min(position, state.duration), total: max(1, state.duration))
                }
            }.tint(Color.white.opacity(0.65)).frame(height: 4)
            HStack {
                Group {
                    if state.clockRunning ?? state.playing { Text(timerInterval: start...end, countsDown: false, showsHours: false) }
                    else { Text(time(position)) }
                }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                Group {
                    if state.clockRunning ?? state.playing {
                        Text("−\(Text(timerInterval: start...end, countsDown: true, showsHours: false))")
                    } else { Text("−" + time(max(0, state.duration - position))) }
                }.multilineTextAlignment(.trailing).frame(maxWidth: .infinity, alignment: .trailing)
            }.font(.system(size: 11, weight: .medium, design: .rounded)).monospacedDigit().foregroundStyle(.white.opacity(0.65))
        }
    }
    private func time(_ value: Double) -> String { String(format: "%d:%02d", Int(value) / 60, Int(value) % 60) }
}

private struct JamControls: View {
    var id: String
    var playing: Bool
    var body: some View {
        HStack(spacing: 40) {
            Button(intent: JamControlIntent(sessionID: id, action: "previous")) { Image(systemName: "backward.fill").font(.system(size: 25)).frame(width: 44, height: 44) }.accessibilityLabel("Previous song")
            Button(intent: JamControlIntent(sessionID: id, action: playing ? "pause" : "play")) { Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: 32)).frame(width: 48, height: 44) }.accessibilityLabel(playing ? "Pause Jam" : "Play Jam")
            Button(intent: JamControlIntent(sessionID: id, action: "next")) { Image(systemName: "forward.fill").font(.system(size: 25)).frame(width: 44, height: 44) }.accessibilityLabel("Next song")
        }.buttonStyle(.plain).foregroundStyle(.white)
    }
}


private struct JamRefresh: View {
    var id: String
    var body: some View {
        Button(intent: JamControlIntent(sessionID: id, action: "refresh")) {
            Image(systemName: "arrow.clockwise").font(.system(size: 19, weight: .medium)).frame(width: 44, height: 44)
        }.buttonStyle(.plain).foregroundStyle(.white.opacity(0.65)).accessibilityLabel("Refresh Jam")
    }
}
