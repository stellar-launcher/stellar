import { attempt } from "@/utils/attempt";
import { useContext, useEffect, useState, type ReactNode, useLayoutEffect, useRef } from "react";
import { Fold } from "@/components/ui/Fold";
import { ColorPicker } from "@/components/ui/ColorPicker";
import { Select as Dropdown } from "@/components/ui/Select";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings as Cog, Palette, Library, ChartColumn, Bell, Accessibility, ShieldCheck, Wrench, Search, ExternalLink, FolderOpen, ChevronLeft, ChevronRight, GithubLogo, Update } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useSettings, useSetting, ALL_PLATFORMS, DEFAULT_NAV, COVER_MAX, COVER_MIN, type Settings } from "@/stores/settings";
import { platformName, PLATFORMS } from "@/utils/platforms";
import { useUi } from "@/stores/ui";
import { qk } from "@/hooks/useData";
import { NAV } from "@/app/nav";
import { SettingRow, SettingSwitch, SettingsSearch, matchesSearch } from "@/components/ui/SettingRow";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Segmented, Slider, Switch } from "@/components/ui/Controls";
import { PlatformLogo } from "@/components/game/PlatformLogo";
import { LookSetting } from "@/components/appearance/LookPicker";
import { SidebarEditor } from "@/components/appearance/SidebarEditor";
import { clearImageMemo } from "@/components/game/CachedImage";
import { formatBytes, formatDate } from "@/utils/format";
import { UpdateSky } from "@/components/UpdateSky";
import type { NotificationCategory } from "@/types";

/** Where Stellar's code lives. */
const REPO = "https://github.com/stellar-launcher/stellar";

const SECTIONS = [
  { id: "general", label: "General", icon: Cog },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "library", label: "Library", icon: Library },
  { id: "analytics", label: "Analytics", icon: ChartColumn },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "accessibility", label: "Accessibility", icon: Accessibility },
  { id: "privacy", label: "Privacy", icon: ShieldCheck },
  { id: "updates", label: "Updates", icon: Update },
  { id: "advanced", label: "Advanced", icon: Wrench },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

const SECTION_BODY: Record<SectionId, () => ReactNode> = {
  general: General,
  appearance: Appearance,
  library: LibrarySection,
  analytics: AnalyticsSection,
  notifications: Notifications,
  accessibility: AccessibilitySection,
  privacy: Privacy,
  updates: Updates,
  advanced: Advanced,
};

/** Where the highlight in the section list last sat, so it glides from there the next time. */
let navSpot: { x: number; y: number; w: number; h: number } | null = null;

