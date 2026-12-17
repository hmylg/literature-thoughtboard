//! One database-wide command history for GUI, CLI and MCP writes.
//! Preferences, immutable assets and audit records are deliberately not rewound.
use crate::{Error, Result};
use rusqlite::{Connection, OptionalExtension, params, types::Value as SqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

// Parent-first order; deletion uses its reverse. Names never come from a client.
pub(crate) const TABLES: &[(&str, &[&str])] = &[
    ("workspaces", &["id"]),
    ("boards", &["id"]),
    ("bibliography", &["id"]),
    ("cards", &["id"]),
    ("regions", &["id"]),
    ("edges", &["id"]),
    ("card_references", &["card_id", "reference_id"]),
    ("board_reference_selection", &["board_id", "reference_id"]),
    (
        "workspace_reference_selection",
        &["workspace_id", "reference_id"],
    ),
    ("region_memberships", &["region_id", "card_id"]),
    ("asset_usages", &["card_id", "block_id"]),
];
type Rows = BTreeMap<String, Value>;
pub(crate) type Snapshot = BTreeMap<String, Rows>;
#[derive(Serialize, Deserialize)]
struct Delta {
    table: String,
    key: Value,
    before: Option<Value>,
    after: Option<Value>,
}
pub(crate) fn columns(db: &Connection, table: &str) -> Result<Vec<String>> {
    Ok(db
        .prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |r| r.get(1))?
        .collect::<std::result::Result<_, _>>()?)
}
pub(crate) fn capture(db: &Connection) -> Result<Snapshot> {
    capture_scope(db, None)
}
// Only single-card commands that cannot write regions or project selections
// may use this scope. A newly generated id has no previous rows.
pub(crate) fn capture_scope(db: &Connection, card: Option<&str>) -> Result<Snapshot> {
    let mut result = Snapshot::new();
    for &(table, keys) in TABLES {
        let filter = match (card, table) {
            (None, _) => "",
            (Some(_), "cards") => " WHERE id=?1",
            (Some(_), "asset_usages" | "card_references") => " WHERE card_id=?1",
            _ => {
                result.insert(table.into(), Rows::new());
                continue;
            }
        };
        let cols = columns(db, table)?;
        if cols.is_empty() {
            result.insert(table.into(), Rows::new());
            continue;
        }
        let fields = cols
            .iter()
            .map(|c| format!("'{c}',{c}"))
            .collect::<Vec<_>>()
            .join(",");
        let mut stmt = db.prepare(&format!(
            "SELECT json_object({fields}) FROM {table}{filter}"
        ))?;
        let mut rows = Rows::new();
        for value in stmt.query_map(rusqlite::params_from_iter(card), |r| r.get::<_, String>(0))? {
            let row: Value = serde_json::from_str(&value?)?;
            let key: Vec<_> = keys.iter().map(|k| row[*k].clone()).collect();
            rows.insert(serde_json::to_string(&key)?, row);
        }
        result.insert(table.into(), rows);
    }
    Ok(result)
}
fn semantic(row: Option<&Value>) -> Option<Value> {
    row.map(|v| {
        let mut v = v.clone();
        if let Some(obj) = v.as_object_mut() {
            for key in ["revision", "updated_at", "updated_by"] {
                obj.remove(key);
            }
        }
        v
    })
}
fn remember_revision(db: &Connection, table: &str, row: &Value) -> Result<()> {
    if let (Some(id), Some(revision)) = (row["id"].as_str(), row["revision"].as_i64()) {
        db.execute("INSERT INTO entity_revisions VALUES(?,?,?) ON CONFLICT(entity_table,entity_id) DO UPDATE SET revision=MAX(revision,excluded.revision)", params![table,id,revision])?;
    }
    Ok(())
}
pub(crate) fn commit(
    db: &Connection,
    command_id: &str,
    kind: &str,
    before: Snapshot,
) -> Result<()> {
    commit_scope(db, command_id, kind, before, None)
}
pub(crate) fn commit_scope(
    db: &Connection,
    command_id: &str,
    kind: &str,
    before: Snapshot,
    card: Option<&str>,
) -> Result<()> {
    let after = capture_scope(db, card)?;
    let mut delta = Vec::new();
    for &(table, keys) in TABLES {
        let old = &before[table];
        let new = &after[table];
        for key in old
            .keys()
            .chain(new.keys())
            .collect::<std::collections::BTreeSet<_>>()
        {
            let a = old.get(key);
            let b = new.get(key);
            if a == b {
                continue;
            }
            {
                if let Some(row) = a {
                    remember_revision(db, table, row)?;
                }
                if let Some(row) = b {
                    remember_revision(db, table, row)?;
                }
            }
            if semantic(a) == semantic(b) {
                continue;
            }
            let row = b.or(a).unwrap();
            let key = Value::Object(
                keys.iter()
                    .map(|k| ((*k).to_string(), row[*k].clone()))
                    .collect(),
            );
            delta.push(Delta {
                table: table.into(),
                key,
                before: a.cloned(),
                after: b.cloned(),
            });
        }
    }
    if delta.is_empty() {
        return Ok(());
    }
    db.execute("DELETE FROM history_entries WHERE applied=0", [])?;
    db.execute(
        "INSERT INTO history_entries(command_id,label,delta_json) VALUES(?,?,?)",
        params![command_id, label(kind), serde_json::to_string(&delta)?],
    )?;
    // Keep 100 user commands, comfortably above the required 20 across restarts.
    db.execute("DELETE FROM history_entries WHERE id NOT IN (SELECT id FROM history_entries ORDER BY id DESC LIMIT 100)", [])?;
    db.execute("UPDATE history_state SET version=version+1 WHERE id=1", [])?;
    Ok(())
}
fn label(kind: &str) -> &str {
    match kind {
        "restore_pack" => "恢复项目文件",
        "create_workspace" => "新建工作空间",
        "create_board" => "新建画板",
        "rename_workspace" => "重命名工作空间",
        "rename_board" => "重命名画板",
        "create_card" => "新建思想卡",
        "update_card" => "编辑思想卡",
        "edit_card_text" => "局部编辑思想卡文字",
        "create_rich_card" => "新建思想卡",
        "apply_batch" => "智能体批量编辑",
        "set_workspace_reference" => "修改项目集合",
        "link_card_reference" => "修改文献关联",
        "edit_region_geometry" => "编辑区域轮廓",
        "resize_region" => "缩放区域轮廓",
        "style_card_title" => "修改卡片标题",
        "delete_card" => "删除思想卡",
        "put_reference" | "patch_reference" => "编辑文献",
        "delete_reference" => "删除文献",
        "set_card_references" => "修改文献关联",
        "set_board_reference" => "修改本板集合",
        "create_region" => "新建区域",
        "update_region" => "编辑区域轮廓",
        "style_region" => "修改区域外观",
        "set_region_members" => "修改区域成员",
        "move_region" => "携卡移动区域",
        "delete_region" => "删除区域",
        "put_edge" => "编辑连线",
        "delete_edge" => "删除连线",
        "copy_region" => "复制完整思想集合",
        "repair_regions" => "整理旧区域轮廓",
        _ => kind,
    }
}
pub(crate) fn status(db: &Connection) -> Result<Value> {
    let version: i64 = db.query_row("SELECT version FROM history_state WHERE id=1", [], |r| {
        r.get(0)
    })?;
    let counts: (i64, i64) = db.query_row(
        "SELECT COALESCE(SUM(applied=1),0),COALESCE(SUM(applied=0),0) FROM history_entries",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let undo: Option<String> = db
        .query_row(
            "SELECT label FROM history_entries WHERE applied=1 ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let redo: Option<String> = db
        .query_row(
            "SELECT label FROM history_entries WHERE applied=0 ORDER BY id ASC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let entries = crate::store::query_json(
        db,
        "SELECT json_object('id',h.id,'label',h.label,'applied',json(CASE h.applied WHEN 1 THEN 'true' ELSE 'false' END),'created_at',h.created_at,'actor',COALESCE(o.actor,'user'),'workspace_ids',CASE WHEN o.kind='restore_pack' THEN json_extract(o.after_json,'$.workspace_ids') END) FROM history_entries h LEFT JOIN operations o ON o.command_id=h.command_id ORDER BY h.id DESC LIMIT 100",
        [],
    )?;
    Ok(
        json!({"version":version,"undo_count":counts.0,"redo_count":counts.1,"undo_label":undo,"redo_label":redo,"entries":entries}),
    )
}

pub(crate) fn migrate_v4(db: &Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT id,delta_json FROM history_entries")?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (id, raw) in rows {
        let mut deltas: Vec<Delta> = serde_json::from_str(&raw)?;
        for d in &mut deltas {
            for row in [&mut d.before, &mut d.after].into_iter().flatten() {
                let obj = row
                    .as_object_mut()
                    .ok_or_else(|| Error::Validation("历史行无效".into()))?;
                if d.table == "regions" || d.table == "edges" {
                    obj.entry("origin_id").or_insert(Value::Null);
                }
                if d.table == "edges" {
                    obj.entry("source_arrow").or_insert(json!(0));
                    obj.entry("source_side").or_insert(json!("right"));
                    obj.entry("target_side").or_insert(json!("left"));
                }
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            params![serde_json::to_string(&deltas)?, id],
        )?;
    }
    Ok(())
}

pub(crate) fn repair_text_projection(db: &Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT id,delta_json FROM history_entries")?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (id, raw) in rows {
        let mut deltas: Vec<Delta> = serde_json::from_str(&raw)?;
        for d in deltas.iter_mut().filter(|d| d.table == "cards") {
            for row in [&mut d.before, &mut d.after].into_iter().flatten() {
                let content: Value = serde_json::from_str(
                    row["content_json"]
                        .as_str()
                        .ok_or_else(|| Error::Validation("历史正文格式无效".into()))?,
                )?;
                row["plain_text"] = crate::rich_text::plain_text(&content)?.into();
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            params![serde_json::to_string(&deltas)?, id],
        )?;
    }
    Ok(())
}

pub(crate) fn migrate_v5(db: &Connection) -> Result<()> {
    // Reconstruct the retained old timeline, including the redo branch. The
    // project union at each endpoint is what an old collection command undoes.
    let rows = db
        .prepare("SELECT id,delta_json,applied FROM history_entries ORDER BY id")?
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut entries = rows
        .into_iter()
        .map(|(id, raw, applied)| Ok((id, serde_json::from_str::<Vec<Delta>>(&raw)?, applied)))
        .collect::<Result<Vec<_>>>()?;
    let mut state = capture(db)?;
    fn advance(state: &mut Snapshot, deltas: &[Delta], forward: bool) -> Result<()> {
        for d in deltas
            .iter()
            .filter(|d| d.table == "boards" || d.table == "board_reference_selection")
        {
            let keys = TABLES.iter().find(|(t, _)| *t == d.table).unwrap().1;
            let key =
                serde_json::to_string(&keys.iter().map(|k| d.key[*k].clone()).collect::<Vec<_>>())?;
            let row = if forward { &d.after } else { &d.before };
            if let Some(row) = row {
                state.get_mut(&d.table).unwrap().insert(key, row.clone());
            } else {
                state.get_mut(&d.table).unwrap().remove(&key);
            }
        }
        Ok(())
    }
    fn project_union(state: &Snapshot) -> Rows {
        let mut out = Rows::new();
        for row in state["board_reference_selection"].values() {
            let board = &state["boards"].get(&json!([row["board_id"]]).to_string());
            if let Some(board) = board {
                let value = json!({"workspace_id":board["workspace_id"],"reference_id":row["reference_id"]});
                out.insert(
                    json!([value["workspace_id"], value["reference_id"]]).to_string(),
                    value,
                );
            }
        }
        out
    }
    for (_, ds, applied) in entries.iter().rev() {
        if *applied {
            advance(&mut state, ds, false)?;
        }
    }
    for (id, ds, _) in &mut entries {
        let before = project_union(&state);
        advance(&mut state, ds, true)?;
        let after = project_union(&state);
        for d in ds.iter_mut().filter(|d| d.table == "cards") {
            for row in [&mut d.before, &mut d.after].into_iter().flatten() {
                row.as_object_mut()
                    .ok_or_else(|| Error::Validation("历史行无效".into()))?
                    .entry("title_content_json")
                    .or_insert(Value::Null);
            }
        }
        for key in before
            .keys()
            .chain(after.keys())
            .collect::<std::collections::BTreeSet<_>>()
        {
            if before.get(key) != after.get(key) {
                ds.push(Delta {
                    table: "workspace_reference_selection".into(),
                    key: before.get(key).or(after.get(key)).unwrap().clone(),
                    before: before.get(key).cloned(),
                    after: after.get(key).cloned(),
                });
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            params![serde_json::to_string(ds)?, *id],
        )?;
    }
    Ok(())
}
pub(crate) fn sql_value(value: &Value) -> Result<SqlValue> {
    Ok(match value {
        Value::Null => SqlValue::Null,
        Value::Bool(v) => SqlValue::Integer(i64::from(*v)),
        Value::Number(v) => v.as_i64().map(SqlValue::Integer).unwrap_or(SqlValue::Real(
            v.as_f64()
                .ok_or_else(|| Error::Validation("历史数值无效".into()))?,
        )),
        Value::String(v) => SqlValue::Text(v.clone()),
        _ => return Err(Error::Validation("历史字段无效".into())),
    })
}
pub(crate) fn apply(db: &Connection, expected: i64, redo: bool, actor: &str) -> Result<Value> {
    let state = status(db)?;
    if state["version"].as_i64() != Some(expected) {
        return Err(Error::Validation("撤销历史已变化，请刷新后重试".into()));
    }
    let sql = if redo {
        "SELECT id,delta_json FROM history_entries WHERE applied=0 ORDER BY id ASC LIMIT 1"
    } else {
        "SELECT id,delta_json FROM history_entries WHERE applied=1 ORDER BY id DESC LIMIT 1"
    };
    let (id, raw): (i64, String) = db
        .query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| Error::Validation("没有可撤销或重做的操作".into()))?;
    let delta: Vec<Delta> = serde_json::from_str(&raw)?;
    let current = capture(db)?;
    for d in &delta {
        let Some((_, keys)) = TABLES.iter().find(|(table, _)| *table == d.table) else {
            return Err(Error::Validation("历史表无效".into()));
        };
        let key: Vec<_> = keys.iter().map(|k| d.key[*k].clone()).collect();
        let actual = current[&d.table].get(&serde_json::to_string(&key)?);
        let expected_row = if redo {
            d.before.as_ref()
        } else {
            d.after.as_ref()
        };
        if semantic(actual) != semantic(expected_row) {
            return Err(Error::Validation(
                "相关资料已被修改，无法安全撤销；当前资料未改变".into(),
            ));
        }
    }
    for &(table, keys) in TABLES.iter().rev() {
        for d in delta.iter().filter(|d| d.table == table) {
            let target = if redo { &d.after } else { &d.before };
            if target.is_some() {
                continue;
            }
            if let Some(old) = if redo { &d.before } else { &d.after } {
                remember_revision(db, table, old)?;
            }
            let clause = keys
                .iter()
                .map(|k| format!("{k}=?"))
                .collect::<Vec<_>>()
                .join(" AND ");
            let params = keys
                .iter()
                .map(|k| sql_value(&d.key[*k]))
                .collect::<Result<Vec<_>>>()?;
            db.execute(
                &format!("DELETE FROM {table} WHERE {clause}"),
                rusqlite::params_from_iter(params),
            )?;
        }
    }
    for &(table, keys) in TABLES {
        let cols = columns(db, table)?;
        for d in delta.iter().filter(|d| d.table == table) {
            let Some(target) = (if redo { &d.after } else { &d.before }) else {
                continue;
            };
            let mut row: Map<String, Value> = target
                .as_object()
                .cloned()
                .ok_or_else(|| Error::Validation("历史行无效".into()))?;
            if row.contains_key("revision") {
                let entity = row["id"].as_str().unwrap();
                let clock: i64 = db.query_row("SELECT COALESCE(MAX(revision),0) FROM entity_revisions WHERE entity_table=? AND entity_id=?",params![table,entity],|r|r.get(0))?;
                let live: i64 = db.query_row(
                    &format!("SELECT COALESCE(MAX(revision),0) FROM {table} WHERE id=?"),
                    [entity],
                    |r| r.get(0),
                )?;
                row.insert(
                    "revision".into(),
                    json!(clock.max(live).max(row["revision"].as_i64().unwrap_or(0)) + 1),
                );
            }
            if row.contains_key("updated_at") {
                row.insert(
                    "updated_at".into(),
                    db.query_row("SELECT CURRENT_TIMESTAMP", [], |r| r.get::<_, String>(0))?
                        .into(),
                );
            }
            if row.contains_key("updated_by") {
                row.insert("updated_by".into(), actor.into());
            }
            let values = cols
                .iter()
                .map(|c| sql_value(&row[c]))
                .collect::<Result<Vec<_>>>()?;
            let placeholders = vec!["?"; cols.len()].join(",");
            let updates = cols
                .iter()
                .filter(|c| !keys.contains(&c.as_str()))
                .map(|c| format!("{c}=excluded.{c}"))
                .collect::<Vec<_>>()
                .join(",");
            let conflict = if updates.is_empty() {
                "DO NOTHING".into()
            } else {
                format!("DO UPDATE SET {updates}")
            };
            db.execute(
                &format!(
                    "INSERT INTO {table}({}) VALUES({placeholders}) ON CONFLICT({}) {conflict}",
                    cols.join(","),
                    keys.join(",")
                ),
                rusqlite::params_from_iter(values),
            )?;
            remember_revision(db, table, &Value::Object(row))?;
        }
    }
    db.execute(
        "UPDATE history_entries SET applied=? WHERE id=?",
        params![redo, id],
    )?;
    db.execute("UPDATE history_state SET version=version+1 WHERE id=1", [])?;
    // An undone board/workspace creation must not leave a dangling navigation preference.
    db.execute("UPDATE preferences SET value_json=json_set(value_json,'$.active_board',NULL),revision=revision+1 WHERE json_extract(value_json,'$.active_board') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM boards WHERE id=json_extract(value_json,'$.active_board'))",[])?;
    // Redo may insert boards in a different (random ID) order. Only when
    // leaving an empty library, reopen the original validated destination.
    // Never switch a user away from an existing project during redo.
    if redo && current["boards"].is_empty() {
        let destination: Option<String> = db
            .query_row(
                "SELECT b.id FROM history_entries h
             JOIN operations o ON o.command_id=h.command_id
             JOIN boards b ON b.id=json_extract(o.after_json,'$.board_id')
             WHERE h.id=? AND o.kind='restore_pack'",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(board) = destination {
            db.execute(
                "UPDATE preferences SET value_json=json_set(value_json,'$.active_board',?),
                 revision=revision+1 WHERE id=1 AND json_extract(value_json,'$.active_board') IS NULL",
                [board],
            )?;
        }
    }
    status(db)
}
