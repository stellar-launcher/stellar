// Writes THIRD_PARTY_NOTICES.txt: every package that ends up in Stellar, with its licence text (`npm run notices`).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const found = new Map();

function add(name, version, licence, dir, home) {
  const texts = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^(licen[cs]e|copying|notice|unlicense|copyright)([-._].*)?$/i.test(f))
        .sort()
        .map((f) => join(dir, f))
        .filter((f) => !/\.(rs|js|ts|json)$/i.test(f))
        .flatMap((f) => {
          try {
            return [readFileSync(f, "utf8").replace(/\r\n/g, "\n").trim()];
          } catch {
            return [];
          }
        })
    : [];
  found.set(`${name} ${version}`, { licence: licence || "see its text", texts: [...new Set(texts)], home });
}

// npm packages that are bundled into the interface, with everything they need.
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
for (const [path, p] of Object.entries(lock)) {
  if (!path || p.dev || p.optional || p.peer) continue;
  const dir = join(root, path);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  add(pkg.name, pkg.version, typeof pkg.license === "string" ? pkg.license : pkg.license?.type, dir, pkg.homepage);
}
const solar = join(root, "node_modules", "@iconify-json", "solar");
const solarPkg = JSON.parse(readFileSync(join(solar, "package.json"), "utf8"));
add("solar icons", solarPkg.version, "CC-BY-4.0, 480 Design", solar, "https://creativecommons.org/licenses/by/4.0/");

// Rust crates that are compiled into Stellar and its installer on Windows.
for (const crate of ["src-tauri", "setup"]) {
  const out = execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc", "--manifest-path", join(root, crate, "Cargo.toml")], { maxBuffer: 1 << 28, encoding: "utf8" });
  const meta = JSON.parse(out);
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const seen = new Set();
  const queue = [meta.resolve.root];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const p = packages.get(id);
    if (p.source) add(p.name, p.version, p.license, dirname(p.manifest_path), p.repository);
    // Only what's linked in: build and test tools stay out.
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) queue.push(d.pkg);
  }
}

const geist = readFileSync(join(root, "src", "assets", "fonts", "Geist-OFL.txt"), "utf8").replace(/\r\n/g, "\n").trim();
found.set("Geist and Geist Mono fonts", { licence: "OFL-1.1", texts: [geist], home: "https://vercel.com/font" });

// The same text is written once, under all the packages it belongs to.
const byText = new Map();
const bare = [];
for (const [name, p] of [...found].sort(([a], [b]) => a.localeCompare(b, "en"))) {
  const line = `${name} (${p.licence})${p.home ? ` ${p.home}` : ""}`;
  if (!p.texts.length) bare.push(line);
  for (const t of p.texts) byText.set(t, [...(byText.get(t) ?? []), line]);
}
const rule = "-".repeat(80);
const parts = [
  "Stellar contains the software below. Each part is used under its own licence, whose text follows its name.",
  ...[...byText].map(([text, names]) => `${rule}\n${names.join("\n")}\n\n${text}`),
  `${rule}\nThese packages name their licence but don't ship its text. The texts are at https://spdx.org/licenses\n\n${bare.join("\n")}`,
];
writeFileSync(join(root, "THIRD_PARTY_NOTICES.txt"), `${parts.join("\n\n")}\n`);
console.log(`${found.size} packages, ${byText.size} texts, ${bare.length} without one`);
