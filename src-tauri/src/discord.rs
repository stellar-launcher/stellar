//! Discord Rich Presence through the local Discord pipe; does nothing when Discord is not open.

use once_cell::sync::OnceCell;
use serde_json::{json, Value};
use std::fs::File;
use std::io::{Read, Write};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

/// Stellar's Discord application id; empty turns presence off.
pub const APP_ID: &str = "1581417058858700892";

#[derive(Clone, PartialEq, Debug)]
pub struct Presence {
    pub title: String,
    pub state: Option<String>,
    pub start_ms: i64,
    /// A picture on the web: the game's logo on a clear background where there is one.
    pub image: Option<String>,
    /// An uploaded Discord art asset, used instead of `image` once it exists.
    pub asset: Option<String>,
}

/// The picture for a game: its logo fitted into a clear square by wsrv.nl, else its cover.
pub fn picture(source: &str, source_id: &str, logo: Option<&str>, cover: Option<&str>) -> Option<String> {
    let web = |u: &&str| u.starts_with("https://");
    let steam = (source == "steam" && !source_id.is_empty() && source_id.bytes().all(|b| b.is_ascii_digit()))
        .then(|| format!("https://shared.steamstatic.com/store_item_assets/steam/apps/{source_id}/logo.png"));
    if let Some(l) = logo.filter(web).map(String::from).or(steam) {
        let enc: String = l.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        return Some(format!("https://wsrv.nl/?url={enc}&w=512&h=512&fit=contain&cbg=00000000&output=png"));
    }
    cover.filter(web).map(String::from)
}

/// The names of the pictures uploaded to Stellar's Discord application. Public, no sign-in.
fn uploaded_assets() -> Option<Vec<String>> {
    let url = format!("https://discord.com/api/v10/oauth2/applications/{APP_ID}/assets");
    tauri::async_runtime::block_on(async {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(8)).build().ok()?;
        let list: Value = http.get(url).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
        Some(list.as_array()?.iter().filter_map(|a| a["name"].as_str().map(String::from)).collect())
    })
}

static TX: OnceCell<Sender<Option<Presence>>> = OnceCell::new();

/// What to show; None clears it. Cheap to call often: Discord only hears about changes.
pub fn set(p: Option<Presence>) {
    if let Some(tx) = TX.get() {
        let _ = tx.send(p);
    }
}

