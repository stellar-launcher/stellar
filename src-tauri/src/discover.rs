//! Store discovery: ranked sections from Steam's public storefront data, cached 30 minutes.

use crate::error::{AppError, AppResult};
use crate::models::{normalize_title, now_ms};
use crate::state::AppState;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const TTL_MS: i64 = 30 * 60 * 1000;
static CACHE: Lazy<Mutex<Option<(i64, Discover)>>> = Lazy::new(|| Mutex::new(None));
static TAGS: Lazy<Mutex<HashMap<u64, String>>> = Lazy::new(|| Mutex::new(HashMap::new()));
const ASSET_BASE: &str = "https://shared.akamai.steamstatic.com/store_item_assets/";
const VIDEO_BASE: &str = "https://video.akamai.steamstatic.com/store_trailers/";

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub free: bool,
    pub final_formatted: Option<String>,
    pub initial_formatted: Option<String>,
    pub discount_percent: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub appid: u64,
    pub title: String,
    pub description: Option<String>,
    pub developer: Option<String>,
    pub release_ts: Option<i64>,
    pub coming_soon: bool,
    pub early_access: bool,
    pub review_label: Option<String>,
    pub review_percent: Option<i64>,
    pub review_count: i64,
    /// Portrait 600×900 library capsule.
    pub capsule: Option<String>,
    /// 616×353 landscape capsule.
    pub landscape: Option<String>,
    pub hero: Option<String>,
    pub logo: Option<String>,
    pub trailer: Option<String>,
    pub tags: Vec<String>,
    pub price: Option<Price>,
    pub store_url: String,
    /// "steam" or "epic": which store the price and link belong to.
    pub source: String,
    /// Epic free-game promotion window (unix seconds), when this is a giveaway.
    pub promo_start: Option<i64>,
    pub promo_end: Option<i64>,
    /// The store says it's free, not just without a price.
    #[serde(skip)]
    pub is_free: bool,
    #[serde(skip)]
    pub adult: bool,
    #[serde(skip)]
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Discover {
    pub region: String,
    pub featured: Vec<Item>,
    pub new_releases: Vec<Item>,
    pub top_sellers: Vec<Item>,
    pub deals: Vec<Item>,
    pub most_played: Vec<Item>,
    pub coming_soon: Vec<Item>,
    /// Epic Games Store: free games now and next.
    pub epic_free: Vec<Item>,
    /// Epic Games Store deals on well-reviewed games (prices from CheapShark, in US dollars).
    pub epic_deals: Vec<Item>,
    pub fetched_at: i64,
}

/// The user's country from the Windows region setting (used for prices and currency).
pub fn region() -> String {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Globalization::{GetUserDefaultGeoName, GetUserDefaultLocaleName};
        let mut buf = [0u16; 85];
        let two = |c: &str| c.len() == 2 && c.chars().all(|x| x.is_ascii_alphabetic());
        // The country set in Windows, not the format its dates are in.
        let n = GetUserDefaultGeoName(buf.as_mut_ptr(), buf.len() as i32);
        if n > 1 {
            let cc = String::from_utf16_lossy(&buf[..(n as usize - 1)]);
            if two(&cc) {
                return cc.to_ascii_uppercase();
            }
        }
        let n = GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32);
        if n > 1 {
            let name = String::from_utf16_lossy(&buf[..(n as usize - 1)]);
            if let Some(cc) = name.rsplit('-').next().filter(|c| two(c)) {
                return cc.to_ascii_uppercase();
            }
        }
    }
    "US".to_string()
}

// ------------------------------------------------------------------ scoring

/// Review score smoothed towards 70% with the weight of 300 reviews.
pub fn quality(percent: Option<i64>, count: i64) -> f64 {
    let p = percent.unwrap_or(0) as f64 / 100.0;
    let n = count.max(0) as f64;
    (p * n + 0.70 * 300.0) / (n + 300.0)
}

pub fn popularity(count: i64) -> f64 {
    ((1.0 + count.max(0) as f64).ln() / (1.0 + 300_000f64).ln()).clamp(0.0, 1.0)
}

pub fn recency(release_ts: Option<i64>, now_s: i64) -> f64 {
    match release_ts {
        Some(t) if t <= now_s => (-((now_s - t) as f64 / 86400.0) / 180.0).exp(),
        _ => 0.0,
    }
}

/// Released, enough reviews to judge, and reviewed well.
pub fn is_good(it: &Item, min_quality: f64) -> bool {
    !it.coming_soon && it.review_count >= 150 && quality(it.review_percent, it.review_count) >= min_quality
}

fn score(it: &Item, now_s: i64) -> f64 {
    let q = quality(it.review_percent, it.review_count);
    0.4 * q + 0.4 * popularity(it.review_count) + 0.2 * recency(it.release_ts, now_s)
}

