//! Player-made worlds (Fortnite islands, Roblox experiences) from official public keyless endpoints, cached briefly.

use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const FN: &str = "https://api.fortnite.com/ecosystem/v1";
const TTL_MS: i64 = 5 * 60 * 1000;
/// At most a few requests at once, so the public APIs don't throttle us.
static LIMIT: Lazy<tokio::sync::Semaphore> = Lazy::new(|| tokio::sync::Semaphore::new(5));
static CACHE: Lazy<Mutex<HashMap<String, (i64, Value)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Epic's own modes, which the public island list doesn't include.
const EPIC_MODES: &[&str] = &["experience_br", "experience_reload", "experience_blitz"];

async fn get(app: &AppHandle, url: &str) -> AppResult<Value> {
    crate::store::ensure_enabled(app)?;
    if let Some((t, v)) = CACHE.lock().unwrap().get(url) {
        if now_ms() - t < TTL_MS {
            return Ok(v.clone());
        }
    }
    let http = app.state::<AppState>().http.clone();
    let _permit = LIMIT.acquire().await.map_err(|_| AppError::msg("busy"))?;
    let mut resp = http.get(url).timeout(Duration::from_secs(20)).send().await.map_err(|e| AppError::msg(format!("Couldn't reach the server: {e}")))?;
    // Throttled: wait briefly and try once more.
    for wait in [1200u64, 2500] {
        if resp.status().as_u16() != 429 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(wait)).await;
        resp = http.get(url).timeout(Duration::from_secs(20)).send().await.map_err(|e| AppError::msg(format!("Couldn't reach the server: {e}")))?;
    }
    if resp.status().as_u16() == 404 {
        return Err(AppError::msg("Not found"));
    }
    if !resp.status().is_success() {
        return Err(AppError::msg(format!("The server answered {} so try again in a moment", resp.status())));
    }
    let v: Value = resp.json().await.map_err(|e| AppError::msg(format!("Unexpected response: {e}")))?;
    CACHE.lock().unwrap().insert(url.to_string(), (now_ms(), v.clone()));
    Ok(v)
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// An island code ("1865-4829-7018") or an Epic mode id ("experience_br"); nothing else is sent.
pub fn valid_island_code(c: &str) -> bool {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d{4}-\d{4}-\d{4}|[a-z][a-z0-9_]{2,60})$").unwrap());
    RE.is_match(c)
}

fn last_value(series: Option<&Value>) -> Option<f64> {
    series?.as_array()?.iter().rev().find_map(|p| p.get("value").and_then(|v| v.as_f64()))
}

fn day_range(days: i64) -> String {
    // `to` may not be in the future; ending at the current hour includes today's partial day.
    let now = chrono::Utc::now();
    let from = now.date_naive() - chrono::Duration::days(days);
    format!("from={}T00:00:00.000Z&to={}", from, now.format("%Y-%m-%dT%H:00:00.000Z"))
}

// ---- island artwork (FN Api): Epic's API has no images, so the island code is sent to fn-api.cc; cached a day ----

const FNAPI: &str = "https://prod.fn-api.cc/v1";
const ART_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const ART_MISS_TTL_MS: i64 = 30 * 60 * 1000;
static ART_LIMIT: Lazy<tokio::sync::Semaphore> = Lazy::new(|| tokio::sync::Semaphore::new(2));
/// Requests are spaced at least this far apart (4 a second, under FN Api's published limit).
const ART_GAP_MS: i64 = 250;
static ART_NEXT_SLOT: Lazy<Mutex<i64>> = Lazy::new(|| Mutex::new(0));
static ART_CACHE: Lazy<Mutex<HashMap<String, (i64, Option<Value>)>>> = Lazy::new(|| Mutex::new(HashMap::new()));
/// Set after a 429 so every request waits until FN Api says it's fine again.
static ART_PAUSED_UNTIL: Lazy<Mutex<i64>> = Lazy::new(|| Mutex::new(0));

