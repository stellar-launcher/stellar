// Pictures for the story: the game's official screenshots, picked where they fit a mission and per chapter elsewhere.
import { useGtaInfo } from "@/pages/StoreDiscover";
import type { Mission } from "./storyline";

/** Each screenshot by the number in its address, so a new order in the store changes nothing. */
const SHOT = { keys: "27413", city: "25809", club: "4870", swamp: "19338", street: "50264", pool: "62684", jason: "21354", lucia: "11573" };
const CHAPTER = [SHOT.keys, SHOT.lucia, SHOT.city, SHOT.club, SHOT.jason];
/** The guide's banner, by chapter: a wide view, never the hub's own cover. */
const BANNER = [SHOT.street, SHOT.keys, SHOT.street, SHOT.keys, SHOT.street];
export const MISSION: Record<string, string> = {
  Prologue: SHOT.lucia,
  "Gone Fishing": SHOT.swamp,
  Swamped: SHOT.swamp,
  "Tourist Trap": SHOT.swamp,
  "Hey Arnold!": SHOT.pool,
  Thrillbillies: SHOT.jason,
  "Twist Wrist, Smash, Grab": SHOT.jason,
  "Dealer's Choice": SHOT.club,
  "Top Billing": SHOT.club,
  "Boobie Time": SHOT.club,
  "Ride or Die": SHOT.club,
  "Crosstown Traffic": SHOT.street,
  "Car Services": SHOT.street,
  "Making Gainz": SHOT.lucia,
  "Amateur Hour": SHOT.lucia,
};

function findShot(shots: string[], id: string) {
  return shots.find((u) => u.includes(`/apps.${id}.`)) ?? null;
}

export function storyArt(shots: string[], hero: string | null) {
  // Should the store swap its screenshots, any of them still beats an empty place.
  const chapter = (c: number) => findShot(shots, CHAPTER[c - 1]) ?? (shots.length ? shots[(c - 1) % shots.length] : hero);
  const mission = (m: Mission) => (MISSION[m.title] && findShot(shots, MISSION[m.title])) || chapter(m.chapter);
  /** For the top of the guide, and never one that's on the mission right under it. */
  const banner = (c: number, under: (string | null)[]) => {
    const free = [BANNER[c - 1], SHOT.street, SHOT.keys, SHOT.pool].map((id) => findShot(shots, id)).find((u) => u && !under.includes(u));
    return free ?? shots.find((u) => !under.includes(u)) ?? hero;
  };
  return { chapter, mission, banner };
}

export function useStoryArt() {
  const info = useGtaInfo().data;
  return storyArt(info?.screenshots ?? [], info?.hero ?? null);
}
