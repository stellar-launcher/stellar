//! Artwork cache and metadata enrichment from public, keyless endpoints, controlled by the "Fetch artwork" setting.

use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::{normalize_title, now_ms};
use crate::state::AppState;
use once_cell::sync::Lazy;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Semaphore;

static DOWNLOADS: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(8));
/// Shrinking a large picture takes a core and its full size in memory, so only a few run at once.
static SHRINKS: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(3));
static ENRICHING: AtomicBool = AtomicBool::new(false);
/// Games were added while a lookup was going on, so it looks again when it's done.
static AGAIN: AtomicBool = AtomicBool::new(false);
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp", "ico"];

fn hash(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    h.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect()
}

pub fn artwork_dir(cache: &Path) -> PathBuf {
    cache.join("artwork")
}

fn is_local_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() > 3 && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// Nothing is asked online until the player has made their choices on the welcome screen.
fn may_ask(conn: &rusqlite::Connection) -> bool {
    db::setting_bool(conn, "fetchArtwork", true) && (db::setting_bool(conn, "onboardingDone", false) || db::setting_bool(conn, "artworkChosen", false))
}

pub async fn cache_image(app: &AppHandle, url: &str) -> AppResult<Option<String>> {
    let state = app.state::<AppState>();
    let dir = artwork_dir(&state.paths.cache);
    std::fs::create_dir_all(&dir)?;

    if is_local_path(url) {
        let src = Path::new(url);
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if !IMAGE_EXTS.contains(&ext.as_str()) || !src.is_file() {
            return Ok(None);
        }
        let meta = std::fs::metadata(src)?;
        if meta.len() as usize > MAX_IMAGE_BYTES {
            return Ok(None);
        }
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        let dest = dir.join(format!("{}.{ext}", hash(&format!("{url}|{mtime}"))));
        if !dest.exists() {
            std::fs::copy(src, &dest)?;
        }
        return Ok(Some(dest.to_string_lossy().into_owned()));
    }

    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Ok(None);
    }
    let allowed = {
        may_ask(&state.db.lock().unwrap())
    };
    let key = hash(url);
    for ext in IMAGE_EXTS {
        let p = dir.join(format!("{key}.{ext}"));
        if there(&p) {
            return Ok(Some(p.to_string_lossy().into_owned()));
        }
    }
    let miss = dir.join(format!("{key}.miss"));
    if let Ok(m) = std::fs::metadata(&miss) {
        let fresh = m.modified().ok().and_then(|t| t.elapsed().ok()).map(|e| e < Duration::from_secs(86400)).unwrap_or(false);
        if fresh {
            return Ok(None);
        }
    }
    if !allowed {
        return Ok(None);
    }
    let _permit = DOWNLOADS.acquire().await.map_err(|_| AppError::msg("busy"))?;
    let resp = state.http.get(url).timeout(Duration::from_secs(20)).send().await?;
    if !resp.status().is_success() {
        // Only "it isn't there" is remembered, not a server that was busy.
        if matches!(resp.status().as_u16(), 404 | 410) {
            let _ = std::fs::write(&miss, b"");
        }
        return Ok(None);
    }
    let ctype = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
    // Windows icons are kept as their largest PNG frame, which the webview can show.
    if ctype.contains("icon") || (ctype.contains("octet-stream") && url.to_lowercase().split('?').next().unwrap_or("").ends_with(".ico")) {
        let bytes = resp.bytes().await?;
        let Some(png) = ico_largest_png(&bytes) else {
            let _ = std::fs::write(&miss, b"");
            return Ok(None);
        };
        let dest = dir.join(format!("{key}.png"));
        let tmp = dir.join(format!("{key}.part"));
        std::fs::write(&tmp, png)?;
        std::fs::rename(&tmp, &dest)?;
        return Ok(Some(dest.to_string_lossy().into_owned()));
    }
    let ext = match ctype.as_str() {
        c if c.contains("png") => "png",
        c if c.contains("webp") => "webp",
        c if c.contains("gif") => "gif",
        c if c.contains("jpeg") || c.contains("jpg") => "jpg",
        _ => {
            let _ = std::fs::write(&miss, b"");
            return Ok(None);
        }
    };
    let bytes = resp.bytes().await?;
    if bytes.len() > MAX_IMAGE_BYTES || bytes.len() < 64 {
        let _ = std::fs::write(&miss, b"");
        return Ok(None);
    }
    let dest = dir.join(format!("{key}.{ext}"));
    let tmp = dir.join(format!("{key}.part"));
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, &dest)?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

/// Whether a picture is in the cache; one left blank by a power cut is thrown out so it's made again.
fn there(p: &Path) -> bool {
    if p.exists() && crate::safe::starts_blank(p) {
        let _ = std::fs::remove_file(p);
    }
    p.exists()
}

/// A small copy of a picture for cards, made once and kept beside the full one; the full one if it can't be shrunk.
pub async fn cache_thumb(app: &AppHandle, url: &str, width: u32) -> AppResult<Option<String>> {
    let Some(full) = cache_image(app, url).await? else { return Ok(None) };
    let width = width.clamp(32, 2048);
    let path = PathBuf::from(&full);
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { return Ok(Some(full)) };
    let base = path.with_file_name(format!("{stem}-w{width}"));
    for ext in ["jpg", "png"] {
        let p = base.with_extension(ext);
        if there(&p) {
            return Ok(Some(p.to_string_lossy().into_owned()));
        }
    }
    let _permit = SHRINKS.acquire().await.map_err(|_| AppError::msg("busy"))?;
    let small = tauri::async_runtime::spawn_blocking(move || shrink(&path, &base, width)).await.ok().flatten();
    Ok(Some(small.map(|p| p.to_string_lossy().into_owned()).unwrap_or(full)))
}

