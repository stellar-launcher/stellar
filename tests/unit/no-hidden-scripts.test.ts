import { expect, test } from "vitest";

const code = import.meta.glob<string>(["/src-tauri/src/**/*.rs", "/src-tauri/windows/*.nsh", "/setup/src/*.rs", "/src-tauri/gta_projects.json"], { query: "?raw", import: "default", eager: true });

// Antivirus programs judge Stellar by what it does and what's inside it. These are how malware usually works,
// so Stellar asks Windows directly instead (src-tauri/src/win.rs).
const NEVER = [/-EncodedCommand/i, /["']Bypass["']/i, /-WindowStyle\s+Hidden/i, /Invoke-Expression|\biex\b/i, /ping -n .*rmdir/i, /"taskkill/i, /MpPreference/i];

test("nothing Stellar ships works like malware", () => {
  const all = Object.entries(code);
  expect(all.length).toBeGreaterThan(20);
  expect(all.flatMap(([f, text]) => NEVER.filter((r) => r.test(text)).map((r) => `${f}: ${r}`))).toEqual([]);
});

test("PowerShell only ever runs a build's own script file", () => {
  // Inline commands (-Command) are for tests only, below `mod tests`.
  const inline = Object.entries(code).filter(([, text]) => /"-Command"/.test(text.split(/#\[cfg\(test\)\]\r?\nmod tests/)[0]));
  expect(inline.map(([f]) => f)).toEqual([]);
});

test("programs are ended by Windows itself", () => {
  // sysinfo's kill() runs a hidden taskkill; std's Child::kill (`child.kill()`) doesn't.
  const kills = Object.entries(code).flatMap(([f, text]) => [...text.split(/#\[cfg\(test\)\]\r?\nmod tests/)[0].matchAll(/(\w+)\.kill(_with)?\(/g)].filter((m) => m[1] !== "child").map((m) => `${f}: ${m[0]}`));
  // `stays` is a child in a test module with another name.
  expect(kills.filter((k) => !k.includes("stays.kill"))).toEqual([]);
});
