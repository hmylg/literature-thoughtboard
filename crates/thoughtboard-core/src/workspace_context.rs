//! Stable local object references and trusted-desktop operation receipts.
use crate::store::query_json;
use crate::{AgentPolicy, Error, Result, Store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

pub(crate) fn object_reference_in(db: &Connection, kind: &str, id: &str) -> Result<Value> {
    let (table, title) = match kind {
        "card" => ("cards", "title"),
        "region" => ("regions", "name"),
        "edge" => ("edges", "'关系线'"),
        _ => return Err(Error::Validation("引用只支持卡片、区域或关系线".into())),
    };
    let row: Option<(String,String,String,String,String,i64)> = db.query_row(
        &format!("SELECT e.board_id,b.workspace_id,b.name,w.name,e.{title},e.revision FROM {table} e JOIN boards b ON b.id=e.board_id JOIN workspaces w ON w.id=b.workspace_id WHERE e.id=?").replace("e.'关系线'", "'关系线'"),
        [id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?;
    let (board, workspace, board_name, workspace_name, name, revision) =
        row.ok_or_else(|| Error::NotFound("引用对象不存在或已删除".into()))?;
    let library: String = db.query_row(
        "SELECT value FROM library_metadata WHERE key='library_id'",
        [],
        |r| r.get(0),
    )?;
    let reference = format!("thoughtboard:v1/{library}/{workspace}/{board}/{kind}/{id}/{revision}");
    Ok(
        json!({"reference":reference,"library_id":library,"kind":kind,"id":id,"board_id":board,"workspace_id":workspace,"title":name,"path":format!("{workspace_name} / {board_name} / {name}"),"revision":revision}),
    )
}

fn resolve_in(db: &Connection, reference: &str, policy: Option<&AgentPolicy>) -> Result<Value> {
    if reference.len() > 2048 {
        return Err(Error::Validation("对象引用过长".into()));
    }
    let parts: Vec<_> = reference
        .trim()
        .strip_prefix("thoughtboard:v1/")
        .ok_or_else(|| Error::Validation("无效的工作板引用".into()))?
        .split('/')
        .collect();
    if parts.len() != 6 {
        return Err(Error::Validation("无效的工作板引用".into()));
    }
    let library: String = db.query_row(
        "SELECT value FROM library_metadata WHERE key='library_id'",
        [],
        |r| r.get(0),
    )?;
    if parts[0] != library {
        return Err(Error::Validation(
            "这条引用属于另一个资料库。请从恢复后的项目重新复制引用".into(),
        ));
    }
    let referenced_revision = parts[5]
        .parse::<i64>()
        .ok()
        .filter(|r| *r > 0)
        .ok_or_else(|| Error::Validation("引用版本无效".into()))?;
    if let Some(p) = policy {
        crate::agent::require_workspace(db, p, parts[1], false)?;
        let table = match parts[3] {
            "card" => "cards",
            "region" => "regions",
            "edge" => "edges",
            _ => return Err(Error::Validation("引用类型无效".into())),
        };
        crate::agent::require_entity(db, p, table, parts[4], false)?;
    }
    let mut data = object_reference_in(db, parts[3], parts[4])?;
    if data["workspace_id"] != parts[1] || data["board_id"] != parts[2] {
        return Err(Error::Validation("引用所属项目或画板不匹配".into()));
    }
    data["referenced_revision"] = json!(referenced_revision);
    data["stale"] = json!(data["revision"] != referenced_revision);
    Ok(json!({"ok":true,"data":data}))
}
impl Store {
    pub fn object_reference(&self, kind: &str, id: &str) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let data = object_reference_in(&tx, kind, id)?;
        tx.commit()?;
        Ok(json!({"ok":true,"data":data}))
    }
    pub fn resolve_object_reference(&self, reference: &str) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let out = resolve_in(&tx, reference, None)?;
        tx.commit()?;
        Ok(out)
    }
    pub fn agent_resolve_reference(&self, reference: &str, policy: &AgentPolicy) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let out = resolve_in(&tx, reference, Some(policy))?;
        tx.commit()?;
        Ok(out)
    }
    pub fn record_agent_request(&self, name: &str, tool: &str) -> Result<()> {
        if name.len() > 64 || tool.len() > 96 {
            return Err(Error::Validation("客户端标识过长".into()));
        }
        self.connect()?.execute("INSERT INTO agent_activity(name,last_seen,last_tool,server_version) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?,?) ON CONFLICT(name) DO UPDATE SET last_seen=excluded.last_seen,last_tool=excluded.last_tool,server_version=excluded.server_version",params![name,tool,env!("CARGO_PKG_VERSION")])?;
        Ok(())
    }
    pub fn agent_status(&self) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let clients = query_json(
            &tx,
            "SELECT json_object('name',name,'last_seen',last_seen,'last_tool',last_tool,'server_version',server_version) FROM agent_activity ORDER BY last_seen DESC LIMIT 20",
            [],
        )?;
        let projects = query_json(
            &tx,
            "SELECT json_object('id',w.id,'name',w.name,'mode',a.mode) FROM agent_access a JOIN workspaces w ON w.id=a.workspace_id ORDER BY w.name",
            [],
        )?;
        tx.commit()?;
        Ok(
            json!({"ok":true,"data":{"clients":clients,"projects":projects,"meaning":"最近实际工具请求，不代表客户端仍连接或请求已成功"}}),
        )
    }
    pub fn history_receipt(&self, history_id: i64) -> Result<Value> {
        let db = self.connect()?;
        let row: Option<(String,String,bool,String,String)> = db.query_row("SELECT h.label,h.created_at,h.applied,h.delta_json,COALESCE(o.actor,'user') FROM history_entries h LEFT JOIN operations o ON o.command_id=h.command_id WHERE h.id=?",[history_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?;
        let (label, created, applied, raw, actor) =
            row.ok_or_else(|| Error::NotFound("这条记录已不在保留历史中".into()))?;
        let deltas: Vec<Value> = serde_json::from_str(&raw)?;
        let mut objects = Vec::new();
        let (mut created_count, mut updated_count, mut deleted_count) = (0, 0, 0);
        for delta in deltas {
            let table = delta["table"].as_str().unwrap_or("");
            let kind = match table {
                "cards" => "card",
                "regions" => "region",
                "edges" => "edge",
                "bibliography" => "reference",
                "workspaces" => "workspace",
                "boards" => "board",
                "card_references" => "link",
                "region_memberships" => "membership",
                _ => continue,
            };
            let before = &delta["before"];
            let after = &delta["after"];
            let row = if after.is_null() { before } else { after };
            let change = if before.is_null() {
                created_count += 1;
                "created"
            } else if after.is_null() {
                deleted_count += 1;
                "deleted"
            } else {
                updated_count += 1;
                "updated"
            };
            let fields: Vec<_> = row
                .as_object()
                .into_iter()
                .flat_map(|v| v.keys())
                .filter(|k| {
                    !["revision", "updated_at", "updated_by"].contains(&k.as_str())
                        && before[*k] != after[*k]
                })
                .cloned()
                .collect();
            let id = row["id"].as_str().or(row["card_id"].as_str()).unwrap_or("");
            let title = row["title"]
                .as_str()
                .or(row["name"].as_str())
                .unwrap_or(match kind {
                    "link" => "卡片引用",
                    "membership" => "区域成员",
                    "edge" => "关系线",
                    _ => "对象",
                });
            fn summary(v: &Value) -> String {
                if v.is_null() {
                    return String::new();
                }
                let keys = [
                    "title",
                    "name",
                    "plain_text",
                    "role",
                    "note",
                    "notes",
                    "description",
                    "detail",
                    "bullets_json",
                    "x",
                    "y",
                    "width",
                    "height",
                    "source_id",
                    "target_id",
                    "reference_id",
                    "card_id",
                    "region_id",
                    "source",
                ];
                let text = keys
                    .into_iter()
                    .filter_map(|k| {
                        v.get(k).filter(|v| !v.is_null()).map(|v| {
                            format!(
                                "{k}: {}",
                                v.as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| v.to_string())
                            )
                        })
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                if text.chars().count() > 600 {
                    format!(
                        "{}\n…（摘要已省略）",
                        text.chars().take(600).collect::<String>()
                    )
                } else {
                    text
                }
            }
            objects.push(json!({"kind":kind,"id":id,"card_id":row["card_id"],"board_id":row["board_id"],"title":title,"change":change,"fields":fields,"before":summary(before),"after":summary(after),"summary_only":true}));
        }
        Ok(
            json!({"ok":true,"data":{"id":history_id,"label":label,"actor":actor,"created_at":created,"applied":applied,"objects":objects,"counts":{"created":created_count,"updated":updated_count,"deleted":deleted_count},"summary_only":true}}),
        )
    }
}