/// Writes `src` at `width` to `base` as a JPEG, or a PNG if it's see-through; None if it's already that small.
fn shrink(src: &Path, base: &Path, width: u32) -> Option<PathBuf> {
    use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, ImageDecoder, ImageReader, Limits};
    let mut reader = ImageReader::open(src).ok()?.with_guessed_format().ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(16_000);
    limits.max_image_height = Some(16_000);
    limits.max_alloc = Some(400 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let turned = decoder.orientation().ok()?;
    let mut img = DynamicImage::from_decoder(decoder).ok()?;
    img.apply_orientation(turned);
    if img.width() <= width {
        return None;
    }
    let height = ((img.height() as u64 * width as u64) / img.width() as u64).max(1) as u32;
    let small = img.resize_exact(width, height, FilterType::Triangle).to_rgba8();
    let clear = small.pixels().any(|p| p[3] < 255);
    let dest = base.with_extension(if clear { "png" } else { "jpg" });
    let part = base.with_extension("part");
    if clear {
        small.save_with_format(&part, image::ImageFormat::Png).ok()?;
    } else {
        let file = std::io::BufWriter::new(std::fs::File::create(&part).ok()?);
        DynamicImage::ImageRgba8(small).to_rgb8().write_with_encoder(JpegEncoder::new_with_quality(file, 88)).ok()?;
    }
    std::fs::rename(&part, &dest).ok()?;
    Some(dest)
}

/// The largest PNG frame inside an .ico file. Frames stored as bitmaps are skipped.
fn ico_largest_png(b: &[u8]) -> Option<&[u8]> {
    if b.len() < 6 || b[0..4] != [0, 0, 1, 0] {
        return None;
    }
    let count = u16::from_le_bytes([b[4], b[5]]) as usize;
    let mut best: Option<(u32, &[u8])> = None;
    for i in 0..count {
        let e = b.get(6 + 16 * i..22 + 16 * i)?;
        let w = if e[0] == 0 { 256 } else { e[0] as u32 };
        let size = u32::from_le_bytes([e[8], e[9], e[10], e[11]]) as usize;
        let off = u32::from_le_bytes([e[12], e[13], e[14], e[15]]) as usize;
        let Some(frame) = b.get(off..off.saturating_add(size)) else { continue };
        if frame.starts_with(b"\x89PNG") && best.map(|(bw, _)| w > bw).unwrap_or(true) {
            best = Some((w, frame));
        }
    }
    best.map(|(_, f)| f)
}

/// Like [`cache_image`] for title logos: PNG logos are also cropped to their visible pixels.
pub async fn cache_logo(app: &AppHandle, url: &str) -> AppResult<Option<String>> {
    let Some(path) = cache_image(app, url).await? else { return Ok(None) };
    let src = Path::new(&path);
    if src.extension().and_then(|e| e.to_str()) != Some("png") {
        return Ok(Some(path));
    }
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("logo");
    let dest = src.with_file_name(format!("{stem}-trim.png"));
    if there(&dest) {
        return Ok(Some(dest.to_string_lossy().into_owned()));
    }
    let bytes = std::fs::read(src)?;
    match trim_png(&bytes) {
        Some(out) => {
            std::fs::write(&dest, out)?;
            Ok(Some(dest.to_string_lossy().into_owned()))
        }
        None => Ok(Some(path)),
    }
}

/// Crops a PNG to its visible (alpha > 12) pixels plus a 2 px margin; `None` if there is nothing to crop.
pub fn trim_png(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    let (w, h) = (info.width as usize, info.height as usize);
    let mut keyed = false;
    // Normalise to RGBA.
    let rgba: Vec<u8> = match info.color_type {
        png::ColorType::Rgba => {
            let px = &buf[..w * h * 4];
            // An opaque logo on black that merely has an alpha channel is cut out like an RGB one.
            let rgb: Vec<u8> = px.chunks(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
            // Mostly opaque corners: a real transparent logo has see-through (alpha 0) corners instead.
            let opaque_corners = [0, w - 1, (h - 1) * w, h * w - 1].iter().all(|&i| px[i * 4 + 3] >= 100);
            match opaque_corners.then(|| key_black(&rgb, w, h)).flatten() {
                Some(mut k) => {
                    keyed = true;
                    for (o, p) in k.chunks_mut(4).zip(px.chunks(4)) {
                        o[3] = o[3].min(p[3]);
                    }
                    k
                }
                None => px.to_vec(),
            }
        }
        png::ColorType::GrayscaleAlpha => buf[..w * h * 2].chunks(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Rgb => {
            keyed = true;
            key_black(&buf[..w * h * 3], w, h)?
        }
        _ => return None,
    };
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0usize, 0usize);
    for y in 0..h {
        for x in 0..w {
            if rgba[(y * w + x) * 4 + 3] > 12 {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x);
                y1 = y1.max(y);
            }
        }
    }
    if x1 < x0 || y1 < y0 {
        return None;
    }
    let m = 2;
    let (x0, y0) = (x0.saturating_sub(m), y0.saturating_sub(m));
    let (x1, y1) = ((x1 + m).min(w - 1), (y1 + m).min(h - 1));
    let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
    if cw * ch * 100 >= w * h * 97 && !keyed {
        return None;
    }
    let mut out = Vec::with_capacity(cw * ch * 4);
    for y in y0..=y1 {
        out.extend_from_slice(&rgba[(y * w + x0) * 4..(y * w + x1 + 1) * 4]);
    }
    let mut png_out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_out, cw as u32, ch as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().ok()?;
        wr.write_image_data(&out).ok()?;
    }
    Some(png_out)
}

/// When every corner is black, turns black into transparency so an opaque logo sits on any background.
fn key_black(rgb: &[u8], w: usize, h: usize) -> Option<Vec<u8>> {
    if w < 8 || h < 8 {
        return None;
    }
    let dark = |x: usize, y: usize| rgb[(y * w + x) * 3..(y * w + x) * 3 + 3].iter().all(|&c| c <= 8);
    if ![(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w / 2, 0), (w / 2, h - 1)].iter().all(|&(x, y)| dark(x, y)) {
        return None;
    }
    Some(
        rgb.chunks(3)
            .flat_map(|p| {
                let a = p[0].max(p[1]).max(p[2]);
                if a <= 6 {
                    return [0, 0, 0, 0];
                }
                let un = |c: u8| ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8;
                [un(p[0]), un(p[1]), un(p[2]), a]
            })
            .collect(),
    )
}

