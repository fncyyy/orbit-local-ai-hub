import { buildUpdate, macInstaller } from "./desktop/release.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

// Use the standalone upstream runtime, never the build machine's (possibly Homebrew-linked) executable.
const release = "v24.24.0";
const digests = {
  "darwin-arm64": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
  "darwin-x64": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  "linux-arm64": "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
  "linux-x64": "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
};
const target = (process.argv[2] ?? `--${process.platform}-${process.arch}`).replace(/^--/, "");
const [platform, arch] = target.split("-");
if (!Object.hasOwn(digests, target) || (platform === "darwin" && process.platform !== "darwin")) {
  throw new Error("Build macOS targets on a Mac or choose --linux-x64 or --linux-arm64.");
}
process.chdir(resolve(import.meta.dirname, ".."));
const { version } = JSON.parse(readFileSync("package.json"));
const output = resolve("out/desktop");
const cache = join(output, "cache");
mkdirSync(cache, { recursive: true });
const staging = mkdtempSync(join(output, ".build-"));

function run(command, args, cwd = staging) {
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" } });
}

function installRuntime(bin, resources) {
  const name = `node-${release}-${target}`;
  const archive = join(cache, `${name}.tar.gz`);
  if (!existsSync(archive)) {
    const download = join(staging, "download");
    run("curl", ["-fsSL", "--retry", "3", "-o", download, `https://nodejs.org/dist/${release}/${basename(archive)}`]);
    renameSync(download, archive);
  }
  if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== digests[target]) {
    rmSync(archive);
    throw new Error(`Node checksum mismatch for ${name}. Discarded the archive.`);
  }
  run("tar", ["-xzf", archive, `${name}/bin/node`, `${name}/LICENSE`]);
  mkdirSync(bin, { recursive: true });
  mkdirSync(resources, { recursive: true });
  renameSync(join(staging, name, "bin/node"), join(bin, "node"));
  renameSync(join(staging, name, "LICENSE"), join(resources, "NODE-LICENSE"));
}

function installApp(resources) {
  // Copy runtime code only. No project configuration, development profiles, or deployment files.
  const copy = (path, filter) => cpSync(path, join(resources, path), { recursive: true, dereference: true, filter });
  for (const path of ["LICENSE", "scripts/desktop/launch.mjs", "scripts/desktop/runtime.mjs", "app/memory-plan.mjs", "app/benchmark-comparison.mjs"])
    copy(path);
  copy("agent", (path) => path === "agent" || path === "agent/routes" || path.endsWith(".mjs"));
  for (const path of ["dist/client", "dist/server"]) copy(path, (source) => basename(source) !== ".DS_Store");
  for (const dependency of ["vinext", "react", "react-dom", "scheduler"]) {
    copy(`node_modules/${dependency}`, (path) => !path.endsWith(".d.ts") && basename(path) !== "node_modules");
  }
  writeFileSync(join(resources, "package.json"), JSON.stringify({ type: "module", private: true, version }));
  buildUpdate({ resources, output, staging, version, run });
}

