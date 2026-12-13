import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

function signingKey() {
  const configured = process.env.ORBIT_UPDATE_KEY;
  if (!configured && (process.env.ORBIT_UPDATE_FEED || process.env.ORBIT_MAC_IDENTITY))
    throw new Error("Release builds require ORBIT_UPDATE_KEY pointing to the release signing key.");
  // A local development publisher can test successive builds without release credentials.
  const path = configured ?? resolve("out/.orbit-dev-update-key.pem");
  if (!configured && !existsSync(path)) {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  }
  const key = createPrivateKey(readFileSync(path));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("ORBIT_UPDATE_KEY must be an Ed25519 key.");
  return key;
}

export function buildUpdate({ resources, output, staging, version, run }) {
  const key = signingKey();
  const publicKey = createPublicKey(key).export({ format: "pem", type: "spki" });
  const feed = process.env.ORBIT_UPDATE_FEED;
  if (feed) {
    const target = new URL(feed);
    if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash || !feed.endsWith("/"))
      throw new Error("ORBIT_UPDATE_FEED must be an HTTPS directory ending in /.");
  }
  writeFileSync(join(resources, "desktop-release.json"), JSON.stringify({ publicKey, feed }));
  const archive = `Orbit-${version}.tar.gz`;
  run("tar", ["-czf", archive, "-C", resources, "package.json", "LICENSE", "dist", "app", "agent", "node_modules", "scripts/desktop/runtime.mjs"]);
  const payload = readFileSync(join(staging, archive));
  const manifest = { format: 1, version, bytes: payload.length, sha256: createHash("sha256").update(payload).digest("hex") };
  const signature = sign(null, Buffer.from(JSON.stringify(manifest)), key).toString("base64");
  const directory = join(output, "updates");
  mkdirSync(directory, { recursive: true });
  renameSync(join(staging, archive), join(directory, archive));
  writeFileSync(join(directory, "Orbit-update.json"), JSON.stringify({ manifest, signature }));
}

export function macInstaller({ app, bin, staging, version, arch, run }) {
  const { ORBIT_MAC_IDENTITY: identity, ORBIT_INSTALLER_IDENTITY: installer, ORBIT_NOTARY_PROFILE: notary } = process.env;
  if (notary && (!identity || !installer)) throw new Error("Notarization requires both Apple signing identities.");
  const sign = (path, entitlements) => {
    const flags = identity ? ["--options", "runtime", "--timestamp"] : [];
    if (entitlements) flags.push("--entitlements", resolve(entitlements));
    run("codesign", ["--force", "--sign", identity || "-", ...flags, path]);
  };
  if (identity) {
    sign(join(bin, "node"), "scripts/desktop/Node.entitlements");
    const helpers = join(app, "Contents/Helpers");
    sign(join(helpers, "Orbit Widgets.app/Contents/PlugIns/Orbit Session.appex"), "mac-widget/Native/Widget.entitlements");
    sign(join(helpers, "Orbit Widgets.app"));
    sign(join(helpers, "Orbit Panel.app"));
  }
  sign(app);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const staple = (file, submission = file) => {
    if (!notary) return;
    run("xcrun", ["notarytool", "submit", submission, "--keychain-profile", notary, "--wait"]);
    run("xcrun", ["stapler", "staple", file]);
    run("xcrun", ["stapler", "validate", file]);
  };
  if (notary) {
    run("ditto", ["-c", "-k", "--keepParent", app, "notarize.zip"]);
    staple(app, "notarize.zip");
  }
  const file = join(staging, `Orbit-macOS-${arch}.pkg`);
  run("pkgbuild", [
    "--component",
    app,
    "--install-location",
    "/Applications",
    "--identifier",
    "local.orbit.command-center",
    "--version",
    version,
    ...(installer ? ["--sign", installer, "--timestamp"] : []),
    file,
  ]);
  staple(file);
  return file;
}
