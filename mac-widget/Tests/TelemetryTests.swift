import Foundation

@main struct TelemetryTests {
    static func main() throws {
        let logs: [LogEnvelope.Entry] = [
            .init(at: "a", message: "host llama[42]: prompt eval time = 234 ms / 500 tokens (0.46 ms per token, 2136.75 tokens per second)"),
            .init(at: "b", message: "host llama[42]: eval time = 4300 ms / 200 tokens (21.5 ms per token, 46.51 tokens per second)"),
            .init(at: "c", message: "host llama[99]: prompt eval time = 100 ms / 300 tokens (0.33 ms per token, 3000.00 tokens per second)")
        ]
        precondition(PromptMeasurement.latest(in: logs, pid: 42) == .init(rate: 2136.75, at: "a"), "Do not confuse generation or previous processes with prompt speed")
        precondition(PromptMeasurement.latest(in: logs, pid: 123) == nil)
        precondition(PromptMeasurement.latest(in: logs, pid: nil) == nil)
        let processing = LogEnvelope.Entry(at: "d", message: "host llama[42]: prompt processing, n_tokens = 3072, progress = 0.99, t = 3.41 s / 902.10 tokens per second")
        precondition(PromptMeasurement.latest(in: logs + [processing], pid: 42)?.rate == 902.10)
        let local = LogEnvelope.Entry(at: "e", message: "prompt eval time = 0.4 ms, 5800.0 tokens per second", pid: 42)
        let previous = LogEnvelope.Entry(at: "f", message: "llama[42]: prompt eval time = 4 ms, 2 tokens per second", pid: 41)
        precondition(PromptMeasurement.latest(in: [local, previous], pid: 42)?.rate == 5800)
        precondition(PromptMeasurement.latest(in: [local], pid: 43) == nil)
        let legacy = LogEnvelope.Entry(at: "2026-10-06T18:00:02.000Z", message: local.message, stream: "stderr")
        let start = "2026-10-06T18:00:00.000Z"
        precondition(PromptMeasurement.latest(in: [legacy], pid: 42, processStart: start)?.rate == 5800)
        precondition(PromptMeasurement.latest(in: [legacy], pid: 42) == nil)
        precondition(PromptMeasurement.latest(in: [legacy], pid: 42, processStart: "2026-10-06T18:00:03.000Z") == nil)
        let relaunched = LogEnvelope.Entry(at: legacy.at, message: "Starting model", stream: "orbit")
        precondition(PromptMeasurement.latest(in: [relaunched, legacy], pid: 42, processStart: start) == nil)
        let zero = LogEnvelope.Entry(at: "e", message: "host llama[42]: prompt eval time = 0 ms / 0 tokens (0 ms per token, 0.00 tokens per second)")
        precondition(PromptMeasurement.latest(in: [zero], pid: 42) == nil)
        let json = #"{"services":[{"id":"llama-cpp","managed":true,"state":"running","pid":42}],"runtime":{"model":{"alias":"Qwen3.8-27B"},"throughput":{"tokensPerSecond":45.4,"stale":true},"context":{"usedTokens":17979,"totalTokens":72192,"percent":24.9,"measured":true},"healthy":true,"sessionId":"42:"}}"#
        let dashboard = try JSONDecoder().decode(Dashboard.self, from: Data(json.utf8))
        precondition(dashboard.runtime?.context.available == 54213)
        precondition(dashboard.runtime?.context.valid == true)
        precondition(dashboard.service?.managed == true)
        let stopped = try JSONDecoder().decode(Dashboard.self, from: Data(#"{"services":[{"id":"llama-cpp","managed":false,"state":"stopped"}],"runtime":null}"#.utf8))
        precondition(stopped.runtime == nil && stopped.service?.managed == false)
        let overCapacity = Dashboard.Runtime.Context(usedTokens: 110, totalTokens: 100, percent: 110, measured: true)
        precondition(overCapacity.available == 0)
        precondition(!Dashboard.Runtime.Context(usedTokens: 0, totalTokens: 0, percent: 0, measured: true).valid)
        precondition(!Dashboard.Runtime.Context(usedTokens: 0, totalTokens: 100, percent: 0, measured: false).valid)
        precondition(OrbitEndpoint.validate(OrbitEndpoint.defaultURL) != nil)
        precondition(OrbitEndpoint.validate("http://127.0.0.1:1234") != nil)
        precondition(OrbitEndpoint.validate("http://[::1]:9472") != nil)
        for invalid in ["http://example.com", "https://example.com:0", "https://example.com:65536", "https://example.com/api", "https://user:password@example.com", "https://example.com?key=secret", "file:///tmp/a", "garbage"] {
            precondition(OrbitEndpoint.validate(invalid) == nil, "Reject invalid base URL: \(invalid)")
        }
        precondition(OrbitService.validate(" custom-model_v2.1 ") == "custom-model_v2.1")
        for invalid in ["", "../model", "model/logs", " model name", "-model", String(repeating: "a", count: 65)] {
            precondition(OrbitService.validate(invalid) == nil, "Reject invalid service ID: \(invalid)")
        }
        print("Telemetry checks passed: prompt measurements, process isolation, context, unavailable data, and connection URLs.")
    }
}
