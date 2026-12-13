import Foundation

struct Dashboard: Decodable {
    var services: [Service]
    var runtime: Runtime?
    struct Service: Decodable {
        var id: String
        var managed: Bool
        var state: String
        var pid: Int?
    }
    struct Runtime: Decodable {
        var model: Model
        var throughput: Throughput
        var context: Context
        var healthy: Bool
        var sleeping: Bool?
        var sessionId: String?
        struct Model: Decodable { var alias: String }
        struct Throughput: Decodable {
            var tokensPerSecond: Double?
            var observedAt: String?
            var stale: Bool?
        }
        struct Context: Decodable {
            var usedTokens: Int
            var totalTokens: Int
            var percent: Double
            var measured: Bool?
            var available: Int { max(0, totalTokens - usedTokens) }
            var valid: Bool { measured != false && totalTokens > 0 }
        }
    }
    func service(id: String) -> Service? { services.first { $0.id == id } }
    var service: Service? { service(id: OrbitService.defaultID) }
}

struct LogEnvelope: Decodable {
    var logs: [Entry]
    struct Entry: Decodable { var at: String?; var message: String }
}

struct PromptMeasurement: Equatable {
    var rate: Double
    var at: String?
    static func latest(in logs: [LogEnvelope.Entry], pid: Int?) -> Self? {
        // The journal includes previous launches; never use a different process's rate.
        guard let pid else { return nil }
        let expression = try! NSRegularExpression(pattern: #"(?:prompt eval time|prompt processing).*?([0-9]+(?:\.[0-9]+)?) tokens per second"#)
        for log in logs.reversed() {
            guard log.message.contains("[\(pid)]:") else { continue }
            let text = log.message as NSString
            guard let match = expression.firstMatch(in: log.message, range: NSRange(location: 0, length: text.length)),
                  let rate = Double(text.substring(with: match.range(at: 1))), rate.isFinite, rate > 0 else { continue }
            return Self(rate: rate, at: log.at)
        }
        return nil
    }
}

enum OrbitEndpoint {
    static let defaultURL = "http://127.0.0.1:9472"
    static func validate(_ value: String) -> URL? {
        guard let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, ["", "/"].contains(url.path),
              url.port == nil || (1...65535).contains(url.port!),
              url.scheme == "https" || (url.scheme == "http" && ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host.lowercased())) else { return nil }
        return url
    }
}

enum OrbitService {
    static let defaultID = "llama-cpp"
    static func validate(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"#, options: .regularExpression) != nil else { return nil }
        return trimmed
    }
}

struct OrbitConnection: Equatable {
    let endpoint: URL
    let serviceID: String

    init?(endpoint: String, serviceID: String) {
        guard let url = OrbitEndpoint.validate(endpoint), let id = OrbitService.validate(serviceID) else { return nil }
        self.endpoint = url
        self.serviceID = id
    }

    init?(link: URL) {
        guard link.scheme == "orbit-widget", link.host == "connect",
              let query = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems,
              let endpoint = query.first(where: { $0.name == "url" })?.value,
              let id = query.first(where: { $0.name == "service" })?.value else { return nil }
        self.init(endpoint: endpoint, serviceID: id)
    }

    func servicePath(_ action: String) -> String { "api/services/\(serviceID)/\(action)" }
}

// The companion is unsandboxed; the locally signed widget receives read-only
// access to exactly this domain in Widget.entitlements. Store both fields in a
// single preference value so an extension never observes a partial connection.
enum WidgetPreferences {
    static let domain = "local.orbit.widgets"
    static let key = "connection"

    static func discovered(domain: String = domain) -> OrbitConnection? {
        CFPreferencesAppSynchronize(domain as CFString)
        guard let address = CFPreferencesCopyAppValue("desktopEndpoint" as CFString, domain as CFString) as? String,
              let url = OrbitEndpoint.validate(address), url.scheme == "http", url.host == "127.0.0.1",
              url.port != nil else { return nil }
        return OrbitConnection(endpoint: address, serviceID: OrbitService.defaultID)
    }

    static func load(domain: String = domain) -> OrbitConnection? {
        CFPreferencesAppSynchronize(domain as CFString)
        guard let value = CFPreferencesCopyAppValue(key as CFString, domain as CFString) as? [String: String],
              let endpoint = value["endpoint"], let serviceID = value["serviceID"] else { return discovered(domain: domain) }
        return OrbitConnection(endpoint: endpoint, serviceID: serviceID)
    }

    @discardableResult static func save(_ connection: OrbitConnection, domain: String = domain) -> Bool {
        let value = ["endpoint": connection.endpoint.absoluteString, "serviceID": connection.serviceID]
        CFPreferencesSetAppValue(key as CFString, value as CFDictionary, domain as CFString)
        return CFPreferencesAppSynchronize(domain as CFString)
    }
}
