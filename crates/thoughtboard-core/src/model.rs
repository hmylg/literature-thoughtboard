use serde::{Deserialize, Serialize};
use serde_json::Value;
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{code}: {message}")]
    Access { code: &'static str, message: String },
    #[error("NOT_FOUND: {0}")]
    NotFound(String),
    #[error("CONFLICT: current_revision={0}")]
    Conflict(i64),
    #[error("VALIDATION_ERROR: {0}")]
    Validation(String),
    #[error("batch step {step_index} ({step_key}): {source}")]
    BatchStep {
        step_key: String,
        step_index: usize,
        #[source]
        source: Box<Error>,
    },
    #[error("database: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("filesystem: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
}
pub type Result<T> = std::result::Result<T, Error>;
impl Error {
    pub fn response(&self) -> Value {
        if let Self::BatchStep {
            step_key,
            step_index,
            source,
        } = self
        {
            let mut response = source.response();
            response["committed"] = Value::Bool(false);
            response["error"]["step_key"] = Value::String(step_key.clone());
            response["error"]["step_index"] = serde_json::json!(step_index);
            return response;
        }
        let code = match self {
            Self::Access { code, .. } => code,
            Self::NotFound(_) => "NOT_FOUND",
            Self::Conflict(_) => "CONFLICT",
            Self::Validation(_) => "VALIDATION_ERROR",
            Self::Db(rusqlite::Error::SqliteFailure(e, _))
                if matches!(
                    e.code,
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                ) =>
            {
                "BUSY_RETRY"
            }
            _ => "STORAGE_ERROR",
        };
        serde_json::json!({"ok":false,"error":{"code":code,"message":self.to_string(),"current_revision":if let Self::Conflict(r)=self {Some(r)} else {None}}})
    }
}

/// An omitted optional patch stays None; an explicit JSON null is Some(None).
pub fn deserialize_nullable<'de, D, T>(
    deserializer: D,
) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum CardTextEdit {
    /// Exactly one match in a continuous inline text run. Replacement inherits
    /// the first matching node's formatting; text outside the match is untouched.
    ReplaceUnique {
        #[schemars(length(min = 1))]
        find: String,
        replace: String,
    },
    AppendParagraph {
        #[schemars(length(min = 1))]
        text: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema, PartialEq)]
pub struct Card {
    pub id: String,
    pub board_id: String,
    pub title: String,
    pub content_json: Value,
    pub plain_text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub revision: i64,
    #[serde(default = "crate::default_font_size")]
    pub title_font_size: f64,
    pub title_content_json: Option<Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateCard {
    pub card_id: String,
    pub expected_revision: i64,
    pub command_id: String,
    pub title: Option<String>,
    pub title_font_size: Option<f64>,
    pub title_content_json: Option<Value>,
    pub content_json: Option<Value>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CardPatch {
    pub title: Option<String>,
    pub title_font_size: Option<f64>,
    pub title_content_json: Option<Value>,
    pub content_json: Option<Value>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateRegion {
    pub region_id: String,
    pub expected_revision: i64,
    pub command_id: String,
    pub path: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Asset {
    pub id: String,
    pub sha256: String,
    pub mime: String,
    pub relative_path: String,
    pub byte_length: usize,
    pub width: u32,
    pub height: u32,
}
