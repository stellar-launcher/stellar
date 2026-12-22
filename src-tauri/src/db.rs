//! SQLite storage in `stellar.db`; schema changes are numbered migrations tracked with `PRAGMA user_version`.

use crate::error::AppResult;
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

const MIGRATIONS: &[&str] = &[
    // v1 — initial schema
    r#"
    CREATE TABLE games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        title TEXT NOT NULL,
        install_path TEXT,
        install_size INTEGER,
        installed INTEGER NOT NULL DEFAULT 1,
        launch_uri TEXT,
        exe_path TEXT,
        working_dir TEXT,
        launch_args TEXT,
        store_url TEXT,
        cover_url TEXT,
        hero_url TEXT,
        logo_url TEXT,
        developer TEXT,
        publisher TEXT,
        release_date TEXT,
        genres TEXT,
        description TEXT,
        imported_playtime_min INTEGER,
        imported_last_played INTEGER,
        update_state TEXT,
        metadata_fetched_at INTEGER,
        -- user overrides (take precedence over detected values)
        u_title TEXT,
        u_developer TEXT,
        u_publisher TEXT,
        u_release_date TEXT,
        u_genres TEXT,
        u_description TEXT,
        u_cover_url TEXT,
        u_hero_url TEXT,
        u_exe_path TEXT,
        u_working_dir TEXT,
        u_launch_args TEXT,
        favorite INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        exclude_tracking INTEGER NOT NULL DEFAULT 0,
        merged_into INTEGER REFERENCES games(id) ON DELETE SET NULL,
        added_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        UNIQUE(source, source_id)
    );
    CREATE INDEX idx_games_installed ON games(installed);
    CREATE INDEX idx_games_merged ON games(merged_into);

    CREATE TABLE sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'tracked'
    );
    CREATE INDEX idx_sessions_game ON sessions(game_id);
    CREATE INDEX idx_sessions_started ON sessions(started_at);

    CREATE TABLE collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        rules TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE collection_games (
        collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (collection_id, game_id)
    );
    CREATE INDEX idx_cg_game ON collection_games(game_id);

    CREATE TABLE activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id INTEGER REFERENCES games(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        detail TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_activity_created ON activity(created_at);

    CREATE TABLE notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        link TEXT,
        read INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );

    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE wishlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deal_game_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        thumb TEXT,
        current_price REAL,
        lowest_seen REAL,
        target_price REAL,
        notes TEXT,
        added_at INTEGER NOT NULL,
        last_checked_at INTEGER
    );
    CREATE TABLE price_history (
        wishlist_id INTEGER NOT NULL REFERENCES wishlist(id) ON DELETE CASCADE,
        price REAL NOT NULL,
        checked_at INTEGER NOT NULL
    );

    CREATE TABLE scans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        status TEXT NOT NULL,
        found INTEGER NOT NULL DEFAULT 0,
        added INTEGER NOT NULL DEFAULT 0,
        removed INTEGER NOT NULL DEFAULT 0,
        errors TEXT
    );

    CREATE TABLE update_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version TEXT NOT NULL,
        from_version TEXT,
        installed_at INTEGER NOT NULL,
        notes TEXT
    );

    CREATE TABLE duplicate_dismissals (
        key TEXT PRIMARY KEY
    );
    "#,
    // v2: drop guessed Steam CDN URLs that 404 and queue games without a cover for another lookup.
    r#"
    UPDATE games SET cover_url = NULL WHERE cover_url LIKE 'https://cdn.cloudflare.steamstatic.com/steam/apps/%';
    UPDATE games SET hero_url = NULL WHERE hero_url LIKE 'https://cdn.cloudflare.steamstatic.com/steam/apps/%';
    UPDATE games SET logo_url = NULL WHERE logo_url LIKE 'https://cdn.cloudflare.steamstatic.com/steam/apps/%';
    UPDATE games SET metadata_fetched_at = NULL WHERE cover_url IS NULL AND u_cover_url IS NULL;
    UPDATE games SET title = 'Teamfight Tactics' WHERE source = 'riot' AND title = 'teamfighttactics';
    "#,    // v3 — Riot test-server (PBE) entries that aren't installed showed up as duplicates.
    // Remove them unless the user has history or organisation attached to them.
    r#"
    DELETE FROM games
     WHERE source = 'riot' AND source_id NOT LIKE '%.live' AND installed = 0
       AND id NOT IN (SELECT game_id FROM sessions)
       AND id NOT IN (SELECT game_id FROM collection_games)
       AND favorite = 0;
    "#,
    // v4: tidy the first Epic folder-scan results (trademark symbols, stub folders for Riot games).
    r#"
    UPDATE games SET title = TRIM(REPLACE(REPLACE(REPLACE(title, char(174), ''), char(8482), ''), char(169), '')) WHERE source = 'epic';
    DELETE FROM games
     WHERE source = 'epic' AND LOWER(title) IN (SELECT LOWER(title) FROM games WHERE source = 'riot')
       AND id NOT IN (SELECT game_id FROM sessions) AND favorite = 0;
    "#,
    // v5 — trailers and PEGI age ratings; look every game up again to fill them in.
    r#"
    ALTER TABLE games ADD COLUMN trailer_url TEXT;
    ALTER TABLE games ADD COLUMN trailer_poster TEXT;
    ALTER TABLE games ADD COLUMN pegi_rating TEXT;
    ALTER TABLE games ADD COLUMN pegi_descriptors TEXT;
    UPDATE games SET metadata_fetched_at = NULL;
    "#,
    // v6 — title logos are now looked up online for games without one.
    r#"
    UPDATE games SET metadata_fetched_at = NULL WHERE logo_url IS NULL;
    "#,
    // v7: games whose lookup had failed get another, and empty genres aren't an edit.
    r#"
    UPDATE games SET metadata_fetched_at = NULL WHERE description IS NULL AND genres IS NULL;
    UPDATE games SET u_genres = NULL WHERE u_genres = '[]';
    DROP TABLE IF EXISTS scans;
    "#,
];

