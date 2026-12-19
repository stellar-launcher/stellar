use serde::Serialize;

/// Errors returned to the UI with end-user messages; technical detail goes to the log.
#[derive(Debug)]
pub struct AppError(pub String);

impl AppError {
    pub fn msg(s: impl Into<String>) -> Self {
        AppError(s.into())
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        log::error!("database error: {e}");
        AppError("Something went wrong with Stellar's data and the logs in Support have more".into())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        log::error!("io error: {e}");
        AppError(format!("File operation failed: {e}"))
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        log::error!("json error: {e}");
        AppError("Invalid data format".into())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        log::warn!("network error: {e}");
        if e.is_timeout() {
            AppError("It took too long so check your connection and try again".into())
        } else if e.is_connect() {
            AppError("Couldn't connect so check your internet connection".into())
        } else {
            AppError("A network request failed".into())
        }
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        log::error!("tauri error: {e}");
        AppError(format!("{e}"))
    }
}

pub type AppResult<T> = Result<T, AppError>;
