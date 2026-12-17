//! Per-request project authorization and atomic, undoable agent command groups.
use crate::store::{query_json, record, replay, validate_command_id};
use crate::{Action, DomainCommand, Error, Result, Store};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default)]
pub struct AgentPolicy {
    pub allow_write: bool,
    /// Optional launch-time ceiling, intersected with current desktop grants.
    pub workspace_ids: Option<Vec<String>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentGrant {
    pub workspace_id: String,
    pub mode: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BatchItem {
    pub key: String,
    pub action: Value,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentBatch {
    pub command_id: String,
    pub commands: Vec<BatchItem>,
    #[serde(default)]
    pub dry_run: bool,
}
pub(crate) fn denied(write: bool) -> Error {
    Error::Access {
        code: if write {
            "READ_ONLY_SCOPE"
        } else {
            "NOT_AUTHORIZED"
        },
        message: if write {
            "此操作超出当前项目的编辑授权"
        } else {
            "该资料未在应用中授权给智能体"
        }
        .into(),
    }
}
pub(crate) fn allowed(db: &Connection, p: &AgentPolicy) -> Result<BTreeMap<String, String>> {
    Ok(db
        .prepare("SELECT workspace_id,mode FROM agent_access ORDER BY workspace_id")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<BTreeMap<_, _>, _>>()?
        .into_iter()
        .filter(|(id, _)| p.workspace_ids.as_ref().is_none_or(|ids| ids.contains(id)))
        .collect())
}
pub(crate) fn require_workspace(
    db: &Connection,
    p: &AgentPolicy,
    id: &str,
    write: bool,
) -> Result<()> {
    let access = allowed(db, p)?;
    if !access.contains_key(id) || (write && (!p.allow_write || access[id] != "write")) {
        return Err(denied(write));
    }
    Ok(())
}
pub(crate) fn board_workspace(db: &Connection, id: &str) -> Result<String> {
    db.query_row("SELECT workspace_id FROM boards WHERE id=?", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(|| denied(false))
}
pub(crate) fn require_board(db: &Connection, p: &AgentPolicy, id: &str, write: bool) -> Result<()> {
    require_workspace(db, p, &board_workspace(db, id)?, write)
}
pub(crate) fn entity_board(db: &Connection, table: &str, id: &str) -> Result<String> {
    db.query_row(
        &format!("SELECT board_id FROM {table} WHERE id=?"),
        [id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| denied(false))
}
pub(crate) fn require_entity(
    db: &Connection,
    p: &AgentPolicy,
    table: &str,
    id: &str,
    write: bool,
) -> Result<String> {
    let board = entity_board(db, table, id)?;
    require_board(db, p, &board, write)?;
    Ok(board)
}
pub(crate) fn reference_workspaces(db: &Connection, id: &str) -> Result<Vec<String>> {
    Ok(db.prepare("SELECT workspace_id FROM workspace_reference_selection WHERE reference_id=?1 UNION SELECT b.workspace_id FROM card_references r JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id WHERE r.reference_id=?1")?.query_map([id],|r|r.get(0))?.collect::<std::result::Result<_,_>>()?)
}
pub(crate) fn require_reference(
    db: &Connection,
    p: &AgentPolicy,
    id: &str,
    write: bool,
) -> Result<()> {
    let spaces = reference_workspaces(db, id)?;
    let a = allowed(db, p)?;
    let permitted = if write {
        p.allow_write
            && !spaces.is_empty()
            && spaces
                .iter()
                .all(|s| a.get(s).is_some_and(|m| m == "write"))
    } else {
        spaces.iter().any(|s| a.contains_key(s))
    };
    if !permitted {
        return Err(denied(write));
    }
    Ok(())
}
pub(crate) fn require_asset(db: &Connection, p: &AgentPolicy, id: &str) -> Result<()> {
    let owners:Vec<String>=db.prepare("SELECT DISTINCT b.workspace_id FROM asset_usages u JOIN cards c ON c.id=u.card_id JOIN boards b ON b.id=c.board_id WHERE u.asset_id=?")?.query_map([id],|r|r.get(0))?.collect::<std::result::Result<_,_>>()?;
    let a = allowed(db, p)?;
    if !owners.iter().any(|s| a.contains_key(s)) {
        return Err(denied(false));
    }
    Ok(())
}
fn check_content_assets(db: &Connection, p: &AgentPolicy, value: &Value) -> Result<()> {
    if let Some(obj) = value.as_object() {
        if let Some(id) = obj.get("assetId").and_then(Value::as_str) {
            require_asset(db, p, id)?;
        }
        for v in obj.values() {
            check_content_assets(db, p, v)?;
        }
    }
    if let Some(a) = value.as_array() {
        for v in a {
            check_content_assets(db, p, v)?;
        }
    }
    Ok(())
}
pub(crate) fn authorize(db: &Connection, p: &AgentPolicy, a: &Action) -> Result<()> {
    if !p.allow_write {
        return Err(denied(true));
    }
    match a {
        Action::CreateBoard { workspace_id, .. }
        | Action::SetWorkspaceReference { workspace_id, .. } => {
            require_workspace(db, p, workspace_id, true)?
        }
        Action::RenameWorkspace { id, .. } => require_workspace(db, p, id, true)?,
        Action::RenameBoard { id, .. } => require_board(db, p, id, true)?,
        Action::CreateCard { board_id, .. } | Action::CreateRegion { board_id, .. } => {
            require_board(db, p, board_id, true)?
        }
        Action::CreateRichCard {
            board_id,
            reference_ids,
            content_json,
            near_region_id,
            ..
        } => {
            require_board(db, p, board_id, true)?;
            if let Some(region) = near_region_id
                && require_entity(db, p, "regions", region, false)? != *board_id
            {
                return Err(Error::Validation("布局区域必须属于目标画板".into()));
            }
            for id in reference_ids {
                require_reference(db, p, id, false)?;
            }
            if let Some(c) = content_json {
                check_content_assets(db, p, c)?;
            }
        }
        Action::UpdateCard { id, patch, .. } => {
            require_entity(db, p, "cards", id, true)?;
            if let Some(c) = &patch.content_json {
                check_content_assets(db, p, c)?;
            }
        }
        Action::StyleCardTitle { id, .. } | Action::EditCardText { id, .. } => {
            require_entity(db, p, "cards", id, true)?;
        }
        Action::StyleRegion { id, .. }
        | Action::EditRegionGeometry { id, .. }
        | Action::ResizeRegion { id, .. } => {
            require_entity(db, p, "regions", id, true)?;
        }
        Action::SetRegionMembers {
            id,
            include_ids,
            exclude_ids,
            ..
        } => {
            let board = require_entity(db, p, "regions", id, true)?;
            for card in include_ids.iter().chain(exclude_ids) {
                if require_entity(db, p, "cards", card, true)? != board {
                    return Err(denied(true));
                }
            }
        }
        Action::MoveRegion { id, members, .. } => {
            let board = require_entity(db, p, "regions", id, true)?;
            for card in members {
                if require_entity(db, p, "cards", &card.id, true)? != board {
                    return Err(denied(true));
                }
            }
        }
        Action::CopyRegion {
            id,
            target_board_id,
            ..
        } => {
            require_entity(db, p, "regions", id, false)?;
            require_board(db, p, target_board_id, true)?;
        }
        Action::PatchReference { id, .. } => require_reference(db, p, id, true)?,
        Action::PutReference {
            id,
            include_board_id,
            ..
        } => {
            if let Some(id) = id {
                require_reference(db, p, id, true)?;
            } else if include_board_id.is_none() {
                return Err(Error::Validation(
                    "新文献须指定授权项目中的 include_board_id".into(),
                ));
            }
            if let Some(board) = include_board_id {
                require_board(db, p, board, true)?;
            }
        }
        Action::SetCardReferences {
            card_id,
            reference_ids,
            ..
        } => {
            require_entity(db, p, "cards", card_id, true)?;
            for id in reference_ids {
                require_reference(db, p, id, false)?;
            }
        }
        Action::LinkCardReference {
            card_id,
            reference_id,
            ..
        } => {
            require_entity(db, p, "cards", card_id, true)?;
            require_reference(db, p, reference_id, false)?;
        }
        Action::SetBoardReference {
            board_id,
            reference_id,
            ..
        } => {
            require_board(db, p, board_id, true)?;
            require_reference(db, p, reference_id, false)?;
        }
        Action::PutEdge {
            id,
            board_id,
            source_id,
            target_id,
            ..
        } => {
            require_board(db, p, board_id, true)?;
            if let Some(id) = id
                && require_entity(db, p, "edges", id, true)? != *board_id
            {
                return Err(denied(true));
            }
            for id in [source_id, target_id] {
                if require_entity(db, p, "cards", id, true)? != *board_id {
                    return Err(denied(true));
                }
            }
        }
        Action::DeleteEdge { id, .. } => {
            require_entity(db, p, "edges", id, true)?;
        }
        _ => {
            return Err(Error::Access {
                code: "UNSUPPORTED_OPERATION",
                message: "该操作只在桌面应用中提供；智能体不能修改授权或撤销整个资料库".into(),
            });
        }
    }
    if let Action::SetWorkspaceReference { reference_id, .. } = a {
        require_reference(db, p, reference_id, false)?;
    }
    Ok(())
}

impl Store {
    pub fn agent_access(&self) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let revision: i64 = tx.query_row(
            "SELECT revision FROM agent_access_state WHERE id=1",
            [],
            |r| r.get(0),
        )?;
        let data = query_json(
            &tx,
            "SELECT json_object('workspace_id',w.id,'name',w.name,'mode',COALESCE(a.mode,'none')) FROM workspaces w LEFT JOIN agent_access a ON a.workspace_id=w.id ORDER BY w.name",
            [],
        )?;
        Ok(json!({"ok":true,"revision":revision,"data":data}))
    }
    /// Trusted local UI/CLI only. This is deliberately not an agent domain command.
    pub fn set_agent_access(&self, expected: i64, grants: Vec<AgentGrant>) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: i64 = tx.query_row(
            "SELECT revision FROM agent_access_state WHERE id=1",
            [],
            |r| r.get(0),
        )?;
        if current != expected {
            return Err(Error::Conflict(current));
        }
        if grants.len() > 1000 {
            return Err(Error::Validation("授权项目过多".into()));
        }
        let mut ids = BTreeSet::new();
        for g in &grants {
            crate::commands::exists(&tx, "workspaces", &g.workspace_id)?;
            if !["none", "read", "write"].contains(&g.mode.as_str()) || !ids.insert(&g.workspace_id)
            {
                return Err(Error::Validation("授权模式或项目重复".into()));
            }
        }
        tx.execute("DELETE FROM agent_access", [])?;
        for g in &grants {
            if g.mode != "none" {
                tx.execute(
                    "INSERT INTO agent_access VALUES(?,?)",
                    params![g.workspace_id, g.mode],
                )?;
            }
        }
        tx.execute(
            "UPDATE agent_access_state SET revision=revision+1 WHERE id=1",
            [],
        )?;
        record(
            &tx,
            &uuid::Uuid::new_v4().to_string(),
            "user",
            "agent_access",
            "set_agent_access",
            "{}",
            None,
            json!({"grants":grants}),
            current + 1,
        )?;
        tx.commit()?;
        self.agent_access()
    }
    pub fn agent_execute(
        &self,
        command: DomainCommand,
        policy: &AgentPolicy,
        actor: &str,
    ) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        authorize(&tx, policy, &command.action)?;
        let result = self.execute_in(&tx, command, actor, true)?;
        tx.commit()?;
        Ok(result)
    }
    pub fn apply_agent_batch(
        &self,
        batch: AgentBatch,
        policy: &AgentPolicy,
        actor: &str,
    ) -> Result<Value> {
        validate_command_id(&batch.command_id)?;
        if !policy.allow_write {
            return Err(denied(true));
        }
        if batch.commands.is_empty()
            || batch.commands.len() > 50
            || serde_json::to_vec(&batch)?.len() > 4_000_000
        {
            return Err(Error::Validation("批量操作需要 1–50 条且小于 4 MB".into()));
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Grant revocation also applies to replay: never return cached private results
        // without rechecking all scopes recorded for the committed batch.
        let request = json!({"commands":batch.commands}).to_string();
        if let Some(result) = replay(&tx, &batch.command_id, &request, actor)? {
            let seq = result["change_seq"].as_i64().unwrap_or(0);
            let scopes: Vec<String> = tx
                .prepare("SELECT workspace_id FROM operation_workspaces WHERE seq=?")?
                .query_map([seq], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            if scopes.is_empty() {
                return Err(denied(false));
            }
            for s in scopes {
                require_workspace(&tx, policy, &s, false)?;
            }
            return Ok(result);
        }
        let before = crate::history::capture(&tx)?;
        let committed_seq: i64 =
            tx.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
                r.get(0)
            })?;
        let mut values = BTreeMap::<String, Value>::new();
        let mut results = Vec::new();
        for (step_index, item) in batch.commands.into_iter().enumerate() {
            let annotate = |source| Error::BatchStep {
                step_key: item.key.clone(),
                step_index,
                source: Box::new(source),
            };
            if item.key.is_empty()
                || item.key.len() > 64
                || !item
                    .key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_')
                || values.contains_key(&item.key)
            {
                return Err(annotate(Error::Validation(
                    "批量 key 必须唯一，且仅含字母、数字、下划线".into(),
                )));
            }
            let mut action = item.action;
            resolve_aliases(&mut action, &values).map_err(annotate)?;
            let action: Action = serde_json::from_value(action)
                .map_err(|e| {
                    Error::Validation(format!("批量步骤 {} 的 action 参数无效：{e}", item.key))
                })
                .map_err(annotate)?;
            authorize(&tx, policy, &action).map_err(annotate)?;
            let result = self
                .execute_in(
                    &tx,
                    DomainCommand {
                        command_id: uuid::Uuid::new_v4().to_string(),
                        action,
                    },
                    actor,
                    false,
                )
                .map_err(annotate)?;
            let mut alias = result["data"].clone();
            if let Some(obj) = alias.as_object_mut() {
                obj.entry("revision").or_insert(result["revision"].clone());
            }
            values.insert(item.key.clone(), alias);
            results.push(json!({"key":item.key,"result":result}));
        }
        let data = json!({"results":results,"dry_run":batch.dry_run});
        if batch.dry_run {
            tx.rollback()?;
            return Ok(json!({"ok":true,"data":data,"change_seq":committed_seq,"committed":false}));
        }
        let result = record(
            &tx,
            &batch.command_id,
            actor,
            "batch",
            "apply_batch",
            &request,
            None,
            data,
            0,
        )?;
        crate::history::commit(&tx, &batch.command_id, "apply_batch", before)?;
        tx.commit()?;
        Ok(result)
    }
}
fn resolve_aliases(value: &mut Value, values: &BTreeMap<String, Value>) -> Result<()> {
    fn visit(
        value: &mut Value,
        values: &BTreeMap<String, Value>,
        is_reference: bool,
    ) -> Result<()> {
        if is_reference && let Some(s) = value.as_str().filter(|s| s.starts_with('$')) {
            let (key, field) = s[1..]
                .split_once('.')
                .ok_or_else(|| Error::Validation("批量引用格式为 $key.id".into()))?;
            if !["id", "board_id", "revision"].contains(&field) {
                return Err(Error::Validation(
                    "批量引用字段仅支持 id、board_id、revision".into(),
                ));
            }
            *value = values
                .get(key)
                .and_then(|v| v.get(field))
                .filter(|v| !v.is_null())
                .cloned()
                .ok_or_else(|| Error::Validation("批量引用尚未创建或字段不存在".into()))?;
        } else if let Some(object) = value.as_object_mut() {
            for (key, v) in object {
                visit(
                    v,
                    values,
                    key == "id"
                        || key.ends_with("_id")
                        || key.ends_with("_ids")
                        || key == "expected_revision",
                )?;
            }
        } else if let Some(array) = value.as_array_mut() {
            for v in array {
                visit(v, values, is_reference)?;
            }
        }
        Ok(())
    }
    visit(value, values, false)
}

pub(crate) fn operation_scopes(
    db: &Connection,
    entity: &str,
    kind: &str,
    before: Option<&Value>,
    after: &Value,
) -> Result<BTreeSet<String>> {
    // A batch has the scopes of its concrete child operations. Referenced
    // bibliography IDs are dependencies, not additional modified projects.
    if kind == "apply_batch" {
        let mut scopes = BTreeSet::new();
        if let Some(results) = after["results"].as_array() {
            for result in results {
                if let Some(seq) = result["result"]["change_seq"].as_i64() {
                    for scope in db
                        .prepare("SELECT workspace_id FROM operation_workspaces WHERE seq=?")?
                        .query_map([seq], |r| r.get::<_, String>(0))?
                    {
                        scopes.insert(scope?);
                    }
                }
            }
        }
        return Ok(scopes);
    }
    let mut ids = BTreeSet::from([entity.to_owned()]);
    fn collect(v: &Value, ids: &mut BTreeSet<String>) {
        match v {
            Value::Object(o) => {
                for (k, v) in o {
                    if [
                        "id",
                        "board_id",
                        "workspace_id",
                        "card_id",
                        "region_id",
                        "source_id",
                        "target_id",
                    ]
                    .contains(&k.as_str())
                        && let Some(s) = v.as_str()
                    {
                        ids.insert(s.into());
                    }
                    collect(v, ids);
                }
            }
            Value::Array(a) => {
                for v in a {
                    collect(v, ids);
                }
            }
            _ => (),
        }
    }
    collect(after, &mut ids);
    if let Some(v) = before {
        collect(v, &mut ids);
    }
    let mut scopes = BTreeSet::new();
    let has_projects: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='workspace_reference_selection')",
        [],
        |r| r.get(0),
    )?;
    for id in ids {
        let sql = "SELECT id FROM workspaces WHERE id=?1 UNION SELECT workspace_id FROM boards WHERE id=?1 UNION SELECT b.workspace_id FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?1 UNION SELECT b.workspace_id FROM regions r JOIN boards b ON b.id=r.board_id WHERE r.id=?1 UNION SELECT b.workspace_id FROM edges e JOIN boards b ON b.id=e.board_id WHERE e.id=?1";
        for s in db
            .prepare(sql)?
            .query_map([&id], |r| r.get::<_, String>(0))?
        {
            scopes.insert(s?);
        }
    }
    if has_projects && ["put_reference", "patch_reference", "delete_reference"].contains(&kind) {
        scopes.extend(reference_workspaces(db, entity)?);
    }
    Ok(scopes)
}
pub(crate) fn backfill_operation_scopes(db: &Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT seq,entity_id,before_json,after_json,kind FROM operations ORDER BY seq")?
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (seq, id, before, after, kind) in rows {
        let before: Option<Value> = before.map(|v| serde_json::from_str(&v)).transpose()?;
        let after = serde_json::from_str(&after)?;
        for scope in operation_scopes(db, &id, &kind, before.as_ref(), &after)? {
            db.execute(
                "INSERT OR IGNORE INTO operation_workspaces VALUES(?,?)",
                params![seq, scope],
            )?;
        }
    }
    Ok(())
}

/// One-time upgrade repair. Preserve previous scopes when an object has been
/// deleted, and retain historical owners for global bibliography mutations.
pub(crate) fn repair_operation_scopes(db: &Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT seq,entity_id,kind,before_json,after_json FROM operations ORDER BY seq")?
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (seq, entity, kind, before, after) in rows {
        let before: Option<Value> = before.map(|v| serde_json::from_str(&v)).transpose()?;
        let after: Value = serde_json::from_str(&after)?;
        let mut scopes = operation_scopes(db, &entity, &kind, before.as_ref(), &after)?;
        if scopes.is_empty()
            || ["put_reference", "patch_reference", "delete_reference"].contains(&kind.as_str())
        {
            for scope in db
                .prepare("SELECT workspace_id FROM operation_workspaces WHERE seq=?")?
                .query_map([seq], |r| r.get::<_, String>(0))?
            {
                scopes.insert(scope?);
            }
        }
        db.execute("DELETE FROM operation_workspaces WHERE seq=?", [seq])?;
        for scope in scopes {
            db.execute(
                "INSERT INTO operation_workspaces VALUES(?,?)",
                params![seq, scope],
            )?;
        }
    }
    Ok(())
}
