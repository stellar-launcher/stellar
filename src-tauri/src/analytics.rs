//! Playtime analytics from tracked sessions and imported platform totals, reported separately.

use crate::error::AppResult;
use crate::models::now_ms;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    day: String,
    sec: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerGame {
    game_id: i64,
    title: String,
    source: String,
    tracked_sec: i64,
    imported_min: i64,
    sessions: i64,
    last_played_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerPlatform {
    source: String,
    games: i64,
    tracked_sec: i64,
    imported_min: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerGenre {
    genre: String,
    games: i64,
    tracked_sec: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    total_games: i64,
    installed_games: i64,
    tracked_sec: i64,
    imported_min: i64,
    sessions: i64,
    avg_session_sec: i64,
    played_this_week: i64,
    played_this_month: i64,
    daily: Vec<Day>,
    per_game: Vec<PerGame>,
    per_platform: Vec<PerPlatform>,
    per_genre: Vec<PerGenre>,
}

pub fn summary(conn: &Connection, since_ms: Option<i64>) -> AppResult<Summary> {
    let since = since_ms.unwrap_or(0);
    let now = now_ms();
    let (total_games, installed_games): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(installed),0) FROM games WHERE merged_into IS NULL AND hidden = 0",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let (tracked_sec, sessions): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(duration_sec),0), COUNT(*) FROM sessions WHERE started_at >= ?1",
        [since],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let imported_min: i64 = conn.query_row("SELECT COALESCE(SUM(imported_playtime_min),0) FROM games", [], |r| r.get(0))?;
    let distinct_since = |t: i64| -> rusqlite::Result<i64> {
        conn.query_row(
            "SELECT COUNT(DISTINCT game_id) FROM (
                SELECT game_id FROM sessions WHERE started_at >= ?1
                UNION SELECT id FROM games WHERE imported_last_played >= ?1)",
            [t],
            |r| r.get(0),
        )
    };
    let played_this_week = distinct_since(now - 7 * 86_400_000)?;
    let played_this_month = distinct_since(now - 30 * 86_400_000)?;

    // Daily totals (local time) for the heatmap / line chart.
    let mut daily_stmt = conn.prepare(
        "SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS d, SUM(duration_sec) FROM sessions
         WHERE started_at >= ?1 GROUP BY d ORDER BY d",
    )?;
    let daily_since = if since_ms.is_some() { since } else { now - 366 * 86_400_000 };
    let daily = daily_stmt
        .query_map([daily_since], |r| Ok(Day { day: r.get(0)?, sec: r.get(1)? }))?
        .collect::<Result<_, _>>()?;

    let mut pg = conn.prepare(
        "SELECT g.id, COALESCE(g.u_title, g.title), g.source,
            COALESCE((SELECT SUM(duration_sec) FROM sessions s WHERE (s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id)) AND s.started_at >= ?1), 0),
            COALESCE(g.imported_playtime_min, 0) + COALESCE((SELECT SUM(m.imported_playtime_min) FROM games m WHERE m.merged_into = g.id), 0),
            (SELECT COUNT(*) FROM sessions s WHERE (s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id)) AND s.started_at >= ?1),
            MAX(COALESCE((SELECT MAX(COALESCE(ended_at, started_at)) FROM sessions s WHERE (s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id))), 0), COALESCE(g.imported_last_played, 0))
         FROM games g WHERE g.merged_into IS NULL",
    )?;
    let mut per_game: Vec<PerGame> = pg
        .query_map(params![since], |r| {
            let last: i64 = r.get(6)?;
            Ok(PerGame {
                game_id: r.get(0)?,
                title: r.get(1)?,
                source: r.get(2)?,
                tracked_sec: r.get(3)?,
                imported_min: r.get(4)?,
                sessions: r.get(5)?,
                last_played_at: (last > 0).then_some(last),
            })
        })?
        .filter_map(Result::ok)
        .filter(|g| g.tracked_sec > 0 || g.imported_min > 0)
        .collect();
    per_game.sort_by_key(|g| -(g.tracked_sec.max(g.imported_min * 60)));

    let mut pp = conn.prepare(
        "SELECT g.source, COUNT(*),
            COALESCE(SUM((SELECT SUM(duration_sec) FROM sessions s WHERE (s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id)) AND s.started_at >= ?1)), 0),
            COALESCE(SUM(COALESCE(g.imported_playtime_min, 0) + COALESCE((SELECT SUM(m.imported_playtime_min) FROM games m WHERE m.merged_into = g.id), 0)), 0)
         FROM games g WHERE g.merged_into IS NULL AND g.hidden = 0 GROUP BY g.source ORDER BY COUNT(*) DESC",
    )?;
    let per_platform = pp
        .query_map(params![since], |r| Ok(PerPlatform { source: r.get(0)?, games: r.get(1)?, tracked_sec: r.get(2)?, imported_min: r.get(3)? }))?
        .collect::<Result<_, _>>()?;

    // Genres are stored as JSON arrays; aggregate in Rust.
    let mut gs = conn.prepare(
        "SELECT COALESCE(g.u_genres, g.genres),
            COALESCE((SELECT SUM(duration_sec) FROM sessions s WHERE (s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id)) AND s.started_at >= ?1), 0)
         FROM games g WHERE g.merged_into IS NULL AND g.hidden = 0",
    )?;
    let mut genre_map: HashMap<String, (i64, i64)> = HashMap::new();
    for row in gs.query_map(params![since], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?)))? {
        let (genres, sec) = row?;
        let list: Vec<String> = genres.and_then(|g| serde_json::from_str(&g).ok()).unwrap_or_default();
        for g in list {
            let e = genre_map.entry(g).or_insert((0, 0));
            e.0 += 1;
            e.1 += sec;
        }
    }
    let mut per_genre: Vec<PerGenre> = genre_map.into_iter().map(|(genre, (games, tracked_sec))| PerGenre { genre, games, tracked_sec }).collect();
    per_genre.sort_by_key(|g| -g.games);

    Ok(Summary {
        total_games,
        installed_games,
        tracked_sec,
        imported_min,
        sessions,
        avg_session_sec: if sessions > 0 { tracked_sec / sessions } else { 0 },
        played_this_week,
        played_this_month,
        daily,
        per_game,
        per_platform,
        per_genre,
    })
}