/// Only image links on Epic's own CDN are accepted from the response.
fn epic_image(v: Option<&Value>) -> Option<String> {
    let u = v?.as_str()?;
    let host = u.strip_prefix("https://")?.split('/').next()?;
    (host == "epicgames.com" || host.ends_with(".epicgames.com") || host.ends_with(".unrealengine.com")).then(|| u.to_string())
}

/// The Fortnite update an artwork file was made for, from names like `FNBR_44-00_...` (44.00); None if absent.
fn art_update(url: &str) -> Option<(u32, u32)> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|[_/-])(?:FNBR|FNECO|FN)?_?(\d{2})[-.](\d{2})_").unwrap());
    let name = url.rsplit('/').next().unwrap_or(url);
    let c = RE.captures(name)?;
    Some((c[1].parse().ok()?, c[2].parse().ok()?))
}

/// The newest of several pictures by update number; unnumbered ones come last, ties keep order.
fn newest_art(list: &[Option<String>]) -> Option<String> {
    let mut best: Option<(&String, Option<(u32, u32)>)> = None;
    for u in list.iter().flatten() {
        let v = art_update(u);
        if best.as_ref().map(|(_, bv)| v > *bv).unwrap_or(true) {
            best = Some((u, v));
        }
    }
    best.map(|(u, _)| u.clone())
}

pub(crate) fn pick_island_art(meta: &Value) -> Option<Value> {
    let landscape = epic_image(meta.pointer("/image_urls/url_m"))
        .or_else(|| epic_image(meta.pointer("/image_artonly_urls/url_m")))
        .or_else(|| epic_image(meta.pointer("/image_url")))
        .or_else(|| epic_image(meta.pointer("/image_urls/url")))
        .or_else(|| epic_image(meta.pointer("/image_artonly_urls/url")));
    let portrait = epic_image(meta.pointer("/image_portrait_composite_urls/url"));
    let logo = epic_image(meta.pointer("/logo_image_urls/url_m"))
        .or_else(|| epic_image(meta.pointer("/logo_image_urls/url")))
        .or_else(|| epic_image(meta.pointer("/mode_settings_logo_image_urls/url")));
    // Epic modes also carry banner art: take the text-free picture with the newest update number in its name.
    let hero = newest_art(&[
        epic_image(meta.pointer("/hero_background_image_urls/url")),
        epic_image(meta.pointer("/mode_settings_background_image_urls/url")),
        epic_image(meta.pointer("/lobby_background_image_urls/url")),
    ]);
    let background = epic_image(meta.pointer("/background_image_urls/url"));
    let pop_out = epic_image(meta.pointer("/pop_out_image_urls/url"));
    // Full size for banners; the medium one above is for cards.
    let full = epic_image(meta.pointer("/image_urls/url")).or_else(|| epic_image(meta.pointer("/image_artonly_urls/url"))).or_else(|| landscape.clone());
    if landscape.is_none() && portrait.is_none() {
        return None;
    }
    Some(json!({ "landscape": landscape, "full": full, "portrait": portrait, "logo": logo, "hero": hero, "background": background, "popOut": pop_out }))
}

// FN Api's single lookup is limited to one request per 10 seconds, so use its bulk mirror, kept 6 hours.
const MIRROR_TTL_MS: i64 = 6 * 60 * 60 * 1000;
type Islands = std::sync::Arc<HashMap<String, Value>>;
static MIRROR: Lazy<tokio::sync::Mutex<(i64, Islands)>> = Lazy::new(Default::default);