pub fn cache_size(cache: &Path) -> u64 {
    std::fs::read_dir(artwork_dir(cache))
        .map(|rd| rd.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
        .unwrap_or(0)
}

pub fn clear_cache(cache: &Path) -> AppResult<()> {
    let dir = artwork_dir(cache);
    if dir.exists() {
        std::fs::remove_dir_all(&dir)?;
    }
    std::fs::create_dir_all(&dir)?;
    Ok(())
}

// ------------------------------------------------------------------ enrichment

#[derive(Default)]
struct Meta {
    developer: Option<String>,
    publisher: Option<String>,
    genres: Vec<String>,
    release: Option<String>,
    description: Option<String>,
    trailer: Option<String>,
    trailer_poster: Option<String>,
    pegi: Option<String>,
    pegi_descriptors: Vec<String>,
}

/// Steam's `movies`: prefer the highlighted trailer; HLS plays in the app's web view.
pub(crate) fn steam_trailer(data: &serde_json::Value) -> (Option<String>, Option<String>) {
    let movies = data.get("movies").and_then(|m| m.as_array()).cloned().unwrap_or_default();
    let pick = movies
        .iter()
        .find(|m| m.get("highlight").and_then(|h| h.as_bool()).unwrap_or(false) && m.get("hls_h264").is_some())
        .or_else(|| movies.iter().find(|m| m.get("hls_h264").is_some()));
    match pick {
        Some(m) => (
            m.get("hls_h264").and_then(|u| u.as_str()).map(String::from),
            m.get("thumbnail").and_then(|u| u.as_str()).map(|u| u.replace("movie.293x165", "movie_full")),
        ),
        None => (None, None),
    }
}

/// Steam's `ratings.pegi`: rating plus newline-separated descriptors.
pub(crate) fn steam_pegi(data: &serde_json::Value) -> (Option<String>, Vec<String>) {
    let Some(p) = data.get("ratings").and_then(|r| r.get("pegi")) else { return (None, vec![]) };
    let rating = p.get("rating").and_then(|r| r.as_str()).map(|r| r.trim().to_string()).filter(|r| PEGI_VALUES.contains(&r.as_str()));
    let desc = p
        .get("descriptors")
        .and_then(|d| d.as_str())
        .map(|d| d.split(['\r', '\n']).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect())
        .unwrap_or_default();
    (rating, desc)
}

const PEGI_VALUES: [&str; 6] = ["3", "7", "12", "16", "18", "!"];

/// Readable text for Microsoft's PEGI descriptor codes.
fn ms_pegi_text(code: &str) -> String {
    let c = code.trim_start_matches("PEGI:");
    match c {
        "Vio" => "Violence",
        "BadLan" | "Lan" => "Bad Language",
        "Fea" => "Fear",
        "Sex" => "Sex",
        "Dru" | "Drugs" => "Drugs",
        "Dis" | "Disc" => "Discrimination",
        "Gam" | "Gamb" => "Gambling",
        "ParGuiRec" => "Parental Guidance Recommended",
        "UseInt" => "Users Interact",
        "InGamPur" => "In-Game Purchases",
        "IncRanIte" => "In-Game Purchases (Includes Random Items)",
        other => other,
    }
    .to_string()
}

/// Asks a shop and reads its answer; sets `busy` when it was out of reach, so that isn't taken for a no.
async fn ask(req: reqwest::RequestBuilder, busy: &AtomicBool) -> Option<serde_json::Value> {
    let resp = req.timeout(Duration::from_secs(15)).send().await;
    let no_answer = match &resp {
        Ok(r) => matches!(r.status().as_u16(), 403 | 408 | 429 | 500..),
        Err(_) => true,
    };
    if no_answer {
        busy.store(true, Ordering::SeqCst);
        return None;
    }
    resp.ok()?.json().await.ok()
}

async fn steam_appdetails(http: &reqwest::Client, appid: &str, busy: &AtomicBool) -> Option<Meta> {
    let url = format!("https://store.steampowered.com/api/appdetails?appids={appid}&l=english");
    let v = ask(http.get(url), busy).await?;
    let data = v.get(appid)?.get("data")?;
    let first = |k: &str| data.get(k).and_then(|a| a.as_array()).and_then(|a| a.first()).and_then(|s| s.as_str()).map(|s| s.to_string());
    Some(Meta {
        developer: first("developers"),
        publisher: first("publishers"),
        genres: data
            .get("genres")
            .and_then(|g| g.as_array())
            .map(|a| a.iter().filter_map(|g| g.get("description").and_then(|d| d.as_str()).map(String::from)).collect())
            .unwrap_or_default(),
        release: data.get("release_date").and_then(|r| r.get("date")).and_then(|d| d.as_str()).map(String::from),
        description: data.get("short_description").and_then(|d| d.as_str()).map(|s| s.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")),
        trailer: steam_trailer(data).0,
        trailer_poster: steam_trailer(data).1,
        pegi: steam_pegi(data).0,
        pegi_descriptors: steam_pegi(data).1,
    })
}

pub(crate) async fn steam_search(http: &reqwest::Client, title: &str, busy: &AtomicBool) -> Option<String> {
    let v = ask(
        http
            .get("https://store.steampowered.com/api/storesearch/")
            .query(&[("term", title), ("l", "english"), ("cc", "US")]),
        busy,
    )
    .await?;
    let want = normalize_title(title);
    v.get("items")?.as_array()?.iter().find_map(|it| {
        let name = it.get("name")?.as_str()?;
        (normalize_title(name) == want).then(|| it.get("id").map(|i| i.to_string()))?
    })
}

#[derive(Default)]
struct Art {
    cover: Option<String>,
    hero: Option<String>,
    logo: Option<String>,
}

/// Current artwork URLs for a Steam app; newer apps use hashed paths that cannot be guessed.
async fn steam_assets(http: &reqwest::Client, appid: &str, busy: &AtomicBool) -> Option<Art> {
    let id: u64 = appid.parse().ok()?;
    let input = serde_json::json!({
        "ids": [{ "appid": id }],
        "context": { "language": "english", "country_code": "US" },
        "data_request": { "include_assets": true }
    });
    let v = ask(
        http
            .get("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/")
            .query(&[("input_json", input.to_string())]),
        busy,
    )
    .await?;
    let a = v.get("response")?.get("store_items")?.as_array()?.first()?.get("assets")?;
    let fmt = a.get("asset_url_format")?.as_str()?;
    let fmt = fmt.split('?').next().unwrap_or(fmt);
    let url = |keys: &[&str]| {
        keys.iter().find_map(|k| a.get(*k).and_then(|f| f.as_str())).map(|f| {
            format!("https://shared.akamai.steamstatic.com/store_item_assets/{}", fmt.replace("${FILENAME}", f))
        })
    };
    let art = Art {
        cover: url(&["library_capsule_2x", "library_capsule"]),
        hero: url(&["library_hero", "library_hero_2x", "hero_capsule"]),
        logo: None,
    };
    (art.cover.is_some() || art.hero.is_some()).then_some(art)
}

struct MsProduct {
    art: Art,
    meta: Meta,
}

fn ms_parse(p: &serde_json::Value) -> Option<MsProduct> {
    let lp = p.get("LocalizedProperties")?.as_array()?.first()?;
    let images = lp.get("Images").and_then(|i| i.as_array()).cloned().unwrap_or_default();
    let img = |purposes: &[&str], width: u32| {
        purposes.iter().find_map(|want| {
            images.iter().find_map(|i| {
                (i.get("ImagePurpose")?.as_str()? == *want).then(|| i.get("Uri")?.as_str().map(|u| {
                    let u = if u.starts_with("//") { format!("https:{u}") } else { u.to_string() };
                    format!("{u}?w={width}")
                }))?
            })
        })
    };
    let text = |k: &str| lp.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let video = lp
        .get("CMSVideos")
        .and_then(|v| v.as_array())
        .and_then(|a| {
            a.iter()
                .find(|v| v.get("VideoPurpose").and_then(|p| p.as_str()) == Some("HeroTrailer"))
                .or_else(|| a.first())
                .cloned()
        });
    let trailer = video.as_ref().and_then(|v| v.get("HLS")).and_then(|u| u.as_str()).filter(|u| u.starts_with("https://")).map(String::from);
    let trailer_poster = video
        .as_ref()
        .and_then(|v| v.get("PreviewImage")?.get("Uri")?.as_str().map(|u| format!("{}?w=1920", if u.starts_with("//") { format!("https:{u}") } else { u.to_string() })));
    let pegi = p
        .get("MarketProperties")
        .and_then(|m| m.as_array())
        .and_then(|m| m.first())
        .and_then(|m| m.get("ContentRatings"))
        .and_then(|r| r.as_array())
        .and_then(|r| r.iter().find(|x| x.get("RatingSystem").and_then(|s| s.as_str()) == Some("PEGI")).cloned());
    let pegi_rating = pegi
        .as_ref()
        .and_then(|r| r.get("RatingId")?.as_str().map(|s| s.trim_start_matches("PEGI:").to_string()))
        .filter(|r| PEGI_VALUES.contains(&r.as_str()));
    let pegi_descriptors: Vec<String> = pegi
        .as_ref()
        .map(|r| {
            ["RatingDescriptors", "InteractiveElements"]
                .iter()
                .flat_map(|k| r.get(*k).and_then(|a| a.as_array()).cloned().unwrap_or_default())
                .filter_map(|c| c.as_str().map(ms_pegi_text))
                .collect()
        })
        .unwrap_or_default();
    let props = p.get("Properties");
    let genres = props
        .and_then(|pr| pr.get("Categories"))
        .and_then(|c| c.as_array())
        .map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect())
        .unwrap_or_default();
    Some(MsProduct {
        art: Art {
            cover: img(&["Poster", "BoxArt"], 600),
            hero: img(&["SuperHeroArt", "TitledHeroArt"], 1920),
            logo: None,
        },
        meta: Meta {
            developer: text("DeveloperName"),
            publisher: text("PublisherName"),
            genres,
            release: None,
            description: text("ShortDescription").or_else(|| text("ProductDescription")).map(|d| d.chars().take(600).collect()),
            trailer,
            trailer_poster,
            pegi: pegi_rating,
            pegi_descriptors,
        },
    })
}

/// Microsoft Store catalog entry for an installed package, by its exact package family name.
async fn ms_by_pfn(http: &reqwest::Client, pfn: &str, busy: &AtomicBool) -> Option<MsProduct> {
    let v = ask(
        http
            .get("https://displaycatalog.mp.microsoft.com/v7.0/products/lookup")
            .query(&[("alternateId", "PackageFamilyName"), ("value", pfn), ("market", "GB"), ("languages", "en-GB"), ("fieldsTemplate", "details")]),
        busy,
    )
    .await?;
    ms_parse(v.get("Products")?.as_array()?.first()?)
}

/// Microsoft Store catalog game whose title matches exactly (after normalisation).
async fn ms_by_title(http: &reqwest::Client, title: &str, busy: &AtomicBool) -> Option<MsProduct> {
    let v = ask(
        http
            .get("https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest")
            .query(&[("market", "US"), ("languages", "en-US"), ("query", title), ("productFamilyNames", "Games")]),
        busy,
    )
    .await?;
    let want = normalize_title(title);
    let id = v.get("Results")?.as_array()?.iter().find_map(|r| {
        r.get("Products")?.as_array()?.iter().find_map(|p| {
            let t = p.get("Title")?.as_str()?;
            (normalize_title(t) == want).then(|| p.get("ProductId")?.as_str().map(String::from))?
        })
    })?;
    let v = ask(
        http
            .get("https://displaycatalog.mp.microsoft.com/v7.0/products")
            .query(&[("bigIds", id.as_str()), ("market", "GB"), ("languages", "en-GB"), ("fieldsTemplate", "details")]),
        busy,
    )
    .await?;
    ms_parse(v.get("Products")?.as_array()?.first()?)
}

/// True for a wide wordmark (a logo, or wider than about 1.8:1 by the WxH in the file name), not an app icon.
pub fn is_wordmark(url: &str) -> bool {
    let name = url.rsplit('/').next().unwrap_or(url).to_ascii_lowercase();
    if name.contains("logo") {
        return true;
    }
    let mut best = None;
    for part in name.split(['-', '_', '.']) {
        if let Some((w, h)) = part.split_once('x') {
            if let (Ok(w), Ok(h)) = (w.parse::<f64>(), h.parse::<f64>()) {
                if w > 0.0 && h > 0.0 {
                    best = Some(w / h);
                }
            }
        }
    }
    best.map(|r| r >= 1.8).unwrap_or(false)
}

/// "Teamfight Tactics" → "teamfight-tactics" (Epic store page slug).
pub fn epic_slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() && (c.is_whitespace() || c == '-' || c == ':' || c == '_') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

/// The game's title logo from its public Epic Games Store product page, if it has a wordmark.
async fn epic_logo(http: &reqwest::Client, title: &str, busy: &AtomicBool) -> Option<String> {
    let slug = epic_slug(title);
    if slug.is_empty() {
        return None;
    }
    let v = ask(
        http
            .get(format!("https://store-content-ipv4.ak.epicgames.com/api/en-US/content/products/{slug}")),
        busy,
    )
    .await?;
    let pages = v.get("pages")?.as_array()?;
    let page = pages.iter().find(|p| p.get("type").and_then(|t| t.as_str()) == Some("productHome")).or_else(|| pages.first())?;
    let src = page.pointer("/data/hero/logoImage/src")?.as_str()?;
    (src.starts_with("https://") && is_wordmark(src)).then(|| src.to_string())
}

/// Steam's library logo for an app, if one exists at the standard location.
async fn steam_logo(http: &reqwest::Client, appid: &str, busy: &AtomicBool) -> Option<String> {
    let url = format!("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/logo.png");
    let r = http.get(&url).timeout(Duration::from_secs(15)).send().await.map_err(|_| busy.store(true, Ordering::SeqCst)).ok()?;
    let ok = r.status().is_success() && r.headers().get("content-type").and_then(|c| c.to_str().ok()).map(|c| c.starts_with("image/")).unwrap_or(false);
    ok.then_some(url)
}

fn pfn_from_store_url(u: &str) -> Option<&str> {
    u.split("PFN=").nth(1).map(|s| s.split('&').next().unwrap_or(s)).filter(|s| !s.is_empty())
}

/// When the shops don't answer, it asks again after these many seconds instead of at the next start.
const TRY_AGAIN: [u64; 4] = [15, 60, 300, 900];

pub fn enrich_in_background(app: AppHandle) {
    AGAIN.store(true, Ordering::SeqCst);
    if ENRICHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let looking = std::thread::Builder::new().name("metadata".into()).spawn(move || {
        let mut tries = TRY_AGAIN.iter();
        loop {
            AGAIN.store(false, Ordering::SeqCst);
            let all_answered = tauri::async_runtime::block_on(enrich(&app));
            if all_answered {
                tries = TRY_AGAIN.iter();
            } else if let Some(secs) = tries.next() {
                let until = std::time::Instant::now() + Duration::from_secs(*secs);
                while std::time::Instant::now() < until && !AGAIN.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(500));
                }
                continue;
            }
            if AGAIN.load(Ordering::SeqCst) {
                continue;
            }
            ENRICHING.store(false, Ordering::SeqCst);
            // Asked for in just this moment: go on, unless another lookup has begun.
            if !AGAIN.load(Ordering::SeqCst) || ENRICHING.swap(true, Ordering::SeqCst) {
                break;
            }
        }
    });
    if looking.is_err() {
        ENRICHING.store(false, Ordering::SeqCst);
    }
}

