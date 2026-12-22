// What Stellar does with your data, its terms and its licences, shown under Help.

export const LEGAL_VERSION = "1.0";
export const LEGAL_EFFECTIVE = "19 December 2026";

export interface LegalDoc {
  id: string;
  title: string;
  summary: string;
  body: string;
}

const REPO = "github.com/stellar-launcher/stellar";

export const LEGAL_DOCS: LegalDoc[] = [
  {
    id: "privacy",
    title: "Privacy",
    summary: "What stays on your PC and what goes online",
    body: `
Stellar is made by eshrey and enzo. It has no accounts, no ads and no tracking, and we never receive anything about you or your games.

## What Stellar keeps on your PC
- **Your library:** titles, install folders, platform identifiers and artwork links found through the launchers on your PC.
- **Your playtime:** when games start and stop, and sessions you add yourself.
- **Your own touches:** favourites, hidden games, collections, edits, wishlist and settings.
- **GTA VI hub:** builds, mods and saves you add, with earlier versions of your saves.
- **Copies and logs:** two recent backups of your library, the artwork cache and technical logs.

All of it stays there until you delete it. You can export your library, back it up or delete it in Settings under Privacy, and choose there how long play sessions are kept. Builds, mods and saves from the GTA VI hub stay until you remove them there.

## What goes online
Stellar talks directly to the services below. Like any website you visit, they see your IP address and handle it under their own privacy policies. None of them gets your whole library, your playtime or your files.
- **Artwork and game details:** titles and store identifiers go to the Steam store, the Microsoft Store and the Epic Games Store to find pictures, descriptions, trailers and age ratings.
- **Store and wishlist:** searches and game identifiers go to the Steam store and CheapShark. Suggestions are worked out on your PC and only genre names are sent.
- **Fortnite and Roblox pages:** the islands and experiences you open are looked up at Epic Games, fn-api.cc and Roblox.
- **GTA VI hub:** builds, mods, saves and their news come from GitHub, git.larpcity.xyz, git.gtahub.st, Portwatch and the projects' own pages, only when you use the hub. Its Multiplayer tab gets server lists from FasterMP and SixM, and joining a server connects you to whoever runs it.
- **Updates:** Stellar asks GitHub whether there's a newer version.
- **Discord:** if Discord is open, it's told which game you play so your friends can see it. The picture for it is prepared by wsrv.nl.

Artwork, the store, suggestions, update checks and Discord each have their own switch in Settings under Privacy.

## Reports
A diagnostic report is only made when you ask for one, and it's a file on your PC that you share yourself. It leaves out your library and file paths unless you include them.

## Questions
Open an issue at ${REPO}/issues or ask on our Discord.
`,
  },
  {
    id: "terms",
    title: "Terms",
    summary: "Using and sharing Stellar",
    body: `
## Stellar is free software
Stellar is licensed under the GNU General Public License version 3 (GPL-3.0). You may use, study, share and change it under that licence, whose full text is in the LICENSE file of the source code at ${REPO}.

If you share Stellar or something built from it, the licence asks you to keep the copyright and licence notices, say what you changed and offer the full source code under the GPL-3.0 as well. It covers the code and not the Stellar name and logo.

## Your games stay yours
Stellar shows the games on your PC and starts them through their own launchers. It doesn't sell or hand out games and never gets around sign in, licence checks or anti cheat. Please only use it with games you own, and follow the rules of the platforms you play on.

## Builds and mods from others
Community builds and mods in the GTA VI hub are made by other people and downloaded from their own pages. We don't make, host or check them, they need your own copy of the game, and you add them at your own risk.

## No warranty
Stellar comes as it is, without any warranty, as sections 15 and 16 of the GPL-3.0 describe. Nothing here limits rights the law gives you.
`,
  },
  {
    id: "third-party",
    title: "Other companies and their names",
    summary: "Stellar isn't part of the platforms it works with",
    body: `
Stellar is an independent app. It isn't affiliated with, endorsed by or sponsored by Valve, Epic Games, Microsoft, Electronic Arts, Ubisoft, GOG, Blizzard, Riot Games, Rockstar Games, Roblox, Discord or any other company.

Their names and logos are trademarks of their owners and are only used to say which platform or game is meant. Game artwork and descriptions belong to their owners and are shown so you can recognise games.

## Prices
Prices come from the Steam store and CheapShark, can change at any time and may differ from what you see on the seller's page. Buying always happens on the seller's own site. CheapShark may earn a commission from some stores and Stellar never does.

## Is something of yours shown here?
If you hold the rights to something Stellar shows and want it changed or removed, open an issue at ${REPO}/issues and say what it is and where it appears.
`,
  },
  {
    id: "open-source",
    title: "Open source licences",
    summary: "What Stellar is built with",
    body: `
Stellar is built with open source software, including:

- **Tauri** (MIT or Apache-2.0)
- **React** and **React Router** (MIT)
- **TanStack Query** and **TanStack Virtual** (MIT)
- **Zustand** (MIT) and **hls.js** (Apache-2.0)
- **SQLite** (public domain) through **rusqlite** (MIT)
- **reqwest**, **tokio**, **serde**, **sysinfo**, **image** and other Rust crates (mostly MIT or Apache-2.0)
- **Solar** icons by 480 Design (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/)
- **Simple Icons** platform marks (CC0, the marks stay trademarks of their owners)
- **Material Design Icons** (Apache-2.0) for the Xbox and Windows marks
- **Geist** and **Geist Mono** by Vercel (SIL Open Font License 1.1)
- **PEGI** age rating icons from Wikimedia Commons (trademarks of PEGI S.A.)
- The GTA VI save layout from **gta6-ps5-to-victory** by Noamb15 (MIT)

Every package with its full licence text is in THIRD_PARTY_NOTICES.txt, next to Stellar where it's installed and in the source code.
`,
  },
  {
    id: "security",
    title: "Security",
    summary: "How Stellar protects you and how to report a problem",
    body: `
## How Stellar protects you
- Updates are signed by us and checked before they're installed.
- Stellar never asks for or keeps your passwords for other platforms.
- Games only start through their own launchers or the program you picked.

## Found a security problem?
Please report it privately at ${REPO}/security so it can be fixed before others learn about it. Say what happens and how to repeat it. Thank you for helping.
`,
  },
];