async fn mirror(app: &AppHandle) -> Islands {
    let mut m = MIRROR.lock().await; // one download at a time; others wait for it
    if now_ms() - m.0 < MIRROR_TTL_MS {
        return m.1.clone();
    }
    let http = app.state::<AppState>().http.clone();
    let fetched = async {
        let r = http.get(format!("{FNAPI}/mnemonic?type=valkyrie:application")).timeout(Duration::from_secs(60)).send().await.ok()?;
        if !r.status().is_success() {
            return None;
        }
        r.json::<Value>().await.ok()
    }
    .await;
    match fetched.as_ref().and_then(|v| v.get("data")).and_then(|d| d.as_array()) {
        Some(list) => {
            let mut map = HashMap::new();
            for x in list {
                let Some(code) = x.get("mnemonic").and_then(|c| c.as_str()) else { continue };
                let meta = x.get("metadata").cloned().unwrap_or(Value::Null);
                let art = pick_island_art(&meta).or_else(|| {
                    epic_image(x.pointer("/images/medium")).or_else(|| epic_image(x.get("image"))).map(|u| json!({ "landscape": u, "portrait": null, "logo": null }))
                });
                map.insert(
                    code.to_string(),
                    json!({
                        "title": x.get("title"),
                        "creator": x.get("creator"),
                        "genres": meta.get("genre_labels").cloned().unwrap_or(json!([])),
                        "tagline": meta.get("tagline").and_then(|t| t.as_str()).map(|t| t.chars().take(400).collect::<String>()),
                        "art": art,
                    }),
                );
            }
            *m = (now_ms(), map.into());
        }
        // Couldn't refresh: keep what we had, and try again in 10 minutes.
        None => m.0 = now_ms() - MIRROR_TTL_MS + 10 * 60 * 1000,
    }
    m.1.clone()
}

/// Artwork for list cards: from the bulk mirror only, so pages never wait on the slow lookup.
async fn island_art_cached(app: &AppHandle, code: &str) -> Option<Value> {
    if crate::store::ensure_enabled(app).is_err() {
        return None;
    }
    mirror(app).await.get(code).and_then(|v| v.get("art")).filter(|a| !a.is_null()).cloned()
}

async fn island_art(app: &AppHandle, code: &str) -> Option<Value> {
    if let Some(a) = island_art_cached(app, code).await {
        return Some(a);
    }
    // Only player-made islands have link codes there; Epic's own modes use their official artwork.
    static CODE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}-\d{4}-\d{4}$").unwrap());
    if !CODE.is_match(code) || crate::store::ensure_enabled(app).is_err() {
        return None;
    }
    if let Some((t, v)) = ART_CACHE.lock().unwrap().get(code) {
        let ttl = if v.is_some() { ART_TTL_MS } else { ART_MISS_TTL_MS };
        if now_ms() - t < ttl {
            return v.clone();
        }
    }
    let http = app.state::<AppState>().http.clone();
    let _permit = ART_LIMIT.acquire().await.ok()?;
    let mut resp = None;
    for attempt in 0..2 {
        // Honour a cooldown FN Api asked for, then keep to the request spacing.
        let paused = *ART_PAUSED_UNTIL.lock().unwrap() - now_ms();
        if paused > 20_000 {
            return None; // a long cooldown: try again on a later visit
        }
        let slot = {
            let mut next = ART_NEXT_SLOT.lock().unwrap();
            let slot = (*next).max(now_ms()).max(now_ms() + paused.max(0));
            *next = slot + ART_GAP_MS;
            slot
        };
        let wait = slot - now_ms();
        if wait > 0 {
            tokio::time::sleep(Duration::from_millis(wait as u64)).await;
        }
        let r = http.get(format!("{FNAPI}/mnemonic/{code}")).timeout(Duration::from_secs(15)).send().await.ok()?;
        if r.status().as_u16() == 429 {
            let secs = r.headers().get("retry-after").and_then(|h| h.to_str().ok()).and_then(|s| s.trim().parse::<i64>().ok()).unwrap_or(10);
            *ART_PAUSED_UNTIL.lock().unwrap() = now_ms() + secs.clamp(1, 600) * 1000;
            if attempt == 0 {
                continue;
            }
            return None;
        }
        resp = Some(r);
        break;
    }
    let resp = resp?;
    let art = if resp.status().is_success() {
        let v: Value = resp.json().await.ok()?;
        v.pointer("/data/metadata").and_then(pick_island_art)
    } else {
        None
    };
    ART_CACHE.lock().unwrap().insert(code.to_string(), (now_ms(), art.clone()));
    art
}