struct Todo {
    id: i64,
    source: String,
    source_id: String,
    title: String,
    store_url: Option<String>,
    has_cover: bool,
    has_hero: bool,
    has_logo: bool,
}

/// New games, plus games still without a cover whose last lookup was a while ago; those without a cover first.
fn to_look_up(conn: &rusqlite::Connection, retry_before: i64) -> rusqlite::Result<Vec<Todo>> {
    let mut stmt = conn.prepare(
        "SELECT id, source, source_id, title, store_url, cover_url IS NOT NULL OR u_cover_url IS NOT NULL, hero_url IS NOT NULL, logo_url IS NOT NULL
         FROM games
         WHERE source != 'standalone' AND merged_into IS NULL
           AND (metadata_fetched_at IS NULL
                OR (cover_url IS NULL AND u_cover_url IS NULL AND metadata_fetched_at < ?1))
         ORDER BY 6, installed DESC, imported_last_played DESC
         LIMIT 400",
    )?;
    let rows = stmt.query_map([retry_before], |r| {
        Ok(Todo { id: r.get(0)?, source: r.get(1)?, source_id: r.get(2)?, title: r.get(3)?, store_url: r.get(4)?, has_cover: r.get(5)?, has_hero: r.get(6)?, has_logo: r.get(7)? })
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

/// How many games are looked up side by side. The Microsoft Store and Steam's artwork answer in a fraction of a second.
const SIDE_BY_SIDE: usize = 8;

/// Finds pictures and details. Every cover comes first, side by side; Steam's slower details follow one by one.
/// False when a shop didn't answer, so it's worth asking again.
async fn enrich(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let todo = {
        let conn = state.db.lock().unwrap();
        if !may_ask(&conn) {
            return true;
        }
        to_look_up(&conn, now_ms() - 3 * 86_400_000).unwrap_or_else(|e| {
            log::error!("couldn't list the games to look up: {e}");
            vec![]
        })
    };
    let gate = std::sync::Arc::new(Semaphore::new(SIDE_BY_SIDE));
    let silent = std::sync::Arc::new(AtomicUsize::new(0));
    let mut looking = vec![];
    for g in todo {
        let (app, gate, silent) = (app.clone(), gate.clone(), silent.clone());
        looking.push(tauri::async_runtime::spawn(async move {
            let _permit = gate.acquire().await.ok()?;
            // Nobody answers: the rest waits too. And turned off meanwhile, nothing more is asked.
            if silent.load(Ordering::SeqCst) >= SIDE_BY_SIDE || !may_ask(&app.state::<AppState>().db.lock().unwrap()) {
                return None;
            }
            let (answered, details) = pictures(&app, &g).await;
            if answered {
                silent.store(0, Ordering::SeqCst);
            } else {
                silent.fetch_add(1, Ordering::SeqCst);
            }
            Some((g.id, answered, details))
        }));
    }
    let (mut all_answered, mut details) = (true, vec![]);
    for l in looking {
        match l.await.ok().flatten() {
            Some((id, answered, Some(appid))) => {
                all_answered &= answered;
                details.push((id, appid, answered));
            }
            Some((_, answered, None)) => all_answered &= answered,
            None => all_answered = false,
        }
    }
    changed(app, true);

    let mut unanswered = 0;
    for (id, appid, had_pictures) in details {
        // New games are waiting for their covers, which matter more than these details.
        if AGAIN.load(Ordering::SeqCst) || !may_ask(&state.db.lock().unwrap()) {
            break;
        }
        let busy = AtomicBool::new(false);
        let meta = steam_appdetails(&state.http, &appid, &busy).await;
        let answered = !busy.load(Ordering::SeqCst);
        {
            let conn = state.db.lock().unwrap();
            if let Some(m) = &meta {
                save_meta(&conn, id, m);
            }
            if answered && had_pictures {
                looked_up(&conn, id);
            }
        }
        if meta.is_some() {
            changed(app, false);
        }
        unanswered = if answered { 0 } else { unanswered + 1 };
        all_answered &= answered;
        if unanswered >= 3 {
            log::info!("Steam doesn't answer right now so details wait");
            break;
        }
        // Steam takes about 200 of these questions in five minutes.
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    changed(app, true);
    all_answered
}

/// Finds one game's pictures and saves them. Returns whether every shop answered, and the Steam app that has its details.
async fn pictures(app: &AppHandle, g: &Todo) -> (bool, Option<String>) {
    let state = app.state::<AppState>();
    let http = &state.http;
    let busy = AtomicBool::new(false);
    let (mut art, mut meta, mut steam) = (Art::default(), None, None);
    if g.source == "steam" {
        if !g.has_cover || !g.has_hero {
            art = steam_assets(http, &g.source_id, &busy).await.unwrap_or_default();
        }
        steam = Some(g.source_id.clone());
    } else {
        // Xbox games: exact package match. Others: exact title match in the Microsoft Store, then on Steam.
        let mut ms = match g.store_url.as_deref().and_then(pfn_from_store_url) {
            Some(pfn) if g.source == "xbox" => ms_by_pfn(http, pfn, &busy).await,
            _ => None,
        };
        if ms.is_none() {
            ms = ms_by_title(http, &g.title, &busy).await;
        }
        if let Some(m) = ms {
            art = m.art;
            meta = Some(m.meta);
        }
        if art.cover.is_none() && !g.has_cover {
            if let Some(appid) = steam_search(http, &g.title, &busy).await {
                if let Some(a) = steam_assets(http, &appid, &busy).await {
                    art = Art { cover: a.cover, hero: art.hero.or(a.hero), logo: None };
                }
                if meta.is_none() {
                    steam = Some(appid);
                }
            }
        }
    }
    // Downloaded before it's announced, so a cover is there the moment its card asks for it.
    if let Some(cover) = art.cover.as_deref().filter(|_| !g.has_cover) {
        if cache_image(app, cover).await.is_err() {
            busy.store(true, Ordering::SeqCst);
        }
    }
    {
        let conn = state.db.lock().unwrap();
        save_art(&conn, g.id, &art);
        if let Some(m) = &meta {
            save_meta(&conn, g.id, m);
        }
    }
    if art.cover.is_some() || art.hero.is_some() || meta.is_some() {
        changed(app, false);
    }
    // The logo is the least of it, so it never holds the cover up.
    if !g.has_logo {
        let logo = match &steam {
            Some(appid) => steam_logo(http, appid, &busy).await,
            None => None,
        };
        let logo = match logo {
            None if g.source != "steam" => epic_logo(http, &g.title, &busy).await,
            l => l,
        };
        if logo.is_some() {
            save_art(&state.db.lock().unwrap(), g.id, &Art { logo, ..Default::default() });
            changed(app, false);
        }
    }
    let answered = !busy.load(Ordering::SeqCst);
    if answered && steam.is_none() {
        looked_up(&state.db.lock().unwrap(), g.id);
    }
    (answered, steam)
}

fn looked_up(conn: &rusqlite::Connection, id: i64) {
    let _ = conn.execute("UPDATE games SET metadata_fetched_at = ?1 WHERE id = ?2", rusqlite::params![now_ms(), id]);
}

/// Never overwrites artwork that's already there (local files or the player's own picks).
fn save_art(conn: &rusqlite::Connection, id: i64, art: &Art) {
    let _ = conn.execute(
        "UPDATE games SET cover_url = COALESCE(cover_url, ?1), hero_url = COALESCE(hero_url, ?2), logo_url = COALESCE(logo_url, ?3) WHERE id = ?4",
        rusqlite::params![art.cover, art.hero, art.logo, id],
    );
}

fn save_meta(conn: &rusqlite::Connection, id: i64, m: &Meta) {
    let genres = if m.genres.is_empty() { None } else { serde_json::to_string(&m.genres).ok() };
    let pegi_desc = if m.pegi_descriptors.is_empty() { None } else { Some(m.pegi_descriptors.join("\n")) };
    let _ = conn.execute(
        "UPDATE games SET trailer_url = COALESCE(?1, trailer_url), trailer_poster = COALESCE(?2, trailer_poster),
           pegi_rating = COALESCE(?3, pegi_rating), pegi_descriptors = COALESCE(?4, pegi_descriptors),
           developer = COALESCE(developer, ?5), publisher = COALESCE(publisher, ?6), genres = COALESCE(genres, ?7),
           release_date = COALESCE(release_date, ?8), description = COALESCE(description, ?9) WHERE id = ?10",
        rusqlite::params![m.trailer, m.trailer_poster, m.pegi, pegi_desc, m.developer, m.publisher, genres, m.release, m.description, id],
    );
}

/// Tells the window there's something new to show: a few times a second at most, and always at the end.
fn changed(app: &AppHandle, end: bool) {
    static TOLD: AtomicI64 = AtomicI64::new(0);
    static WAITING: AtomicBool = AtomicBool::new(false);
    let now = now_ms();
    let due = now - TOLD.load(Ordering::SeqCst) >= 300;
    if end && !WAITING.swap(false, Ordering::SeqCst) {
        return;
    }
    if !end && !due {
        WAITING.store(true, Ordering::SeqCst);
        return;
    }
    WAITING.store(false, Ordering::SeqCst);
    TOLD.store(now, Ordering::SeqCst);
    let _ = app.emit(crate::scanner::EV_LIBRARY, ());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        for (i, (source, title, cover)) in [("steam", "Has one", Some("C:/a.jpg")), ("epic", "Fortnite", None), ("riot", "VALORANT", None)].iter().enumerate() {
            conn.execute(
                "INSERT INTO games (source, source_id, title, added_at, last_seen_at, cover_url) VALUES (?1, ?2, ?3, 0, 0, ?4)",
                rusqlite::params![source, i.to_string(), title, cover],
            )
            .unwrap();
        }
        conn
    }

    #[test]
    fn asks_only_after_the_choices_are_made() {
        let conn = library();
        assert!(!may_ask(&conn), "nothing before the welcome screen's choices");
        db::set_setting(&conn, "artworkChosen", &true.into()).unwrap();
        assert!(may_ask(&conn), "covers come in while the welcome screen looks for games");
        db::set_setting(&conn, "fetchArtwork", &false.into()).unwrap();
        assert!(!may_ask(&conn), "turned off stays off");
    }

    #[test]
    fn games_without_a_cover_come_first_and_are_asked_for_once() {
        let conn = library();
        let todo = to_look_up(&conn, 0).unwrap();
        assert_eq!(todo.iter().map(|g| g.has_cover).collect::<Vec<_>>(), [false, false, true]);
        let id = todo[0].id;
        save_art(&conn, id, &Art { cover: Some("https://x/c".into()), ..Default::default() });
        // A cover that's there is never replaced.
        save_art(&conn, id, &Art { cover: Some("https://x/other".into()), hero: Some("https://x/h".into()), logo: None });
        let row: (String, String) = conn.query_row("SELECT cover_url, hero_url FROM games WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(row, ("https://x/c".into(), "https://x/h".into()));
        looked_up(&conn, id);
        assert!(!to_look_up(&conn, 0).unwrap().iter().any(|g| g.id == id));
    }

    /// Asks the real shops: cargo test --lib covers_of_real_games -- --ignored --nocapture
    #[test]
    #[ignore]
    fn covers_of_real_games() {
        let http = reqwest::Client::new();
        let titles = ["Fall Guys", "Fortnite", "Rocket League®", "VALORANT", "League of Legends", "Teamfight Tactics", "Minecraft Launcher", "Aimlabs"];
        let at = std::time::Instant::now();
        let found = tauri::async_runtime::block_on(async {
            let mut all = vec![];
            for t in titles {
                let http = http.clone();
                all.push(tauri::async_runtime::spawn(async move { (t, ms_by_title(&http, t, &AtomicBool::new(false)).await.and_then(|m| m.art.cover)) }));
            }
            let mut out = vec![];
            for a in all {
                out.push(a.await.unwrap());
            }
            out
        });
        println!("{:?} for {found:#?}", at.elapsed());
        assert!(found.iter().all(|f| f.1.is_some()));
    }

    #[test]
    fn cuts_logos_out_of_black() {
        // 12×12 black RGB image with a 2×2 white block and one dim red pixel.
        let (w, h) = (12u32, 12u32);
        let mut px = vec![0u8; (w * h * 3) as usize];
        for (x, y) in [(5, 5), (6, 5), (5, 6), (6, 6)] {
            let i = ((y * w + x) * 3) as usize;
            px[i..i + 3].copy_from_slice(&[255, 255, 255]);
        }
        let i = ((5 * w + 7) * 3) as usize;
        px[i..i + 3].copy_from_slice(&[100, 0, 0]);
        let mut bytes = Vec::new();
        {
            let mut e = png::Encoder::new(&mut bytes, w, h);
            e.set_color(png::ColorType::Rgb);
            e.set_depth(png::BitDepth::Eight);
            e.write_header().unwrap().write_image_data(&px).unwrap();
        }
        let out = super::trim_png(&bytes).expect("keyed");
        let mut r = png::Decoder::new(std::io::Cursor::new(out)).read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        let info = r.next_frame(&mut buf).unwrap();
        assert_eq!(info.color_type, png::ColorType::Rgba);
        let (cw, ch) = (info.width as usize, info.height as usize);
        assert!(cw < 12 && ch < 12);
        assert_eq!(&buf[..4], &[0, 0, 0, 0], "black corner becomes transparent");
        let px = |x: usize, y: usize| buf[(y * cw + x) * 4..(y * cw + x) * 4 + 4].to_vec();
        assert!((0..cw).flat_map(|x| (0..ch).map(move |y| (x, y))).any(|(x, y)| px(x, y) == vec![255, 255, 255, 255]));
        assert!((0..cw).flat_map(|x| (0..ch).map(move |y| (x, y))).any(|(x, y)| px(x, y) == vec![255, 0, 0, 100]), "dim red becomes red at partial alpha");
    }

    #[test]
    fn shrinks_pictures_for_cards() {
        let dir = std::env::temp_dir().join(format!("stellar-thumb-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let solid = dir.join("solid.png");
        image::RgbImage::from_pixel(2000, 1000, image::Rgb([200, 30, 30])).save(&solid).unwrap();
        let out = super::shrink(&solid, &dir.join("solid-w640"), 640).expect("a small copy");
        assert_eq!(out.extension().unwrap(), "jpg");
        assert_eq!(image::image_dimensions(&out).unwrap(), (640, 320));
        let mut see = image::RgbaImage::from_pixel(512, 512, image::Rgba([0, 0, 0, 0]));
        see.put_pixel(9, 9, image::Rgba([255, 255, 255, 255]));
        let icon = dir.join("icon.png");
        see.save(&icon).unwrap();
        let out = super::shrink(&icon, &dir.join("icon-w160"), 160).expect("a small icon");
        assert_eq!(out.extension().unwrap(), "png", "see-through stays see-through");
        assert!(super::shrink(&icon, &dir.join("icon-w600"), 600).is_none(), "never made larger");
        std::fs::write(dir.join("bad.png"), b"not a picture").unwrap();
        assert!(super::shrink(&dir.join("bad.png"), &dir.join("bad-w64"), 64).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn trims_transparent_margins() {
        // 10×6 transparent image with a 2×2 opaque block at (5,3).
        let (w, h) = (10u32, 6u32);
        let mut px = vec![0u8; (w * h * 4) as usize];
        for (x, y) in [(5, 3), (6, 3), (5, 4), (6, 4)] {
            let i = ((y * w + x) * 4) as usize;
            px[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
        }
        let mut bytes = Vec::new();
        {
            let mut e = png::Encoder::new(&mut bytes, w, h);
            e.set_color(png::ColorType::Rgba);
            e.set_depth(png::BitDepth::Eight);
            e.write_header().unwrap().write_image_data(&px).unwrap();
        }
        let out = super::trim_png(&bytes).expect("trimmed");
        let d = png::Decoder::new(std::io::Cursor::new(out)).read_info().unwrap();
        // block (2×2) + 2 px margin each side, clamped to the image: x 3..=8, y 1..=5
        assert_eq!((d.info().width, d.info().height), (6, 5));
    }

    #[test]
    fn tells_wordmarks_from_icons() {
        assert!(super::is_wordmark("https://cdn2.unrealengine.com/en-og-logo-egs-logo-350x100-350x100-ba7b388d26a7.png"));
        assert!(super::is_wordmark("https://cdn2.unrealengine.com/egs-teamfighttactics-riotgames-ic1-400x116-a075cb440d33.png"));
        assert!(!super::is_wordmark("https://cdn2.unrealengine.com/egs-valorant-riotgames-ic1-400x400-2ccfb0dd75ae.png"));
        assert_eq!(super::epic_slug("Teamfight Tactics"), "teamfight-tactics");
        assert_eq!(super::epic_slug("League of Legends"), "league-of-legends");
    }

    #[test]
    fn detects_local_paths() {
        assert!(super::is_local_path(r"C:\Steam\appcache\x.jpg"));
        assert!(super::is_local_path("D:/x.png"));
        assert!(!super::is_local_path("https://cdn.example.com/x.jpg"));
    }

    #[test]
    fn extracts_package_family_name() {
        assert_eq!(super::pfn_from_store_url("ms-windows-store://pdp/?PFN=ROBLOXCorporation.RobloxGDK_55nm5eh3cm0pr"), Some("ROBLOXCorporation.RobloxGDK_55nm5eh3cm0pr"));
        assert_eq!(super::pfn_from_store_url("https://example.com"), None);
    }

    #[test]
    fn parses_microsoft_catalog_product() {
        let p = serde_json::json!({
            "LocalizedProperties": [{
                "DeveloperName": "Riot Games", "PublisherName": "Riot Games", "ShortDescription": "",
                "ProductDescription": "A tactical shooter.",
                "Images": [
                    { "ImagePurpose": "Screenshot", "Uri": "//store-images.s-microsoft.com/s" },
                    { "ImagePurpose": "BoxArt", "Uri": "//store-images.s-microsoft.com/b" },
                    { "ImagePurpose": "Poster", "Uri": "//store-images.s-microsoft.com/p" },
                    { "ImagePurpose": "SuperHeroArt", "Uri": "https://store-images.s-microsoft.com/h" }
                ]
            }],
            "Properties": { "Categories": ["Shooter", "Action & adventure"] }
        });
        let m = super::ms_parse(&p).unwrap();
        assert_eq!(m.art.cover.as_deref(), Some("https://store-images.s-microsoft.com/p?w=600"));
        assert_eq!(m.art.hero.as_deref(), Some("https://store-images.s-microsoft.com/h?w=1920"));
        assert_eq!(m.meta.developer.as_deref(), Some("Riot Games"));
        assert_eq!(m.meta.description.as_deref(), Some("A tactical shooter."));
        assert_eq!(m.meta.genres, vec!["Shooter", "Action & adventure"]);
    }
}
