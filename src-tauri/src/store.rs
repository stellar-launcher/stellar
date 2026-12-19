//! Store discovery via the public CheapShark API; links open the original storefront, cached 10 minutes.

use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const BASE: &str = "https://www.cheapshark.com/api/1.0";
const TTL_MS: i64 = 10 * 60 * 1000;
static CACHE: Lazy<Mutex<HashMap<String, (i64, serde_json::Value)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

const DEAL_PARAMS: &[&str] = &[
    "storeID", "pageNumber", "pageSize", "sortBy", "desc", "lowerPrice", "upperPrice", "metacritic", "steamRating",
    "title", "exact", "AAA", "steamworks", "onSale",
];

pub(crate) fn ensure_enabled(app: &AppHandle) -> AppResult<()> {
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    if db::setting_bool(&conn, "storeEnabled", true) {
        Ok(())
    } else {
        Err(AppError::msg("The online store is turned off in Settings → Privacy"))
    }
}

pub(crate) async fn get_json(app: &AppHandle, path: &str, query: &[(String, String)]) -> AppResult<serde_json::Value> {
    ensure_enabled(app)?;
    let key = format!("{path}?{}", query.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&"));
    if let Some((t, v)) = CACHE.lock().unwrap().get(&key) {
        if now_ms() - t < TTL_MS {
            return Ok(v.clone());
        }
    }
    let state = app.state::<AppState>();
    let resp = state
        .http
        .get(format!("{BASE}{path}"))
        .query(query)
        .timeout(Duration::from_secs(20))
        .send()
        .await?;
    if resp.status().as_u16() == 429 {
        return Err(AppError::msg("The price service is busy so try again in a minute"));
    }
    if !resp.status().is_success() {
        return Err(AppError::msg("The price service returned an error"));
    }
    let v: serde_json::Value = resp.json().await?;
    CACHE.lock().unwrap().insert(key, (now_ms(), v.clone()));
    Ok(v)
}

pub async fn deals(app: &AppHandle, params: HashMap<String, String>) -> AppResult<serde_json::Value> {
    let q: Vec<(String, String)> = params.into_iter().filter(|(k, _)| DEAL_PARAMS.contains(&k.as_str())).collect();
    get_json(app, "/deals", &q).await
}

pub async fn search(app: &AppHandle, title: &str) -> AppResult<serde_json::Value> {
    let t = title.trim();
    if t.is_empty() || t.len() > 120 {
        return Ok(serde_json::json!([]));
    }
    get_json(app, "/games", &[("title".into(), t.into()), ("limit".into(), "40".into())]).await
}

pub async fn game(app: &AppHandle, id: &str) -> AppResult<serde_json::Value> {
    if !id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::msg("Invalid game id"));
    }
    get_json(app, "/games", &[("id".into(), id.into())]).await
}

/// CheapShark entries for a Steam app (used to price-track a Steam store game on the wishlist).
pub async fn by_steam_app(app: &AppHandle, appid: u64) -> AppResult<serde_json::Value> {
    get_json(app, "/games", &[("steamAppID".into(), appid.to_string())]).await
}

pub async fn stores(app: &AppHandle) -> AppResult<serde_json::Value> {
    get_json(app, "/stores", &[]).await
}

// ------------------------------------------------------------------ wishlist

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PricePoint {
    price: f64,
    checked_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WishlistItem {
    id: i64,
    deal_game_id: String,
    title: String,
    thumb: Option<String>,
    current_price: Option<f64>,
    lowest_seen: Option<f64>,
    target_price: Option<f64>,
    notes: Option<String>,
    added_at: i64,
    last_checked_at: Option<i64>,
    history: Vec<PricePoint>,
}

pub fn list(conn: &rusqlite::Connection) -> AppResult<Vec<WishlistItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, deal_game_id, title, thumb, current_price, lowest_seen, target_price, notes, added_at, last_checked_at
         FROM wishlist ORDER BY added_at DESC",
    )?;
    let mut items: Vec<WishlistItem> = stmt
        .query_map([], |r| {
            Ok(WishlistItem {
                id: r.get(0)?,
                deal_game_id: r.get(1)?,
                title: r.get(2)?,
                thumb: r.get(3)?,
                current_price: r.get(4)?,
                lowest_seen: r.get(5)?,
                target_price: r.get(6)?,
                notes: r.get(7)?,
                added_at: r.get(8)?,
                last_checked_at: r.get(9)?,
                history: vec![],
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut h = conn.prepare("SELECT price, checked_at FROM price_history WHERE wishlist_id = ?1 ORDER BY checked_at")?;
    for it in &mut items {
        it.history = h
            .query_map([it.id], |r| Ok(PricePoint { price: r.get(0)?, checked_at: r.get(1)? }))?
            .collect::<Result<_, _>>()?;
    }
    Ok(items)
}

/// Re-check current prices for every wishlist item. Returns how many prices dropped.
pub async fn refresh(app: &AppHandle) -> AppResult<i64> {
    ensure_enabled(app)?;
    let state = app.state::<AppState>();
    let items: Vec<(i64, String, String, Option<f64>, Option<f64>)> = {
        let conn = state.db.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, deal_game_id, title, current_price, target_price FROM wishlist")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<Result<_, _>>()?;
        rows
    };
    let (mut drops, mut failed) = (0, 0);
    for (id, gid, title, prev, target) in items {
        let v = match game(app, &gid).await {
            Ok(v) => v,
            Err(e) => {
                log::warn!("wishlist refresh failed for {title}: {e}");
                failed += 1;
                // The shop is busy or away: the rest waits for the next time.
                if failed >= 3 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                continue;
            }
        };
        let cheapest = v
            .get("deals")
            .and_then(|d| d.as_array())
            .and_then(|a| a.iter().filter_map(|d| d.get("price")?.as_str()?.parse::<f64>().ok()).reduce(f64::min));
        let Some(price) = cheapest else { continue };
        let now = now_ms();
        {
            let conn = state.db.lock().unwrap();
            conn.execute(
                "UPDATE wishlist SET current_price = ?1, lowest_seen = MIN(COALESCE(lowest_seen, ?1), ?1), last_checked_at = ?2 WHERE id = ?3",
                rusqlite::params![price, now, id],
            )?;
            if prev.map(|p| (p - price).abs() > 0.004).unwrap_or(true) {
                conn.execute("INSERT INTO price_history (wishlist_id, price, checked_at) VALUES (?1, ?2, ?3)", rusqlite::params![id, price, now])?;
            }
        }
        if let Some(p) = prev {
            if price + 0.004 < p {
                drops += 1;
                let hit_target = target.map(|t| price <= t).unwrap_or(false);
                crate::notifications::notify(
                    app,
                    "wishlist",
                    &format!("{title} is cheaper"),
                    &format!("Now ${price:.2} from ${p:.2}{}", if hit_target { " and at your target price" } else { "" }),
                    Some("/wishlist"),
                );
            }
        }
        tokio::time::sleep(Duration::from_millis(800)).await;
    }
    Ok(drops)
}
