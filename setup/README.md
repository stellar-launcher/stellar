# Stellar Setup

`Stellar-Setup.exe` is the installer people download. It is a small frameless window with Stellar's own
screens (welcome, options, installing, ready, errors) that runs the normal NSIS installer from
`tauri build` silently underneath, the way Epic's launcher installer works.

The NSIS installer stays exactly as it is: the in-app updater keeps using it (`installMode: passive`).

## How it works

- **Window**: a lean Rust app (`tao` + `wry`, no Tauri) showing a WebView2 page served from inside the
  exe (`ui/`, plain HTML, CSS and JS, the app's Geist font and the v4 Blade mark). Frameless, 960 by 600,
  rounded corners on Windows 11, draggable anywhere, own minimise and close buttons.
- **Payload**: `build.rs` embeds the NSIS installer (`include_bytes!`). It reads the version, product
  name and main binary name from `src-tauri/tauri.conf.json`.
- **Install**: the installer is written to a private temp folder and run as
  `Stellar-installer.exe /S /D=<folder>`. Stellar installs per user (`installMode: currentUser`), so
  nothing asks for admin rights. The exe carries an `asInvoker` manifest, which also stops Windows from
  guessing from the "Setup" name that it needs elevation. Folders that need admin rights are refused
  with a plain message.
- **Progress** is an estimate, because NSIS prints nothing in silent mode: bytes written to the install
  folder against the payload size measured at build time, with a time based floor so it never stalls.
  Steps: Preparing (writing the temp copy), Copying files, Finishing (registry and shortcuts).
- **Update or reinstall**: an existing install is found under
  `HKCU\...\Uninstall\Stellar` (written by Tauri's template). The welcome screen then says
  "Update Stellar" or "Reinstall Stellar" and installs into the same folder. The library and settings
  live in app data, which an install never touches. If Stellar is open, the screen says it will close;
  the NSIS installer closes it in silent mode.
- **Options**: install location (Windows folder picker; a `Stellar` folder is added inside the one
  picked), desktop shortcut (the installer always makes one, so setup removes it when the switch is
  off) and Start with Windows (written exactly like `tauri-plugin-autostart`, so the app's own
  setting shows the same state).
- **No WebView2** (rare on Windows 10): a plain Windows message offers Microsoft's download, or the
  classic NSIS installer, which installs WebView2 itself.

`/NS` and `/UPDATE` are left out on purpose: in Tauri's template both also skip the Start menu shortcut.

## Uninstalling

Built with `STELLAR_UNINSTALLER=1`, the same program without an installer inside becomes `Uninstall Stellar.exe`.
`src-tauri/windows/hooks.nsh` puts it in Stellar's folder and into Windows' list of apps.

- It goes on from a copy in the temporary folder, closes Stellar and runs the NSIS `uninstall.exe` silently.
- Nothing of the player's is deleted unless they switch it on: the library, and apart from it the GTA VI
  builds and saves. Those are renamed first, so with the game open it stops before anything is gone.
- Builds in folders the player chose are never touched, and a link is removed without what's behind it.
- `uninstall.exe` stays in the folder for silent uninstalls (`/S`) and for PCs without WebView2.

## Build

```
npm run app:build                        # builds the app afresh, then Setup around it
npm run app:build -- --reuse-app       # skip rebuilding the app (only when working on Setup itself)
npm run app:build -- --installer path\to\Stellar_x.y.z_x64-setup.exe
```

The result is `setup/dist/Stellar-Setup.exe`. Setup builds into `setup/target`, apart from the app.
Without the updater signing key, the app build runs with `createUpdaterArtifacts: false`.

## Try it without installing

- `Stellar-Setup.exe --preview` shows every screen and simulates the install. Shape it with
  `--preview-installed=0.9.0`, `--preview-running` or `--preview-fail`.
- The same `--preview` works for the uninstall screens, and `?uninstall` in a browser.
- `Stellar-Setup.exe --smoke-test` loads the page in a hidden window and exits 0 once it is ready.
- Open `ui/index.html` through any static server for design work; it simulates everything. Query
  options: `?installed=0.9.0`, `?running`, `?fail`, `?page=options|installing|done|error`, `?at=0.4`,
  `?skipintro`, `?rm` (reduced motion).

## Shipping it in releases

`npm run app:build` with the updater key set also puts the NSIS installer and `latest.json` in
`setup/dist`, which is all the in-app updater needs. The release workflow does this for every version tag,
see [docs/RELEASING.md](../docs/RELEASING.md).
