// Builds Stellar Setup (setup/), the branded installer around the NSIS one. Output: setup/dist/Stellar-Setup.exe
//   npm run app:build                    builds the app afresh, then Setup around it
//   npm run app:build -- --reuse-app     wraps the last NSIS installer in src-tauri/target
//   npm run app:build -- --installer <path to *-setup.exe>
// With the updater key in TAURI_SIGNING_PRIVATE_KEY, it also makes what the in-app updater needs (latest.json).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { releaseNotes } from "./release-notes.mjs";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const { productName, version } = conf;
const nsisDir = join(root, "src-tauri", "target", "release", "bundle", "nsis");
let installer = value("--installer") ? resolve(value("--installer")) : join(nsisDir, `${productName}_${version}_x64-setup.exe`);

function run(cmd, cmdArgs, opts = {}) {
  console.log(`> ${cmd} ${cmdArgs.join(" ")}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", cwd: root, shell: process.platform === "win32", ...opts });
  if (r.status !== 0) {
    console.error(`${cmd} failed (${r.status ?? r.error})`);
    process.exit(r.status || 1);
  }
}

const target = join(root, "setup", "target");
/** Builds setup/ and returns the program. */
function buildSetup(env) {
  run("cargo", ["build", "--release", "--manifest-path", join(root, "setup", "Cargo.toml")], { env: { ...process.env, CARGO_TARGET_DIR: target, ...env } });
  return join(target, "release", "stellar-setup.exe");
}

// The uninstall screens go inside the app's installer, which picks them up from here (src-tauri/windows/hooks.nsh).
mkdirSync(join(target, "uninstaller"), { recursive: true });
copyFileSync(buildSetup({ STELLAR_UNINSTALLER: "1" }), join(target, "uninstaller", "stellar-uninstall.exe"));

// Build the app afresh unless asked otherwise, so an old build is never wrapped by mistake.
if (!flag("--reuse-app") || !existsSync(installer)) {
  if (value("--installer")) {
    console.error(`No installer at ${installer}`);
    process.exit(1);
  }
  // Without the updater signing key, skip the updater artifacts so the build works on any PC.
  const cfg = process.env.TAURI_SIGNING_PRIVATE_KEY ? [] : ["--config", JSON.stringify(JSON.stringify({ bundle: { createUpdaterArtifacts: false } }))];
  run("npx", ["tauri", "build", ...cfg]);
  if (!existsSync(installer)) {
    console.error(`tauri build finished but ${installer} is missing`);
    process.exit(1);
  }
}

const built = buildSetup({ STELLAR_INSTALLER: installer, STELLAR_UNINSTALLER: "" });
const outDir = join(root, "setup", "dist");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${productName}-Setup.exe`);
copyFileSync(built, out);

const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
const total = statSync(out).size;
const payload = statSync(installer).size;
console.log(`\n${out}\n  total ${mb(total)}  (NSIS installer ${mb(payload)}, setup itself ${mb(total - payload)})`);

// For installed copies: the signed NSIS installer, and the manifest that points at it on GitHub.
if (process.env.TAURI_SIGNING_PRIVATE_KEY) {
  const signature = `${installer}.sig`;
  if (!existsSync(signature)) {
    console.error(`The updater key is set but ${signature} is missing`);
    process.exit(1);
  }
  const base = process.env.STELLAR_DOWNLOAD_URL ?? `https://github.com/stellar-launcher/stellar/releases/download/v${version}`;
  copyFileSync(installer, join(outDir, basename(installer)));
  const manifest = {
    version,
    notes: releaseNotes(version),
    pub_date: new Date().toISOString(),
    platforms: { "windows-x86_64": { signature: readFileSync(signature, "utf8").trim(), url: `${base}/${basename(installer)}` } },
  };
  writeFileSync(join(outDir, "latest.json"), JSON.stringify(manifest, null, 2));
  console.log(`  with ${basename(installer)} and latest.json for the updater`);
}