async fn island_summary(app: &AppHandle, code: &str) -> Option<Value> {
    let info = get(app, &format!("{FN}/islands/{code}")).await.ok()?;
    let m = get(app, &format!("{FN}/islands/{code}/metrics/day")).await.ok();
    Some(json!({
        "code": code,
        "title": info.get("title"),
        "creator": info.get("creatorCode"),
        "tags": info.get("tags"),
        "peakPlayers": m.as_ref().and_then(|m| last_value(m.get("peakCCU"))),
        "plays": m.as_ref().and_then(|m| last_value(m.get("plays"))),
    }))
}

/// One island's artwork, fetched by each card after the list has shown (see `island_art`).
#[tauri::command]
pub async fn fortnite_island_art(app: AppHandle, code: String) -> AppResult<Option<Value>> {
    let code = code.trim().to_lowercase();
    if !valid_island_code(&code) {
        return Ok(None);
    }
    Ok(island_art_cached(&app, &code).await)
}

const DISCOVERY_TTL_MS: i64 = 10 * 60 * 1000;
static DISCOVERY: Lazy<tokio::sync::Mutex<(i64, Value)>> = Lazy::new(|| tokio::sync::Mutex::new((0, Value::Null)));

/// What Fortnite's Discover screen shows now (via FN Api): rows of islands with live players and Epic's artwork.
#[tauri::command]
pub async fn fortnite_discover(app: AppHandle) -> AppResult<Value> {
    crate::store::ensure_enabled(&app)?;
    let disc = {
        let mut d = DISCOVERY.lock().await;
        if now_ms() - d.0 >= DISCOVERY_TTL_MS || d.1.is_null() {
            let http = app.state::<AppState>().http.clone();
            let r = http.get(format!("{FNAPI}/discovery")).timeout(Duration::from_secs(30)).send().await.map_err(|e| AppError::msg(format!("Couldn't reach FN Api: {e}")))?;
            if !r.status().is_success() {
                if d.1.is_null() {
                    return Err(AppError::msg(format!("FN Api answered {} so try again in a moment", r.status())));
                }
            } else if let Ok(v) = r.json::<Value>().await {
                *d = (now_ms(), v);
            }
        }
        d.1.clone()
    };
    let mirror = mirror(&app).await;
    static CODE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}-\d{4}-\d{4}$").unwrap());
    let island = |r: &Value| -> Option<Value> {
        let code = r.get("linkCode")?.as_str()?;
        if !CODE.is_match(code) || r.get("isVisible").and_then(|v| v.as_bool()) == Some(false) {
            return None;
        }
        let m = mirror.get(code)?; // unknown islands have no title to show
        Some(json!({
            "code": code,
            "title": m.get("title"),
            "creator": m.get("creator"),
            "tags": m.get("genres"),
            "art": m.get("art"),
            "players": r.get("globalCcu"),
            "likePercent": r.get("likePercent"),
        }))
    };
    let surfaces = disc.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let mut all: HashMap<String, Value> = HashMap::new();
    let mut rows = vec![];
    for s in &surfaces {
        let browse = s.get("name").and_then(|n| n.as_str()).map(|n| n.ends_with("_Browse")).unwrap_or(false);
        for p in s.get("panels").and_then(|p| p.as_array()).into_iter().flatten() {
            let list: Vec<Value> = p.get("results").and_then(|r| r.as_array()).into_iter().flatten().filter_map(&island).collect();
            for i in &list {
                let code = i["code"].as_str().unwrap_or_default().to_string();
                let better = all.get(&code).map(|o| o["players"].as_i64().unwrap_or(0) < i["players"].as_i64().unwrap_or(0)).unwrap_or(true);
                if better {
                    all.insert(code, i.clone());
                }
            }
            let title = p.get("displayName").and_then(|t| t.as_str()).unwrap_or("").trim().to_string();
            if browse && !title.is_empty() && list.len() >= 4 {
                rows.push(json!({ "title": title, "islands": list }));
            }
        }
    }
    let mut popular: Vec<Value> = all.into_values().filter(|i| i["players"].as_i64().is_some()).collect();
    popular.sort_by_key(|i| -i["players"].as_i64().unwrap_or(0));
    popular.truncate(30);
    Ok(json!({ "popular": popular, "rows": rows, "fetchedAt": disc.get("fetchedAt") }))
}

