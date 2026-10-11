import { after } from "node:test";

export function keepTimerFixtureAlive() {
  // Production queue timers are unref'ed because the HTTP server owns its lifetime.
  // These serverless fixtures need an equivalent live handle on Node 22. The bounded
  // timer also lets a broken fixture fail instead of keeping the runner open forever.
  const handle = setTimeout(() => {}, 30_000);
  after(() => clearTimeout(handle));
}
