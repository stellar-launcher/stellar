// Stellar's first start with a stand-in backend, for scripts/check-buttons.mjs. ?games=0 finds nothing.
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { game } from "../unit/fixtures";

const q = new URLSearchParams(location.search);
const art = (hue: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="hsl(${hue} 60% 40%)"/></svg>`)}`;
const all = Array.from({ length: Number(q.get("games") ?? 14) }, (_, i) => game({ title: `Test game ${i + 1}`, coverUrl: art(i * 25), heroUrl: art(i * 25), addedAt: i }));
let found = 0;
let scan: Record<string, unknown> = { running: false, phase: "", platform: null, done: 0, total: 0, found: 0, added: 0, removed: 0, errors: [], startedAt: null, finishedAt: null };

async function look() {
  const startedAt = Date.now();
  for (let done = 0; done <= 2; done++) {
    found = Math.round((all.length * done) / 2);
    scan = { ...scan, running: done < 2, phase: "Scanning", platform: done < 2 ? "steam" : null, done, total: 2, found, startedAt, finishedAt: done < 2 ? null : Date.now() };
    await emit("stellar://scan-progress", scan);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const LISTS = new Set("get_running_games get_running_since get_platform_status find_duplicates gta_running gta_check_updates gta_health gta_history gta_mods store_deals store_for_you store_list update_history wishlist_list".split(" "));
mockWindows("main");
mockIPC(
  (cmd, args) => {
    if (cmd === "list_games") return all.slice(0, found);
    if (cmd === "get_settings") return { onboardingDone: false };
    if (cmd === "get_scan_progress") return scan;
    if (cmd === "start_scan") return void look();
    if (cmd.startsWith("cache_")) return (args as { url?: string }).url ?? null;
    return cmd.startsWith("list_") || LISTS.has(cmd) ? [] : null;
  },
  { shouldMockEvents: true },
);
(window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string } }).__TAURI_INTERNALS__.convertFileSrc = (p) => p;

await import("@/main");