/// Epic's modes with today's peak players, then a page of the public island list.
#[tauri::command]
pub async fn fortnite_islands(app: AppHandle, cursor: Option<String>) -> AppResult<Value> {
    let mut url = format!("{FN}/islands?size=24");
    if let Some(c) = cursor.as_deref().filter(|c| !c.is_empty()) {
        url.push_str(&format!("&after={}", enc(c)));
    }
    let page = get(&app, &url).await?;
    let codes: Vec<String> = page.get("data").and_then(|d| d.as_array()).into_iter().flatten().filter_map(|i| i.get("code")?.as_str().map(String::from)).collect();
    let mut tasks = vec![];
    let wanted: Vec<String> = if cursor.is_none() { EPIC_MODES.iter().map(|s| s.to_string()).chain(codes).collect() } else { codes };
    for code in wanted {
        let app = app.clone();
        tasks.push(tauri::async_runtime::spawn(async move { island_summary(&app, &code).await }));
    }
    let mut islands = vec![];
    for t in tasks {
        if let Ok(Some(v)) = t.await {
            islands.push(v);
        }
    }
    let (mut modes, rest): (Vec<Value>, Vec<Value>) = islands.into_iter().partition(|v| v.get("creator").and_then(|c| c.as_str()) == Some("epic"));
    if !modes.is_empty() {
        // Epic's modes get their own artwork and a live player count (the last 10 minutes).
        let mirror = if crate::store::ensure_enabled(&app).is_ok() { mirror(&app).await } else { Islands::default() };
        for m in modes.iter_mut() {
            let code = m["code"].as_str().unwrap_or_default().to_string();
            if let Some(x) = mirror.get(&code) {
                m["art"] = x["art"].clone();
                m["tagline"] = x["tagline"].clone();
            }
            let live = get(&app, &format!("{FN}/islands/{code}/metrics/minute")).await.ok();
            m["players"] = json!(live.as_ref().and_then(|l| last_value(l.get("peakCCU"))));
        }
        modes.sort_by(|a, b| b["players"].as_f64().or(b["peakPlayers"].as_f64()).unwrap_or(0.0).total_cmp(&a["players"].as_f64().or(a["peakPlayers"].as_f64()).unwrap_or(0.0)));
    }
    Ok(json!({ "modes": modes, "islands": rest, "next": page.pointer("/meta/page/nextCursor") }))
}

/// One island with a week of daily metrics and a day of hourly player counts.
#[tauri::command]
pub async fn fortnite_island(app: AppHandle, code: String) -> AppResult<Value> {
    let code = code.trim().to_lowercase();
    if !valid_island_code(&code) {
        return Err(AppError::msg("Island codes look like 1234-5678-9012"));
    }
    let info = get(&app, &format!("{FN}/islands/{code}")).await?;
    let days = get(&app, &format!("{FN}/islands/{code}/metrics/day?{}", day_range(7))).await.unwrap_or(Value::Null);
    let hours = get(&app, &format!("{FN}/islands/{code}/metrics/hour")).await.unwrap_or(Value::Null);
    let minutes = get(&app, &format!("{FN}/islands/{code}/metrics/minute")).await.unwrap_or(Value::Null);
    let art = island_art(&app, &code).await;
    let tagline = if crate::store::ensure_enabled(&app).is_ok() { mirror(&app).await.get(&code).map(|x| x["tagline"].clone()) } else { None };
    Ok(json!({ "info": info, "days": days, "hours": hours, "minutes": minutes, "art": art, "tagline": tagline }))
}

