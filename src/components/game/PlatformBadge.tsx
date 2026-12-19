import type { Platform } from "@/types";
import { PLATFORMS } from "@/utils/platforms";
import { PlatformLogo } from "./PlatformLogo";

export function PlatformBadge({ platform, showName = true }: { platform: Platform; showName?: boolean }) {
  const meta = PLATFORMS[platform];
  return (
    <span className="platform" data-tip={meta.name}>
      <PlatformLogo platform={platform} size={showName ? 16 : 15} className="platform__logo" />
      {showName ? <span>{meta.name}</span> : <span className="sr-only">{meta.name}</span>}
    </span>
  );
}