/// The library, and what happened to it when it was damaged.
pub struct Opened {
    pub conn: Connection,
    /// When the copy it was brought back from was made.
    pub restored: Option<i64>,
    /// Where the damaged one is, when there was no good copy and Stellar had to start afresh.
    pub lost: Option<PathBuf>,
}

/// The copies Stellar keeps of the library by itself, newest first.
pub fn backups(path: &Path) -> [PathBuf; 2] {
    [path.with_file_name("stellar.backup.db"), path.with_file_name("stellar.backup.prev.db")]
}

/// Opens the library; one damaged by a crash is set aside and its newest good copy takes its place.
pub fn open(path: &Path) -> AppResult<Opened> {
    let health = if path.is_file() { check(path) } else { Health::Good };
    let (mut restored, mut lost) = (None, None);
    if health == Health::Damaged {
        let good: Vec<PathBuf> = backups(path).into_iter().filter(|b| b.is_file() && check(b) == Health::Good).collect();
        log::error!("the library is damaged, {} good copies to bring it back from", good.len());
        let aside = format!("stellar.damaged-{}", crate::models::now_ms());
        for end in ["", "-wal", "-shm"] {
            let part = PathBuf::from(format!("{}{end}", path.display()));
            if part.exists() {
                std::fs::rename(&part, path.with_file_name(format!("{aside}.db{end}")))?;
            }
        }
        for b in &good {
            if std::fs::copy(b, path).and_then(|_| crate::safe::sync(path)).is_ok() {
                restored = modified(b);
                break;
            }
            let _ = std::fs::remove_file(path);
        }
        let old = path.with_file_name(format!("{aside}.db"));
        lost = (restored.is_none() && std::fs::metadata(&old).is_ok_and(|m| m.len() > 0)).then_some(old);
    }
    let conn = Connection::open(path)?;
    configure(&conn)?;
    if health == Health::Good && (1..SCHEMA_VERSION).contains(&schema_version(&conn)) {
        // A newer Stellar is about to change how it's kept: first a copy of it as it was.
        back_up_to(&conn, &backups(path)[0])?;
    }
    migrate(&conn)?;
    Ok(Opened { conn, restored, lost })
}

