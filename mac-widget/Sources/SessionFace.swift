import WidgetKit
import SwiftUI

struct SessionEntry {
    var date = Date()
    var model = "Orbit"
    var generation: Double?
    var generationAt: String?
    var retained = false
    var prompt: Double?
    var promptAt: String?
    var used: Int?
    var available: Int?
    var percent: Double?
    var note: String?
    var canControl = false
    var serviceRunning = false
    var isExample = false

    // Sample data is limited to the gallery and companion preview.
    static var example: Self {
        .init(model: "Qwen4-35B-A3B", generation: 45.4, prompt: 3000,
              used: 17979, available: 54213, percent: 24.9, isExample: true)
    }

    static var placeholder: Self { .init(note: "Open Orbit to set your connection") }
    static var connecting: Self { .init(note: "Connecting to Orbit…") }
    static var offline: Self { .init(note: "Offline · check Orbit connection") }

    static func reading(_ dashboard: Dashboard, serviceID: String, prompt: PromptMeasurement?) -> Self {
        let service = dashboard.service(id: serviceID)
        let running = service?.state == "running"
        var entry = Self(canControl: service?.managed == true, serviceRunning: running)
        guard let service else {
            entry.note = "Service \(serviceID) is unavailable"
            return entry
        }
        guard service.activeInference != false else {
            return Self(note: "Check the service ID. This service is not the active model.")
        }
        guard running else {
            entry.note = service.state == "failed" ? "Server failed" : "Server stopped"
            return entry
        }
        guard let runtime = dashboard.runtime, runtime.healthy else {
            entry.note = "Waiting for model telemetry"
            return entry
        }
        entry.model = runtime.model.alias
        guard runtime.sleeping != true else {
            entry.note = "Model sleeping"
            return entry
        }
        entry.generation = runtime.throughput.tokensPerSecond
        entry.generationAt = runtime.throughput.observedAt
        entry.retained = runtime.throughput.stale == true && entry.generation != nil
        if service.pid != nil {
            entry.prompt = prompt?.rate
            entry.promptAt = prompt?.at
        }
        if runtime.context.valid {
            entry.used = runtime.context.usedTokens
            entry.available = runtime.context.available
            entry.percent = runtime.context.percent
        }
        return entry
    }
}

private extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double(hex >> 16) / 255, green: Double(hex >> 8 & 255) / 255,
                  blue: Double(hex & 255) / 255)
    }
}

// Matches the session colors in app/appearance.css. WidgetKit can remove the
// background or replace our colors with the user's desktop tint.
struct SessionPalette {
    let paper: Bool
    let background, ink, muted, line, accent: Color

    init(_ appearance: WidgetAppearance, system: ColorScheme, tinted: Bool = false) {
        paper = appearance.layout == .paper
        let dark = appearance.scheme == .system ? system == .dark : appearance.scheme == .dark
        if tinted {
            background = .clear
            ink = .primary
            muted = .primary.opacity(0.8)
            line = .primary.opacity(0.2)
            accent = .primary
            return
        }
        background = Color(hex: paper ? (dark ? 0x202925 : 0xf8f8f3) : (dark ? 0x171d29 : 0xf8fafd))
        ink = Color(hex: paper ? (dark ? 0xefefe6 : 0x202f29) : (dark ? 0xe9edf3 : 0x172537))
        muted = Color(hex: paper ? (dark ? 0xafbeb6 : 0x56675d) : (dark ? 0xa1aec2 : 0x55647a))
        line = Color(hex: paper ? (dark ? 0x36453d : 0xd9dfd6) : (dark ? 0x283242 : 0xd8e0ec))
        switch appearance.accent {
        case .auto where paper, .forest: accent = Color(hex: dark ? 0x95d4ad : 0x286144)
        case .teal: accent = Color(hex: dark ? 0x5ddacf : 0x00716f)
        case .rose: accent = Color(hex: dark ? 0xff9eb2 : 0xb03560)
        case .amber: accent = Color(hex: dark ? 0xf3be74 : 0x935214)
        default: accent = Color(hex: dark ? 0x77bfff : 0x155fc0)
        }
    }
}

// Compact versions of the wire drawings in app/chat-art.tsx. Reuse the
// paths across telemetry updates, reducing the line density at widget scale.
private struct SessionArt: View {
    let palette: SessionPalette
    private static let halo = drawing(paper: false)
    private static let hills = drawing(paper: true)

    private static func drawing(paper: Bool) -> Path {
        var path = Path()
        let count = paper ? 14 : 22
        for i in 0..<count {
            let a = Double(i) / Double(count) * 2 * .pi
            let v = Double(i) / Double(count - 1)
            for j in 0...108 {
                let u = Double(j) / 108
                let t = u * 2 * .pi
                let point: CGPoint
                if paper {
                    let height = 56 + 22 * sin(7*u + v*5) + 9 * sin(17*u - v*8) + 4 * cos(53*u + v*4)
                    let y = 113 - pow(sin(.pi * u), 0.65) * (1 - v) * height + v*6
                    point = CGPoint(x: u * 420, y: y)
                } else {
                    let r = 62 + 26 * cos(a + t*2)
                    let x = r * cos(t)
                    let z = 30 * sin(a + t*2) + 18 * cos(3*t + 0.4)
                    let y = r * sin(t) * 0.72 + z * 0.69
                    point = CGPoint(x: 120 + x * 0.88 + y * 0.48, y: 106 + y * 0.88 - x * 0.48)
                }
                if j == 0 { path.move(to: point) } else { path.addLine(to: point) }
            }
        }
        return path
    }

