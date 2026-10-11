import Foundation
import SwiftUI
import WidgetKit

struct SessionEntry: TimelineEntry {
    var date: Date
    var model: String
    var generation: Double?
    var prompt: Double?
    var used: Int?
    var available: Int?
    var percent: Double?
    var note: String?
    var canControl = false
    var serviceRunning = false
    static var placeholder: Self { .init(date: Date(), model: "Orbit", note: "Set your connection in Orbit Widgets") }
}

enum WidgetClient {
    static func request(_ path: String, connection: OrbitConnection, method: String = "GET") async throws -> Data {
        var request = URLRequest(url: connection.endpoint.appendingPathComponent(path))
        request.httpMethod = method
        if method == "POST" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{}".utf8)
        }
        request.timeoutInterval = 8
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let text = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw NSError(domain: "Orbit", code: code, userInfo: [NSLocalizedDescriptionKey: text ?? "Orbit returned HTTP \(code)"])
        }
        return data
    }
    static func load(connection: OrbitConnection? = WidgetPreferences.load()) async -> SessionEntry {
        guard let connection else { return .placeholder }
        do {
            let snapshot = try JSONDecoder().decode(Dashboard.self, from: await request("api/dashboard", connection: connection))
            let service = snapshot.service(id: connection.serviceID)
            guard let runtime = snapshot.runtime, runtime.healthy else {
                return .init(date: Date(), model: "Orbit", note: service == nil ? "Service \(connection.serviceID) is unavailable" : service?.state == "running" ? "Waiting for model telemetry" : "Server stopped",
                             canControl: service?.managed == true, serviceRunning: service?.state == "running")
            }
            var prompt: Double?
            if runtime.sleeping != true,
               let data = try? await request(connection.servicePath("logs"), connection: connection),
               let logs = try? JSONDecoder().decode(LogEnvelope.self, from: data) {
                prompt = PromptMeasurement.latest(in: logs.logs, pid: service?.pid)?.rate
            }
            return .init(date: Date(), model: runtime.model.alias,
                         generation: runtime.throughput.tokensPerSecond, prompt: prompt,
                         used: runtime.context.valid ? runtime.context.usedTokens : nil,
                         available: runtime.context.valid ? runtime.context.available : nil,
                         percent: runtime.context.valid ? runtime.context.percent : nil,
                         note: service == nil ? "Service \(connection.serviceID) is unavailable" : runtime.sleeping == true ? "Model sleeping" : nil,
                         canControl: service?.managed == true, serviceRunning: service?.state == "running")
        } catch { return .init(date: Date(), model: "Orbit", note: "Offline · check Orbit connection") }
    }
}

struct SessionFace: View {
    let entry: SessionEntry
    let ink = Color(red: 0.89, green: 0.91, blue: 0.88)
    let quiet = Color(red: 0.65, green: 0.70, blue: 0.64)
    static let background = Color(red: 0.145, green: 0.173, blue: 0.157)
    func rate(_ value: Double?) -> String { value?.formatted(.number.precision(.fractionLength((value ?? 0) < 100 ? 1 : 0))) ?? "—" }
    func total(_ value: Int?) -> String { value?.formatted(.number.grouping(.automatic)) ?? "—" }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(entry.model).font(.system(size: 23, weight: .regular, design: .serif)).lineLimit(1).minimumScaleFactor(0.65)
            HStack(alignment: .top, spacing: 24) {
                speed("Generation", value: rate(entry.generation), unit: "tokens/s")
                speed("Prompt processing", value: rate(entry.prompt), unit: "pp/s")
                Spacer(minLength: 0)
            }
            Spacer(minLength: 0)
            if let note = entry.note {
                Text(note).font(.system(size: 11)).foregroundStyle(quiet)
            } else {
                HStack(alignment: .top, spacing: 20) {
                    context(total(entry.used), label: "Tokens in use")
                    context(total(entry.available), label: "Available")
                    Spacer(minLength: 0)
                    context(entry.percent.map { String(format: "%.1f%%", $0) } ?? "—", label: "Context used")
                }
            }
        }.foregroundStyle(ink)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(entry.model). Generation \(rate(entry.generation)) tokens per second. Prompt processing \(rate(entry.prompt)) tokens per second. Context \(total(entry.used)) used, \(total(entry.available)) available. \(entry.note ?? "")")
    }
    func speed(_ label: String, value: String, unit: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.system(size: 10)).foregroundStyle(quiet)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value).font(.system(size: 29, weight: .light)).monospacedDigit().minimumScaleFactor(0.8).lineLimit(1)
                Text(unit).font(.system(size: 9)).foregroundStyle(quiet)
            }
        }
    }
    func context(_ value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(value).font(.system(size: 15)).monospacedDigit()
            Text(label).font(.system(size: 9)).foregroundStyle(quiet)
        }
    }
}
