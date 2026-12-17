//! Text is a derived projection, not a second editable document.
use crate::{Error, Result};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub(crate) fn plain_text(content: &Value) -> Result<String> {
    fn render(node: &Value, depth: usize, count: &mut usize) -> Result<String> {
        *count += 1;
        if depth > 64 || *count > 10_001 {
            return Err(Error::Validation("编辑内容过于复杂".into()));
        }
        match node["type"].as_str() {
            Some("text") => Ok(node["text"]
                .as_str()
                .ok_or_else(|| Error::Validation("无效文本".into()))?
                .into()),
            Some("linebreak" | "thought-image") => Ok("\n".into()),
            Some(kind @ ("root" | "paragraph" | "list" | "listitem")) => {
                // Old MCP versions accepted empty blocks without a children
                // array. Preserve those canonical documents/history on upgrade;
                // validate_content enforces arrays for newly supplied content.
                let children = match node["children"].as_array() {
                    Some(children) => children.as_slice(),
                    None if kind != "root" => &[],
                    None => return Err(Error::Validation("无效内容块".into())),
                };
                let mut out = String::new();
                let mut previous_block = false;
                for (index, child) in children.iter().enumerate() {
                    let block = matches!(
                        child["type"].as_str(),
                        Some("paragraph" | "list" | "listitem")
                    );
                    if index > 0 && (kind == "root" || kind == "list" || block || previous_block) {
                        out.push('\n');
                    }
                    // A stand-alone image has no text; the block boundary remains.
                    if !(kind == "root" && child["type"] == "thought-image") {
                        out.push_str(&render(child, depth + 1, count)?);
                    }
                    previous_block = block;
                }
                Ok(out)
            }
            _ => Err(Error::Validation("不支持这种富文本节点".into())),
        }
    }
    render(&content["root"], 0, &mut 0)
}

pub(crate) fn repair_projection(db: &Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT id,content_json,plain_text,revision FROM cards")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (id, raw, old, revision) in rows {
        let text = plain_text(&serde_json::from_str(&raw)?)?;
        if old != text {
            // Canonical content/revision and user history do not change; derived
            // values in the retained history are repaired in the same transaction.
            db.execute(
                "UPDATE cards SET plain_text=? WHERE id=?",
                params![text, id],
            )?;
            crate::store::record(
                db,
                &uuid::Uuid::new_v4().to_string(),
                "system",
                &id,
                "repair_text_projection",
                "{}",
                None,
                json!({"card_id":id,"derived_field":"plain_text"}),
                revision,
            )?;
        }
    }
    Ok(())
}