/// Spotlight ranking: big, well-loved games first, with a lift for recent ones.
pub fn spotlight(it: &Item, now_s: i64) -> f64 {
    quality(it.review_percent, it.review_count) * popularity(it.review_count).powf(1.5) * (1.0 + 0.6 * recency(it.release_ts, now_s))
}

// ------------------------------------------------------------------ fetching

async fn search_ids(http: &reqwest::Client, query: &str, cc: &str, count: usize) -> Vec<u64> {
    let url = format!("https://store.steampowered.com/search/results/?{query}&category1=998&count={count}&infinite=1&cc={cc}&l=english&ndl=1");
    let Ok(resp) = http.get(url).timeout(Duration::from_secs(20)).send().await else { return vec![] };
    let Ok(v) = resp.json::<serde_json::Value>().await else { return vec![] };
    let html = v.get("results_html").and_then(|h| h.as_str()).unwrap_or("");
    parse_search_ids(html)
}

pub fn parse_search_ids(html: &str) -> Vec<u64> {
    let mut out = vec![];
    for part in html.split("data-ds-appid=\"").skip(1) {
        // Bundles list several ids ("1,2,3"); only single games are used.
        let raw: String = part.chars().take_while(|c| *c != '"').collect();
        if let Ok(id) = raw.parse::<u64>() {
            if !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

async fn most_played_ids(http: &reqwest::Client) -> Vec<u64> {
    let Ok(resp) = http.get("https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/").timeout(Duration::from_secs(20)).send().await else {
        return vec![];
    };
    let Ok(v) = resp.json::<serde_json::Value>().await else { return vec![] };
    v.pointer("/response/ranks")
        .and_then(|r| r.as_array())
        .map(|a| a.iter().filter_map(|r| r.get("appid")?.as_u64()).take(60).collect())
        .unwrap_or_default()
}

async fn ensure_tags(http: &reqwest::Client) {
    if !TAGS.lock().unwrap().is_empty() {
        return;
    }
    let Ok(resp) = http.get("https://api.steampowered.com/IStoreService/GetTagList/v1/?language=english").timeout(Duration::from_secs(20)).send().await else {
        return;
    };
    let Ok(v) = resp.json::<serde_json::Value>().await else { return };
    if let Some(a) = v.pointer("/response/tags").and_then(|t| t.as_array()) {
        let mut m = TAGS.lock().unwrap();
        for t in a {
            if let (Some(id), Some(name)) = (t.get("tagid").and_then(|x| x.as_u64()), t.get("name").and_then(|x| x.as_str())) {
                m.insert(id, name.to_string());
            }
        }
    }
}

pub fn parse_item(v: &serde_json::Value, now_s: i64) -> Option<Item> {
    if v.get("success").and_then(|s| s.as_i64()) != Some(1) || v.get("visible").and_then(|s| s.as_bool()) == Some(false) {
        return None;
    }
    // type 0 = game
    if v.get("type").and_then(|t| t.as_i64()).unwrap_or(0) != 0 {
        return None;
    }
    let appid = v.get("appid").and_then(|a| a.as_u64())?;
    let title = v.get("name").and_then(|n| n.as_str())?.to_string();
    let assets = v.get("assets");
    let fmt = assets.and_then(|a| a.get("asset_url_format")).and_then(|f| f.as_str()).map(|f| f.split('?').next().unwrap_or(f).to_string());
    let asset = |keys: &[&str]| -> Option<String> {
        let fmt = fmt.as_ref()?;
        keys.iter().find_map(|k| assets?.get(*k)?.as_str()).map(|f| format!("{ASSET_BASE}{}", fmt.replace("${FILENAME}", f)))
    };
    let release = v.get("release");
    let release_ts = release
        .and_then(|r| r.get("release_from_early_access_date").or_else(|| r.get("steam_release_date")))
        .and_then(|d| d.as_i64())
        .filter(|d| *d > 0)
        .or_else(|| release.and_then(|r| r.get("steam_release_date")).and_then(|d| d.as_i64()));
    let coming_soon = release.and_then(|r| r.get("is_coming_soon")).and_then(|c| c.as_bool()).unwrap_or(false)
        || release_ts.map(|t| t > now_s).unwrap_or(false);
    let reviews = v.pointer("/reviews/summary_filtered");
    let trailer = v.pointer("/trailers/highlights").and_then(|h| h.as_array()).and_then(|h| {
        h.iter().find_map(|t| {
            t.get("adaptive_trailers")?.as_array()?.iter().find_map(|a| {
                (a.get("encoding")?.as_str()? == "hls_h264").then(|| a.get("cdn_path")?.as_str().map(|p| format!("{VIDEO_BASE}{p}")))?
            })
        })
    });
    let tags = {
        let names = TAGS.lock().unwrap();
        v.get("tagids")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|t| names.get(&t.as_u64()?).cloned())
                    // Content warnings belong in the age rating, not the genre chips.
                    .filter(|n| !["Nudity", "Sexual Content", "Mature", "NSFW", "Hentai", "Gore"].contains(&n.as_str()))
                    .take(5)
                    .collect()
            })
            .unwrap_or_default()
    };
    let descriptors: Vec<i64> = v.get("content_descriptorids").and_then(|c| c.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default();
    let slug = v.get("store_url_path").and_then(|p| p.as_str()).unwrap_or("");
    Some(Item {
        appid,
        title,
        description: v.pointer("/basic_info/short_description").and_then(|d| d.as_str()).map(String::from),
        developer: v.pointer("/basic_info/developers/0/name").and_then(|d| d.as_str()).map(String::from),
        release_ts,
        coming_soon,
        early_access: v.get("is_early_access").and_then(|e| e.as_bool()).unwrap_or(false),
        review_label: reviews.and_then(|r| r.get("review_score_label")).and_then(|l| l.as_str()).map(String::from),
        review_percent: reviews.and_then(|r| r.get("percent_positive")).and_then(|p| p.as_i64()),
        review_count: reviews.and_then(|r| r.get("review_count")).and_then(|c| c.as_i64()).unwrap_or(0),
        capsule: asset(&["library_capsule_2x", "library_capsule"]),
        landscape: asset(&["main_capsule", "header"]),
        hero: asset(&["library_hero", "page_background"]),
        logo: asset(&["library_logo_2x", "library_logo"]).or_else(|| Some(format!("{ASSET_BASE}steam/apps/{appid}/logo.png"))),
        trailer,
        tags,
        price: None,
        source: "steam".into(),
        promo_start: None,
        promo_end: None,
        store_url: if slug.is_empty() { format!("https://store.steampowered.com/app/{appid}") } else { format!("https://store.steampowered.com/{slug}") },
        is_free: v.get("is_free").and_then(|f| f.as_bool()).unwrap_or(false),
        // 3: adult-only sexual content, 4: frequent nudity or sexual content
        adult: descriptors.iter().any(|d| *d == 3 || *d == 4),
        score: 0.0,
    })
}

async fn items(http: &reqwest::Client, ids: &[u64], cc: &str) -> Vec<Item> {
    let now_s = now_ms() / 1000;
    let mut out = vec![];
    for chunk in ids.chunks(50) {
        let input = serde_json::json!({
            "ids": chunk.iter().map(|id| serde_json::json!({ "appid": id })).collect::<Vec<_>>(),
            "context": { "language": "english", "country_code": cc },
            "data_request": {
                "include_assets": true, "include_release": true, "include_reviews": true,
                "include_basic_info": true, "include_trailers": true, "include_tag_count": 8
            }
        });
        let Ok(resp) = http
            .get("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/")
            .query(&[("input_json", input.to_string())])
            .timeout(Duration::from_secs(25))
            .send()
            .await
        else {
            continue;
        };
        let Ok(v) = resp.json::<serde_json::Value>().await else { continue };
        if let Some(a) = v.pointer("/response/store_items").and_then(|a| a.as_array()) {
            out.extend(a.iter().filter_map(|i| parse_item(i, now_s)));
        }
    }
    out
}

async fn prices(http: &reqwest::Client, items: &mut [Item], cc: &str) {
    let ids: Vec<u64> = items.iter().filter(|i| !i.coming_soon).map(|i| i.appid).collect();
    let free: HashSet<u64> = items.iter().filter(|i| i.is_free).map(|i| i.appid).collect();
    let mut found: HashMap<u64, Price> = HashMap::new();
    for chunk in ids.chunks(60) {
        let list = chunk.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        let Ok(resp) = http
            .get("https://store.steampowered.com/api/appdetails")
            .query(&[("appids", list.as_str()), ("filters", "price_overview"), ("cc", cc)])
            .timeout(Duration::from_secs(25))
            .send()
            .await
        else {
            continue;
        };
        let Ok(v) = resp.json::<serde_json::Value>().await else { continue };
        for id in chunk {
            let Some(entry) = v.get(id.to_string()) else { continue };
            if entry.get("success").and_then(|s| s.as_bool()) != Some(true) {
                continue;
            }
            let p = entry.pointer("/data/price_overview");
            found.insert(
                *id,
                match p {
                    Some(p) => Price {
                        free: false,
                        final_formatted: p.get("final_formatted").and_then(|s| s.as_str()).map(String::from),
                        initial_formatted: p.get("initial_formatted").and_then(|s| s.as_str()).map(String::from),
                        discount_percent: p.get("discount_percent").and_then(|d| d.as_i64()).unwrap_or(0),
                    },
                    // Without a price it's free, or can't be bought here: the store says which.
                    None if free.contains(id) => Price { free: true, ..Default::default() },
                    None => continue,
                },
            );
        }
    }
    for it in items.iter_mut() {
        it.price = found.remove(&it.appid);
    }
}

/// Steam app IDs and normalised titles of games already in the library.
fn owned(app: &AppHandle) -> (HashSet<u64>, HashSet<String>) {
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    let mut ids = HashSet::new();
    let mut titles = HashSet::new();
    if let Ok(mut stmt) = conn.prepare("SELECT source, source_id, COALESCE(u_title, title) FROM games") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) {
            for (src, sid, title) in rows.flatten() {
                if src == "steam" {
                    if let Ok(id) = sid.parse() {
                        ids.insert(id);
                    }
                }
                titles.insert(normalize_title(&title));
            }
        }
    }
    (ids, titles)
}

