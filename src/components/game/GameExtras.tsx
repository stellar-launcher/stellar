import { Fold } from "@/components/ui/Fold";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DiscordLogo, FacebookLogo, InstagramLogo, RedditLogo, Star, StarHalf, TiktokLogo, TwitchLogo, XLogo, YoutubeLogo, type Icon, ExternalLink } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useSettings } from "@/stores/settings";
import type { Game, GameExtras as Extras } from "@/types";

const SOCIAL: Record<string, { icon: Icon; name: string }> = {
  discord: { icon: DiscordLogo, name: "Discord" },
  facebook: { icon: FacebookLogo, name: "Facebook" },
  instagram: { icon: InstagramLogo, name: "Instagram" },
  x: { icon: XLogo, name: "X" },
  youtube: { icon: YoutubeLogo, name: "YouTube" },
  twitch: { icon: TwitchLogo, name: "Twitch" },
  reddit: { icon: RedditLogo, name: "Reddit" },
  tiktok: { icon: TiktokLogo, name: "TikTok" },
};

export function useGameExtras(game: Game) {
  const enabled = useSettings((s) => s.s.fetchArtwork) && isDesktop && game.source !== "standalone";
  return useQuery({ queryKey: ["extras", game.id], queryFn: () => api.gameExtras(game.id), enabled, staleTime: 6 * 3_600_000, retry: false });
}

/** Five stars filled to a 0-5 value, half stars included. */
export function Stars({ value, size = 18 }: { value: number; size?: number }) {
  return (
    <span className="stars" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => {
        const v = value - i;
        return v >= 0.75 ? (
          <Star key={i} size={size} weight="fill" />
        ) : v >= 0.25 ? (
          <StarHalf key={i} size={size} weight="fill" />
        ) : (
          <Star key={i} size={size} weight="fill" className="stars__off" />
        );
      })}
    </span>
  );
}

/** The critic score, shown as stars: Metacritic's 0-100 score divided by 20. */
export function RatingLine({ extras }: { extras?: Extras }) {
  // It arrives a moment after the page, so it opens its line instead of pushing the logo up at once.
  return <Fold open={!!extras?.metacritic}>{extras?.metacritic ? <Score metacritic={extras.metacritic} /> : null}</Fold>;
}

function Score({ metacritic }: { metacritic: number }) {
  const extras = { metacritic };
  const stars = Math.round((extras.metacritic / 20) * 10) / 10;
  return (
    <div className="rating-line" data-tip={`Metacritic score ${extras.metacritic}/100`}>
      <Stars value={stars} size={15} />
      <span className="rating-line__num">{stars.toFixed(1)}</span>
      <span className="faint">Metacritic {extras.metacritic}</span>
    </div>
  );
}

const open = (url: string) => api.openExternal(url);

export function GameExtrasSections({ game }: { game: Game }) {
  const q = useGameExtras(game);
  const e = q.data;
  const [tab, setTab] = useState<"min" | "rec">("min");
  if (!e) return null;
  const hasRec = e.requirements.some((r) => r.recommended);
  const hasMin = e.requirements.some((r) => r.minimum);
  const recs = (key: "minimum" | "recommended") => e.requirements.filter((r) => r[key]);

  return (
    <>
      {e.socials.length > 0 && (
        <section className="xsec" aria-labelledby="follow-h">
          <h2 id="follow-h" className="section-title">Follow {game.title}</h2>
          <div className="xpanel xpanel--center">
            {e.socials.map((s) => {
              const m = SOCIAL[s.kind];
              if (!m) return null;
              const I = m.icon;
              return (
                <button key={s.url} className="social-btn" aria-label={`${game.title} on ${m.name}`} data-tip={m.name} onClick={() => open(s.url)}>
                  <I size={26} weight="fill" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {e.links.length > 0 && (
        <section className="xsec" aria-labelledby="links-h">
          <h2 id="links-h" className="section-title">External links</h2>
          <div className="xpanel xpanel--links">
            {e.links.map((l) => (
              <button key={l.url} className="xlink" onClick={() => open(l.url)}>
                {l.title} <ExternalLink size={14} />
              </button>
            ))}
          </div>
        </section>
      )}

      {e.metacritic != null && (
        <section className="xsec" aria-labelledby="ratings-h">
          <h2 id="ratings-h" className="section-title">Ratings</h2>
          <p className="faint" style={{ marginTop: -6, marginBottom: 12 }}>Critic score from Metacritic out of five</p>
          <div className="xpanel xpanel--center xrating">
            <span className="xrating__num">{(e.metacritic / 20).toFixed(1)}</span>
            <Stars value={e.metacritic / 20} size={34} />
            {e.metacriticUrl && (
              <button className="xlink" onClick={() => open(e.metacriticUrl!)}>
                Metacritic {e.metacritic} <ExternalLink size={14} />
              </button>
            )}
          </div>
          {e.recommendations != null && <p className="faint" style={{ marginTop: 8 }}>{e.recommendations.toLocaleString()} player recommendations on Steam</p>}
        </section>
      )}

      {(e.requirements.length > 0 || e.languagesText) && (
        <section className="xsec" aria-labelledby="req-h">
          <h2 id="req-h" className="section-title">{game.title} system requirements</h2>
          <div className="xpanel xreq">
            <div className="xreq__tabs" role="tablist" aria-label="Operating system">
              <span className="xreq__tab is-active" role="tab" aria-selected="true">Windows</span>
            </div>
            {/* Narrow windows show one column at a time; wide ones show both side by side. */}
            {hasMin && hasRec && (
              <div className="xreq__switch" role="group" aria-label="Requirement level">
                <button aria-pressed={tab === "min"} onClick={() => setTab("min")}>Minimum</button>
                <button aria-pressed={tab === "rec"} onClick={() => setTab("rec")}>Recommended</button>
              </div>
            )}
            {e.requirements.length > 0 && (
              <div className={`xreq__cols xreq__cols--${tab}`}>
                {hasMin && (
                  <div className="xreq__col xreq__col--min">
                    <h3>Minimum</h3>
                    {recs("minimum").map((r) => (
                      <div key={r.label} className="xreq__item">
                        <div className="xreq__label">{r.label}</div>
                        <div data-selectable>{r.minimum}</div>
                      </div>
                    ))}
                  </div>
                )}
                {hasRec && (
                  <div className="xreq__col xreq__col--rec">
                    <h3>Recommended</h3>
                    {recs("recommended").map((r) => (
                      <div key={r.label} className="xreq__item">
                        <div className="xreq__label">{r.label}</div>
                        <div data-selectable>{r.recommended}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {(e.languagesAudio || e.languagesText) && (
              <div className="xreq__langs">
                <div className="xreq__label">Languages supported</div>
                {e.languagesAudio && <p>Audio: {e.languagesAudio}</p>}
                {e.languagesText && <p>Text: {e.languagesText}</p>}
              </div>
            )}
            {e.legal && <p className="xreq__legal">{e.legal}</p>}
            {e.privacyUrl && (
              <button className="xlink xlink--accent" onClick={() => open(e.privacyUrl!)}>
                Privacy policy <ExternalLink size={13} />
              </button>
            )}
          </div>
          <p className="faint" style={{ marginTop: 8, fontSize: "var(--text-xs)" }}>
            From the {e.source === "epic" ? "Epic Games Store" : "Steam store"} listing
          </p>
        </section>
      )}
    </>
  );
}

/** Rating stars for the hero, if the store lists a critic score. */
export function HeroRating({ game }: { game: Game }) {
  return <RatingLine extras={useGameExtras(game).data} />;
}