fn roblox_game(g: &Value) -> Value {
    json!({
        "universeId": g.get("universeId"),
        "placeId": g.get("rootPlaceId"),
        "name": g.get("name"),
        "playing": g.get("playerCount"),
        "up": g.get("totalUpVotes"),
        "down": g.get("totalDownVotes"),
        "creator": g.get("creatorName"),
        "verified": g.get("creatorHasVerifiedBadge"),
        "maturity": g.get("ageRecommendationDisplayName"),
        "genre": g.get("genreL1"),
    })
}

/// Icon URLs for a set of universes (the image itself goes through Stellar's image cache).
async fn roblox_icons(app: &AppHandle, ids: &[i64]) -> HashMap<i64, String> {
    let mut out = HashMap::new();
    for chunk in ids.chunks(50) {
        let list = chunk.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(v) = get(app, &format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={list}&size=512x512&format=Png&isCircular=false")).await {
            for t in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
                if let (Some(id), Some(url)) = (t.get("targetId").and_then(|x| x.as_i64()), t.get("imageUrl").and_then(|x| x.as_str())) {
                    out.insert(id, url.to_string());
                }
            }
        }
    }
    out
}

fn attach_icons(games: &mut [Value], icons: &HashMap<i64, String>) {
    for g in games {
        if let Some(id) = g.get("universeId").and_then(|x| x.as_i64()) {
            if let Some(u) = icons.get(&id) {
                g["icon"] = json!(u);
            }
        }
    }
}

fn session() -> String {
    format!("stellar-{}", now_ms() / 600_000)
}

/// Roblox's own home lists (Top Trending, Top Playing Now, ...), sponsored entries removed.
#[tauri::command]
pub async fn roblox_sorts(app: AppHandle) -> AppResult<Value> {
    let v = get(&app, &format!("https://apis.roblox.com/explore-api/v1/get-sorts?sessionId={}&device=computer&country=all", session())).await?;
    let mut sorts = vec![];
    let mut ids = vec![];
    for s in v.get("sorts").and_then(|x| x.as_array()).into_iter().flatten() {
        let Some(games) = s.get("games").and_then(|g| g.as_array()) else { continue };
        let list: Vec<Value> = games.iter().filter(|g| g.get("isSponsored").and_then(|x| x.as_bool()) != Some(true)).take(30).map(roblox_game).collect();
        if list.is_empty() {
            continue;
        }
        ids.extend(list.iter().filter_map(|g| g.get("universeId").and_then(|x| x.as_i64())));
        sorts.push((s.get("sortId").cloned().unwrap_or(Value::Null), s.get("sortDisplayName").cloned().unwrap_or(Value::Null), list));
    }
    ids.sort();
    ids.dedup();
    let icons = roblox_icons(&app, &ids).await;
    let mut out: Vec<Value> = sorts
        .into_iter()
        .map(|(id, name, mut games)| {
            attach_icons(&mut games, &icons);
            json!({ "id": id, "name": name, "games": games })
        })
        .collect();
    // The three most played get a 16:9 banner and their description for the page header.
    if let Some(top) = out.iter_mut().find(|s| s["id"] == "top-playing-now") {
        if let Some(games) = top["games"].as_array_mut() {
            games.sort_by_key(|g| -g["playing"].as_i64().unwrap_or(0));
            let ids: Vec<i64> = games.iter().take(3).filter_map(|g| g["universeId"].as_i64()).collect();
            let list = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
            let thumbs = get(&app, &format!("https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds={list}&size=768x432&format=Png&countPerUniverse=1")).await.ok();
            let details = get(&app, &format!("https://games.roblox.com/v1/games?universeIds={list}")).await.ok();
            for g in games.iter_mut().take(3) {
                let id = g["universeId"].as_i64();
                let thumb = thumbs.as_ref().and_then(|t| t["data"].as_array()).and_then(|d| d.iter().find(|x| x["universeId"].as_i64() == id)).and_then(|x| x.pointer("/thumbnails/0/imageUrl")).cloned();
                let detail = details.as_ref().and_then(|t| t["data"].as_array()).and_then(|d| d.iter().find(|x| x["id"].as_i64() == id)).cloned();
                g["banner"] = thumb.unwrap_or(Value::Null);
                if let Some(d) = detail {
                    g["description"] = d["description"].as_str().map(|s| json!(s.chars().take(400).collect::<String>())).unwrap_or(Value::Null);
                    g["visits"] = d["visits"].clone();
                }
            }
        }
    }
    Ok(json!(out))
}

