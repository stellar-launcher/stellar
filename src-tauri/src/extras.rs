//! Extra game-page details (requirements, languages, links) fetched on demand; only the store id or title is sent.

use crate::db;
use crate::error::{AppError, AppResult};
use crate::metadata::{epic_slug, steam_search};
use crate::models::now_ms;
use crate::state::AppState;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const TTL_MS: i64 = 6 * 60 * 60 * 1000;
static CACHE: Lazy<Mutex<HashMap<i64, (i64, GameExtras)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReqRow {
    pub label: String,
    pub minimum: Option<String>,
    pub recommended: Option<String>,
}

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub kind: String,
    pub url: String,
    pub title: String,
}

#[derive(Serialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameExtras {
    /// Where the details came from ("steam" or "epic"), for attribution.
    pub source: Option<String>,
    pub requirements: Vec<ReqRow>,
    pub languages_audio: Option<String>,
    pub languages_text: Option<String>,
    pub socials: Vec<Link>,
    pub links: Vec<Link>,
    /// Metacritic score (0-100) as published on the Steam store page.
    pub metacritic: Option<i64>,
    pub metacritic_url: Option<String>,
    /// Number of Steam user recommendations.
    pub recommendations: Option<i64>,
    pub legal: Option<String>,
    pub privacy_url: Option<String>,
}

impl GameExtras {
    fn is_empty(&self) -> bool {
        self.requirements.is_empty() && self.socials.is_empty() && self.links.is_empty() && self.metacritic.is_none()
    }
}

fn https(u: &str) -> Option<String> {
    let u = u.trim();
    u.starts_with("https://").then(|| u.to_string())
}

/// Plain text from a small HTML fragment: tags removed, entities for common characters decoded.
fn strip_html(s: &str) -> String {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]*>").unwrap());
    let t = TAG.replace_all(s, "");
    t.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Steam's requirement block: `<li><strong>OS:</strong> Windows 10<br></li>...` into (label, value) pairs.
pub fn parse_steam_reqs(html: &str) -> Vec<(String, String)> {
    static ITEM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<strong>\s*([^<:]+?)\s*:\s*</strong>(.*?)(?:<br\s*/?>|</li>|$)").unwrap());
    ITEM.captures_iter(html)
        .filter_map(|c| {
            let label = strip_html(&c[1]);
            let value = strip_html(&c[2]);
            (!value.is_empty() && !label.eq_ignore_ascii_case("minimum") && !label.eq_ignore_ascii_case("recommended")).then_some((label, value))
        })
        .collect()
}

fn merge_reqs(min: Vec<(String, String)>, rec: Vec<(String, String)>) -> Vec<ReqRow> {
    let mut rows: Vec<ReqRow> = min.into_iter().map(|(label, v)| ReqRow { label, minimum: Some(v), recommended: None }).collect();
    for (label, v) in rec {
        match rows.iter_mut().find(|r| r.label.eq_ignore_ascii_case(&label)) {
            Some(r) => r.recommended = Some(v),
            None => rows.push(ReqRow { label, minimum: None, recommended: Some(v) }),
        }
    }
    rows
}

/// Steam lists languages as "English<strong>*</strong>, French..." where * marks full audio.
fn steam_languages(s: &str) -> (Option<String>, Option<String>) {
    let main = s.split("<br>").next().unwrap_or(s);
    let mut text = vec![];
    let mut audio = vec![];
    for part in main.split(',') {
        let has_audio = part.contains("<strong>*</strong>");
        let name = strip_html(part).trim_end_matches('*').trim().to_string();
        if name.is_empty() {
            continue;
        }
        if has_audio {
            audio.push(name.clone());
        }
        text.push(name);
    }
    let j = |v: Vec<String>| (!v.is_empty()).then(|| v.join(", "));
    (j(audio), j(text))
}

async fn from_steam(http: &reqwest::Client, appid: &str) -> Option<GameExtras> {
    let v: serde_json::Value = http
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[("appids", appid), ("l", "english")])
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let d = v.get(appid)?.get("data")?;
    let req = d.get("pc_requirements");
    let field = |k: &str| req.and_then(|r| r.get(k)).and_then(|x| x.as_str()).map(parse_steam_reqs).unwrap_or_default();
    let (audio, text) = d.get("supported_languages").and_then(|x| x.as_str()).map(steam_languages).unwrap_or((None, None));
    let mut links = vec![];
    if let Some(w) = d.get("website").and_then(|x| x.as_str()).and_then(https) {
        links.push(Link { kind: "website".into(), url: w, title: "Game website".into() });
    }
    if let Some(w) = d.pointer("/support_info/url").and_then(|x| x.as_str()).and_then(https) {
        links.push(Link { kind: "support".into(), url: w, title: "Support".into() });
    }
    links.push(Link { kind: "store".into(), url: format!("https://store.steampowered.com/app/{appid}/"), title: "Steam store page".into() });
    Some(GameExtras {
        source: Some("steam".into()),
        requirements: merge_reqs(field("minimum"), field("recommended")),
        languages_audio: audio,
        languages_text: text,
        socials: vec![],
        links,
        metacritic: d.pointer("/metacritic/score").and_then(|x| x.as_i64()),
        metacritic_url: d.pointer("/metacritic/url").and_then(|x| x.as_str()).and_then(https),
        recommendations: d.pointer("/recommendations/total").and_then(|x| x.as_i64()),
        legal: d.get("legal_notice").and_then(|x| x.as_str()).map(strip_html).filter(|s| !s.is_empty()),
        privacy_url: None,
    })
}

