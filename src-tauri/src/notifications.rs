//! Notification centre: stored locally, emitted to the UI and shown as a Windows toast, with quiet hours.

use crate::db;
use crate::models::now_ms;
use crate::state::AppState;
use chrono::Timelike;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

pub const EV_NOTIFICATION: &str = "stellar://notification";

fn in_quiet_hours(start: &str, end: &str) -> bool {
    let parse = |s: &str| -> Option<u32> {
        let (h, m) = s.split_once(':')?;
        Some(h.parse::<u32>().ok()? * 60 + m.parse::<u32>().ok()?)
    };
    let (Some(s), Some(e)) = (parse(start), parse(end)) else { return false };
    let now = chrono::Local::now();
    let n = now.hour() * 60 + now.minute();
    if s <= e {
        n >= s && n < e
    } else {
        n >= s || n < e
    }
}

pub fn notify(app: &AppHandle, category: &str, title: &str, body: &str, link: Option<&str>) {
    let state = app.state::<AppState>();
    let (enabled, cat_enabled, native, sound, quiet) = {
        let conn = state.db.lock().unwrap();
        let enabled = db::setting_bool(&conn, "notificationsEnabled", true);
        let cat_enabled = db::get_setting(&conn, "notifyCategories")
            .and_then(|v| v.get(category).and_then(|b| b.as_bool()))
            .unwrap_or(true);
        let native = db::setting_bool(&conn, "nativeNotifications", true);
        let sound = db::setting_bool(&conn, "notificationSound", true);
        let quiet = db::setting_bool(&conn, "quietHoursEnabled", false)
            && in_quiet_hours(
                &db::setting_str(&conn, "quietHoursStart", "22:00"),
                &db::setting_str(&conn, "quietHoursEnd", "08:00"),
            );
        (enabled, cat_enabled, native, sound, quiet)
    };
    if !enabled || !cat_enabled {
        return;
    }
    {
        let conn = state.db.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO notifications (category, title, body, link, read, created_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            rusqlite::params![category, title, body, link, now_ms()],
        );
    }
    let _ = app.emit(EV_NOTIFICATION, ());
    if native && !quiet {
        let mut b = app.notification().builder().title(title).body(body);
        if sound {
            b = b.sound("Default");
        }
        if let Err(e) = b.show() {
            log::warn!("native notification failed: {e}");
        }
    }
}

pub fn prune(app: &AppHandle) {
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    let days = db::setting_i64(&conn, "notificationRetentionDays", 30);
    if days > 0 {
        let cutoff = now_ms() - days * 86_400_000;
        let _ = conn.execute("DELETE FROM notifications WHERE created_at < ?1", [cutoff]);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn quiet_hours_parse_rejects_garbage() {
        assert!(!super::in_quiet_hours("xx", "08:00"));
    }
}