#[tauri::command]
pub async fn roblox_search(app: AppHandle, query: String) -> AppResult<Value> {
    let q = query.trim();
    if q.is_empty() || q.len() > 80 {
        return Ok(json!([]));
    }
    let v = get(&app, &format!("https://apis.roblox.com/search-api/omni-search?searchQuery={}&sessionId={}&pageType=all", enc(q), session())).await?;
    let mut games: Vec<Value> = v
        .get("searchResults")
        .and_then(|x| x.as_array())
        .into_iter()
        .flatten()
        .filter(|g| g.get("contentGroupType").and_then(|x| x.as_str()) == Some("Game"))
        .flat_map(|g| g.get("contents").and_then(|c| c.as_array()).cloned().unwrap_or_default())
        .filter(|g| g.get("isSponsored").and_then(|x| x.as_bool()) != Some(true))
        .take(40)
        .map(|g| roblox_game(&g))
        .collect();
    let ids: Vec<i64> = games.iter().filter_map(|g| g.get("universeId").and_then(|x| x.as_i64())).collect();
    let icons = roblox_icons(&app, &ids).await;
    attach_icons(&mut games, &icons);
    Ok(json!(games))
}

/// Full details for one experience: description, stats, votes, screenshots and the first page of servers.
#[tauri::command]
pub async fn roblox_experience(app: AppHandle, universe_id: i64) -> AppResult<Value> {
    let d = get(&app, &format!("https://games.roblox.com/v1/games?universeIds={universe_id}")).await?;
    let game = d.pointer("/data/0").cloned().ok_or_else(|| AppError::msg("Not found"))?;
    let votes = get(&app, &format!("https://games.roblox.com/v1/games/votes?universeIds={universe_id}")).await.ok().and_then(|v| v.pointer("/data/0").cloned());
    let shots: Vec<String> = get(&app, &format!("https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds={universe_id}&size=768x432&format=Png&countPerUniverse=8"))
        .await
        .ok()
        .and_then(|v| v.pointer("/data/0/thumbnails").and_then(|t| t.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|t| t.get("imageUrl").and_then(|x| x.as_str()).map(String::from))
        .collect();
    let icon = roblox_icons(&app, &[universe_id]).await.remove(&universe_id);
    Ok(json!({ "game": game, "votes": votes, "screenshots": shots, "icon": icon }))
}

#[tauri::command]
pub async fn roblox_servers(app: AppHandle, place_id: i64, cursor: Option<String>, fewest_first: Option<bool>, hide_full: Option<bool>) -> AppResult<Value> {
    let order = if fewest_first.unwrap_or(false) { "Asc" } else { "Desc" };
    let mut url = format!(
        "https://games.roblox.com/v1/games/{place_id}/servers/Public?limit=50&sortOrder={order}&excludeFullGames={}",
        hide_full.unwrap_or(false)
    );
    if let Some(c) = cursor.as_deref().filter(|c| !c.is_empty()) {
        url.push_str(&format!("&cursor={}", enc(c)));
    }
    // Server lists change by the second; skip the cache.
    CACHE.lock().unwrap().remove(&url);
    let v = get(&app, &url).await?;
    let servers: Vec<Value> = v
        .get("data")
        .and_then(|x| x.as_array())
        .into_iter()
        .flatten()
        .map(|s| json!({ "id": s.get("id"), "playing": s.get("playing"), "maxPlayers": s.get("maxPlayers"), "ping": s.get("ping"), "fps": s.get("fps") }))
        .collect();
    Ok(json!({ "servers": servers, "next": v.get("nextPageCursor") }))
}

/// Opens Roblox at an experience, or a specific public server, through its official link.
#[tauri::command]
pub fn roblox_join(place_id: i64, server_id: Option<String>) -> AppResult<()> {
    static UUID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[0-9a-fA-F-]{36}$").unwrap());
    let mut uri = format!("roblox://experiences/start?placeId={place_id}");
    if let Some(s) = server_id {
        if !UUID.is_match(&s) {
            return Err(AppError::msg("That server id isn't valid"));
        }
        uri.push_str(&format!("&gameInstanceId={s}"));
    }
    tauri_plugin_opener::open_url(&uri, None::<&str>).map_err(|_| AppError::msg("Couldn't open Roblox so check it's installed"))
}

#[cfg(test)]
mod tests {

    #[test]
    fn newest_art_prefers_the_latest_update() {
        let old = Some("https://cdn2.unrealengine.com/cdn-uploader-FNBR_43-00_MSEE_HeroSpot_-1920x1080-01ee8de1.png".to_string());
        let new = Some("https://cdn2.unrealengine.com/cdn-uploader-FNBR_44-00_C8S1_DiscoverTile_Options_-1280x1080-6816b087.png".to_string());
        let lobby = Some("https://cdn2.unrealengine.com/links-admin-ForbiddenFruit_Lobby_NoFX1-6afcb860.jpg".to_string());
        assert_eq!(art_update(old.as_ref().unwrap()), Some((43, 0)));
        assert_eq!(art_update("https://cdn2.unrealengine.com/cdn-uploader-FNECO_39-40_Blitz_DiscoverPlaylistTile_-1280x1080-ad795b08.png"), Some((39, 40)));
        assert_eq!(art_update(lobby.as_ref().unwrap()), None);
        assert_eq!(newest_art(&[old.clone(), new.clone()]), new);
        assert_eq!(newest_art(&[lobby.clone(), old.clone()]), old);
        assert_eq!(newest_art(&[None, lobby.clone()]), lobby);
    }

    #[test]
    fn island_art_only_takes_epic_images() {
        let meta = json!({
            "image_artonly_urls": { "url_m": "https://cdn-0001.qstv.on.epicgames.com/abc/image/landscape_art_m.jpeg" },
            "image_portrait_composite_urls": { "url": "https://evil.example.com/x.jpg" },
            "logo_image_urls": { "url_m": "http://cdn-0001.qstv.on.epicgames.com/abc/image/logo_m.png" }
        });
        let art = pick_island_art(&meta).unwrap();
        assert_eq!(art["landscape"], "https://cdn-0001.qstv.on.epicgames.com/abc/image/landscape_art_m.jpeg");
        assert!(art["portrait"].is_null(), "non-Epic host refused");
        assert!(art["logo"].is_null(), "plain http refused");
        assert!(pick_island_art(&json!({ "image_url": "https://notepicgames.com/a.jpg" })).is_none());
    }

    use super::*;

    #[test]
    fn island_codes() {
        assert!(valid_island_code("1865-4829-7018"));
        assert!(valid_island_code("experience_br"));
        assert!(!valid_island_code("../islands"));
        assert!(!valid_island_code("1865-4829"));
        assert!(!valid_island_code("a?b=c"));
    }

    #[test]
    fn last_values() {
        let v = json!([{ "value": 3 }, { "value": 5 }, { "value": null }]);
        assert_eq!(last_value(Some(&v)), Some(5.0));
    }
}