const EPIC_SOCIALS: &[(&str, &str)] = &[
    ("linkDiscord", "discord"),
    ("linkFacebook", "facebook"),
    ("linkInstagram", "instagram"),
    ("linkTwitter", "x"),
    ("linkYoutube", "youtube"),
    ("linkTwitch", "twitch"),
    ("linkReddit", "reddit"),
    ("linkTiktok", "tiktok"),
];

/// Fixes text the store double-encoded (UTF-8 read as Latin-1), e.g. "Â©" for "©".
fn fix_mojibake(s: &str) -> String {
    s.replace("Â©", "©").replace("Â®", "®").replace("Â ", " ").replace("â„¢", "™").replace("Â", "")
}

pub fn parse_epic(v: &serde_json::Value) -> Option<GameExtras> {
    let pages = v.get("pages")?.as_array()?;
    let page = pages.iter().find(|p| p.get("type").and_then(|t| t.as_str()) == Some("productHome")).or_else(|| pages.first())?;
    let d = page.get("data")?;
    let mut out = GameExtras { source: Some("epic".into()), ..Default::default() };
    if let Some(s) = d.get("socialLinks") {
        for (key, kind) in EPIC_SOCIALS {
            if let Some(u) = s.get(*key).and_then(|x| x.as_str()).and_then(https) {
                out.socials.push(Link { kind: kind.to_string(), url: u, title: kind.to_string() });
            }
        }
        if let Some(u) = s.get("linkHomepage").and_then(|x| x.as_str()).and_then(https) {
            out.links.push(Link { kind: "website".into(), url: u, title: "Game website".into() });
        }
    }
    for l in d.pointer("/productLinks/links").and_then(|x| x.as_array()).into_iter().flatten() {
        if let Some(u) = l.get("src").and_then(|x| x.as_str()).and_then(https) {
            if out.links.iter().any(|x| x.url == u) {
                continue;
            }
            let title = l.get("title").and_then(|x| x.as_str()).unwrap_or("Website").to_string();
            out.links.push(Link { kind: "website".into(), url: u, title });
        }
    }
    let req = d.get("requirements");
    if let Some(sys) = req.and_then(|r| r.get("systems")).and_then(|x| x.as_array()) {
        let win = sys.iter().find(|s| s.get("systemType").and_then(|x| x.as_str()).map(|t| t.eq_ignore_ascii_case("windows")).unwrap_or(false)).or_else(|| sys.first());
        for item in win.and_then(|w| w.get("details")).and_then(|x| x.as_array()).into_iter().flatten() {
            let s = |k: &str| item.get(k).and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
            if let Some(label) = s("title") {
                let (minimum, recommended) = (s("minimum"), s("recommended"));
                if minimum.is_some() || recommended.is_some() {
                    out.requirements.push(ReqRow { label, minimum, recommended });
                }
            }
        }
    }
    for l in req.and_then(|r| r.get("languages")).and_then(|x| x.as_array()).into_iter().flatten().filter_map(|x| x.as_str()) {
        if let Some(rest) = l.strip_prefix("Audio:") {
            out.languages_audio = Some(rest.trim().to_string());
        } else if let Some(rest) = l.strip_prefix("Text:") {
            out.languages_text = Some(rest.trim().to_string());
        }
    }
    out.legal = d.pointer("/footer/copy").and_then(|x| x.as_str()).map(|s| fix_mojibake(s).trim().to_string()).filter(|s| !s.is_empty());
    out.privacy_url = d.pointer("/footer/privacyPolicyLink/src").and_then(|x| x.as_str()).and_then(https);
    Some(out)
}

