import SwiftUI
import WidgetKit

struct SessionProvider: TimelineProvider {
    func placeholder(in context: Context) -> SessionEntry { .example }
    func getSnapshot(in context: Context, completion: @escaping (SessionEntry) -> Void) {
        if context.isPreview { completion(.example); return }
        Task { completion(await WidgetClient.load()) }
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<SessionEntry>) -> Void) {
        Task {
            let entry = await WidgetClient.load()
            // This is a request, not a guarantee; macOS applies its refresh budget.
            completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(300))))
        }
    }
}

private struct DesktopSession: View {
    #if ORBIT_DESKTOP
    let refresh = URL(string: "orbit-desktop://refresh")
    #else
    let refresh = URL(string: "orbit-widget://refresh")
    #endif
    let entry: SessionEntry
    let appearance = WidgetAppearance.load()
    @Environment(\.colorScheme) var system
    @Environment(\.widgetRenderingMode) var rendering
    @Environment(\.showsWidgetContainerBackground) var showsBackground

    var body: some View {
        let palette = SessionPalette(appearance, system: system, tinted: rendering != .fullColor || !showsBackground)
        SessionFace(entry: entry, palette: palette, artwork: appearance.artwork) {
            SessionTime(entry: entry, palette: palette)
        }
        .containerBackground(palette.background, for: .widget)
        .widgetURL(refresh)
    }
}

struct OrbitSessionWidget: Widget {
    let kind = "OrbitSession"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SessionProvider()) { entry in
            DesktopSession(entry: entry)
        }
        .configurationDisplayName("Orbit Session")
        .description("Model, generation and prompt speeds, and context usage from your Orbit server.")
        .supportedFamilies([.systemMedium])
    }
}

@main struct OrbitWidgetBundle: WidgetBundle {
    var body: some Widget { OrbitSessionWidget() }
}
