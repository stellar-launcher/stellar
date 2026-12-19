# Releasing

Every version is a tag. Pushing one makes GitHub build, sign and publish it, and installed copies find it by themselves.

## A new version

1. Set the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`
2. Add what changed to `CHANGELOG.md` under a `## 1.1.0` heading. Stellar shows these notes with the update
3. Commit, then tag and push

```powershell
git tag v1.1.0
git push origin main v1.1.0
```

The release workflow checks that the versions match, runs every test and builds. The release stays a draft until it has all of its files:

| File | For |
| --- | --- |
| `Stellar-Setup.exe` | People who download Stellar |
| `Stellar_1.1.0_x64-setup.exe` | The update installed copies download |
| `latest.json` | How installed copies learn about the update |

## Channels

- **Stable** gets tags like `v1.1.0` from `releases/latest/download/latest.json`
- **Beta** also gets tags like `v1.2.0-beta.1`, through the rolling `updater-beta` release

## The update key

Updates are signed, and Stellar refuses any that don't match the public key in `src-tauri/tauri.conf.json`. The private key is never in this repository. It lives in two repository secrets:

- `TAURI_SIGNING_PRIVATE_KEY` with the contents of the key file
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` with its password

Keep a copy of both somewhere safe. Without them, installed copies can never be updated again.

## Trying an update before publishing it

`npm run app:build` with `TAURI_SIGNING_PRIVATE_KEY` set puts the same three files in `setup/dist`. `STELLAR_UPDATE_URL` at build time points Stellar at another manifest, and `STELLAR_DOWNLOAD_URL` sets where that manifest says the files are.