export function SettingsPage() {
  const { section } = useParams();
  const active: SectionId = (SECTIONS.find((s) => s.id === section)?.id ?? "general") as SectionId;
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const shown = query ? SECTIONS : SECTIONS.filter((s) => s.id === active);

  // One highlight for the whole section list that glides to the chosen section.
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const set = (m: NonNullable<typeof navSpot>) => {
      for (const [k, v] of Object.entries(m)) nav.style.setProperty(`--gl-${k}`, `${v}px`);
    };
    const measure = () => {
      const a = nav.querySelector<HTMLElement>('[aria-current="page"]');
      return a ? { x: a.offsetLeft, y: a.offsetTop, w: a.offsetWidth, h: a.offsetHeight } : null;
    };
    const jump = (m: NonNullable<typeof navSpot>) => {
      nav.dataset.glInstant = "";
      set(m);
      void nav.offsetWidth;
      delete nav.dataset.glInstant;
    };
    const to = measure();
    nav.style.setProperty("--gl-o", to ? "1" : "0");
    if (to) {
      // Start where it was (or right on the section the first time), then glide.
      jump(navSpot ?? to);
      set(to);
      navSpot = to;
    }
    // The report an observer makes when it starts watching isn't a change of size.
    let started = false;
    const ro = new ResizeObserver(() => {
      if (!started) return void (started = true);
      const m = measure();
      if (!m) return;
      jump(m);
      navSpot = m;
    });
    ro.observe(nav);
    return () => ro.disconnect();
  }, [active, query]);

  // Another section opens at its top, with the section list staying exactly where it is.
  const wrapRef = useRef<HTMLDivElement>(null);
  const opened = useRef(active);
  useLayoutEffect(() => {
    if (opened.current === active) return;
    opened.current = active;
    const main = document.getElementById("main");
    const wrap = wrapRef.current;
    if (!main || !wrap) return;
    const top = wrap.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
    if (main.scrollTop > top) main.scrollTop = top;
  }, [active]);

  return (
    <div className="page page--settings" data-section={query ? undefined : active}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
        </div>
        <div className="search settings__search">
          <Search size={15} aria-hidden="true" />
          <input className="input" type="search" placeholder="Search settings" aria-label="Search settings" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <div className="settings" data-searching={query ? "true" : undefined} ref={wrapRef}>
        <nav className="settings__nav" aria-label="Settings sections" ref={navRef}>
          {SECTIONS.map((s) => (
            <Link key={s.id} to={`/settings/${s.id}`} className="nav-item" aria-current={!query && s.id === active ? "page" : undefined} onClick={() => setQ("")}>
              <s.icon size={17} aria-hidden="true" />
              <span>{s.label}</span>
            </Link>
          ))}
        </nav>
        <SettingsSearch.Provider value={query}>
          <div className="vt-body">
            {shown.map((s) => {
              const Body = SECTION_BODY[s.id];
              return (
                <section key={s.id} className="settings__section" aria-labelledby={`set-${s.id}`}>
                  <h2 id={`set-${s.id}`} className="section-title">{s.label}</h2>
                  <Body />
                </section>
              );
            })}
            {query && <p className="faint settings__noresults">No settings match “{q}”.</p>}
          </div>
        </SettingsSearch.Provider>
      </div>
      <p className="settings-credit">Developed by eshrey and enzo</p>
    </div>
  );
}

/* ------------------------------------------------------------------ helpers */

function useSet() {
  return useSettings((s) => s.set);
}

function Select<K extends keyof Settings>({ k, label, options, parse }: { k: K; label: string; options: { value: string; label: string }[]; parse?: (v: string) => Settings[K] }) {
  const value = useSetting(k);
  const set = useSet();
  return (
    <Dropdown className="input" aria-label={label} value={String(value)} onChange={(e) => set(k, parse ? parse(e.target.value) : (e.target.value as Settings[K]))}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </Dropdown>
  );
}

/** Every half hour of the day as "HH:MM", with `keep` added in its place when it's another time. */
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const timesWith = (keep: string) => (HALF_HOURS.includes(keep) ? HALF_HOURS : [...HALF_HOURS, keep].sort());
/** "22:00" as this PC writes the time ("10:00 PM" or "22:00"). */
const clock = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return new Date(2024, 0, 1, h || 0, m || 0).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

function Toast(title: string, tone: "ok" | "danger" | "info" = "ok", body?: string) {
  useUi.getState().toast({ title, tone, body });
}

/* ------------------------------------------------------------------ General */

