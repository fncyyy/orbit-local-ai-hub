import { browserHeaders } from "./agent/http-security.mjs";
import vinext from "vinext";
import { defineConfig } from "vite";

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
// Optional loopback SSH tunnel for development against the user's Ubuntu agent.
// Never enabled in production; the dev server must also remain loopback-bound.
const devBackend = process.env.ORBIT_DEV_BACKEND;
if (devBackend && !/^http:\/\/127\.0\.0\.1:\d+$/.test(devBackend)) {
  throw new Error("ORBIT_DEV_BACKEND must be a loopback HTTP tunnel URL");
}

export default defineConfig({
  server: {
    host: "127.0.0.1",
    strictPort: true,
    cors: false,
    ...(isCodexSeatbeltSandbox ? { watch: { useFsEvents: false, usePolling: true } } : {}),
    ...(devBackend
      ? {
          proxy: Object.fromEntries(
            ["/api", "/v1"].map((path) => [
              path,
              {
                target: devBackend,
                headers: { "tailscale-user-login": process.env.ORBIT_DEV_IDENTITY ?? "orbit-local-dev" },
              },
            ]),
          ),
        }
      : {}),
  },
  plugins: [
    {
      name: "orbit-dev-security-headers",
      enforce: "pre",
      configureServer(server) {
        // Vinext renders HTML before Vite applies its static asset headers.
        server.middlewares.use((_request, response, next) => {
          for (const [name, value] of Object.entries(browserHeaders)) response.setHeader(name, value);
          next();
        });
      },
    },
    vinext(),
  ],
});
