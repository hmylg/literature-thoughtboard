//! Portable research rows. Preferences, grants and local command history are outside this graph.
use super::{bad, field};
use crate::{Result, history, store};
use rusqlite::{Connection, params_from_iter};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Graph = BTreeMap<String, Vec<Value>>;

pub(super) fn filename(table: &str) -> String {
    let name = match table {
        "bibliography" => "references",
        "cards" => "idea_cards",
        t => t,
    };
    format!("data/{name}.json")
}
pub(super) fn json_fields(row: &mut Value, encode: bool) -> Result<()> {
    for (key, value) in row.as_object_mut().ok_or_else(|| bad("数据行格式错误"))? {
        if key.ends_with("_json") && !value.is_null() {
            *value = if encode {
                Value::String(value.to_string())
            } else {
                serde_json::from_str(value.as_str().ok_or_else(|| bad("资料库字段格式错误"))?)?
            };
        }
    }
    Ok(())
}

fn ids(rows: &[Value], column: &str) -> BTreeSet<String> {
    rows.iter()
        .filter_map(|r| r[column].as_str().map(str::to_owned))
        .collect()
}
const PROJECT_ROWS: &str = "WITH selected_boards AS (SELECT id FROM boards WHERE workspace_id=?1),
    selected_cards AS (SELECT id FROM cards WHERE board_id IN selected_boards),
    selected_refs AS (SELECT reference_id FROM workspace_reference_selection WHERE workspace_id=?1
        UNION SELECT reference_id FROM board_reference_selection WHERE board_id IN selected_boards
        UNION SELECT reference_id FROM card_references WHERE card_id IN selected_cards)";

pub(super) fn snapshot(db: &Connection, workspace: Option<&str>) -> Result<Graph> {
    let mut graph = Graph::new();
    for &(table, keys) in history::TABLES {
        let fields = history::columns(db, table)?
            .into_iter()
            .map(|c| format!("'{c}',{c}"))
            .collect::<Vec<_>>()
            .join(",");
        let select = format!("SELECT json_object({fields}) FROM {table}");
        let order = keys.join(",");
        let sql = if workspace.is_some() {
            let rows = match table {
                "workspaces" => "id=?1",
                "boards" | "workspace_reference_selection" => "workspace_id=?1",
                "cards"
                | "regions"
                | "edges"
                | "board_reference_selection"
                | "region_memberships" => "board_id IN selected_boards",
                "card_references" | "asset_usages" => "card_id IN selected_cards",
                "bibliography" => "id IN selected_refs",
                _ => return Err(bad("新数据表需要指定项目导出范围")),
            };
            format!("{PROJECT_ROWS} {select} WHERE {rows} ORDER BY {order}")
        } else {
            format!("{select} ORDER BY {order}")
        };
        let mut stmt = db.prepare(&sql)?;
        let result = stmt
            .query_map(params_from_iter(workspace), |r| r.get::<_, String>(0))?
            .map(|s| Ok(serde_json::from_str(&s?)?))
            .collect::<Result<Vec<Value>>>()?;
        if table == "workspaces" && workspace.is_some() && result.is_empty() {
            return Err(bad("找不到要导出的项目"));
        }
        graph.insert(table.into(), result);
    }
    Ok(graph)
}
pub(super) fn asset_ids(graph: &Graph) -> BTreeSet<String> {
    ids(&graph["asset_usages"], "asset_id")
}
pub(super) fn counts(graph: &Graph, assets: usize) -> Value {
    let mut counts = json!({"assets":assets});
    for (table, rows) in graph {
        counts[if table == "bibliography" {
            "references"
        } else {
            table
        }] = json!(rows.len());
    }
    counts
}
pub(super) fn insert(db: &Connection, table: &str, rows: &[Value]) -> Result<()> {
    // Names come from SQLite's installed schema and our fixed table list only.
    let schema: Vec<(String, String)> = db
        .prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |r| Ok((r.get(1)?, r.get(2)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let cols: Vec<_> = schema.iter().map(|(c, _)| c.as_str()).collect();
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES({})",
        cols.join(","),
        vec!["?"; cols.len()].join(",")
    );
    let mut stmt = db.prepare(&sql)?;
    for row in rows {
        if row
            .as_object()
            .is_none_or(|r| r.len() != cols.len() || cols.iter().any(|c| !r.contains_key(*c)))
        {
            return Err(bad(&format!("项目文件中的 {table} 字段与当前版本不符")));
        }
        for (name, kind) in &schema {
            let v = &row[name];
            if !v.is_null()
                && !match kind.as_str() {
                    "TEXT" => v.is_string(),
                    "REAL" => v.is_number(),
                    "INTEGER" => v.is_i64(),
                    _ => false,
                }
            {
                return Err(bad(&format!("项目文件字段 {table}.{name} 类型错误")));
            }
        }
        let values = cols
            .iter()
            .map(|c| history::sql_value(&row[*c]))
            .collect::<Result<Vec<_>>>()?;
        stmt.execute(params_from_iter(values))?;
    }
    Ok(())
}

fn legacy_children(node: &mut Value) {
    if matches!(
        node["type"].as_str(),
        Some("paragraph" | "list" | "listitem")
    ) && node.get("children").is_none()
    {
        node["children"] = json!([]);
    }
    if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            legacy_children(child);
        }
    }
}
pub(super) fn validate(db: &Connection, graph: &Graph) -> Result<()> {
    for &(table, keys) in history::TABLES {
        for row in &graph[table] {
            for &key in keys {
                field(row, key)?;
            }
        }
        insert(db, table, &graph[table])?;
    }
    for r in &graph["boards"] {
        if field(r, "name")?.trim().is_empty() {
            return Err(bad("画板缺少名称"));
        }
    }
    for r in &graph["regions"] {
        crate::geometry::validate_connected(
            r["path"].as_str().ok_or_else(|| bad("区域轮廓无效"))?,
        )?;
    }
    for r in &graph["bibliography"] {
        serde_json::from_str::<Vec<crate::Author>>(field(r, "authors_json")?)?;
        serde_json::from_str::<Vec<String>>(field(r, "tags_json")?)?;
    }
    for r in &graph["edges"] {
        serde_json::from_str::<Vec<String>>(field(r, "bullets_json")?)?;
    }
    for r in &graph["cards"] {
        if ["x", "y", "width", "height"]
            .iter()
            .any(|k| r[*k].as_f64().is_none_or(|n| n.abs() >= 1e7))
        {
            return Err(bad("卡片尺寸或位置无效"));
        }
        if r["editor_schema_version"] != 1 {
            return Err(bad("卡片编辑格式版本不受支持"));
        }
        let mut card = store::read_card(db, field(r, "id")?)?;
        legacy_children(
            card.content_json
                .get_mut("root")
                .ok_or_else(|| bad("卡片正文格式错误"))?,
        );
        let plain = store::validate_content(db, &card.content_json)?;
        if plain != card.plain_text {
            return Err(bad("卡片正文与文字预览不一致"));
        }
        if let Some(mut title) = card.title_content_json.clone() {
            legacy_children(
                title
                    .get_mut("root")
                    .ok_or_else(|| bad("卡片标题格式错误"))?,
            );
            let blocks = title["root"]["children"]
                .as_array()
                .ok_or_else(|| bad("无效的标题"))?;
            if blocks.len() != 1
                || blocks[0]["type"] != "paragraph"
                || blocks[0]["children"]
                    .as_array()
                    .is_none_or(|nodes| nodes.iter().any(|n| n["type"] != "text"))
            {
                return Err(bad("标题只能包含一段文字"));
            }
            if store::validate_content(db, &title)?.trim() != card.title.trim() {
                return Err(bad("卡片标题内容不一致"));
            }
        }
        store::sync_asset_usages(db, &card)?;
    }
    // The independent usage index and the actual image nodes must describe the same links/crops.
    let after = history::capture(db)?;
    let mut expected: Vec<_> = graph["asset_usages"].iter().map(Value::to_string).collect();
    let mut actual: Vec<_> = after["asset_usages"]
        .values()
        .map(Value::to_string)
        .collect();
    expected.sort();
    actual.sort();
    if expected != actual {
        return Err(bad("图片节点与素材清单不一致"));
    }
    Ok(())
}

