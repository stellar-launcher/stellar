import { Users, ExternalLink, ShieldCheck } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { EmptyState } from "@/components/ui/Controls";
import { PlatformBadge } from "@/components/game/PlatformBadge";
import type { Platform } from "@/types";
import { attempt } from "@/utils/attempt";

const SOCIAL: { platform: Platform; note: string }[] = [
  { platform: "steam", note: "Friends and chat live in the Steam client" },
  { platform: "epic", note: "Friends and parties live in the Epic Games Launcher" },
  { platform: "xbox", note: "Friends and parties live in the Xbox app" },
  { platform: "battlenet", note: "Friends and chat live in the Battle.net app" },
  { platform: "ea", note: "Friends live in the EA app" },
  { platform: "ubisoft", note: "Friends live in Ubisoft Connect" },
  { platform: "gog", note: "Friends live in GOG Galaxy" },
  { platform: "riot", note: "Friends live in the Riot Client" },
];

export function FriendsPage() {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Friends</h1>
        </div>
      </div>
      <EmptyState icon={<Users size={24} />} title="No social accounts connected">
        Open a launcher below to see who's online
      </EmptyState>
      <section aria-labelledby="h-plat">
        <h2 id="h-plat" className="section-title">Open a platform's friends list</h2>
        <div className="grid-auto">
          {SOCIAL.map((s) => (
            <div key={s.platform} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <PlatformBadge platform={s.platform} />
              <p className="muted" style={{ margin: 0 }}>{s.note}</p>
              <button className="btn btn--sm" style={{ alignSelf: "flex-start" }} disabled={!isDesktop} onClick={() => attempt(api.openPlatformClient(s.platform))}>
                <ExternalLink size={14} /> Open app
              </button>
            </div>
          ))}
        </div>
      </section>
      <div className="callout" role="note">
        <ShieldCheck size={18} aria-hidden="true" />
        <div>Your library, playtime and activity stay on this PC and are never shared</div>
      </div>
    </div>
  );
}
