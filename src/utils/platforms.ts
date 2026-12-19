import type { Platform } from "@/types";

export interface PlatformMeta {
  id: Platform;
  name: string;
  mark: string;
  client: string;
}

export const PLATFORMS: Record<Platform, PlatformMeta> = {
  steam: { id: "steam", name: "Steam", mark: "ST", client: "Steam" },
  epic: { id: "epic", name: "Epic Games", mark: "EG", client: "Epic Games Launcher" },
  xbox: { id: "xbox", name: "Xbox", mark: "XB", client: "Xbox app" },
  gog: { id: "gog", name: "GOG", mark: "GOG", client: "GOG Galaxy" },
  ea: { id: "ea", name: "EA", mark: "EA", client: "EA app" },
  ubisoft: { id: "ubisoft", name: "Ubisoft Connect", mark: "UB", client: "Ubisoft Connect" },
  battlenet: { id: "battlenet", name: "Battle.net", mark: "BN", client: "Battle.net" },
  riot: { id: "riot", name: "Riot Games", mark: "RI", client: "Riot Client" },
  standalone: { id: "standalone", name: "Standalone", mark: "PC", client: "Direct executable" },
};

export const platformName = (p: Platform) => PLATFORMS[p]?.name ?? p;
