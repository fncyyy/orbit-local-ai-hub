import Foundation

// Only these fixed destinations may be opened without reviewing a pairing URL.
enum DashboardView: String {
    case mac, linux

    init?(link: URL) {
        switch link.absoluteString {
        case "orbit-desktop://view/mac": self = .mac
        case "orbit-desktop://view/linux": self = .linux
        default: return nil
        }
    }
}

enum LinuxServer {
    enum Failure: LocalizedError {
        case address, platform, redirected

        var errorDescription: String? {
            switch self {
            case .address: return "Enter the HTTPS address of Orbit on Linux without a path, credentials or query."
            case .platform: return "This address did not return an Orbit dashboard running on Linux."
            case .redirected: return "Orbit redirected the request. Enter the direct HTTPS address of the Linux dashboard."
            }
        }
    }

    static func endpoint(_ input: String) throws -> URL {
        guard let url = OrbitEndpoint.validate(input), url.scheme == "https",
              !["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "") else {
            throw Failure.address
        }
        return url
    }

    static func connection(_ url: URL, dashboard: Dashboard) throws -> OrbitConnection {
        guard dashboard.system?.platform?.split(separator: " ").first == "Linux" else { throw Failure.platform }
        let active = dashboard.services.first { $0.activeInference == true }
        guard let connection = OrbitConnection(endpoint: url.absoluteString, serviceID: active?.id ?? OrbitService.defaultID) else {
            throw Failure.platform
        }
        return connection
    }

    private final class DirectRequest: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    static func verify(_ input: String) async throws -> OrbitConnection {
        let url = try endpoint(input)
        let request = URLRequest(url: url.appendingPathComponent("api/dashboard"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request, delegate: DirectRequest())
        guard response.url == request.url, !((300...399).contains((response as? HTTPURLResponse)?.statusCode ?? 0)) else {
            throw Failure.redirected
        }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let dashboard = try? JSONDecoder().decode(Dashboard.self, from: data) else { throw Failure.platform }
        return try connection(url, dashboard: dashboard)
    }
}