/// Delete tracked sessions older than the retention window (0 = keep forever).
pub fn apply_retention(conn: &Connection, days: i64) -> AppResult<usize> {
    if days <= 0 {
        return Ok(0);
    }
    let cutoff = now_ms() - days * 86_400_000;
    // With the clock far ahead everything looks old: nothing is deleted when not even the last session would stay.
    let newest: Option<i64> = conn.query_row("SELECT MAX(started_at) FROM sessions", [], |r| r.get(0))?;
    if newest.is_none_or(|t| t < cutoff) {
        return Ok(0);
    }
    Ok(conn.execute("DELETE FROM sessions WHERE started_at < ?1", [cutoff])?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::models::DetectedGame;

    #[test]
    fn summary_separates_tracked_and_imported() {
        let c = Connection::open_in_memory().unwrap();
        db::configure(&c).unwrap();
        db::migrate(&c).unwrap();
        let g = DetectedGame { source: "steam", source_id: "1".into(), title: "A".into(), installed: true, imported_playtime_min: Some(120), ..Default::default() };
        let (id, _, _) = db::upsert_detected(&c, &g, 1).unwrap();
        let now = now_ms();
        let s = db::start_session(&c, id, now - 3_600_000).unwrap();
        db::add_played(&c, s, 3600).unwrap();
        db::end_session(&c, s, now).unwrap();
        let sum = summary(&c, None).unwrap();
        assert_eq!(sum.total_games, 1);
        assert_eq!(sum.tracked_sec, 3600);
        assert_eq!(sum.imported_min, 120);
        assert_eq!(sum.sessions, 1);
        assert_eq!(sum.avg_session_sec, 3600);
        assert_eq!(sum.played_this_week, 1);
        assert_eq!(sum.per_platform.len(), 1);
    }

    #[test]
    fn retention_removes_old_sessions_only() {
        let c = Connection::open_in_memory().unwrap();
        db::configure(&c).unwrap();
        db::migrate(&c).unwrap();
        let g = DetectedGame { source: "steam", source_id: "1".into(), title: "A".into(), installed: true, ..Default::default() };
        let (id, _, _) = db::upsert_detected(&c, &g, 1).unwrap();
        let old = db::start_session(&c, id, 1000).unwrap();
        db::end_session(&c, old, 61_000).unwrap();
        let recent = db::start_session(&c, id, now_ms() - 120_000).unwrap();
        db::end_session(&c, recent, now_ms()).unwrap();
        assert_eq!(apply_retention(&c, 30).unwrap(), 1);
        assert_eq!(db::list_sessions(&c, None).unwrap().len(), 1);
    }
}