pub fn rank(pool: &[u64], by_id: &HashMap<u64, Item>, keep: impl Fn(&Item) -> bool, sort: bool, now_s: i64, take: usize) -> Vec<Item> {
    let mut v: Vec<Item> = pool
        .iter()
        .filter_map(|id| by_id.get(id))
        .filter(|i| keep(i))
        .cloned()
        .map(|mut i| {
            i.score = score(&i, now_s);
            i
        })
        .collect();
    if sort {
        v.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    }
    v.truncate(take);
    v
}

pub async fn discover(app: &AppHandle, refresh: bool) -> AppResult<Discover> {
    {
        let state = app.state::<AppState>();
        let conn = state.db.lock().unwrap();
        if !crate::db::setting_bool(&conn, "storeEnabled", true) {
            return Err(AppError::msg("The online store is turned off in Settings → Privacy"));
        }
    }
    if !refresh {
        if let Some((t, d)) = CACHE.lock().unwrap().as_ref() {
            if now_ms() - t < TTL_MS {
                return Ok(d.clone());
            }
        }
    }
    let http = app.state::<AppState>().http.clone();
    let cc = region();
    ensure_tags(&http).await;
    let (popular_new, top, specials, upcoming, played) = tokio::join!(
        search_ids(&http, "filter=popularnew", &cc, 75),
        search_ids(&http, "filter=topsellers", &cc, 50),
        search_ids(&http, "specials=1&filter=topsellers", &cc, 50),
        search_ids(&http, "filter=popularcomingsoon", &cc, 30),
        most_played_ids(&http),
    );
    if popular_new.is_empty() && top.is_empty() {
        return Err(AppError::msg("Couldn't reach the Steam store so check your connection and try again"));
    }
    let mut all: Vec<u64> = vec![];
    for id in popular_new.iter().chain(&top).chain(&specials).chain(&upcoming).chain(&played) {
        if !all.contains(id) {
            all.push(*id);
        }
    }
    let mut list = items(&http, &all, &cc).await;
    if list.is_empty() {
        return Err(AppError::msg("The Steam store is busy right now so try again in a few minutes"));
    }
    prices(&http, &mut list, &cc).await;

    let (owned_ids, owned_titles) = owned(app);
    let by_id: HashMap<u64, Item> = list
        .into_iter()
        .filter(|i| !i.adult && !owned_ids.contains(&i.appid) && !owned_titles.contains(&normalize_title(&i.title)))
        .map(|i| (i.appid, i))
        .collect();
    let now_s = now_ms() / 1000;
    let days = |i: &Item| i.release_ts.map(|t| (now_s - t) / 86400).unwrap_or(i64::MAX);

    let new_releases = rank(&popular_new, &by_id, |i| is_good(i, 0.74) && i.review_count >= 2_000 && days(i) <= 180, true, now_s, 16);
    let mut featured_pool: Vec<u64> = popular_new.clone();
    featured_pool.extend(&top);
    let featured = {
        let mut f = rank(&featured_pool, &by_id, |i| is_good(i, 0.76) && i.review_count >= 20_000 && days(i) <= 540 && i.hero.is_some(), false, now_s, 200);
        f.sort_by(|a, b| {
            let s = |i: &Item| spotlight(i, now_s) * if i.trailer.is_some() { 1.1 } else { 1.0 };
            s(b).partial_cmp(&s(a)).unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut seen = HashSet::new();
        f.retain(|i| seen.insert(i.appid));
        f.truncate(6);
        f
    };
    let top_sellers = rank(&top, &by_id, |i| is_good(i, 0.70), false, now_s, 15);
    let mut deals = rank(
        &specials,
        &by_id,
        |i| is_good(i, 0.75) && i.price.as_ref().map(|p| p.discount_percent >= 15).unwrap_or(false),
        false,
        now_s,
        200,
    );
    deals.sort_by(|a, b| {
        let s = |i: &Item| quality(i.review_percent, i.review_count) * (0.5 + popularity(i.review_count)) * (0.5 + i.price.as_ref().map(|p| p.discount_percent).unwrap_or(0) as f64 / 100.0);
        s(b).partial_cmp(&s(a)).unwrap_or(std::cmp::Ordering::Equal)
    });
    deals.truncate(12);
    let most_played = rank(&played, &by_id, |i| is_good(i, 0.60), false, now_s, 12);
    let coming_soon = rank(&upcoming, &by_id, |i| i.coming_soon && i.capsule.is_some(), false, now_s, 12);

    let (epic_free, epic_deals) = tokio::join!(epic_free_games(&http, &cc), epic_deals(app, &http, &cc));
    let epic_free: Vec<Item> = epic_free.into_iter().filter(|i| !owned_titles.contains(&normalize_title(&i.title))).collect();
    let free_titles: HashSet<String> = epic_free.iter().map(|i| normalize_title(&i.title)).collect();
    let epic_deals = epic_deals
        .into_iter()
        .filter(|i| {
            let t = normalize_title(&i.title);
            !owned_titles.contains(&t) && !free_titles.contains(&t) && !owned_ids.contains(&i.appid)
        })
        .collect();
    let d = Discover { region: cc, featured, new_releases, top_sellers, deals, most_played, coming_soon, epic_free, epic_deals, fetched_at: now_ms() };
    // Half an answer is shown but not kept, so the next visit asks again.
    if by_id.len() * 2 >= all.len() && by_id.values().any(|i| i.price.is_some()) {
        *CACHE.lock().unwrap() = Some((now_ms(), d.clone()));
    }
    Ok(d)
}

// ------------------------------------------------------------------ Epic Games Store

fn iso_to_unix(s: &str) -> Option<i64> {
    // "2026-12-11T16:00:00.000Z"
    let s = s.trim_end_matches('Z');
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let mut t = time.split(':');
    let h: i64 = t.next()?.parse().ok()?;
    let mi: i64 = t.next()?.parse().ok()?;
    // days from civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days * 86400 + h * 3600 + mi * 60)
}

/// Epic's public free-games feed: games free right now, and the ones coming next.
pub fn parse_epic_free(v: &serde_json::Value, now_s: i64) -> Vec<Item> {
    let Some(els) = v.pointer("/data/Catalog/searchStore/elements").and_then(|e| e.as_array()) else { return vec![] };
    let mut out = vec![];
    for e in els {
        let offer = e.get("offerType").and_then(|o| o.as_str()).unwrap_or("");
        if !matches!(offer, "BASE_GAME" | "BUNDLE") {
            continue;
        }
        let title = e.get("title").and_then(|t| t.as_str()).unwrap_or("").to_string();
        if title.is_empty() || title.to_lowercase().starts_with("mystery game") {
            continue;
        }
        // A 100%-off promotional offer, now or upcoming.
        let window = |key: &str| -> Option<(i64, i64)> {
            e.pointer(&format!("/promotions/{key}"))?.as_array()?.iter().flat_map(|p| p.get("promotionalOffers").and_then(|o| o.as_array()).cloned().unwrap_or_default()).find_map(|o| {
                let pct = o.pointer("/discountSetting/discountPercentage")?.as_i64()?;
                if pct != 0 {
                    return None;
                }
                Some((iso_to_unix(o.get("startDate")?.as_str()?)?, iso_to_unix(o.get("endDate")?.as_str()?)?))
            })
        };
        let (start, end) = match window("promotionalOffers").or_else(|| window("upcomingPromotionalOffers")) {
            Some(w) => w,
            None => continue,
        };
        if end < now_s {
            continue;
        }
        let img = |kinds: &[&str]| {
            kinds.iter().find_map(|k| {
                e.get("keyImages")?.as_array()?.iter().find(|i| i.get("type").and_then(|t| t.as_str()) == Some(*k))?.get("url")?.as_str().map(String::from)
            })
        };
        let slug = e
            .pointer("/catalogNs/mappings/0/pageSlug")
            .or_else(|| e.pointer("/offerMappings/0/pageSlug"))
            .and_then(|s| s.as_str())
            .map(String::from)
            .or_else(|| e.get("productSlug").and_then(|s| s.as_str()).map(|s| s.trim_end_matches("/home").to_string()))
            .filter(|s| !s.is_empty());
        let original = e.pointer("/price/totalPrice/fmtPrice/originalPrice").and_then(|p| p.as_str()).map(String::from);
        let free_now = start <= now_s;
        out.push(Item {
            title,
            description: e.get("description").and_then(|d| d.as_str()).map(String::from),
            developer: e.get("seller").and_then(|s| s.get("name")).and_then(|n| n.as_str()).map(String::from),
            capsule: img(&["OfferImageTall", "Thumbnail", "DieselStoreFrontTall"]),
            landscape: img(&["OfferImageWide", "DieselStoreFrontWide"]),
            hero: img(&["OfferImageWide", "DieselStoreFrontWide"]),
            price: Some(Price {
                free: free_now,
                final_formatted: Some(if free_now { "Free".into() } else { original.clone().unwrap_or_default() }),
                initial_formatted: original,
                discount_percent: if free_now { 100 } else { 0 },
            }),
            store_url: match slug {
                Some(s) => format!("https://store.epicgames.com/p/{s}"),
                None => "https://store.epicgames.com/free-games".into(),
            },
            source: "epic".into(),
            promo_start: Some(start),
            promo_end: Some(end),
            ..Default::default()
        });
    }
    out.sort_by_key(|i| i.promo_start.unwrap_or(0));
    out
}

async fn epic_free_games(http: &reqwest::Client, cc: &str) -> Vec<Item> {
    let url = format!("https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=en-GB&country={cc}&allowCountries={cc}");
    let Ok(resp) = http.get(url).timeout(Duration::from_secs(20)).send().await else { return vec![] };
    let Ok(v) = resp.json::<serde_json::Value>().await else { return vec![] };
    parse_epic_free(&v, now_ms() / 1000)
}

/// Epic deals from CheapShark, kept for games with a good Steam or Metacritic record, with Steam artwork.
async fn epic_deals(app: &AppHandle, http: &reqwest::Client, cc: &str) -> Vec<Item> {
    let q: Vec<(String, String)> = [("storeID", "25"), ("sortBy", "Deal Rating"), ("pageSize", "60"), ("onSale", "1")]
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    let Ok(v) = crate::store::get_json(app, "/deals", &q).await else { return vec![] };
    let Some(deals) = v.as_array() else { return vec![] };
    let num = |d: &serde_json::Value, k: &str| d.get(k).and_then(|x| x.as_str()).and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0);
    let mut picked: Vec<(u64, serde_json::Value)> = vec![];
    for d in deals {
        let good = (num(d, "steamRatingPercent") >= 75.0 && num(d, "steamRatingCount") >= 1000.0) || num(d, "metacriticScore") >= 75.0;
        let Some(appid) = d.get("steamAppID").and_then(|x| x.as_str()).and_then(|x| x.parse::<u64>().ok()) else { continue };
        if good && num(d, "savings") >= 15.0 && !picked.iter().any(|(a, _)| *a == appid) {
            picked.push((appid, d.clone()));
        }
    }
    let ids: Vec<u64> = picked.iter().map(|(a, _)| *a).collect();
    let steam: HashMap<u64, Item> = items(http, &ids, cc).await.into_iter().map(|i| (i.appid, i)).collect();
    let usd = |x: f64| if x == 0.0 { "Free".to_string() } else { format!("${x:.2}") };
    let mut out = vec![];
    for (appid, d) in picked {
        let Some(mut it) = steam.get(&appid).cloned() else { continue };
        if it.adult {
            continue;
        }
        let sale = num(&d, "salePrice");
        it.price = Some(Price {
            free: sale == 0.0,
            final_formatted: Some(usd(sale)),
            initial_formatted: Some(usd(num(&d, "normalPrice"))),
            discount_percent: num(&d, "savings").round() as i64,
        });
        it.source = "epic".into();
        if let Some(id) = d.get("dealID").and_then(|x| x.as_str()) {
            it.store_url = format!("https://www.cheapshark.com/redirect?dealID={id}");
        }
        out.push(it);
        if out.len() >= 12 {
            break;
        }
    }
    out
}

// ------------------------------------------------------------------ one game

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub kind: String,
    pub url: String,
    pub thumb: String,
    /// Full-size still for a trailer, shown before it plays and after it ends.
    pub poster: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoreApp {
    pub item: Item,
    pub about: Option<String>,
    pub publisher: Option<String>,
    pub release_text: Option<String>,
    pub genres: Vec<String>,
    pub platforms: Vec<String>,
    pub pegi_rating: Option<String>,
    pub pegi_descriptors: Vec<String>,
    pub media: Vec<Media>,
    pub website: Option<String>,
}

fn strip_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    let mut tag = String::new();
    for c in s.chars() {
        match c {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' => {
                in_tag = false;
                let t = tag.to_ascii_lowercase();
                if t.starts_with("br") || t.starts_with("/p") || t.starts_with("/h") || t.starts_with("/li") {
                    out.push('\n');
                }
            }
            _ if in_tag => tag.push(c),
            _ => out.push(c),
        }
    }
    let out = out.replace("&quot;", "\"").replace("&amp;", "&").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ");
    out.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n\n")
}