async fn from_epic(http: &reqwest::Client, title: &str) -> Option<GameExtras> {
    let slug = epic_slug(title);
    if slug.is_empty() {
        return None;
    }
    let v: serde_json::Value = http
        .get(format!("https://store-content-ipv4.ak.epicgames.com/api/en-US/content/products/{slug}"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let mut e = parse_epic(&v)?;
    e.links.push(Link { kind: "store".into(), url: format!("https://store.epicgames.com/p/{slug}"), title: "Epic Games Store page".into() });
    Some(e)
}

/// Fills gaps in `a` from `b` (used to add Epic's socials to Steam's requirements and vice versa).
fn combine(mut a: GameExtras, b: GameExtras) -> GameExtras {
    if a.requirements.is_empty() {
        a.requirements = b.requirements;
    }
    if a.languages_audio.is_none() {
        a.languages_audio = b.languages_audio;
    }
    if a.languages_text.is_none() {
        a.languages_text = b.languages_text;
    }
    if a.socials.is_empty() {
        a.socials = b.socials;
    }
    for l in b.links {
        if !a.links.iter().any(|x| x.url.trim_end_matches('/') == l.url.trim_end_matches('/')) {
            a.links.push(l);
        }
    }
    a.metacritic = a.metacritic.or(b.metacritic);
    a.metacritic_url = a.metacritic_url.or(b.metacritic_url);
    a.recommendations = a.recommendations.or(b.recommendations);
    a.legal = a.legal.or(b.legal);
    a.privacy_url = a.privacy_url.or(b.privacy_url);
    a
}

pub async fn game_extras(app: &AppHandle, id: i64) -> AppResult<GameExtras> {
    if let Some((t, e)) = CACHE.lock().unwrap().get(&id) {
        if now_ms() - t < TTL_MS {
            return Ok(e.clone());
        }
    }
    let state = app.state::<AppState>();
    let game = {
        let conn = state.db.lock().unwrap();
        if !db::setting_bool(&conn, "fetchArtwork", true) {
            return Err(AppError::msg("Online game details are off (Settings → Privacy → Fetch artwork)"));
        }
        db::get_game(&conn, id)?.ok_or_else(|| AppError::msg("Game not found"))?
    };
    let http = &state.http;
    let steam_id = if game.source == "steam" { Some(game.source_id.clone()) } else { steam_search(http, &game.title, &AtomicBool::new(false)).await };
    let steam = match &steam_id {
        Some(a) => from_steam(http, a).await,
        None => None,
    };
    let epic = from_epic(http, &game.title).await;
    let out = match (steam, epic) {
        (Some(s), Some(e)) if game.source == "epic" => combine(e, s),
        (Some(s), Some(e)) => combine(s, e),
        (Some(s), None) => s,
        (None, Some(e)) => e,
        (None, None) => GameExtras::default(),
    };
    if !out.is_empty() {
        CACHE.lock().unwrap().insert(id, (now_ms(), out.clone()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steam_requirements() {
        let min = r#"<strong>Minimum:</strong><br><ul class="bb_ul"><li>Requires a 64-bit processor and operating system<br></li><li><strong>OS:</strong> 64-bit Windows 10<br></li><li><strong>Processor:</strong> Intel Core i3 6300 or Equivalent<br></li><li><strong>Memory:</strong> 6 GB RAM<br></li></ul>"#;
        let rec = r#"<strong>Recommended:</strong><br><ul class="bb_ul"><li><strong>OS:</strong> 64-bit Windows 11<br></li><li><strong>Memory:</strong> 8 GB RAM</li></ul>"#;
        let rows = merge_reqs(parse_steam_reqs(min), parse_steam_reqs(rec));
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0], ReqRow { label: "OS".into(), minimum: Some("64-bit Windows 10".into()), recommended: Some("64-bit Windows 11".into()) });
        assert_eq!(rows[1].recommended, None);
        assert_eq!(rows[2].minimum.as_deref(), Some("6 GB RAM"));
    }

    #[test]
    fn steam_langs() {
        let (a, t) = steam_languages("English<strong>*</strong>, French, German<strong>*</strong><br><strong>*</strong>languages with full audio support");
        assert_eq!(a.as_deref(), Some("English, German"));
        assert_eq!(t.as_deref(), Some("English, French, German"));
    }

    #[test]
    fn epic_page() {
        let v = serde_json::json!({"pages":[{"type":"productHome","data":{
            "socialLinks":{"linkDiscord":"https://discord.com/x","linkTwitter":"https://twitter.com/x","linkHomepage":""},
            "productLinks":{"links":[{"src":"https://example.com/","title":"Game Web site"}]},
            "requirements":{"systems":[{"systemType":"Windows","details":[{"title":"OS","minimum":"Windows 10","recommended":"Windows 11"}]}],
                            "languages":["Audio: English, French","Text: English"]},
            "footer":{"copy":"Â© 2026 Example","privacyPolicyLink":{"src":"https://example.com/privacy"}}}}]});
        let e = parse_epic(&v).unwrap();
        assert_eq!(e.socials.iter().map(|s| s.kind.as_str()).collect::<Vec<_>>(), vec!["discord", "x"]);
        assert_eq!(e.links[0].url, "https://example.com/");
        assert_eq!(e.requirements[0].recommended.as_deref(), Some("Windows 11"));
        assert_eq!(e.languages_audio.as_deref(), Some("English, French"));
        assert_eq!(e.legal.as_deref(), Some("© 2026 Example"));
    }
}
