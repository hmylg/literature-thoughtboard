//! Lossless, authorized field reads with a hard serialized-result budget.
use crate::agent::{denied, require_board, require_entity, require_reference, require_workspace};
use crate::{AgentPolicy, Error, Result, Store};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TextEntityType {
    Card,
    Reference,
    Region,
    Edge,
    CardReference,
    ImageUsage,
    Board,
    Workspace,
}
fn default_bytes() -> u32 {
    16_384
}
#[derive(Clone, Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AgentTextRead {
    pub entity_type: TextEntityType,
    pub entity_id: String,
    /// card: title/plain_text/content_json/title_content_json; reference: title/authors/year/doi/raw_citation/metadata_status/metadata_source/publication_date/venue/url/notes/tags/parse_confidence; region: name/description; edge: detail/bullets; card_reference: role/note; image_usage: alt/crop; board/workspace: name.
    pub field: String,
    /// Required reference_id for card_reference; block_id for image_usage. entity_id is the card ID.
    #[serde(default)]
    pub related_id: Option<String>,
    /// Optional original entity revision (card revision for card_reference/image_usage).
    #[serde(default)]
    pub expected_revision: Option<i64>,
    /// Optional SHA-256 supplied by omitted.recoveries; binds the first page to that exact field value.
    #[serde(default)]
    pub expected_sha256: Option<String>,
    /// Hard UTF-8 byte limit for the structured result, 2048–65536; excludes MCP framing.
    #[serde(default = "default_bytes")]
    #[schemars(range(min = 2048, max = 65536))]
    pub max_bytes: u32,
    /// Pass next_cursor unchanged with identical arguments. Concatenate data.text in order, then parse JSON only if encoding=json.
    #[serde(default)]
    pub cursor: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TextCursor {
    version: u8,
    entity_type: TextEntityType,
    entity_id: String,
    field: String,
    related_id: Option<String>,
    expected_revision: Option<i64>,
    expected_sha256: Option<String>,
    max_bytes: u32,
    revision: i64,
    sha256: String,
    offset: usize,
}
pub(crate) fn field_text(value: &Value) -> Result<(String, &'static str)> {
    Ok(match value {
        Value::String(s) => (s.clone(), "utf8_text"),
        _ => (serde_json::to_string(value)?, "json"),
    })
}
pub(crate) fn text_sha256(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn stale() -> Error {
    Error::Access {
        code: "STALE_CURSOR",
        message: "该字段或所属对象已变化；请重新读取上下文并从字段第一页开始".into(),
    }
}
fn invalid() -> Error {
    Error::Validation("文字 cursor 无效或与请求不匹配；请从第一页读取".into())
}
fn field_value(db: &Connection, a: &AgentTextRead, p: &AgentPolicy) -> Result<(Value, i64)> {
    use TextEntityType::*;
    let (from, column, predicate) = match a.entity_type {
        Card => {
            require_entity(db, p, "cards", &a.entity_id, false)?;
            let column = match a.field.as_str() {
                "title" => "e.title",
                "plain_text" => "e.plain_text",
                "content_json" => "json(e.content_json)",
                "title_content_json" => "json(e.title_content_json)",
                _ => "",
            };
            ("cards e", column, "e.id=?1 AND ?2 IS NULL")
        }
        Reference => {
            require_reference(db, p, &a.entity_id, false)?;
            let column = match a.field.as_str() {
                "title" => "e.title",
                "authors" => "json(e.authors_json)",
                "year" => "e.year",
                "doi" => "e.doi",
                "raw_citation" => "e.raw_citation",
                "metadata_status" => "e.metadata_status",
                "metadata_source" => "e.metadata_source",
                "publication_date" => "e.publication_date",
                "venue" => "e.venue",
                "url" => "e.url",
                "notes" => "e.notes",
                "tags" => "json(e.tags_json)",
                "parse_confidence" => "e.parse_confidence",
                _ => "",
            };
            ("bibliography e", column, "e.id=?1 AND ?2 IS NULL")
        }
        Region => {
            require_entity(db, p, "regions", &a.entity_id, false)?;
            (
                "regions e",
                match a.field.as_str() {
                    "name" => "e.name",
                    "description" => "e.description",
                    _ => "",
                },
                "e.id=?1 AND ?2 IS NULL",
            )
        }
        Edge => {
            require_entity(db, p, "edges", &a.entity_id, false)?;
            (
                "edges e",
                match a.field.as_str() {
                    "detail" => "e.detail",
                    "bullets" => "json(e.bullets_json)",
                    _ => "",
                },
                "e.id=?1 AND ?2 IS NULL",
            )
        }
        CardReference => {
            require_entity(db, p, "cards", &a.entity_id, false)?;
            (
                "cards e JOIN card_references l ON l.card_id=e.id",
                match a.field.as_str() {
                    "role" => "l.role",
                    "note" => "l.note",
                    _ => "",
                },
                "e.id=?1 AND l.reference_id=?2",
            )
        }
        ImageUsage => {
            require_entity(db, p, "cards", &a.entity_id, false)?;
            (
                "cards e JOIN asset_usages u ON u.card_id=e.id",
                match a.field.as_str() {
                    "alt" => "u.alt",
                    "crop" => "json(u.crop_json)",
                    _ => "",
                },
                "e.id=?1 AND u.block_id=?2",
            )
        }
        Board => {
            require_board(db, p, &a.entity_id, false)?;
            (
                "boards e",
                if a.field == "name" { "e.name" } else { "" },
                "e.id=?1 AND ?2 IS NULL",
            )
        }
        Workspace => {
            require_workspace(db, p, &a.entity_id, false)?;
            (
                "workspaces e",
                if a.field == "name" { "e.name" } else { "" },
                "e.id=?1 AND ?2 IS NULL",
            )
        }
    };
    if column.is_empty() {
        return Err(Error::Validation(
            "entity_type 与 field 组合无效；请使用工具说明中的字段".into(),
        ));
    }
    let raw: Option<(String, i64)> = db
        .query_row(
            &format!(
                "SELECT json_object('value',{column}),e.revision FROM {from} WHERE {predicate}"
            ),
            params![a.entity_id, a.related_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (raw, revision) = raw.ok_or_else(|| denied(false))?;
    Ok((
        serde_json::from_str::<Value>(&raw)?["value"].take(),
        revision,
    ))
}
impl Store {
    pub fn agent_text(&self, args: AgentTextRead, policy: &AgentPolicy) -> Result<Value> {
        if args.entity_id.is_empty()
            || args.entity_id.len() > 128
            || args
                .related_id
                .as_ref()
                .is_some_and(|s| s.is_empty() || s.len() > 128)
            || args.field.len() > 64
            || !(2048..=65536).contains(&args.max_bytes)
            || args.expected_revision.is_some_and(|v| v < 1)
            || args
                .expected_sha256
                .as_ref()
                .is_some_and(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(Error::Validation("需要有效对象/字段；max_bytes 为 2048–65536；expected_sha256 为 64 位十六进制 SHA-256".into()));
        }
        let pair = matches!(
            args.entity_type,
            TextEntityType::CardReference | TextEntityType::ImageUsage
        );
        if pair != args.related_id.is_some() {
            return Err(Error::Validation(
                "仅 card_reference/image_usage 需要 related_id".into(),
            ));
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        // Resolve and authorize before revealing revision, hash or cursor state.
        let (value, revision) = field_value(&tx, &args, policy)?;
        let (text, encoding) = field_text(&value)?;
        let hash = text_sha256(&text);
        if args.expected_revision.is_some_and(|v| v != revision)
            || args
                .expected_sha256
                .as_ref()
                .is_some_and(|h| !h.eq_ignore_ascii_case(&hash))
        {
            return Err(stale());
        }
        let offset = if let Some(token) = &args.cursor {
            if token.len() > 4096 {
                return Err(invalid());
            }
            let c: TextCursor = serde_json::from_str(token).map_err(|_| invalid())?;
            if c.version != 1
                || c.entity_type != args.entity_type
                || c.entity_id != args.entity_id
                || c.field != args.field
                || c.related_id != args.related_id
                || c.max_bytes != args.max_bytes
                || c.expected_revision != args.expected_revision
                || c.expected_sha256 != args.expected_sha256
            {
                return Err(invalid());
            }
            if c.revision != revision || c.sha256 != hash {
                return Err(stale());
            }
            if c.offset > text.len() || !text.is_char_boundary(c.offset) {
                return Err(invalid());
            }
            c.offset
        } else {
            0
        };
        let response = |end: usize| -> Result<Value> {
            let more = end < text.len();
            let cursor = if more {
                Some(serde_json::to_string(&TextCursor {
                    version: 1,
                    entity_type: args.entity_type.clone(),
                    entity_id: args.entity_id.clone(),
                    field: args.field.clone(),
                    related_id: args.related_id.clone(),
                    expected_revision: args.expected_revision,
                    expected_sha256: args.expected_sha256.clone(),
                    max_bytes: args.max_bytes,
                    revision,
                    sha256: hash.clone(),
                    offset: end,
                })?)
            } else {
                None
            };
            let mut out = json!({"ok":true,"data":{"entity_type":args.entity_type,"entity_id":args.entity_id,"related_id":args.related_id,"field":args.field,"encoding":encoding,"text":&text[offset..end],"offset_bytes":offset,"next_offset_bytes":end,"total_bytes":text.len(),"value_sha256":hash},"revision":revision,"next_cursor":cursor,"has_more":more,"budget":{"max_bytes":args.max_bytes,"serialized_bytes":0}});
            loop {
                let n = serde_json::to_vec(&out)?.len();
                if out["budget"]["serialized_bytes"] == n {
                    break;
                }
                out["budget"]["serialized_bytes"] = json!(n);
            }
            Ok(out)
        };
        // Search character boundaries, accounting for JSON escaping and cursor overhead.
        let mut boundaries = vec![offset];
        for (i, ch) in text[offset..].char_indices() {
            let end = offset + i + ch.len_utf8();
            if end - offset > args.max_bytes as usize {
                break;
            }
            boundaries.push(end);
        }
        let (mut lo, mut hi) = (0, boundaries.len() - 1);
        // The terminal page drops its cursor and can be smaller than a partial
        // page. Check it separately before the otherwise monotonic search.
        if boundaries[hi] == text.len()
            && serde_json::to_vec(&response(text.len())?)?.len() <= args.max_bytes as usize
        {
            lo = hi;
        }
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            if serde_json::to_vec(&response(boundaries[mid])?)?.len() <= args.max_bytes as usize {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        let end = boundaries[lo];
        let out = response(end)?;
        if serde_json::to_vec(&out)?.len() > args.max_bytes as usize
            || (end == offset && offset < text.len())
        {
            return Err(Error::Validation(
                "文字字段标识超出返回预算，请增加 max_bytes".into(),
            ));
        }
        Ok(out)
    }
}
