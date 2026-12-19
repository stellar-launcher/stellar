// Warnings and notes the user has closed in the GTA VI hub, until something new comes up.
import { useSetting, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import type { GtaHealthItem } from "@/types";

const read = () => useSettings.getState().s.gtaHidden;
const write = (list: string[]) => useSettings.getState().set("gtaHidden", list.slice(-200));

/** Key a warning is remembered by: the driver or missing items it is about, else its severity. */
export function healthKey(h: GtaHealthItem) {
  if (h.id === "driver" || h.id === "build") return `health:${h.id}:${h.title}`;
  if (h.id === "runtimes") return `health:runtimes:${h.title}:${h.detail}`;
  return `health:${h.id}:${h.status}`;
}

export function useHidden() {
  const list = useSetting("gtaHidden");
  const toast = useUi((s) => s.toast);
  return {
    list,
    has: (key: string) => list.includes(key),
    /** Puts these away, with a way back right there. */
    hide: (keys: string[], title: string) => {
      const fresh = keys.filter((k) => !read().includes(k));
      write([...read(), ...fresh]);
      toast({ title, body: "It's kept in Settings under This PC", action: { label: "Undo", run: () => write(read().filter((k) => !fresh.includes(k))) } });
    },
    show: (keys: string[]) => write(read().filter((k) => !keys.includes(k))),
  };
}