function General() {
  const autostart = useSetting("launchOnStartup");
  const background = useSetting("trackInBackground");
  const set = useSet();
  const shortcuts = useSetting("keyboardShortcuts");

  // Reflect the OS's real autostart state, which the user may have changed in Task Manager.
  useEffect(() => {
    if (!isDesktop) return;
    import("@tauri-apps/plugin-autostart")
      .then((m) => m.isEnabled())
      .then((on) => {
        // Windows starts Stellar for either switch, so only "off" says something.
        if (on) return;
        const s = useSettings.getState().s;
        if (s.launchOnStartup) set("launchOnStartup", false);
        if (s.trackInBackground) set("trackInBackground", false);
      })
      .catch(() => {});
  }, [set]);

  // Windows starts Stellar at sign in while either is on: to open its window or to track quietly.
  const startup = async (key: "launchOnStartup" | "trackInBackground", v: boolean) => {
    try {
      const m = await import("@tauri-apps/plugin-autostart");
      const other = key === "launchOnStartup" ? background : autostart;
      if (v) await m.enable();
      else if (!other) await m.disable();
      set(key, v);
    } catch (e) {
      Toast("Couldn't change startup setting", "danger", (e as Error).message ?? String(e));
    }
  };
  const toggleAutostart = (v: boolean) => startup("launchOnStartup", v);

  const pages = DEFAULT_NAV.map((id) => ({ value: NAV[id].path, label: NAV[id].label }));
  return (
    <>
      <SettingRow label="Start page">
        <Select k="startPage" label="Start page" options={pages} />
      </SettingRow>
      <SettingRow label="Default library view">
        <Select
          k="libraryView"
          label="Default library view"
          options={[
            { value: "covers", label: "Covers" },
            { value: "grid", label: "Covers with names" },
            { value: "list", label: "List" },
          ]}
        />
      </SettingRow>
      <h3 className="subsection-title">Starting and closing</h3>
      <SettingRow label="Keep tracking when Stellar is closed" desc="Starts quietly with Windows so your play time and stats keep counting" keywords="background playtime screen time autostart">
        <Switch checked={background} onChange={(v) => startup("trackInBackground", v)} label="Keep tracking when Stellar is closed" disabled={!isDesktop} />
      </SettingRow>
      <SettingRow label="Open Stellar when Windows starts" keywords="autostart boot login launch">
        <Switch checked={autostart} onChange={toggleAutostart} label="Open Stellar when Windows starts" disabled={!isDesktop} />
      </SettingRow>
      <SettingSwitch k="startMinimized" label="Start in the tray" disabled={!autostart} />
      <SettingSwitch k="minimizeToTray" label="Minimise to the tray" />
      {/* Keeping track in the background already closes to the tray, so this only shows without it */}
      <Fold open={!background}>
        <SettingSwitch k="closeToTray" label="Close to the tray" desc="Closing the window keeps Stellar running in the tray" />
      </Fold>
      <SettingSwitch k="confirmExit" label="Ask before quitting" keywords="exit close confirm" />
      <h3 className="subsection-title">Controls</h3>
      <SettingSwitch k="controllerNav" label="Controller navigation" desc="A selects, B goes back, the bumpers switch tabs and Start plays" />
      <SettingSwitch k="keyboardShortcuts" label="Keyboard shortcuts" />
      <Fold open={shortcuts}>
        <SettingRow label="Shortcut reference" keywords="keys hotkeys ctrl" stack>
          <dl className="shortcut-grid">
            {(
              [
                ["Ctrl+K or /", "Search"],
                ["Ctrl+1 to 9", "Sidebar pages"],
                ["Ctrl+,", "Settings"],
                [
                  <>
                    Alt+<ChevronLeft size={12} /> and <ChevronRight size={12} />
                  </>,
                  "Back and forward",
                ],
                ["F5", "Rescan library"],
                ["Esc", "Close dialogs"],
              ] as [ReactNode, string][]
            ).map(([k, v]) => (
              <div key={v}>
                <dt>{v}</dt>
                <dd>
                  <kbd>{k}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </SettingRow>
      </Fold>
      <h3 className="subsection-title">Help</h3>
      <SettingRow label="Welcome screen" keywords="intro onboarding first start tour setup">
        <button className="btn btn--sm" onClick={() => set("onboardingDone", false)}>
          Show it again
        </button>
      </SettingRow>
    </>
  );
}

/* ------------------------------------------------------------------ Appearance */

const ACCENTS = [
  { value: "#e5e5e5", label: "Graphite (default)" },
  { value: "#3b82f6", label: "Blue" },
  { value: "#14b8a6", label: "Teal" },
  { value: "#22c55e", label: "Green" },
  { value: "#f59e0b", label: "Amber" },
  { value: "#ef4444", label: "Red" },
];

function Appearance() {
  const set = useSet();
  const theme = useSetting("theme");
  const accent = useSetting("accent");
  const density = useSetting("density");
  const uiScale = useSetting("uiScale");
  const coverSize = useSetting("coverSize");
  return (
    <>
      <SettingRow label="Look" keywords="cinematic classic layout style mode banners full screen fullscreen tv sidebar" stack>
        <LookSetting className="looks--settings" />
      </SettingRow>
      <SettingRow label="Theme" keywords="dark light mode">
        <Segmented
          label="Theme"
          value={theme}
          onChange={(v) => set("theme", v)}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
            { value: "system", label: "System" },
          ]}
        />
      </SettingRow>
      <SettingRow label="Accent colour" keywords="color">
        <div role="radiogroup" aria-label="Accent colour" style={{ display: "flex", gap: 6 }}>
          {ACCENTS.map((a) => (
            <button
              key={a.value}
              role="radio"
              aria-checked={accent.toLowerCase() === a.value}
              aria-label={a.label}
              data-tip={a.label}
              className="swatch"
              style={{ background: a.value }}
              onClick={() => set("accent", a.value)}
            />
          ))}
          {/* Our own picker: while dragging only the look changes; the colour is kept once let go. */}
          <ColorPicker
            label="Custom accent colour"
            value={accent}
            checked={!ACCENTS.some((a) => a.value === accent.toLowerCase())}
            onPreview={(hex) => document.documentElement.style.setProperty("--accent", hex)}
            onChange={(hex) => set("accent", hex)}
          />
        </div>
      </SettingRow>
      <SettingRow label="Density" keywords="compact spacing">
        <Segmented
          label="Density"
          value={density}
          onChange={(v) => set("density", v)}
          options={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact", label: "Compact" },
          ]}
        />
      </SettingRow>
      <SettingRow label="Interface scale" desc={`${Math.round(uiScale * 100)}%`} keywords="zoom size">
        <Slider min={0.85} max={1.25} step={0.05} value={uiScale} label="Interface scale" format={(v) => `${Math.round(v * 100)}%`} commitOnRelease onChange={(v) => set("uiScale", v)} />
      </SettingRow>
      <SettingRow label="Cover size" desc={`${coverSize}px`} keywords="tile artwork grid">
        <Slider min={COVER_MIN} max={COVER_MAX} step={1} value={coverSize} label="Cover size" format={(v) => `${v}px`} commitOnRelease onChange={(v) => set("coverSize", v)} />
      </SettingRow>
      <SettingSwitch k="showGreeting" label="Greeting on Home" keywords="date welcome good morning afternoon" />
      <SettingRow label="Home widgets" keywords="dashboard customise show hide resize reorder">
        <Link className="btn btn--sm" to="/home?customise=1">Customise Home</Link>
      </SettingRow>
      <SettingSwitch k="sidebarVersion" label="Version in the sidebar" keywords="number release about" />
      <SettingSwitch k="sidebarProfile" label="Your Windows account in the sidebar" desc="Its picture and name only read on this PC" keywords="profile user avatar name picture" />
      <SettingRow label="Sidebar" keywords="navigation menu customise hide reorder order move" stack>
        <SidebarEditor />
      </SettingRow>
    </>
  );
}

