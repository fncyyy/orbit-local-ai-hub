import Foundation
import WidgetKit

extension SessionEntry: TimelineEntry {}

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
            var prompt: PromptMeasurement?
            if let runtime = snapshot.runtime, runtime.healthy, runtime.sleeping != true,
               let service = snapshot.service(id: connection.serviceID), let pid = service.promptPID,
               let data = try? await request(connection.servicePath("logs"), connection: connection),
               let logs = try? JSONDecoder().decode(LogEnvelope.self, from: data) {
                prompt = PromptMeasurement.latest(in: logs.logs, pid: pid, processStart: service.processStart)
            }
            return .reading(snapshot, serviceID: connection.serviceID, prompt: prompt)
        } catch { return .offline }
    }
}
