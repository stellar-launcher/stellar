import facts from "./missionFacts.json";
import type { GtaStory } from "@/types";

export interface Mission {
  title: string;
  chapter: number;
  /** Who it's played as, how it starts, what it's about and a tip, where known. */
  who?: string | null;
  start?: string | null;
  goal?: string | null;
  tip?: string | null;
}

/** The story missions in the order they usually come, by chapter. */
const CHAPTERS = [
  ["Prologue", "Gone Fishing", "Gear Up", "Just A Scratch", "Lab Fees", "Unwanted Attention", "Pipework", "Hey Arnold!", "Island Dreams", "Feng Shui", "Coming Home", "Buck Me", "Clean Up After Donnie", "Down to Earth", "Clear Skies", "Building a Life", "Day Release", "Swamped", "Don Gone", "Recalibration", "Tourist Trap", "Home Sweet Home", "Discharge Time"],
  ["What's in the Bag?", "Ambulance Chaser", "Just Moved In", "Girls' Trip", "Moses", "Behind on Payments", "Play Nurse", "Daily Driver", "Slam Dunk", "Breakfast Run", "Coffee Break", "Thrillbillies", "Twist Wrist, Smash, Grab", "Afternoon Delight", "Checking Out"],
  ["Welcome to Vice City", "Dealer's Choice", "Meet the Heders", "Dubious Provenance", "Mami Knows Best", "South Leonida Real Estate", "Tyrone", "Here, Kitty Kitty", "Car Services", "Top Billing", "Boobie Time", "First Impressions", "Caught Slipping", "Crosstown Traffic", "Credit Check", "Steal the Zorruso for Randy", "Sinfrontera National Bank", "Security Expert", "Ride or Die", "Company Property", "The Missing Link", "Safe Word", "Cooties", "Bricked Up", "Hidden Charges", "The Cartel Heist"],
  ["Ocean Beach", "Another Life", "Company Cars", "Lawyer Up", "Party Hard", "Heavy Lifting", "Photo/Shoot", "Making Gainz", "Watch It", "Cash Injections", "Amateur Hour", "Dirty Work", "Too Much Baggage", "Adventures in Babysitting", "Fresh Evidence", "Power Play", "Child's Play", "Headliners", "Close Surveillance", "Delivery Method", "Team Building", "Fully Catered", "VCIA Takedown", "Sunset", "Starting From Zero"],
  ["Bird in the Hand", "Taking Liberties", "VC Baby", "Doggie Bag", "Operation Savage Glory", "Protective Custody", "The End of the Road"],
];
/** What the game counts at the end of each chapter: 101 steps of 0.99%, a few of them without a name of their own. */
const COUNTED = [26, 40, 68, 93, 101];
/** Their missions can be done in many orders, so the last one done doesn't tell which are left. */
const OPEN = [3, 4];

const known = facts as Record<string, Omit<Mission, "title" | "chapter">>;
export const MISSIONS: Mission[] = CHAPTERS.flatMap((titles, i) => titles.map((title) => ({ title, chapter: i + 1, ...known[title] })));
export const CHAPTER_COUNT = CHAPTERS.length;

const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
/** Other names a mission goes by, in the game's own saves or on its list. */
const ALSO: Record<string, string> = {
  "Bye bye Don": "Don Gone",
  "Car Service": "Car Services",
  "Clonin' Keys, Makin' Gs": "Steal the Zorruso for Randy",
  "Steal the Zorrusso for Randy": "Steal the Zorruso for Randy",
  "Take Care of Jason": "Play Nurse",
  "Meet Karim": "Crosstown Traffic",
};
const byName = new Map(MISSIONS.map((m, i) => [plain(m.title), i]));
for (const [other, title] of Object.entries(ALSO)) byName.set(plain(other), byName.get(plain(title))!);

/** How many of the game's 101 steps are behind you. */
const steps = (s: GtaStory) => Math.round((s.percent / 100) * 101);

/** In whole numbers, and 100 only when it's all done. */
export const storyPercent = (s: GtaStory) => (s.percent >= 99.95 ? 100 : Math.floor(s.percent));
export const storyDone = (s: GtaStory) => storyPercent(s) === 100;

/** How full each chapter is, 0 to 1. */
export function chapterFill(s: GtaStory) {
  const n = steps(s);
  return COUNTED.map((end, i) => {
    const start = i ? COUNTED[i - 1] : 0;
    return Math.min(1, Math.max(0, (n - start) / (end - start)));
  });
}

/** Where a save is among the missions: the one done last, the next one, and whether that's certain. */
export function whereIn(s: GtaStory): { last: number | null; next: number; chapter: number; sure: boolean } {
  const last = s.mission ? (byName.get(plain(s.mission)) ?? null) : null;
  if (storyDone(s)) return { last, next: MISSIONS.length, chapter: CHAPTER_COUNT, sure: true };
  const n = steps(s);
  const c = Math.max(0, COUNTED.findIndex((end) => n < end));
  const first = MISSIONS.findIndex((m) => m.chapter === c + 1);
  const from = c ? COUNTED[c - 1] : 0;
  const counted = first + Math.floor(((n - from) / (COUNTED[c] - from)) * CHAPTERS[c].length);
  // The game's own count comes first where missions come in any order; elsewhere the last one done says it better.
  const open = OPEN.includes(c + 1);
  // After a chapter in free order, the mission done last says nothing about what follows it in the list.
  const free = last !== null && OPEN.includes(MISSIONS[last].chapter);
  const next = last === null ? counted : open ? Math.max(counted, last + 1) : free ? Math.max(first, last + 1) : last + 1;
  const at = Math.min(next, MISSIONS.length - 1);
  return { last, next: at, chapter: MISSIONS[at].chapter, sure: !open && last !== null };
}

const find = (m: Mission) => encodeURIComponent(`GTA 6 ${m.title} mission walkthrough`);
export const videoOf = (m: Mission) => `https://www.youtube.com/results?search_query=${find(m)}`;
export const guideOf = (m: Mission) => `https://www.google.com/search?q=${find(m)}`;