pub async fn app_details(app: &AppHandle, appid: u64) -> AppResult<StoreApp> {
    crate::store::ensure_enabled(app)?;
    let http = app.state::<AppState>().http.clone();
    let cc = region();
    ensure_tags(&http).await;
    let mut list = items(&http, &[appid], &cc).await;
    prices(&http, &mut list, &cc).await;
    let mut item = list.pop().ok_or_else(|| AppError::msg("This game isn't available on the Steam store"))?;
    item.score = 0.0;
    let v: serde_json::Value = http
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[("appids", appid.to_string()), ("cc", cc.clone()), ("l", "english".into())])
        .timeout(Duration::from_secs(25))
        .send()
        .await?
        .json()
        .await?;
    let data = v.get(appid.to_string()).and_then(|e| e.get("data")).cloned().unwrap_or_default();
    let (pegi_rating, pegi_descriptors) = crate::metadata::steam_pegi(&data);
    let mut media = vec![];
    if let Some(movies) = data.get("movies").and_then(|m| m.as_array()) {
        for m in movies.iter().take(6) {
            if let (Some(u), Some(t)) = (m.get("hls_h264").and_then(|x| x.as_str()), m.get("thumbnail").and_then(|x| x.as_str())) {
                // Steam keeps the trailer's full-size still next to its thumbnail.
                let poster = t.contains("movie.293x165").then(|| t.replace("movie.293x165", "movie_full"));
                media.push(Media { kind: "video".into(), url: u.into(), thumb: t.into(), poster });
            }
        }
    }
    if let Some(shots) = data.get("screenshots").and_then(|m| m.as_array()) {
        for s in shots.iter().take(16) {
            if let (Some(u), Some(t)) = (s.get("path_full").and_then(|x| x.as_str()), s.get("path_thumbnail").and_then(|x| x.as_str())) {
                media.push(Media { kind: "image".into(), url: u.into(), thumb: t.into(), poster: None });
            }
        }
    }
    let list_of = |k: &str, field: &str| -> Vec<String> {
        data.get(k).and_then(|g| g.as_array()).map(|a| a.iter().filter_map(|g| g.get(field)?.as_str().map(String::from)).collect()).unwrap_or_default()
    };
    let platforms = data
        .get("platforms")
        .and_then(|p| p.as_object())
        .map(|o| o.iter().filter(|(_, v)| v.as_bool() == Some(true)).map(|(k, _)| k.clone()).collect())
        .unwrap_or_default();
    Ok(StoreApp {
        about: data.get("about_the_game").and_then(|d| d.as_str()).map(strip_html).filter(|s| !s.is_empty()),
        publisher: data.pointer("/publishers/0").and_then(|p| p.as_str()).map(String::from),
        release_text: data.pointer("/release_date/date").and_then(|d| d.as_str()).map(String::from),
        genres: list_of("genres", "description"),
        platforms,
        pegi_rating,
        pegi_descriptors,
        media,
        website: data.get("website").and_then(|w| w.as_str()).filter(|w| w.starts_with("https://")).map(String::from),
        item,
    })
}

