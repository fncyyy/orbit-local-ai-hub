import Foundation

@main struct DashboardTests {
    static func main() throws {
        for input in ["http://linux.example.org", "https://localhost", "https://user:pass@linux.example.org", "https://linux.example.org/other"] {
            precondition((try? LinuxServer.endpoint(input)) == nil)
        }
        let url = try LinuxServer.endpoint("https://linux.example.org:9475")
        let data = Data(#"{"system":{"platform":"Linux 6.1"},"services":[{"id":"gpu","managed":true,"state":"running","activeInference":true}]}"#.utf8)
        var sample = try JSONDecoder().decode(Dashboard.self, from: data)
        let connection = try LinuxServer.connection(url, dashboard: sample)
        precondition(connection.serviceID == "gpu" && connection.endpoint == url)
        sample.system?.platform = "Darwin 25.0"
        precondition((try? LinuxServer.connection(url, dashboard: sample)) == nil)
        precondition(DashboardView(link: URL(string: "orbit-desktop://view/linux")!) == .linux)
        precondition(DashboardView(link: URL(string: "orbit-desktop://view/mac")!) == .mac)
        precondition(DashboardView(link: URL(string: "orbit-desktop://view/mac?url=other")!) == nil)
        print("Desktop dashboard validation and fixed view links passed.")
    }
}
