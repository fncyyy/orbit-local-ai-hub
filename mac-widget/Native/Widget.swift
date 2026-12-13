import SwiftUI
import WidgetKit

struct SessionProvider: TimelineProvider {
    func placeholder(in context: Context) -> SessionEntry { .placeholder }
    func getSnapshot(in context: Context, completion: @escaping (SessionEntry) -> Void) {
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

struct OrbitSessionWidget: Widget {
    let kind = "OrbitSession"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SessionProvider()) { entry in
            SessionFace(entry: entry)
                .containerBackground(SessionFace.background, for: .widget)
                .widgetURL(URL(string: "orbit-widget://refresh"))
        }
        .configurationDisplayName("Orbit Session")
        .description("Model, generation and prompt speeds, and context usage from your Orbit server.")
        .supportedFamilies([.systemMedium])
    }
}

@main struct OrbitWidgetBundle: WidgetBundle {
    var body: some Widget { OrbitSessionWidget() }
}