/* ------------------------------------------------------------------ Library */

function LibrarySection() {
  const set = useSet();
  const qc = useQueryClient();
  const enabled = useSetting("enabledPlatforms");
  const minutes = useSetting("backgroundScanMinutes");
  const scan = useUi((s) => s.scan);
  const status = useQuery({ queryKey: qk.platforms, queryFn: api.platformStatus, enabled: isDesktop });
  const byPlatform = new Map((status.data ?? []).map((p) => [p.platform, p]));
  return (
    <>
      <SettingRow label="Scan library now" desc={scan?.running ? (scan.platform ? `Looking in ${platformName(scan.platform)}` : "Starting") : scan?.finishedAt ? `Last scan ${formatDate(scan.finishedAt)}` : "Finds games in all your launchers"} keywords="rescan detect refresh">
        {scan?.running ? (
          <button className="btn btn--sm" onClick={() => api.cancelScan()}>Cancel</button>
        ) : (
          <button className="btn btn--sm btn--primary" disabled={!isDesktop} onClick={() => attempt(api.startScan()).then(() => qc.invalidateQueries({ queryKey: qk.platforms }))}>Scan now</button>
        )}
      </SettingRow>
      <SettingSwitch k="scanOnStartup" label="Scan at startup" />
      <SettingRow label="Rescan in the background" keywords="interval automatic">
        <Dropdown className="input" aria-label="Background rescan interval" value={minutes} onChange={(e) => set("backgroundScanMinutes", Number(e.target.value))}>
          <option value={0}>Off</option>
          <option value={15}>Every 15 minutes</option>
          <option value={30}>Every 30 minutes</option>
          <option value={60}>Every hour</option>
          <option value={240}>Every 4 hours</option>
        </Dropdown>
      </SettingRow>
      <SettingSwitch k="fetchArtwork" label="Artwork and details" desc="Only game names are sent" keywords="covers trailers online fetch" />
      <SettingRow label="Duplicate games" keywords="merge find">
        <Link className="btn btn--sm" to="/library?duplicates=1">Review duplicates</Link>
      </SettingRow>
      <h3 className="subsection-title">Platforms</h3>
      <SettingsSearchOnly keywords="platforms steam epic xbox gog ea ubisoft battle.net riot launcher">
        <ul className="platform-grid" aria-label="Platform detection status">
          {ALL_PLATFORMS.map((p) => {
            const st = byPlatform.get(p);
            const on = enabled.includes(p);
            const name = PLATFORMS[p]?.name ?? p;
            const count = st?.gameCount ?? 0;
            return (
              <li key={p} className={`platform-tile ${st?.detected ? "is-found" : ""}`} data-tip={[st?.note, st?.clientPath].filter(Boolean).join("\n") || undefined}>
                <span className="platform-tile__logo" aria-hidden="true">
                  <PlatformLogo platform={p} size={18} />
                </span>
                <span className="platform-tile__text">
                  <strong>{name}</strong>
                  <span>{status.isLoading ? "Checking" : st?.detected ? `${count} game${count === 1 ? "" : "s"}` : "Not found"}</span>
                </span>
                <Switch label={`Show ${name} games`} checked={on} onChange={(v) => set("enabledPlatforms", v ? [...enabled, p] : enabled.filter((x) => x !== p))} />
              </li>
            );
          })}
        </ul>
      </SettingsSearchOnly>
    </>
  );
}

