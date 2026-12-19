// What changed in a version, from CHANGELOG.md. Run it with a version to print that version's notes.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function releaseNotes(version) {
  const log = readFileSync(resolve(import.meta.dirname, "..", "CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n");
  const part = log.split(/^## /m).find((p) => p.split("\n")[0].trim().split(" ")[0] === version);
  if (!part) throw new Error(`CHANGELOG.md has nothing about ${version}`);
  return part.slice(part.indexOf("\n")).trim();
}

if (process.argv[1] === import.meta.filename) console.log(releaseNotes(process.argv[2]));