    var body: some View {
        Canvas { context, size in
            let paper = palette.paper
            let width = paper ? 420.0 : 240.0
            let height = paper ? 155.0 : 212.0
            let scale = min(size.width / width, size.height / height)
            guard scale > 0 else { return }
            context.translateBy(x: (size.width - width * scale) / 2, y: (size.height - height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            if paper {
                context.fill(Path(ellipseIn: CGRect(x: 255, y: -4, width: 76, height: 76)), with: .color(Color(hex: 0xd7ad67)))
                context.scaleBy(x: 1, y: 1.24)
                context.stroke(Self.hills, with: .color(palette.accent), lineWidth: 0.62 / scale)
            } else {
                let gradient = Gradient(colors: [palette.accent, palette.accent.opacity(0.36), palette.accent])
                context.stroke(Self.halo, with: .linearGradient(gradient, startPoint: .zero, endPoint: CGPoint(x: 165, y: 160)), lineWidth: 0.58 / scale)
                context.translateBy(x: 120, y: 106)
                context.rotate(by: .degrees(-24))
                context.stroke(Path(ellipseIn: CGRect(x: -125, y: -29, width: 250, height: 58)), with: .color(palette.accent.opacity(0.65)), lineWidth: 0.6 / scale)
                context.fill(Path(ellipseIn: CGRect(x: -127, y: -7, width: 10, height: 10)), with: .color(palette.accent))
            }
        }.accessibilityHidden(true).widgetAccentable()
    }
}

struct SessionFace<Accessory: View>: View {
    let entry: SessionEntry
    let palette: SessionPalette
    let artwork: Bool
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(entry.model)
                    .font(palette.paper ? .custom("Georgia", fixedSize: 21) : .system(size: 20, weight: .semibold))
                    .tracking(-0.45).lineLimit(1).minimumScaleFactor(0.7).truncationMode(.middle)
                    .help(entry.model)
                Spacer(minLength: 0)
                accessory().fixedSize()
            }.frame(height: 26)
            if let note = entry.note {
                HStack(spacing: 12) {
                    Text(note).font(.system(size: 14, weight: .medium)).foregroundStyle(palette.muted)
                        .lineLimit(3).minimumScaleFactor(0.8).help(note)
                    Spacer(minLength: 0)
                    if artwork { SessionArt(palette: palette).frame(width: 105) }
                }.frame(maxHeight: .infinity)
            } else {
                HStack(spacing: 5) {
                    speed(entry.retained ? "Last generation" : "Generation", entry.generation, entry.generationAt)
                    speed("Prompt", entry.prompt, entry.promptAt)
                    if artwork { SessionArt(palette: palette).frame(width: 83) }
                }.frame(maxHeight: .infinity)
                context
            }
        }
        .foregroundStyle(palette.ink)
    }

    private func speed(_ label: String, _ reading: Double?, _ date: String?) -> some View {
        let rate = reading.map { $0.formatted(.number.precision(.fractionLength($0 < 100 ? 1 : 0))) } ?? "—"
        return VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(palette.muted)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(rate).font(.system(size: 26, weight: .medium)).monospacedDigit().tracking(-0.7)
                Text("tok/s").font(.system(size: 10)).foregroundStyle(palette.muted).fixedSize()
            }
        }
        .lineLimit(1).minimumScaleFactor(0.55)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(reading == nil ? "\(label) unavailable" : "\(label) \(rate) tokens per second")
        .help(date.map { "Last measured: \($0)" } ?? "No measurement yet")
    }

    private var context: some View {
        let percent = entry.percent.map { ($0 / 100).formatted(.percent.precision(.fractionLength(1))) } ?? "—"
        let used = entry.used?.formatted() ?? "—"
        let free = entry.available?.formatted() ?? "—"
        return VStack(spacing: 7) {
            Capsule().fill(palette.line)
                .overlay(alignment: .leading) {
                    GeometryReader { proxy in
                        Capsule().fill(palette.accent).widgetAccentable()
                            .frame(width: proxy.size.width * min(1, max(0, (entry.percent ?? 0) / 100)))
                    }
                }.frame(height: 5)
            HStack(spacing: 5) {
                Text("Context \(percent)").foregroundStyle(palette.accent).fontWeight(.semibold)
                Spacer(minLength: 0)
                Text("\(used) used")
                Spacer(minLength: 0)
                Text("\(free) free")
            }
            .font(.system(size: 11)).monospacedDigit().foregroundStyle(palette.muted)
            .lineLimit(1).minimumScaleFactor(0.75)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(entry.percent == nil ? "Context unavailable" : "Context \(percent), \(used) tokens used, \(free) available")
    }
}

// A fixed-size preview and panel mirror the medium widget's content margins.
struct SessionCard<Accessory: View>: View {
    let entry: SessionEntry
    let appearance: WidgetAppearance
    @ViewBuilder var accessory: (SessionPalette) -> Accessory
    @Environment(\.colorScheme) private var system

    var body: some View {
        let palette = SessionPalette(appearance, system: system)
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        SessionFace(entry: entry, palette: palette, artwork: appearance.artwork) { accessory(palette) }
            .padding(.horizontal, 17).padding(.vertical, 15)
            .frame(width: 350, height: 170)
            .background(palette.background, in: shape)
            .overlay(shape.strokeBorder(palette.line, lineWidth: 0.8))
    }
}

struct SessionTime: View {
    let entry: SessionEntry
    let palette: SessionPalette

    var body: some View {
        if entry.isExample {
            Text("Sample").font(.system(size: 11, weight: .medium)).foregroundStyle(palette.muted)
        } else if entry.note == nil {
            Text(entry.date, style: .time).font(.system(size: 11)).monospacedDigit()
                .foregroundStyle(palette.muted).accessibilityLabel("Updated \(entry.date.formatted(date: .omitted, time: .shortened))")
        }
    }
}