pub fn start() {
    if APP_ID.is_empty() {
        return;
    }
    let (tx, rx) = channel::<Option<Presence>>();
    if TX.set(tx).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("discord-presence".into()).spawn(move || {
        let mut want: Option<Presence> = None;
        let mut shown: Option<Option<Presence>> = None;
        let mut sent = Instant::now();
        let mut pipe: Option<File> = None;
        let mut retry_at = Instant::now();
        // Re-check the uploaded pictures now and then so new ones are picked up.
        let mut assets: Vec<String> = vec![];
        let mut assets_at: Option<Instant> = None;
        loop {
            match rx.recv_timeout(Duration::from_secs(20)) {
                Ok(p) => {
                    want = p;
                    while let Ok(p) = rx.try_recv() {
                        want = p;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if let Some(p) = want.as_mut() {
                if let Some(key) = p.asset.clone() {
                    if assets_at.map(|t| t.elapsed() > Duration::from_secs(600)).unwrap_or(true) {
                        assets_at = Some(Instant::now());
                        if let Some(list) = uploaded_assets() {
                            assets = list;
                        }
                    }
                    if !assets.contains(&key) {
                        p.asset = None;
                    }
                }
            }
            // Sent again now and then: after Discord restarts, only writing to it shows the old connection is gone.
            if shown.as_ref() == Some(&want) && (want.is_none() || sent.elapsed() < Duration::from_secs(60)) {
                continue;
            }
            let Some(p) = &want else {
                // Closing the connection clears the activity at once.
                pipe = None;
                shown = Some(None);
                continue;
            };
            if pipe.is_none() && Instant::now() >= retry_at {
                pipe = connect();
                if pipe.is_none() {
                    retry_at = Instant::now() + Duration::from_secs(30);
                }
            }
            if let Some(f) = pipe.as_mut() {
                match set_activity(f, p) {
                    Ok(()) => {
                        shown = Some(want.clone());
                        sent = Instant::now();
                    }
                    Err(e) => {
                        log::debug!("discord presence: {e}");
                        pipe = None;
                        shown = None;
                    }
                }
            }
        }
    });
}

fn write_frame(f: &mut File, op: u32, body: &Value) -> std::io::Result<()> {
    let data = serde_json::to_vec(body)?;
    let mut buf = Vec::with_capacity(8 + data.len());
    buf.extend_from_slice(&op.to_le_bytes());
    buf.extend_from_slice(&(data.len() as u32).to_le_bytes());
    buf.extend_from_slice(&data);
    f.write_all(&buf)?;
    f.flush()
}

fn read_frame(f: &mut File) -> std::io::Result<(u32, Value)> {
    let mut head = [0u8; 8];
    f.read_exact(&mut head)?;
    let op = u32::from_le_bytes(head[0..4].try_into().unwrap());
    let len = u32::from_le_bytes(head[4..8].try_into().unwrap()) as usize;
    if len > 1 << 20 {
        return Err(std::io::Error::other("frame too large"));
    }
    let mut data = vec![0u8; len];
    f.read_exact(&mut data)?;
    Ok((op, serde_json::from_slice(&data).unwrap_or(Value::Null)))
}

fn connect() -> Option<File> {
    for i in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{i}");
        let Ok(mut f) = std::fs::OpenOptions::new().read(true).write(true).open(&path) else { continue };
        if write_frame(&mut f, 0, &json!({ "v": 1, "client_id": APP_ID })).is_err() {
            continue;
        }
        match read_frame(&mut f) {
            Ok((1, v)) if v["evt"] == "READY" => return Some(f),
            Ok((_, v)) => log::debug!("discord refused the handshake: {v}"),
            Err(e) => log::debug!("discord handshake failed: {e}"),
        }
    }
    None
}

/// Discord limits each text to 128 characters and wants at least 2.
fn clip(s: &str) -> String {
    let s: String = s.chars().take(128).collect();
    if s.chars().count() < 2 {
        format!("{s}  ")
    } else {
        s
    }
}

pub fn activity(p: &Presence) -> Value {
    let mut a = json!({
        "type": 0,
        // The member list says "Playing <game>" instead of "Playing Stellar".
        "status_display_type": 2,
        "details": clip(&p.title),
        "timestamps": { "start": p.start_ms },
        "assets": {
            "large_image": p.asset.clone().or_else(|| p.image.clone()).unwrap_or_else(|| "stellar".into()),
            "large_text": clip(&p.title),
            "small_image": "stellar",
            "small_text": "Stellar",
        },
    });
    if let Some(s) = &p.state {
        a["state"] = json!(clip(s));
    }
    a
}

fn set_activity(f: &mut File, p: &Presence) -> std::io::Result<()> {
    let nonce = format!("{}", crate::models::now_ms());
    write_frame(f, 1, &json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity(p) }, "nonce": nonce }))?;
    let (op, v) = read_frame(f)?;
    if op == 2 || v["evt"] == "ERROR" {
        return Err(std::io::Error::other(format!("discord: {v}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_names_the_game_and_build() {
        let a = activity(&Presence { title: "Grand Theft Auto VI".into(), state: Some("With LarpCity".into()), start_ms: 5, image: None, asset: None });
        assert_eq!(a["details"], "Grand Theft Auto VI");
        assert_eq!(a["state"], "With LarpCity");
        assert_eq!(a["status_display_type"], 2);
        assert_eq!(a["timestamps"]["start"], 5);
        assert_eq!(a["assets"]["large_image"], "stellar");
    }

    #[test]
    fn the_picture_is_the_logo_on_a_clear_square_else_the_cover() {
        // Steam: the logo's fixed address, fitted into a clear square.
        let p = picture("steam", "1278060", Some("c:\\steam\\logo.png"), Some("c:\\steam\\cover.jpg")).unwrap();
        assert!(p.starts_with("https://wsrv.nl/?url=https%3A%2F%2Fshared.steamstatic.com%2Fstore_item_assets%2Fsteam%2Fapps%2F1278060%2Flogo.png&"));
        assert!(p.contains("fit=contain") && p.contains("cbg=00000000") && p.ends_with("output=png"));
        // A logo on the web is used as it is, with its own query kept whole.
        let p = picture("epic", "Fortnite", Some("https://cdn.example/logo.png?a=1&b=2"), Some("https://cdn.example/cover.jpg")).unwrap();
        assert!(p.contains("url=https%3A%2F%2Fcdn.example%2Flogo.png%3Fa%3D1%26b%3D2&w=512"));
        // No logo on the web: the cover. Nothing on the web: Stellar's own mark.
        assert_eq!(picture("xbox", "x", Some("C:\\XboxGames\\logo.png"), Some("https://cdn.example/cover.jpg")).as_deref(), Some("https://cdn.example/cover.jpg"));
        assert_eq!(picture("standalone", "x", None, Some("C:\\cover.jpg")), None);
    }

    #[test]
    fn an_uploaded_picture_wins_over_one_on_the_web() {
        let mut p = Presence { title: "Grand Theft Auto VI".into(), state: None, start_ms: 5, image: Some("https://cdn.example/logo.png".into()), asset: Some("gta6".into()) };
        assert_eq!(activity(&p)["assets"]["large_image"], "gta6");
        p.asset = None;
        assert_eq!(activity(&p)["assets"]["large_image"], "https://cdn.example/logo.png");
    }

    #[test]
    fn texts_are_clipped_for_discord() {
        assert_eq!(clip("x").chars().count(), 3);
        assert_eq!(clip(&"y".repeat(300)).chars().count(), 128);
    }
}