function buildMac() {
  const app = join(staging, "Orbit.app");
  const bin = join(app, "Contents/MacOS");
  const resources = join(app, "Contents/Resources");
  installRuntime(bin, resources);
  installApp(resources);
  writeFileSync(join(app, "Contents/Info.plist"), readFileSync("scripts/desktop/Info.plist", "utf8").replaceAll("VERSION", version));
  const plugin = join(app, "Contents/PlugIns/Orbit Session.appex/Contents");
  mkdirSync(join(plugin, "MacOS"), { recursive: true });
  const plist = join(plugin, "Info.plist");
  cpSync("mac-widget/Native/Widget.plist", plist);
  for (const [field, value] of Object.entries({
    CFBundleIdentifier: "local.orbit.command-center.session",
    CFBundleVersion: version,
    CFBundleShortVersionString: version,
  }))
    run("plutil", ["-replace", field, "-string", value, plist]);

  const flags = ["-O", "-D", "ORBIT_DESKTOP", "-target", `${arch === "x64" ? "x86_64" : "arm64"}-apple-macosx14.0`];
  const shared = ["Sources/Telemetry.swift", "Sources/SessionFace.swift", "Native/Session.swift"].map((file) => resolve("mac-widget", file));
  run("swiftc", [
    ...flags,
    "-application-extension",
    ...shared,
    resolve("mac-widget/Native/Widget.swift"),
    "-o",
    join(plugin, "MacOS/OrbitSession"),
    "-Xlinker",
    "-e",
    "-Xlinker",
    "_NSExtensionMain",
  ]);
  run("swiftc", [
    ...flags,
    ...shared,
    resolve("mac-widget/Sources/AppearanceControls.swift"),
    resolve("mac-widget/Sources/OrbitPanel.swift"),
    resolve("mac-widget/Native/Host.swift"),
    resolve("scripts/desktop/Dashboard.swift"),
    resolve("scripts/desktop/Orbit.swift"),
    "-o",
    join(bin, "Orbit"),
  ]);
  mkdirSync(join(staging, "Orbit.iconset"));
  for (const base of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const size = String(base * scale);
      const file = `Orbit.iconset/icon_${base}x${base}${scale === 2 ? "@2x" : ""}.png`;
      run("sips", ["-s", "format", "png", "-z", size, size, resolve("public/favicon.svg"), "--out", file]);
    }
  }
  run("iconutil", ["-c", "icns", "Orbit.iconset", "-o", join(resources, "Orbit.icns")]);
  const pkg = macInstaller({ app, bin, staging, version, arch, run });
  renameSync(pkg, join(output, basename(pkg)));
  const zip = `Orbit-macOS-${arch}.zip`;
  run("ditto", ["-c", "-k", "--keepParent", app, zip]);
  renameSync(join(staging, zip), join(output, zip));
  const destination = join(output, "Orbit.app");
  if (existsSync(destination)) renameSync(destination, join(staging, "previous.app"));
  renameSync(app, destination);
  console.log(`Open ${destination}\nArchive: ${join(output, zip)}`);
}

function buildLinux() {
  const data = join(staging, "data");
  const resources = join(data, "opt/orbit");
  installRuntime(resources, resources);
  installApp(resources);
  cpSync("scripts/desktop/orbit.desktop", join(data, "usr/share/applications/orbit.desktop"));
  cpSync("public/favicon.svg", join(data, "usr/share/icons/hicolor/scalable/apps/orbit.svg"));
  const control = join(staging, "control");
  mkdirSync(control);
  writeFileSync(
    join(control, "control"),
    `Package: orbit-ai-command-center
Version: ${version}
Section: utils
Priority: optional
Architecture: ${arch === "x64" ? "amd64" : "arm64"}
Maintainer: Orbit contributors <orbit@localhost>
Depends: libc6 (>= 2.28), libstdc++6, libgomp1, xdg-utils
Description: Orbit local AI command center
`,
  );
  writeFileSync(join(staging, "debian-binary"), "2.0\n");
  const owner = process.platform === "darwin" ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"] : ["--owner=0", "--group=0"];
  for (const part of ["control", "data"]) {
    run("tar", ["--format", process.platform === "darwin" ? "gnutar" : "gnu", ...owner, "-czf", `${part}.tar.gz`, "-C", part, "."]);
  }
  const deb = `Orbit-${target}.deb`;
  // Debian expects three ordinary ar members. Apple's ar injects a Mach-O symbol table.
  const file = join(staging, deb);
  writeFileSync(file, "!<arch>\n");
  for (const name of ["debian-binary", "control.tar.gz", "data.tar.gz"]) {
    const data = readFileSync(join(staging, name));
    const fields = [name, "0", "0", "0", "100644", String(data.length)];
    const widths = [16, 12, 6, 6, 8, 10];
    appendFileSync(file, fields.map((field, index) => field.padEnd(widths[index])).join("") + "`\n");
    appendFileSync(file, data);
    if (data.length % 2) appendFileSync(file, "\n");
  }
  renameSync(file, join(output, deb));
  console.log(`Installer: ${join(output, deb)}`);
}

try {
  if (platform === "darwin") buildMac();
  else buildLinux();
} finally {
  rmSync(staging, { recursive: true, force: true });
}
