<p align="center">
  <img src=".github/readme/banner.jpg" alt="Stellar: every game on your PC, together in one calm place" width="100%" />
</p>

<p align="center">
  Steam, Epic, Xbox and five more launchers in one calm library for Windows<br />
  Built with <b>Rust</b> to be fast and light, with a home for GTA VI inside
</p>

<p align="center">
  <a href="https://github.com/stellar-launcher/stellar/releases/latest"><img src=".github/readme/download.png" alt="Download for Windows" height="52" /></a>
</p>

<p align="center">
  <sub>Free for Windows 10 and 11</sub><br />
  <a href="https://stellar-launcher.github.io">stellar-launcher.github.io</a> &nbsp;&nbsp;&nbsp; <a href="https://discord.gg/sxTezzYXm7">Join our Discord</a>
</p>

<br />

<p align="center">
  <img src=".github/readme/screen.png" alt="Stellar's Home in the Cinematic look" width="99%" />
</p>

<br />

### Made for playing

No more hunting through four launchers. Stellar finds every game on your PC and keeps it one click away

<p align="center">
  <img src=".github/readme/library.png" alt="Every game in one place" width="49%" />
  <img src=".github/readme/looks.png" alt="Cinematic or Classic" width="49%" />
</p>
<p align="center">
  <img src=".github/readme/performance.png" alt="See how it runs" width="49%" />
  <img src=".github/readme/playtime.png" alt="Playtime you can trust" width="49%" />
</p>

<br />
<br />
<br />

<img src=".github/readme/gta-heading.png" alt="GTA VI on your PC" width="452" />

<br />

Stellar has its own hub for GTA VI. It finds a community build that runs on your graphics card, installs it and gets your PC ready. Before you play it checks that everything is fine, and if a session ends badly it tells you why and how to fix it

<p align="center">
  <img src=".github/readme/screen-gta.png" alt="Stellar's GTA VI hub" width="99%" />
</p>

- **Builds for every card** with the best one for your PC picked out, and updates in one click
- **Saves that stay safe** with older versions kept, so you can always go back
- **Mods** to browse, add and turn on and off
- **Multiplayer** with FasterMP, SixM and ReVIvedMP. FasterMP and ReVIvedMP join right from Stellar, SixM signs you in through its own launcher
- **Live numbers** for frame rate and graphics while you play

You need your own copy of the game. Builds are made by their own authors and Stellar downloads them from their official pages

<br />

### And a lot more

- **Store** with real deals, price history and wishlist alerts. You buy on the seller's own site
- **Downloads** with real progress from Steam and Epic
- **Collections** you sort by hand or let rules fill for you
- **Stats** with daily charts and a calendar of everything you played
- **Discord** shows what you play, if you want it to
- **Updates** arrive inside the app

<br />

### Get started

1. [Download Stellar](https://github.com/stellar-launcher/stellar/releases/latest) and run the installer
2. Pick the look you like
3. Your games show up by themselves, so press Play

Stellar works with **Steam**, **Epic Games**, **Xbox** and the **Microsoft Store**, **EA app**, **Ubisoft Connect**, **GOG Galaxy**, **Battle.net** and **Riot**. You can add any other game yourself

<br />

### Questions

<details>
<summary><b>Why does Windows say it protected my PC?</b></summary>
<br />
Stellar is new and doesn't have a paid Windows certificate yet, so Windows doesn't know it. Press More info and then Run anyway. Only download it from this page or our website
</details>

<details>
<summary><b>Do I sign in to my launchers inside Stellar?</b></summary>
<br />
No. Stellar never asks for your launcher passwords and never gets around sign in or anti cheat. Each game starts through its own launcher, just like before
</details>

<details>
<summary><b>Does Stellar download games itself?</b></summary>
<br />
No. Install opens the game in the launcher that owns it, which checks you own it and does the download. Steam and Epic progress shows on Stellar's Downloads page
</details>

<details>
<summary><b>How is playtime measured?</b></summary>
<br />
Stellar times each session while the game runs. GTA VI only counts once you can play, so starting up and making shaders are left out. Steam's own playtime is shown on its own and the two are never added together
</details>

<details>
<summary><b>Where does my data go?</b></summary>
<br />
Nowhere. Your library, playtime and settings stay on your PC. There are no accounts and no tracking, and you can back up, export or delete everything from Settings
</details>

<details>
<summary><b>Classic or Cinematic?</b></summary>
<br />
Classic has a sidebar and rows of covers. Cinematic fills the window with your game's art like a TV app. You pick one when you start and can switch any time in Settings
</details>

Still stuck? [Open an issue](https://github.com/stellar-launcher/stellar/issues) or say hi on [Discord](https://discord.gg/sxTezzYXm7)

<br />

### Build it yourself

You need Windows 10 or 11, Node 22 or newer, Rust with the MSVC toolchain, Visual Studio Build Tools with the C++ workload and the WebView2 runtime (Windows 11 already has it)

```powershell
npm install
npm run app:dev
```

`npm run app:build` makes the installer, `npm test` and `cargo test` in `src-tauri` run the tests. Stellar is built with Tauri 2, React 19, TypeScript, Rust and SQLite

<br />

### Licence

Stellar is free software under the [GNU General Public License v3](LICENSE). You can use it, read it and change it. If you share your own version, it has to stay open under the same licence and keep our copyright notice. The Stellar name and logo aren't part of that

Copyright © 2026 eshrey and enzo

<br />

<sub>Stellar is an independent app and isn't affiliated with Valve, Epic Games, Microsoft, Electronic Arts, Ubisoft, GOG, Blizzard, Riot Games, Rockstar Games or any publisher. Game names and art belong to their owners</sub>
