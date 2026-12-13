import SwiftUI

struct AppearanceControls: View {
    @Binding var appearance: WidgetAppearance

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                Picker("Theme", selection: $appearance.layout) {
                    ForEach(WidgetAppearance.Layout.allCases, id: \.self) { Text($0.rawValue.capitalized) }
                }.frame(width: 135)
                Picker("Color mode", selection: $appearance.scheme) {
                    ForEach(WidgetAppearance.Scheme.allCases, id: \.self) { Text($0.rawValue.capitalized) }
                }
            }.pickerStyle(.segmented).labelsHidden()
            HStack {
                Picker("Accent", selection: $appearance.accent) {
                    ForEach(WidgetAppearance.Accent.allCases, id: \.self) { Text($0.title) }
                }.frame(width: 182)
                Spacer()
                Toggle("Artwork", isOn: $appearance.artwork).toggleStyle(.switch).controlSize(.small)
            }
        }
    }
}