fn ref_key(mut row: Value) -> Result<String> {
    json_fields(&mut row, false)?;
    for field in ["id", "revision", "updated_at"] {
        row.as_object_mut().unwrap().remove(field);
    }
    Ok(row.to_string())
}
/// Preserve shared bibliography only when the entire metadata record agrees.
/// A different edition or independently edited notes always get a separate record.
pub(super) fn remap(graph: &mut Graph, existing: &history::Snapshot) -> Result<()> {
    let mut maps = BTreeMap::<&str, BTreeMap<String, String>>::new();
    for t in [
        "workspaces",
        "boards",
        "cards",
        "regions",
        "edges",
        "bibliography",
    ] {
        let mut map = BTreeMap::new();
        let mut kept = Vec::new();
        let local_refs = &existing["bibliography"];
        let mut signatures: BTreeMap<String, Vec<&str>> = BTreeMap::new();
        let mut reused = BTreeSet::new();
        let source_ids = ids(&graph[t], "id");
        if t == "bibliography" {
            for row in local_refs.values() {
                signatures
                    .entry(ref_key(row.clone())?)
                    .or_default()
                    .push(field(row, "id")?);
            }
        }
        for mut r in graph.remove(t).unwrap() {
            let old = field(&r, "id")?.to_owned();
            let mut new = uuid::Uuid::new_v4().to_string();
            let mut reuse = false;
            if t == "bibliography" {
                let same_id = local_refs.get(&json!([old]).to_string());
                let key = ref_key(r.clone())?;
                if same_id.map(|v| ref_key(v.clone())).transpose()?.as_ref() == Some(&key) {
                    new = old.clone();
                    reuse = true;
                } else if let Some(id) = signatures.get(&key).and_then(|ids| {
                    ids.iter()
                        .copied()
                        .find(|id| !source_ids.contains(*id) && !reused.contains(*id))
                }) {
                    new = id.to_owned();
                    reuse = true;
                }
            }
            if reuse {
                reused.insert(new.clone());
            }
            map.insert(old, new.clone());
            if !reuse {
                r["id"] = json!(new);
                r["revision"] = json!(1);
                if t == "cards" {
                    r["updated_by"] = json!("user");
                }
                kept.push(r);
            }
        }
        graph.insert(t.into(), kept);
        maps.insert(t, map);
    }
    for (t, rows) in graph.iter_mut() {
        for row in rows {
            for (col, target) in [
                ("workspace_id", "workspaces"),
                ("board_id", "boards"),
                ("card_id", "cards"),
                ("reference_id", "bibliography"),
                ("region_id", "regions"),
                ("source_id", "cards"),
                ("target_id", "cards"),
            ] {
                if let Some(id) = row[col].as_str() {
                    row[col] = json!(
                        maps[target]
                            .get(id)
                            .ok_or_else(|| bad("包内关系缺少目标"))?
                    );
                }
            }
            if let Some(new) = row["origin_id"]
                .as_str()
                .and_then(|id| maps.get(t.as_str())?.get(id))
            {
                row["origin_id"] = json!(new);
            }
        }
    }
    Ok(())
}
