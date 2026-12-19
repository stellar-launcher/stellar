// Marks from simple-icons (CC0) and Material Design Icons (@mdi/js, Apache-2.0, Xbox); trademarks belong to their owners.
import { siAmd, siBattledotnet, siEa, siEpicgames, siGogdotcom, siIntel, siNvidia, siRiotgames, siRockstargames, siSteam, siUbisoft } from "simple-icons";
import { mdiMicrosoftXbox } from "@mdi/js";
import { Desktop } from "@/components/icons";
import type { Platform } from "@/types";

const PATHS: Record<Exclude<Platform, "standalone">, string> = {
  steam: siSteam.path,
  epic: siEpicgames.path,
  xbox: mdiMicrosoftXbox,
  gog: siGogdotcom.path,
  ea: siEa.path,
  ubisoft: siUbisoft.path,
  battlenet: siBattledotnet.path,
  riot: siRiotgames.path,
};

/** The makers' marks, each cropped to its shape; `h` is their height beside text as a share of `size`. */
const GPU_MARKS: Record<string, { path: string; box: [number, number, number, number]; h: number }> = {
  nvidia: { path: siNvidia.path, box: [0, 4.063, 24, 15.874], h: 0.82 },
  amd: { path: siAmd.path, box: [0, 9.137, 24, 5.726], h: 0.6 },
  intel: { path: siIntel.path, box: [0, 7.345, 24, 9.311], h: 0.78 },
};

/** The graphics card maker's mark (simple-icons, CC0) beside a card's name; nothing for an unknown maker. */
export function GpuLogo({ vendor, size = 14, className = "" }: { vendor: string | null | undefined; size?: number; className?: string }) {
  const mark = vendor ? GPU_MARKS[vendor.toLowerCase()] : undefined;
  if (!mark) return null;
  const [x, y, w, h] = mark.box;
  const height = Math.round(size * mark.h * 10) / 10;
  return (
    <svg width={Math.round((height * w) / h * 10) / 10} height={height} viewBox={`${x} ${y} ${w} ${h}`} fill="currentColor" className={`gpu-logo ${className}`} aria-hidden="true" focusable="false">
      <path d={mark.path} />
    </svg>
  );
}

/** A maker on its own: AMD and Intel are wordmarks and take the name's place, NVIDIA's mark keeps its name. */
export function GpuMaker({ vendor, size = 14 }: { vendor: string; size?: number }) {
  const v = vendor.toLowerCase();
  if (v === "nvidia")
    return (
      <span className="gpu-mark">
        NVIDIA
        <GpuLogo vendor="nvidia" size={size} />
      </span>
    );
  if (v === "amd" || v === "intel")
    return (
      <span className="gpu-mark">
        <span className="sr-only">{v === "amd" ? "AMD" : "Intel"}</span>
        <GpuLogo vendor={v} size={size * 1.15} />
        {v === "intel" && "Arc"}
      </span>
    );
  return <>{vendor}</>;
}

/** Rockstar Games' mark, for links to Rockstar's own site. */
export function RockstarLogo({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" focusable="false">
      <path d={siRockstargames.path} />
    </svg>
  );
}

export function PlatformLogo({ platform, size = 14, className }: { platform: Platform; size?: number; className?: string }) {
  if (platform === "standalone") return <Desktop size={size} weight="fill" className={className} aria-hidden="true" />;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" focusable="false">
      <path d={PATHS[platform]} />
    </svg>
  );
}