/** Renders children only when not searching, or when the search matches the given keywords. */
function SettingsSearchOnly({ keywords, children }: { keywords: string; children: ReactNode }) {
  return (
    <SettingsSearch.Consumer>
      {(q) => (!q || matchesSearch(q, keywords) ? children : null)}
    </SettingsSearch.Consumer>
  );
}

/* ------------------------------------------------------------------ Analytics */

function AnalyticsSection() {
  const set = useSet();
  const qc = useQueryClient();
  const retention = useSetting("retentionDays");
  const [clear, setClear] = useState(false);
  // A shorter time than now deletes older sessions for good: asked first, like Clear history.
  const [shorter, setShorter] = useState<number | null>(null);
  const pick = (days: number) => (days !== 0 && (retention === 0 || days < retention) ? setShorter(days) : set("retentionDays", days));
  const label = (d: number) => (d === 90 ? "90 days" : d === 180 ? "6 months" : d === 365 ? "1 year" : "2 years");
  return (
    <>
      <SettingSwitch k="trackPlaytime" label="Track playtime" desc="Stays on this PC" keywords="sessions monitor" />
      <SettingSwitch k="showImportedPlaytime" label="Show Steam playtime" keywords="imported" />
      <SettingRow label="Keep play sessions for" keywords="retention history">
        <Dropdown className="input" aria-label="Session retention" value={retention} onChange={(e) => pick(Number(e.target.value))}>
          <option value={0}>Forever</option>
          <option value={90}>90 days</option>
          <option value={180}>6 months</option>
          <option value={365}>1 year</option>
          <option value={730}>2 years</option>
        </Dropdown>
      </SettingRow>
      <SettingRow label="Clear play history" keywords="delete sessions reset">
        <button className="btn btn--sm btn--danger" disabled={!isDesktop} onClick={() => setClear(true)}>Clear history</button>
      </SettingRow>
      <ConfirmDialog
        open={shorter !== null}
        title={`Keep only the last ${shorter ? label(shorter) : ""}?`}
        description="Older sessions are deleted for good and choosing a longer time later won't bring them back"
        confirmLabel="Delete older sessions"
        danger
        onCancel={() => setShorter(null)}
        onConfirm={async () => {
          const d = shorter!;
          setShorter(null);
          set("retentionDays", d);
          await qc.invalidateQueries();
        }}
      />
      <ConfirmDialog
        open={clear}
        title="Clear all play history?"
        description="Every tracked and manual session is deleted for good"
        confirmLabel="Clear history"
        danger
        onCancel={() => setClear(false)}
        onConfirm={async () => {
          setClear(false);
          await api.clearSessions();
          await qc.invalidateQueries();
          Toast("Play history cleared");
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ Notifications */

const CATEGORY_LABEL: Record<NotificationCategory, string> = {
  newGames: "New games detected",
  wishlist: "Wishlist price drops",
  scan: "Scan results and problems",
  launch: "Launch problems",
  appUpdates: "Stellar updates",
  system: "System messages",
};

function Notifications() {
  const set = useSet();
  const on = useSetting("notificationsEnabled");
  const native = useSetting("nativeNotifications");
  const cats = useSetting("notifyCategories");
  const quiet = useSetting("quietHoursEnabled");
  const start = useSetting("quietHoursStart");
  const end = useSetting("quietHoursEnd");
  const retention = useSetting("notificationRetentionDays");
  return (
    <>
      <SettingSwitch k="notificationsEnabled" label="Notifications" />
      <SettingSwitch k="nativeNotifications" label="Windows notifications" disabled={!on} keywords="toast desktop" />
      <SettingSwitch k="notificationSound" label="Play a sound" desc={on && !native ? "Plays with Windows notifications" : undefined} disabled={!on || !native} />
      <h3 className="subsection-title">Categories</h3>
      {(Object.keys(CATEGORY_LABEL) as NotificationCategory[]).map((c) => (
        <SettingRow key={c} label={CATEGORY_LABEL[c]} keywords="notification category">
          <Switch label={CATEGORY_LABEL[c]} checked={cats[c]} disabled={!on} onChange={(v) => set("notifyCategories", { ...cats, [c]: v })} />
        </SettingRow>
      ))}
      <SettingSwitch k="quietHoursEnabled" label="Quiet hours" desc="No pop ups or sounds" keywords="do not disturb" disabled={!on} />
      <Fold open={quiet}>
        <SettingRow label="Quiet from" keywords="quiet hours time window">
          <Dropdown className="input" aria-label="Quiet hours start" value={start} onChange={(e) => set("quietHoursStart", e.target.value)}>
            {timesWith(start).map((t) => <option key={t} value={t}>{clock(t)}</option>)}
          </Dropdown>
          <span className="faint">to</span>
          <Dropdown className="input" aria-label="Quiet hours end" value={end} onChange={(e) => set("quietHoursEnd", e.target.value)}>
            {timesWith(end).map((t) => <option key={t} value={t}>{clock(t)}</option>)}
          </Dropdown>
        </SettingRow>
      </Fold>
      <SettingRow label="Keep notifications for" keywords="retention">
        <Dropdown className="input" aria-label="Notification retention" value={retention} onChange={(e) => set("notificationRetentionDays", Number(e.target.value))}>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
          <option value={0}>Forever</option>
        </Dropdown>
      </SettingRow>
      <SettingRow label="Send a test notification" keywords="try preview">
        <button
          className="btn btn--sm"
          disabled={!isDesktop || !on}
          onClick={() =>
            !cats.system
              ? Toast("System messages are off", "info", "Turn them on above to see the test")
              : api.pushNotification("system", "Test notification", "Notifications are working", "/settings/notifications").catch((e) => Toast((e as Error).message, "danger"))
          }
        >
          Send test
        </button>
      </SettingRow>
    </>
  );
}

/* ------------------------------------------------------------------ Accessibility */

function AccessibilitySection() {
  const set = useSet();
  const motion = useSetting("reducedMotion");
  const font = useSetting("fontScale");
  return (
    <>
      <SettingRow label="Text size" desc={`${Math.round(font * 100)}%`} keywords="font zoom larger">
        <Slider min={0.9} max={1.4} step={0.05} value={font} label="Text size" format={(v) => `${Math.round(v * 100)}%`} commitOnRelease onChange={(v) => set("fontScale", v)} />
      </SettingRow>
      <SettingRow label="Reduce motion" keywords="animation">
        <Segmented
          label="Reduce motion"
          value={motion}
          onChange={(v) => set("reducedMotion", v)}
          options={[
            { value: "system", label: "Use Windows setting" },
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
        />
      </SettingRow>
      <SettingSwitch k="highContrast" label="High contrast" />
      <SettingSwitch k="strongFocus" label="Bigger focus outline" keywords="keyboard outline prominent indicator" />
    </>
  );
}

/* ------------------------------------------------------------------ Privacy & data */

function Privacy() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const reset = useSettings((s) => s.reset);
  const [confirm, setConfirm] = useState<null | "restore" | "delete">(null);
  const [restorePath, setRestorePath] = useState<string | null>(null);

  const pickSave = async (name: string, ext: string) => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    return save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  };
  const stamp = new Date().toISOString().slice(0, 10);
  const storeOn = useSetting("storeEnabled");

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Everything stays on this PC with no account and no tracking <Link to="/legal/privacy">Privacy policy</Link>
      </p>
      <SettingSwitch k="fetchArtwork" label="Artwork and details" desc="Only game names are sent" keywords="network metadata fetch" />
      <SettingSwitch k="storeEnabled" label="Store and prices" keywords="network wishlist cheapshark deals" />
      <SettingSwitch
        k="recommendations"
        label="Picked for you"
        disabled={!storeOn}
        desc={storeOn ? "Only genre names are sent" : "Needs Store and prices"}
        keywords="recommendations suggestions similar for you"
      />
      <SettingSwitch k="updateChecks" label="Check for updates" keywords="network stellar" />
      <SettingSwitch k="discordPresence" label="Show what you play on Discord" keywords="rich presence activity status social friends" />
      <h3 className="subsection-title">Your data</h3>
      <SettingRow label="Export your data" keywords="download portability gdpr json">
        <button
          className="btn btn--sm"
          disabled={!isDesktop}
          onClick={async () => {
            const p = await pickSave(`stellar-export-${stamp}.json`, "json");
            if (!p) return;
            api.exportData(p).then(() => Toast("Data exported"), (e) => Toast((e as Error).message, "danger"));
          }}
        >
          Export
        </button>
      </SettingRow>
      <SettingRow label="Back up" keywords="backup save database">
        <button
          className="btn btn--sm"
          disabled={!isDesktop}
          onClick={async () => {
            const p = await pickSave(`stellar-backup-${stamp}.db`, "db");
            if (!p) return;
            api.backupDatabase(p).then(() => Toast("Backup saved"), (e) => Toast((e as Error).message, "danger"));
          }}
        >
          Back up
        </button>
      </SettingRow>
      <SettingRow label="Restore a backup" keywords="import load">
        <button
          className="btn btn--sm"
          disabled={!isDesktop}
          onClick={async () => {
            const { open } = await import("@tauri-apps/plugin-dialog");
            const p = await open({ multiple: false, filters: [{ name: "Stellar backup", extensions: ["db"] }] });
            if (typeof p === "string") {
              setRestorePath(p);
              setConfirm("restore");
            }
          }}
        >
          Restore
        </button>
      </SettingRow>
      <SettingRow label="Delete all data" desc="Your games and your GTA VI builds and saves stay" keywords="erase wipe reset remove stellar">
        <button className="btn btn--sm btn--danger" disabled={!isDesktop} onClick={() => setConfirm("delete")}>Delete all data</button>
      </SettingRow>
      <ConfirmDialog
        open={confirm === "restore"}
        title="Restore this backup?"
        description={`Your current Stellar data is replaced with ${restorePath ?? "the backup"} and games you play right now start a new session`}
        confirmLabel="Restore"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setConfirm(null);
          try {
            await api.restoreDatabase(restorePath!);
            await useSettings.getState().load();
            await qc.invalidateQueries();
            Toast("Backup restored");
          } catch (e) {
            Toast((e as Error).message, "danger");
          }
        }}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        title="Delete all Stellar data?"
        description="Your library, play history and settings are deleted for good but your games and your GTA VI builds and saves stay"
        confirmLabel="Delete everything"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setConfirm(null);
          try {
            await api.deleteAllData();
            await reset(true);
            clearImageMemo();
            await qc.invalidateQueries();
            nav("/home");
          } catch (e) {
            Toast((e as Error).message, "danger");
          }
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ Updates */

function Updates() {
  const set = useSet();
  const channel = useSetting("updateChannel");
  const checksOn = useSetting("updateChecks");
  const query = useContext(SettingsSearch);
  const nav = useNavigate();
  return (
    <div className="updates">
      {/* The search shows rows only, so what the sky does is a row there. */}
      {query ? (
        <SettingRow label="Check for updates" keywords="upgrade new version current about">
          <button className="btn btn--sm" onClick={() => nav("/settings/updates")}>Open Updates</button>
        </SettingRow>
      ) : (
        <UpdateSky />
      )}
      <div className="updates__rows">
        <SettingRow label="Update channel" desc="Beta gets new things first" keywords="beta stable">
          <Segmented label="Update channel" value={channel} onChange={(v) => set("updateChannel", v)} options={[{ value: "stable", label: "Stable" }, { value: "beta", label: "Beta" }]} />
        </SettingRow>
        <SettingSwitch k="autoInstallUpdates" label="Install updates automatically" disabled={!checksOn} />
      </div>
      {!query && (
        <button type="button" className="updates__git" data-ctx="link" data-ctx-url={REPO} onClick={() => void api.openExternal(REPO)}>
          <GithubLogo size={34} aria-hidden="true" />
          <span className="updates__git-text">
            <span className="updates__git-title">Stellar is open source</span>
            <span className="updates__git-line">See the code and what changed in every version</span>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Advanced */

function Advanced() {
  const reset = useSettings((s) => s.reset);
  const info = useQuery({ queryKey: qk.appInfo, queryFn: api.appInfo, enabled: isDesktop });
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <SettingSwitch k="developerMode" label="Developer details" keywords="debug ids uri" />
      <SettingRow label="Data folder" desc={info.data?.dataDir ?? "—"} keywords="location path database">
        <button className="btn btn--sm" disabled={!info.data} onClick={() => attempt(api.openPath(info.data!.dataDir))}><FolderOpen size={14} /> Open</button>
      </SettingRow>
      <SettingRow label="Artwork cache" desc={info.data ? formatBytes(info.data.cacheSizeBytes) : "—"} keywords="images clear storage">
        <button
          className="btn btn--sm"
          disabled={!isDesktop}
          onClick={() =>
            api.clearCache().then(
              () => {
                clearImageMemo();
                info.refetch();
                Toast("Artwork cache cleared", "ok", "Artwork downloads again as you browse");
              },
              (e) => Toast((e as Error).message, "danger"),
            )
          }
        >
          Clear cache
        </button>
      </SettingRow>
      <SettingRow label="Logs and diagnostics" keywords="support troubleshoot bug">
        <Link className="btn btn--sm" to="/support"><ExternalLink size={14} /> Support</Link>
      </SettingRow>
      <SettingRow label="Reset settings" desc="Your library stays" keywords="defaults all">
        <button className="btn btn--sm btn--danger" onClick={() => setConfirm(true)}>Reset settings</button>
      </SettingRow>
      <ConfirmDialog
        open={confirm}
        title="Reset all settings?"
        description="Your library, play history and collections stay but your saved library views go too"
        confirmLabel="Reset"
        danger
        onCancel={() => setConfirm(false)}
        onConfirm={async () => {
          setConfirm(false);
          await attempt(reset(), "Settings reset");
        }}
      />
    </>
  );
}