fn modified(file: &Path) -> Option<i64> {
    std::fs::metadata(file).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

/// Whether a file is a library that's whole, for one that's about to be restored.
pub fn is_whole(path: &Path) -> bool {
    check(path) == Health::Good
}

/// The library as it was before the last restored backup took its place.
pub fn before_restore(path: &Path) -> PathBuf {
    path.with_file_name("stellar.before-restore.db")
}

#[derive(PartialEq, Debug)]
enum Health {
    Good,
    Damaged,
    /// In use or out of reach: that says nothing about what's in it, so it's left alone.
    Unknown,
}

/// Whether a library is whole. A blank or empty file is damage too: Stellar never leaves one.
fn check(path: &Path) -> Health {
    if std::fs::metadata(path).map(|m| m.len() == 0).unwrap_or(false) || crate::safe::starts_blank(path) {
        return Health::Damaged;
    }
    let look = || -> rusqlite::Result<(String, i64)> {
        let c = Connection::open(path)?;
        c.busy_timeout(std::time::Duration::from_secs(5))?;
        let said = c.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        Ok((said, c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'games'", [], |r| r.get(0))?))
    };
    match look() {
        Ok((said, 1)) if said == "ok" => Health::Good,
        Ok(_) => Health::Damaged,
        Err(e) if matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)) => Health::Damaged,
        Err(_) => Health::Unknown,
    }
}

/// Writes a copy of the library to `dest`, whole and on the disk before it takes the place of what's there.
pub fn back_up_to(conn: &Connection, dest: &Path) -> AppResult<()> {
    let tmp = PathBuf::from(format!("{}.stellar-tmp", dest.display()));
    let _ = std::fs::remove_file(&tmp);
    let done = (|| -> AppResult<()> {
        conn.backup(rusqlite::MAIN_DB, &tmp, None)?;
        crate::safe::sync(&tmp)?;
        std::fs::rename(&tmp, dest)?;
        Ok(())
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// How long one of Stellar's own copies of the library is good for before the next is made.
const BACKUP_EVERY_MS: i64 = 3 * 3_600_000;

/// Keeps two recent copies of the library beside it; a damaged library never replaces a good copy.
pub fn back_up_if_due(conn: &Connection, path: &Path) -> AppResult<bool> {
    let [newest, before] = backups(path);
    let age = modified(&newest).map(|t| crate::models::now_ms() - t);
    if age.is_some_and(|a| (0..BACKUP_EVERY_MS).contains(&a)) {
        return Ok(false);
    }
    let said: String = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if said != "ok" {
        return Err(crate::error::AppError::msg(format!("the library isn't whole so its copies stay as they are ({said})")));
    }
    if newest.is_file() && check(&newest) == Health::Good {
        std::fs::rename(&newest, &before)?;
    }
    back_up_to(conn, &newest)?;
    Ok(true)
}

/// Removes every copy of the library Stellar made by itself, for when the player deletes their data.
pub fn remove_copies(path: &Path) {
    for b in backups(path).into_iter().chain([before_restore(path)]) {
        let _ = std::fs::remove_file(b);
    }
    for e in path.parent().and_then(|d| std::fs::read_dir(d).ok()).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().starts_with("stellar.damaged-") {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

pub fn configure(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )?;
    Ok(())
}

pub fn migrate(conn: &Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let version = i as i64 + 1;
        if version > current {
            log::info!("applying database migration v{version}");
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(sql)?;
            tx.execute_batch(&format!("PRAGMA user_version = {version}"))?;
            tx.commit()?;
        }
    }
    Ok(())
}

pub fn schema_version(conn: &Connection) -> i64 {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0)
}

// ---------------------------------------------------------------- games

const GAME_COLS: &str = "g.id, g.source, g.source_id,
    COALESCE(g.u_title, g.title),
    COALESCE(g.u_developer, g.developer), COALESCE(g.u_publisher, g.publisher),
    COALESCE(g.u_release_date, g.release_date), COALESCE(g.u_genres, g.genres),
    COALESCE(g.u_description, g.description),
    g.install_path, g.install_size, g.installed, g.launch_uri,
    COALESCE(g.u_exe_path, g.exe_path), COALESCE(g.u_working_dir, g.working_dir),
    COALESCE(g.u_launch_args, g.launch_args), g.store_url,
    COALESCE(g.u_cover_url, g.cover_url), COALESCE(g.u_hero_url, g.hero_url), g.logo_url,
    g.favorite, g.hidden, g.exclude_tracking, g.added_at,
    MAX(COALESCE(g.imported_last_played, 0), COALESCE((SELECT MAX(m.imported_last_played) FROM games m WHERE m.merged_into = g.id), 0)),
    COALESCE(g.imported_playtime_min + COALESCE((SELECT SUM(m.imported_playtime_min) FROM games m WHERE m.merged_into = g.id), 0),
        (SELECT SUM(m.imported_playtime_min) FROM games m WHERE m.merged_into = g.id)),
    g.update_state, g.merged_into,
    (SELECT COALESCE(SUM(duration_sec),0) FROM sessions s WHERE s.game_id = g.id)
        + (SELECT COALESCE(SUM(s.duration_sec),0) FROM games m JOIN sessions s ON s.game_id = m.id WHERE m.merged_into = g.id),
    (SELECT COUNT(*) FROM sessions s WHERE s.game_id = g.id)
        + (SELECT COUNT(*) FROM games m JOIN sessions s ON s.game_id = m.id WHERE m.merged_into = g.id),
    (SELECT MAX(COALESCE(ended_at, started_at)) FROM sessions s WHERE s.game_id = g.id OR s.game_id IN (SELECT id FROM games m WHERE m.merged_into = g.id)),
    g.trailer_url, g.trailer_poster, g.pegi_rating, g.pegi_descriptors,
    g.u_exe_path, g.u_working_dir, g.u_launch_args";

fn row_to_game(r: &Row) -> rusqlite::Result<Game> {
    let title: String = r.get(3)?;
    let genres: Option<String> = r.get(7)?;
    let imported_last: Option<i64> = r.get::<_, Option<i64>>(24)?.filter(|t| *t > 0);
    let tracked_last: Option<i64> = r.get(30)?;
    Ok(Game {
        id: r.get(0)?,
        source: r.get(1)?,
        source_id: r.get(2)?,
        sort_title: sort_title(&title),
        title,
        developer: r.get(4)?,
        publisher: r.get(5)?,
        release_date: r.get(6)?,
        genres: genres
            .and_then(|g| serde_json::from_str(&g).ok())
            .unwrap_or_default(),
        description: r.get(8)?,
        install_path: r.get(9)?,
        install_size: r.get(10)?,
        installed: r.get::<_, i64>(11)? != 0,
        launch_uri: r.get(12)?,
        exe_path: r.get(13)?,
        working_dir: r.get(14)?,
        launch_args: r.get(15)?,
        own_exe: r.get(35)?,
        own_dir: r.get(36)?,
        own_args: r.get(37)?,
        store_url: r.get(16)?,
        cover_url: r.get(17)?,
        hero_url: r.get(18)?,
        logo_url: r.get(19)?,
        favorite: r.get::<_, i64>(20)? != 0,
        hidden: r.get::<_, i64>(21)? != 0,
        exclude_tracking: r.get::<_, i64>(22)? != 0,
        added_at: r.get(23)?,
        last_played_at: match (imported_last, tracked_last) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        },
        imported_playtime_min: r.get(25)?,
        update_state: r.get(26)?,
        merged_into: r.get(27)?,
        tracked_playtime_sec: r.get(28)?,
        tracked_sessions: r.get(29)?,
        trailer_url: r.get(31)?,
        trailer_poster: r.get(32)?,
        pegi_rating: r.get(33)?,
        pegi_descriptors: r.get::<_, Option<String>>(34)?
            .map(|d| d.split('\n').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect())
            .unwrap_or_default(),
        collections: vec![],
    })
}

pub fn list_games(conn: &Connection) -> AppResult<Vec<Game>> {
    let mut stmt = conn.prepare(&format!("SELECT {GAME_COLS} FROM games g"))?;
    let mut games: Vec<Game> = stmt.query_map([], row_to_game)?.collect::<Result<_, _>>()?;
    let mut by_game: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut cg = conn.prepare("SELECT game_id, collection_id FROM collection_games")?;
    for row in cg.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
        let (g, c) = row?;
        by_game.entry(g).or_default().push(c);
    }
    for g in &mut games {
        if let Some(c) = by_game.remove(&g.id) {
            g.collections = c;
        }
    }
    Ok(games)
}

pub fn get_game(conn: &Connection, id: i64) -> AppResult<Option<Game>> {
    let mut stmt = conn.prepare(&format!("SELECT {GAME_COLS} FROM games g WHERE g.id = ?1"))?;
    let mut g = stmt.query_row([id], row_to_game).optional()?;
    if let Some(game) = g.as_mut() {
        let mut cg = conn.prepare("SELECT collection_id FROM collection_games WHERE game_id = ?1")?;
        game.collections = cg.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    }
    Ok(g)
}

/// Insert or refresh a detected game. Returns (id, was_new, was_reinstalled).
pub fn upsert_detected(conn: &Connection, d: &DetectedGame, now: i64) -> AppResult<(i64, bool, bool)> {
    let existing: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, installed FROM games WHERE source = ?1 AND source_id = ?2",
            params![d.source, d.source_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match existing {
        Some((id, installed)) => {
            conn.execute(
                "UPDATE games SET title=?1, install_path=?2, install_size=COALESCE(?3, install_size),
                    installed=?4, launch_uri=?5, exe_path=?6, working_dir=?7, launch_args=?8,
                    store_url=COALESCE(?9, store_url), cover_url=COALESCE(?10, cover_url),
                    hero_url=COALESCE(?11, hero_url), logo_url=COALESCE(?12, logo_url),
                    imported_playtime_min=COALESCE(?13, imported_playtime_min),
                    imported_last_played=COALESCE(?14, imported_last_played),
                    update_state=?15, developer=COALESCE(developer, ?16),
                    publisher=COALESCE(publisher, ?17), last_seen_at=?18
                 WHERE id=?19",
                params![
                    d.title, d.install_path, d.install_size, d.installed as i64, d.launch_uri,
                    d.exe_path, d.working_dir, d.launch_args, d.store_url, d.cover_url,
                    d.hero_url, d.logo_url, d.imported_playtime_min, d.imported_last_played,
                    d.update_state, d.developer, d.publisher, now, id
                ],
            )?;
            Ok((id, false, installed == 0 && d.installed))
        }
        None => {
            conn.execute(
                "INSERT INTO games (source, source_id, title, install_path, install_size, installed,
                    launch_uri, exe_path, working_dir, launch_args, store_url, cover_url, hero_url,
                    logo_url, imported_playtime_min, imported_last_played, update_state, developer,
                    publisher, added_at, last_seen_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?20)",
                params![
                    d.source, d.source_id, d.title, d.install_path, d.install_size, d.installed as i64,
                    d.launch_uri, d.exe_path, d.working_dir, d.launch_args, d.store_url, d.cover_url,
                    d.hero_url, d.logo_url, d.imported_playtime_min, d.imported_last_played,
                    d.update_state, d.developer, d.publisher, now
                ],
            )?;
            Ok((conn.last_insert_rowid(), true, false))
        }
    }
}

/// A game whose launcher still lists it while its drive isn't there: it stays as it was. None when it isn't known yet.
pub fn seen_away(conn: &Connection, d: &DetectedGame, now: i64) -> AppResult<Option<i64>> {
    let id = conn.query_row("SELECT id FROM games WHERE source = ?1 AND source_id = ?2", params![d.source, d.source_id], |r| r.get(0)).optional()?;
    if let Some(id) = id {
        conn.execute("UPDATE games SET last_seen_at = ?1 WHERE id = ?2", params![now, id as i64])?;
    }
    Ok(id)
}

/// Where a source's installed games are, for looking at their drives before the library is held.
pub fn install_paths(conn: &Connection, source: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT install_path FROM games WHERE source = ?1 AND installed = 1 AND install_path IS NOT NULL")?;
    let rows = stmt.query_map([source], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(rows)
}

/// Marks games the latest scan of `source` didn't see as uninstalled, except on a drive that isn't there right now.
pub fn mark_missing_uninstalled(conn: &Connection, source: &str, seen: &[i64], drive_there: &dyn Fn(&str) -> bool) -> AppResult<Vec<(i64, String)>> {
    let mut stmt = conn.prepare("SELECT id, COALESCE(u_title, title), install_path FROM games WHERE source = ?1 AND installed = 1")?;
    let rows: Vec<(i64, String, Option<String>)> = stmt
        .query_map([source], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    let gone = |id: &i64, path: &Option<String>| !seen.contains(id) && path.as_deref().is_none_or(drive_there);
    let missing: Vec<(i64, String)> = rows.into_iter().filter(|(id, _, path)| gone(id, path)).map(|(id, title, _)| (id, title)).collect();
    for (id, _) in &missing {
        conn.execute("UPDATE games SET installed = 0, update_state = NULL WHERE id = ?1", [id])?;
    }
    Ok(missing)
}

pub fn apply_patch(conn: &Connection, id: i64, p: &GamePatch) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    fn set_opt(tx: &Connection, col: &str, id: i64, v: &Option<Option<String>>) -> rusqlite::Result<()> {
        if let Some(inner) = v {
            let val = inner.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            tx.execute(&format!("UPDATE games SET {col} = ?1 WHERE id = ?2"), params![val, id])?;
        }
        Ok(())
    }
    if let Some(t) = &p.title {
        let t = t.trim();
        tx.execute("UPDATE games SET u_title = ?1 WHERE id = ?2", params![if t.is_empty() { None } else { Some(t) }, id])?;
    }
    set_opt(&tx, "u_developer", id, &p.developer)?;
    set_opt(&tx, "u_publisher", id, &p.publisher)?;
    set_opt(&tx, "u_release_date", id, &p.release_date)?;
    set_opt(&tx, "u_description", id, &p.description)?;
    set_opt(&tx, "u_cover_url", id, &p.cover_url)?;
    set_opt(&tx, "u_hero_url", id, &p.hero_url)?;
    set_opt(&tx, "u_exe_path", id, &p.exe_path)?;
    set_opt(&tx, "u_working_dir", id, &p.working_dir)?;
    set_opt(&tx, "u_launch_args", id, &p.launch_args)?;
    if let Some(g) = &p.genres {
        let clean: Vec<String> = g.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        tx.execute("UPDATE games SET u_genres = ?1 WHERE id = ?2", params![if clean.is_empty() { None } else { Some(serde_json::to_string(&clean)?) }, id])?;
    }
    if let Some(v) = p.favorite {
        tx.execute("UPDATE games SET favorite = ?1 WHERE id = ?2", params![v as i64, id])?;
    }
    if let Some(v) = p.hidden {
        tx.execute("UPDATE games SET hidden = ?1 WHERE id = ?2", params![v as i64, id])?;
    }
    if let Some(v) = p.exclude_tracking {
        tx.execute("UPDATE games SET exclude_tracking = ?1 WHERE id = ?2", params![v as i64, id])?;
    }
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------- activity & notifications

pub fn add_activity(conn: &Connection, game_id: Option<i64>, kind: &str, detail: Option<&str>) -> AppResult<()> {
    conn.execute(
        "INSERT INTO activity (game_id, kind, detail, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![game_id, kind, detail, now_ms()],
    )?;
    Ok(())
}

pub fn list_activity(conn: &Connection, limit: i64, game_id: Option<i64>) -> AppResult<Vec<ActivityEvent>> {
    let mut stmt = conn.prepare(
        "SELECT id, game_id, kind, detail, created_at FROM activity
         WHERE (?1 IS NULL OR game_id = ?1) ORDER BY created_at DESC, id DESC LIMIT ?2",
    )?;
    let rows = stmt
        .query_map(params![game_id, limit], |r| {
            Ok(ActivityEvent { id: r.get(0)?, game_id: r.get(1)?, kind: r.get(2)?, detail: r.get(3)?, created_at: r.get(4)? })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

pub fn list_notifications(conn: &Connection) -> AppResult<Vec<AppNotification>> {
    let mut stmt = conn.prepare(
        "SELECT id, category, title, body, link, read, created_at FROM notifications ORDER BY created_at DESC LIMIT 200",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AppNotification {
                id: r.get(0)?,
                category: r.get(1)?,
                title: r.get(2)?,
                body: r.get(3)?,
                link: r.get(4)?,
                read: r.get::<_, i64>(5)? != 0,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------- settings

pub fn get_setting(conn: &Connection, key: &str) -> Option<serde_json::Value> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_str(&v).ok())
}

pub fn setting_bool(conn: &Connection, key: &str, default: bool) -> bool {
    get_setting(conn, key).and_then(|v| v.as_bool()).unwrap_or(default)
}

pub fn setting_i64(conn: &Connection, key: &str, default: i64) -> i64 {
    get_setting(conn, key).and_then(|v| v.as_i64()).unwrap_or(default)
}

pub fn setting_str(conn: &Connection, key: &str, default: &str) -> String {
    get_setting(conn, key)
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| default.to_string())
}

pub fn set_setting(conn: &Connection, key: &str, value: &serde_json::Value) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, serde_json::to_string(value)?],
    )?;
    Ok(())
}

pub fn all_settings(conn: &Connection) -> AppResult<serde_json::Map<String, serde_json::Value>> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
    let mut map = serde_json::Map::new();
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (k, v) = row?;
        if let Ok(val) = serde_json::from_str(&v) {
            map.insert(k, val);
        }
    }
    Ok(map)
}

// ---------------------------------------------------------------- sessions

pub fn start_session(conn: &Connection, game_id: i64, started_at: i64) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO sessions (game_id, started_at, duration_sec, kind) VALUES (?1, ?2, 0, 'tracked')",
        params![game_id, started_at],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Reopens the last session if it ended within `window_ms` (Stellar restarted mid-game); returns its id.
pub fn resume_session(conn: &Connection, game_id: i64, now: i64, window_ms: i64) -> AppResult<Option<i64>> {
    let last: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, COALESCE(ended_at, started_at + duration_sec * 1000) FROM sessions
             WHERE game_id = ?1 AND kind = 'tracked' ORDER BY started_at DESC LIMIT 1",
            [game_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    match last {
        Some((id, end)) if now - end <= window_ms && now >= end => {
            // It was played on in the meantime. GTA VI may have been making shaders, so for it that isn't counted.
            conn.execute(
                &format!("UPDATE sessions SET ended_at = NULL, duration_sec = duration_sec + CASE WHEN {COUNTS_PLAYED} THEN 0 ELSE ?2 END WHERE id = ?1"),
                params![id, (now - end) / 1000],
            )?;
            Ok(Some(id))
        }
        _ => Ok(None),
    }
}

/// When a session would have started had it been played without a break until `now`, for the timer.
pub fn session_start(conn: &Connection, session_id: i64, now: i64) -> AppResult<i64> {
    Ok(conn.query_row("SELECT ?2 - duration_sec * 1000 FROM sessions WHERE id = ?1", params![session_id, now], |r| r.get(0))?)
}

/// GTA VI's sessions, whose length is the time the game was playable.
const COUNTS_PLAYED: &str = "game_id IN (SELECT id FROM games WHERE source = 'standalone' AND source_id = 'stellar:gta6')";

/// The Library's GTA VI, when it's there.
pub fn gta_id(conn: &Connection) -> Option<i64> {
    conn.query_row("SELECT id FROM games WHERE source = 'standalone' AND source_id = 'stellar:gta6'", [], |r| r.get(0)).ok()
}

/// Adds seconds that were really played. A session's length never comes from the clock, which sleep and corrections change.
pub fn add_played(conn: &Connection, session_id: i64, secs: i64) -> AppResult<()> {
    conn.execute("UPDATE sessions SET duration_sec = duration_sec + ?1 WHERE id = ?2", params![secs, session_id])?;
    Ok(())
}

/// Ends a session; returns how long it was played.
pub fn end_session(conn: &Connection, session_id: i64, ended_at: i64) -> AppResult<i64> {
    conn.execute("UPDATE sessions SET ended_at = MAX(?1, started_at) WHERE id = ?2", params![ended_at, session_id])?;
    Ok(conn.query_row("SELECT duration_sec FROM sessions WHERE id = ?1", [session_id], |r| r.get(0))?)
}

/// Close sessions left open by a crash or power loss, using their last heartbeat.
pub fn close_orphan_sessions(conn: &Connection) -> AppResult<()> {
    conn.execute(
        "UPDATE sessions SET ended_at = started_at + duration_sec * 1000 WHERE ended_at IS NULL",
        [],
    )?;
    Ok(())
}

/// Play sessions, newest first. Those of a copy merged into another game count as that game's.
pub fn list_sessions(conn: &Connection, game_id: Option<i64>) -> AppResult<Vec<Session>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, COALESCE(g.merged_into, s.game_id) AS owner, s.started_at, s.ended_at, s.duration_sec, s.kind
         FROM sessions s LEFT JOIN games g ON g.id = s.game_id
         WHERE (?1 IS NULL OR owner = ?1) ORDER BY s.started_at DESC LIMIT 50000",
    )?;
    let rows = stmt
        .query_map(params![game_id], |r| {
            Ok(Session {
                id: r.get(0)?,
                game_id: r.get(1)?,
                started_at: r.get(2)?,
                ended_at: r.get(3)?,
                duration_sec: r.get(4)?,
                kind: r.get(5)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------- collections

pub fn list_collections(conn: &Connection) -> AppResult<Vec<Collection>> {
    let mut stmt = conn.prepare("SELECT id, name, description, rules, created_at FROM collections ORDER BY name COLLATE NOCASE")?;
    let mut cols: Vec<Collection> = stmt
        .query_map([], |r| {
            let rules: Option<String> = r.get(3)?;
            Ok(Collection {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                is_smart: rules.is_some(),
                rules: rules.and_then(|s| serde_json::from_str(&s).ok()),
                created_at: r.get(4)?,
                game_ids: vec![],
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut gs = conn.prepare("SELECT game_id FROM collection_games WHERE collection_id = ?1 ORDER BY position, rowid")?;
    for c in &mut cols {
        c.game_ids = gs.query_map([c.id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    }
    Ok(cols)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The PC dies at the worst moment: the library comes back from its copy, and a healthy or busy one is left alone.
    #[test]
    fn a_damaged_library_comes_back_from_its_copy() {
        let d = std::env::temp_dir().join(format!("stellar-db-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("stellar.db");
        let count = |c: &Connection| c.query_row("SELECT COUNT(*) FROM games", [], |r| r.get::<_, i64>(0)).unwrap();
        let first = open(&path).unwrap();
        assert!(first.restored.is_none());
        upsert_detected(&first.conn, &detected("1", "A"), 1).unwrap();
        assert!(back_up_if_due(&first.conn, &path).unwrap() && !back_up_if_due(&first.conn, &path).unwrap());
        upsert_detected(&first.conn, &detected("2", "B"), 1).unwrap();
        // Open in another program: that isn't damage.
        assert_eq!(check(&path), Health::Good);
        drop(first);
        let o = open(&path).unwrap();
        assert!(o.restored.is_none() && count(&o.conn) == 2);
        drop(o);
        let good = std::fs::read(&path).unwrap();
        let mut torn = good.clone();
        torn[4096..].fill(0);
        for (what, bytes) in [("blank", vec![0u8; good.len()]), ("empty", vec![]), ("torn", torn), ("not a library", b"hello there, this is no library at all".repeat(40))] {
            std::fs::write(&path, &bytes).unwrap();
            let o = open(&path).unwrap();
            assert!(o.restored.is_some() && count(&o.conn) == 1, "{what}");
            drop(o);
            assert!(std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("stellar.damaged-") && std::fs::read(e.path()).unwrap() == bytes), "{what} is set aside");
        }
        // The newest copy is damaged as well: the one before it is used.
        let c = open(&path).unwrap().conn;
        std::fs::OpenOptions::new().write(true).open(&backups(&path)[0]).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(90_000)).unwrap();
        assert!(back_up_if_due(&c, &path).unwrap());
        drop(c);
        std::fs::write(&backups(&path)[0], [0u8; 500]).unwrap();
        std::fs::write(&path, [0u8; 500]).unwrap();
        let o = open(&path).unwrap();
        assert!(o.restored.is_some() && count(&o.conn) == 1);
        drop(o);
        // No good copy at all: Stellar still starts, with an empty library.
        remove_copies(&path);
        std::fs::write(&path, [0u8; 500]).unwrap();
        let o = open(&path).unwrap();
        assert!(o.restored.is_none() && count(&o.conn) == 0);
        assert!(o.lost.as_ref().is_some_and(|f| f.is_file()), "the damaged one is kept and the player is told");
        drop(o);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn mem() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        configure(&c).unwrap();
        migrate(&c).unwrap();
        c
    }

    fn detected(id: &str, title: &str) -> DetectedGame {
        DetectedGame { source: "steam", source_id: id.into(), title: title.into(), installed: true, ..Default::default() }
    }

    #[test]
    fn migrations_are_idempotent() {
        let c = mem();
        migrate(&c).unwrap();
        assert_eq!(schema_version(&c), SCHEMA_VERSION);
    }

    #[test]
    fn upsert_does_not_duplicate_and_keeps_user_overrides() {
        let c = mem();
        let (id, new, _) = upsert_detected(&c, &detected("10", "Game"), 1).unwrap();
        assert!(new);
        apply_patch(&c, id, &GamePatch { title: Some("My Title".into()), favorite: Some(true), ..Default::default() }).unwrap();
        let (id2, new2, _) = upsert_detected(&c, &detected("10", "Game Renamed"), 2).unwrap();
        assert_eq!(id, id2);
        assert!(!new2);
        let g = get_game(&c, id).unwrap().unwrap();
        assert_eq!(g.title, "My Title");
        assert!(g.favorite);
        assert_eq!(list_games(&c).unwrap().len(), 1);
    }

    #[test]
    fn missing_games_are_marked_uninstalled_not_deleted() {
        let c = mem();
        let (a, _, _) = upsert_detected(&c, &detected("1", "A"), 1).unwrap();
        let (b, _, _) = upsert_detected(&c, &detected("2", "B"), 1).unwrap();
        let removed = mark_missing_uninstalled(&c, "steam", &[a], &|_| true).unwrap();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].0, b);
        let g = get_game(&c, b).unwrap().unwrap();
        assert!(!g.installed);
        assert_eq!(list_games(&c).unwrap().len(), 2);
        let (_, _, reinstalled) = upsert_detected(&c, &detected("2", "B"), 3).unwrap();
        assert!(reinstalled);
        // Its drive is unplugged: it stays installed until the drive is back and says otherwise.
        c.execute("UPDATE games SET install_path = 'E:\\Games\\B' WHERE id = ?1", [b]).unwrap();
        assert!(mark_missing_uninstalled(&c, "steam", &[a], &|p| !p.starts_with("E:")).unwrap().is_empty());
    }

    #[test]
    fn a_game_on_an_unplugged_drive_stays_installed() {
        let c = mem();
        let on_e = |installed: bool| DetectedGame { install_path: Some("E:\\Games\\B".into()), install_size: installed.then_some(500), installed, ..detected("2", "B") };
        let (id, _, _) = upsert_detected(&c, &on_e(true), 1).unwrap();
        assert_eq!(install_paths(&c, "steam").unwrap(), ["E:\\Games\\B"]);
        assert_eq!(seen_away(&c, &on_e(false), 2).unwrap(), Some(id));
        let g = get_game(&c, id).unwrap().unwrap();
        assert!(g.installed && g.install_size == Some(500));
        assert_eq!(seen_away(&c, &detected("9", "New"), 2).unwrap(), None);
    }

    #[test]
    fn sessions_accumulate_playtime() {
        let c = mem();
        let (id, _, _) = upsert_detected(&c, &detected("1", "A"), 1).unwrap();
        let s = start_session(&c, id, 1_000).unwrap();
        add_played(&c, s, 3600).unwrap();
        let dur = end_session(&c, s, 3_601_000).unwrap();
        assert_eq!(dur, 3600);
        let g = get_game(&c, id).unwrap().unwrap();
        assert_eq!(g.tracked_playtime_sec, 3600);
        assert_eq!(g.tracked_sessions, 1);
        assert_eq!(g.last_played_at, Some(3_601_000));
    }

    #[test]
    fn orphan_sessions_close_at_last_heartbeat() {
        let c = mem();
        let (id, _, _) = upsert_detected(&c, &detected("1", "A"), 1).unwrap();
        let s = start_session(&c, id, 0).unwrap();
        add_played(&c, s, 120).unwrap();
        close_orphan_sessions(&c).unwrap();
        let sessions = list_sessions(&c, Some(id)).unwrap();
        assert_eq!(sessions[0].ended_at, Some(120_000));
        assert_eq!(sessions[0].duration_sec, 120);
    }

    /// The same game from two launchers, merged: its hours and its last sitting are both copies'.
    #[test]
    fn a_merged_game_counts_both_copies() {
        let c = mem();
        let (a, _, _) = upsert_detected(&c, &detected("1", "A"), 1).unwrap();
        let (b, _, _) = upsert_detected(&c, &detected("2", "A"), 1).unwrap();
        for (id, secs, end) in [(a, 600, 1_000_000), (b, 1200, 9_000_000)] {
            let s = start_session(&c, id, 5_000).unwrap();
            add_played(&c, s, secs).unwrap();
            end_session(&c, s, end).unwrap();
        }
        c.execute("UPDATE games SET imported_playtime_min = 30 WHERE id = ?1", [b]).unwrap();
        c.execute("UPDATE games SET imported_playtime_min = NULL WHERE id = ?1", [a]).unwrap();
        c.execute("UPDATE games SET merged_into = ?1 WHERE id = ?2", [a, b]).unwrap();
        let g = get_game(&c, a).unwrap().unwrap();
        assert_eq!((g.tracked_playtime_sec, g.tracked_sessions, g.last_played_at), (1800, 2, Some(9_000_000)));
        assert_eq!(g.imported_playtime_min, Some(30));
        let sessions = list_sessions(&c, Some(a)).unwrap();
        assert!(sessions.len() == 2 && sessions.iter().all(|s| s.game_id == a));
        // Apart again, each has its own.
        c.execute("UPDATE games SET merged_into = NULL", []).unwrap();
        assert_eq!(get_game(&c, a).unwrap().unwrap().tracked_playtime_sec, 600);
    }

    #[test]
    fn settings_roundtrip() {
        let c = mem();
        set_setting(&c, "trackPlaytime", &serde_json::json!(false)).unwrap();
        assert!(!setting_bool(&c, "trackPlaytime", true));
        assert_eq!(setting_i64(&c, "missing", 7), 7);
    }
}