// ------------------------------------------------------------------ picked for you

static FOR_YOU: Lazy<Mutex<HashMap<String, (i64, Vec<Item>)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Turns Steam tag names into tag ids, ignoring names Steam doesn't know.
fn tag_ids(names: &[String]) -> Vec<(u64, String)> {
    let tags = TAGS.lock().unwrap();
    names
        .iter()
        .filter_map(|n| tags.iter().find(|(_, v)| v.eq_ignore_ascii_case(n.trim())).map(|(id, v)| (*id, v.clone())))
        .collect()
}

/// Well-reviewed games sharing your favourite tags; only Steam tag names leave this PC, never your library.
pub async fn for_you(app: &AppHandle, tags: Vec<String>) -> AppResult<Vec<Item>> {
    crate::store::ensure_enabled(app)?;
    let tags: Vec<String> = tags.into_iter().filter(|t| !t.trim().is_empty() && t.len() < 60).take(4).collect();
    if tags.is_empty() {
        return Ok(vec![]);
    }
    let key = tags.join("|").to_lowercase();
    if let Some((t, v)) = FOR_YOU.lock().unwrap().get(&key) {
        if now_ms() - t < TTL_MS {
            return Ok(v.clone());
        }
    }
    let http = app.state::<AppState>().http.clone();
    let cc = region();
    ensure_tags(&http).await;
    let ids = tag_ids(&tags);
    if ids.is_empty() {
        return Ok(vec![]);
    }
    // Pairs of tags find games that are alike in more than one way; single tags fill the gaps.
    let mut queries: Vec<String> = vec![];
    for i in 0..ids.len() {
        for j in i + 1..ids.len() {
            queries.push(format!("tags={}%2C{}&filter=topsellers", ids[i].0, ids[j].0));
        }
    }
    for (id, _) in ids.iter().take(2) {
        queries.push(format!("tags={id}&filter=topsellers"));
    }
    let tasks: Vec<_> = queries
        .iter()
        .map(|q| {
            let (http, cc, q) = (http.clone(), cc.clone(), q.clone());
            tauri::async_runtime::spawn(async move { search_ids(&http, &q, &cc, 40).await })
        })
        .collect();
    let mut results = vec![];
    for t in tasks {
        results.push(t.await.unwrap_or_default());
    }
    let mut hits: HashMap<u64, f64> = HashMap::new();
    for (qi, list) in results.iter().enumerate() {
        let pair = qi < queries.len() - ids.len().min(2);
        for (rank, id) in list.iter().enumerate() {
            *hits.entry(*id).or_default() += if pair { 2.0 } else { 1.0 } * (1.0 - rank as f64 / 80.0);
        }
    }
    let mut ranked: Vec<(u64, f64)> = hits.into_iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top: Vec<u64> = ranked.iter().take(60).map(|(id, _)| *id).collect();
    let mut list = items(&http, &top, &cc).await;
    prices(&http, &mut list, &cc).await;
    let (owned_ids, owned_titles) = owned(app);
    let score: HashMap<u64, f64> = ranked.into_iter().collect();
    let now_s = now_ms() / 1000;
    let mut out: Vec<Item> = list
        .into_iter()
        .filter(|i| !i.adult && !i.coming_soon && !owned_ids.contains(&i.appid) && !owned_titles.contains(&normalize_title(&i.title)) && is_good(i, 0.72) && i.capsule.is_some())
        .collect();
    out.sort_by(|a, b| {
        let s = |i: &Item| score.get(&i.appid).copied().unwrap_or(0.0) * (0.6 + quality(i.review_percent, i.review_count)) * (0.7 + 0.3 * popularity(i.review_count)) * (1.0 + 0.2 * recency(i.release_ts, now_s));
        s(b).partial_cmp(&s(a)).unwrap_or(std::cmp::Ordering::Equal)
    });
    out.truncate(18);
    if !out.is_empty() {
        FOR_YOU.lock().unwrap().insert(key, (now_ms(), out.clone()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_prefers_many_good_reviews_over_few_perfect_ones() {
        assert!(quality(Some(90), 20_000) > quality(Some(100), 12));
        assert!(quality(Some(40), 5_000) < 0.5);
    }

    #[test]
    fn spotlight_prefers_big_hits_over_small_new_games() {
        let now = 1_800_000_000;
        let hit = Item { review_percent: Some(95), review_count: 157_000, release_ts: Some(now - 41 * 86400), ..Default::default() };
        let small = Item { review_percent: Some(97), review_count: 4_300, release_ts: Some(now - 8 * 86400), ..Default::default() };
        assert!(spotlight(&hit, now) > spotlight(&small, now));
    }

    #[test]
    fn parses_epic_dates_and_free_games() {
        assert_eq!(iso_to_unix("1970-01-02T00:00:00.000Z"), Some(86400));
        assert_eq!(iso_to_unix("2026-12-11T16:00:00.000Z"), Some(1_797_004_800));
        let v = serde_json::json!({"data":{"Catalog":{"searchStore":{"elements":[
            {"title":"Free Now","offerType":"BASE_GAME","keyImages":[{"type":"OfferImageTall","url":"https://x/t.jpg"}],
             "catalogNs":{"mappings":[{"pageSlug":"free-now"}]},
             "price":{"totalPrice":{"fmtPrice":{"originalPrice":"£9.99"}}},
             "promotions":{"promotionalOffers":[{"promotionalOffers":[{"startDate":"2026-12-01T16:00:00.000Z","endDate":"2026-12-20T16:00:00.000Z","discountSetting":{"discountPercentage":0}}]}],"upcomingPromotionalOffers":[]}},
            {"title":"Just Discounted","offerType":"BASE_GAME",
             "promotions":{"promotionalOffers":[{"promotionalOffers":[{"startDate":"2026-12-01T16:00:00.000Z","endDate":"2026-12-20T16:00:00.000Z","discountSetting":{"discountPercentage":70}}]}]}},
            {"title":"Mystery Game 1","offerType":"BASE_GAME"}
        ]}}}});
        let now = iso_to_unix("2026-12-09T12:00:00.000Z").unwrap();
        let items = parse_epic_free(&v, now);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Free Now");
        assert!(items[0].price.as_ref().unwrap().free);
        assert_eq!(items[0].store_url, "https://store.epicgames.com/p/free-now");
    }

    #[test]
    fn recency_decays() {
        let now = 1_800_000_000;
        assert!(recency(Some(now - 86400), now) > 0.99);
        assert!(recency(Some(now - 365 * 86400), now) < 0.2);
        assert_eq!(recency(Some(now + 10), now), 0.0);
    }

    #[test]
    fn parses_search_ids_once_each() {
        let html = r#"<a data-ds-appid="730" x><a data-ds-appid="570"><a data-ds-appid="730"><a data-ds-appid="1,2,3">"#;
        assert_eq!(parse_search_ids(html), vec![730, 570]);
    }

    #[test]
    fn filters_poor_and_unproven_games() {
        let good = Item { review_percent: Some(92), review_count: 8000, ..Default::default() };
        let poor = Item { review_percent: Some(55), review_count: 8000, ..Default::default() };
        let unproven = Item { review_percent: Some(100), review_count: 20, ..Default::default() };
        assert!(is_good(&good, 0.74));
        assert!(!is_good(&poor, 0.74));
        assert!(!is_good(&unproven, 0.74));
    }

    #[test]
    fn strips_store_html() {
        assert_eq!(strip_html("<h2>About</h2><p>Fast &amp; fun<br>co-op</p>"), "About\n\nFast & fun\n\nco-op");
    }
}
