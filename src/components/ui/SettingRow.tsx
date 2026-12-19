import { createContext, useContext, useId, type ReactNode } from "react";
import { Switch } from "./Controls";
import { useSettings, type Settings } from "@/stores/settings";

type BoolKeys = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

/** Lower-cased search query from the Settings page; rows that don't match render nothing. */
export const SettingsSearch = createContext("");

/** One setting: label on the left, control on the right. `stack` puts a wide control under the label. */
/** Other ways people write the same thing: US spellings and everyday words for what a row does. */
const ALSO: Record<string, string[]> = {
  minimize: ["minimise"],
  customize: ["customise"],
  color: ["colour"],
  favorite: ["favourite"],
  gray: ["grey"],
  center: ["centre"],
  startup: ["windows starts", "autostart", "boot"],
  exit: ["quit"],
  quit: ["quitting"],
  close: ["quitting"],
  dark: ["theme"],
  light: ["theme"],
  font: ["text size"],
};

/** Whether every word searched for is in `hay` (or a way of writing it is). */
export function matchesSearch(q: string, hay: string) {
  const h = hay.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => h.includes(w) || Object.entries(ALSO).some(([k, alts]) => k.startsWith(w) && w.length >= 3 && alts.some((a) => h.includes(a))));
}

export function SettingRow({ label, desc, children, id, keywords, stack }: { label: string; desc?: ReactNode; children: ReactNode; id?: string; keywords?: string; stack?: boolean }) {
  const auto = useId();
  const q = useContext(SettingsSearch);
  if (q && !matchesSearch(q, `${label} ${typeof desc === "string" ? desc : ""} ${keywords ?? ""}`)) return null;
  const labelId = id ?? auto;
  return (
    <div className={stack ? "setting setting--stack" : "setting"} role="group" aria-labelledby={labelId}>
      <div className="setting__text">
        <div className="setting__label" id={labelId}>
          {label}
        </div>
        {desc && <div className="setting__desc">{desc}</div>}
      </div>
      <div className="setting__control">{children}</div>
    </div>
  );
}

/** A boolean setting bound directly to the settings store. */
export function SettingSwitch({
  k,
  label,
  desc,
  onChange,
  disabled,
  keywords,
}: {
  k: BoolKeys;
  keywords?: string;
  label: string;
  desc?: ReactNode;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
}) {
  const value = useSettings((s) => s.s[k]) as boolean;
  const set = useSettings((s) => s.set);
  return (
    <SettingRow label={label} desc={desc} keywords={keywords}>
      <Switch
        checked={value}
        disabled={disabled}
        label={label}
        onChange={(v) => {
          set(k, v as never);
          onChange?.(v);
        }}
      />
    </SettingRow>
  );
}
