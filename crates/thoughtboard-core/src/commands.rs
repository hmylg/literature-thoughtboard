//! Domain mutations shared by the native bridge, CLI and MCP tools.
use crate::store::{query_json, read_card, record, replay, validate_command_id};
use crate::{Error, ReferenceInput, Result, Store, text_content};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DomainCommand {
    pub command_id: String,
    pub action: Action,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SourceAnnotation {
    pub reference_id: String,
    pub role: Option<String>,
    pub note: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    UpdateCard {
        id: String,
        expected_revision: i64,
        patch: crate::CardPatch,
    },
    EditCardText {
        id: String,
        expected_revision: i64,
        #[schemars(length(min = 1, max = 50))]
        edits: Vec<crate::CardTextEdit>,
    },
    CreateRichCard {
        board_id: String,
        title: String,
        #[serde(default)]
        content_json: Option<Value>,
        #[serde(default)]
        plain_text: Option<String>,
        #[serde(default)]
        reference_ids: Vec<String>,
        #[serde(default)]
        x: Option<f64>,
        #[serde(default)]
        y: Option<f64>,
        #[serde(default)]
        near_region_id: Option<String>,
        /// Visible left, top, width, height in board coordinates for toolbar placement.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        placement_view: Option<[f64; 4]>,
        #[serde(default)]
        width: Option<f64>,
        #[serde(default)]
        height: Option<f64>,
    },
    EditRegionGeometry {
        id: String,
        expected_revision: i64,
        path: String,
    },
    ResizeRegion {
        id: String,
        expected_revision: i64,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    SetWorkspaceReference {
        workspace_id: String,
        expected_revision: i64,
        reference_id: String,
        included: bool,
    },
    LinkCardReference {
        card_id: String,
        expected_revision: i64,
        reference_id: String,
        linked: bool,
        #[serde(
            default,
            deserialize_with = "crate::deserialize_nullable",
            skip_serializing_if = "Option::is_none"
        )]
        role: Option<Option<String>>,
        #[serde(
            default,
            deserialize_with = "crate::deserialize_nullable",
            skip_serializing_if = "Option::is_none"
        )]
        note: Option<Option<String>>,
    },
    CreateWorkspace {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        first_board_name: Option<String>,
    },
    CreateBoard {
        workspace_id: String,
        name: String,
    },
    RenameWorkspace {
        id: String,
        expected_revision: i64,
        name: String,
    },
    RenameBoard {
        id: String,
        expected_revision: i64,
        name: String,
    },
    CreateCard {
        board_id: String,
        title: String,
        x: f64,
        y: f64,
    },
    DeleteCard {
        id: String,
        expected_revision: i64,
        expected_change_seq: i64,
    },
    PutReference {
        id: Option<String>,
        expected_revision: Option<i64>,
        reference: Box<ReferenceInput>,
        #[serde(default)]
        include_board_id: Option<String>,
    },
    PatchReference {
        id: String,
        expected_revision: i64,
        patch: Value,
    },
    DeleteReference {
        id: String,
        expected_revision: i64,
        expected_change_seq: i64,
    },
    SetCardReferences {
        card_id: String,
        expected_revision: i64,
        reference_ids: Vec<String>,
        /// Omitted entries retain the existing role, note and source locator.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        annotations: Vec<SourceAnnotation>,
    },
    SetBoardReference {
        board_id: String,
        expected_revision: i64,
        reference_id: String,
        included: bool,
    },
    CreateRegion {
        board_id: String,
        name: String,
        #[serde(default)]
        path: String,
    },
    StyleRegion {
        id: String,
        expected_revision: i64,
        name: String,
        description: String,
        color: String,
        fill_visible: bool,
        fill_opacity: f64,
        border_visible: bool,
        label_visible: bool,
        #[serde(default = "default_font_size")]
        label_font_size: f64,
    },
    StyleCardTitle {
        id: String,
        expected_revision: i64,
        title: String,
        title_font_size: f64,
    },
    SetRegionMembers {
        id: String,
        expected_revision: i64,
        include_ids: Vec<String>,
        exclude_ids: Vec<String>,
    },
    MoveRegion {
        id: String,
        expected_revision: i64,
        dx: f64,
        dy: f64,
        members: Vec<MemberRevision>,
    },
    DeleteRegion {
        id: String,
        expected_revision: i64,
    },
    CopyRegion {
        id: String,
        expected_revision: i64,
        expected_change_seq: i64,
        target_board_id: String,
        dx: f64,
        dy: f64,
    },
    PutEdge {
        id: Option<String>,
        expected_revision: Option<i64>,
        board_id: String,
        source_id: String,
        target_id: String,
        bullets: Vec<String>,
        detail: String,
        directed: bool,
        #[serde(default)]
        source_arrow: Option<bool>,
        #[serde(default)]
        source_side: Option<String>,
        #[serde(default)]
        target_side: Option<String>,
        label_visible: bool,
    },
    DeleteEdge {
        id: String,
        expected_revision: i64,
    },
    Undo {
        expected_history_version: i64,
    },
    Redo {
        expected_history_version: i64,
    },
    SetPreferences {
        expected_revision: i64,
        preferences: Preferences,
    },
}
pub fn default_font_size() -> f64 {
    16.
}
fn default_columns() -> String {
    "auto".into()
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MemberRevision {
    pub id: String,
    pub revision: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Preferences {
    pub sidebar_width: f64,
    pub sidebar_open: bool,
    pub active_board: Option<String>,
    pub brush_radius: f64,
    #[serde(default = "default_columns")]
    pub library_columns: String,
}
pub(crate) fn name(value: &str) -> Result<()> {
    if value.trim().is_empty() || value.len() > 1000 {
        return Err(Error::Validation("名称不能为空且不得超过 1000 字节".into()));
    }
    Ok(())
}
pub(crate) fn revision(db: &Connection, table: &str, id: &str, expected: i64) -> Result<()> {
    // Table names only come from literals in this module, never from input.
    let actual = db
        .query_row(
            &format!("SELECT revision FROM {table} WHERE id=?"),
            [id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .ok_or_else(|| Error::NotFound(id.into()))?;
    if actual != expected {
        return Err(Error::Conflict(actual));
    }
    Ok(())
}
pub(crate) fn exists(db: &Connection, table: &str, id: &str) -> Result<()> {
    if !db.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=?)"),
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::NotFound(id.into()));
    }
    Ok(())
}
fn check_seq(db: &Connection, expected: i64) -> Result<()> {
    let seq: i64 = db.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
        r.get(0)
    })?;
    if seq != expected {
        return Err(Error::Validation(
            "资料库已变化，请刷新后重新核对删除影响".into(),
        ));
    }
    Ok(())
}
pub(crate) fn one(db: &Connection, sql: &str, id: &str) -> Result<Value> {
    let rows = query_json(db, sql, [id])?;
    rows[0]
        .as_object()
        .map(|_| rows[0].clone())
        .ok_or_else(|| Error::NotFound(id.into()))
}
impl Store {
    pub fn execute(&self, command: DomainCommand, actor: &str) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = self.execute_in(&tx, command, actor, true)?;
        tx.commit()?;
        Ok(result)
    }
    pub(crate) fn execute_in(
        &self,
        tx: &Connection,
        command: DomainCommand,
        actor: &str,
        retain_history: bool,
    ) -> Result<Value> {
        validate_command_id(&command.command_id)?;
        let request = serde_json::to_string(&command)?;
        if let Some(result) = replay(tx, &command.command_id, &request, actor)? {
            return Ok(result);
        }
        let kind = serde_json::to_value(&command.action)?["kind"]
            .as_str()
            .unwrap()
            .to_owned();
        if let Action::Undo {
            expected_history_version,
        }
        | Action::Redo {
            expected_history_version,
        } = command.action
        {
            let status =
                crate::history::apply(tx, expected_history_version, kind == "redo", actor)?;
            let result = record(
                tx,
                &command.command_id,
                actor,
                "history",
                &kind,
                &request,
                None,
                status,
                0,
            )?;
            return Ok(result);
        }
        let single_card = match &command.action {
            Action::UpdateCard { id, .. } | Action::EditCardText { id, .. } => Some(id.as_str()),
            Action::CreateCard { .. } => Some(""),
            // The common "note from this paper" case touches one card and its
            // links. A paper outside this project also changes its selection
            // and revision, so keep the full transaction history in that case.
            Action::CreateRichCard{board_id,reference_ids,..} if reference_ids.is_empty() || (
                  reference_ids.len()==1&&tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workspace_reference_selection w JOIN boards b ON b.workspace_id=w.workspace_id WHERE b.id=? AND w.reference_id=?)",
                    params![board_id,reference_ids[0]],|r|r.get::<_,bool>(0))?
                )=>Some(""),
            _ => None,
        };
        let history_before = if !retain_history || kind == "set_preferences" {
            None
        } else {
            Some((
                crate::history::capture_scope(tx, single_card)?,
                single_card.is_some(),
            ))
        };
        let (entity, before, after, rev) = match command.action {
            Action::CreateWorkspace {
                name: title,
                first_board_name,
            } => {
                let board_name = first_board_name.as_deref().unwrap_or("我的画板");
                name(board_name)?;
                name(&title)?;
                let id = uuid::Uuid::new_v4().to_string();
                let board = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO workspaces(id,name) VALUES(?,?)",
                    params![id, title.trim()],
                )?;
                tx.execute(
                    "INSERT INTO boards(id,workspace_id,name) VALUES(?,?,?)",
                    params![board, id, board_name.trim()],
                )?;
                (
                    id.clone(),
                    None,
                    json!({"id":id,"name":title.trim(),"board_id":board,"revision":1}),
                    1,
                )
            }
            Action::CreateBoard {
                workspace_id,
                name: title,
            } => {
                name(&title)?;
                exists(tx, "workspaces", &workspace_id)?;
                let id = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO boards(id,workspace_id,name) VALUES(?,?,?)",
                    params![id, workspace_id, title.trim()],
                )?;
                (
                    id.clone(),
                    None,
                    json!({"id":id,"workspace_id":workspace_id,"name":title.trim(),"revision":1}),
                    1,
                )
            }
            Action::RenameWorkspace {
                id,
                expected_revision,
                name: title,
            }
            | Action::RenameBoard {
                id,
                expected_revision,
                name: title,
            } => {
                let table = if kind == "rename_workspace" {
                    "workspaces"
                } else {
                    "boards"
                };
                name(&title)?;
                revision(tx, table, &id, expected_revision)?;
                let before = one(
                    tx,
                    &format!(
                        "SELECT json_object('id',id,'name',name,'revision',revision) FROM {table} WHERE id=?"
                    ),
                    &id,
                )?;
                tx.execute(&format!("UPDATE {table} SET name=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?"),params![title.trim(),id])?;
                (
                    id.clone(),
                    Some(before),
                    json!({"id":id,"name":title.trim(),"revision":expected_revision+1}),
                    expected_revision + 1,
                )
            }
            Action::CreateCard {
                board_id,
                title,
                x,
                y,
            } => {
                name(&title)?;
                exists(tx, "boards", &board_id)?;
                if ![x, y].iter().all(|n| n.is_finite() && n.abs() < 1e7) {
                    return Err(Error::Validation("位置无效".into()));
                }
                let id = uuid::Uuid::new_v4().to_string();
                tx.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height,updated_by) VALUES(?,?,?,?,'',?,?,320,260,?)",params![id,board_id,title.trim(),text_content("").to_string(),x,y,actor])?;
                (
                    id.clone(),
                    None,
                    serde_json::to_value(read_card(tx, &id)?)?,
                    1,
                )
            }
            Action::DeleteCard {
                id,
                expected_revision,
                expected_change_seq,
            } => {
                revision(tx, "cards", &id, expected_revision)?;
                check_seq(tx, expected_change_seq)?;
                let card = read_card(tx, &id)?;
                let links = query_json(
                    tx,
                    "SELECT json_object('reference_id',reference_id,'source_locator_id',source_locator_id,'role',role,'note',note) FROM card_references WHERE card_id=?",
                    [&id],
                )?;
                let members = query_json(
                    tx,
                    "SELECT json_object('region_id',region_id,'board_id',board_id,'source',source) FROM region_memberships WHERE card_id=?",
                    [&id],
                )?;
                let edges = query_json(
                    tx,
                    "SELECT json_object('id',id,'board_id',board_id,'source_id',source_id,'target_id',target_id,'bullets',json(bullets_json),'detail',detail,'directed',directed,'revision',revision) FROM edges WHERE source_id=? OR target_id=?",
                    params![id, id],
                )?;
                for table in ["card_references", "region_memberships", "asset_usages"] {
                    tx.execute(&format!("DELETE FROM {table} WHERE card_id=?"), [&id])?;
                }
                tx.execute(
                    "DELETE FROM edges WHERE source_id=? OR target_id=?",
                    params![id, id],
                )?;
                tx.execute("DELETE FROM cards WHERE id=?", [&id])?;
                (
                    id.clone(),
                    Some(json!({"card":card,"links":links,"memberships":members,"edges":edges})),
                    json!({"id":id,"deleted":true}),
                    expected_revision + 1,
                )
            }
            Action::PutReference {
                id,
                expected_revision,
                reference,
                include_board_id,
            } => crate::mutations::put_reference(
                tx,
                id,
                expected_revision,
                reference,
                include_board_id,
            )?,
            Action::PatchReference {
                id,
                expected_revision,
                patch,
            } => {
                revision(tx, "bibliography", &id, expected_revision)?;
                let mut current = one(
                    tx,
                    &format!("{} WHERE id=?", crate::references::REFERENCE_SELECT),
                    &id,
                )?;
                let fields = current.as_object_mut().unwrap();
                fields.remove("id");
                fields.remove("revision");
                if fields.get("doi").is_some_and(Value::is_null) {
                    fields.insert("doi".into(), json!(""));
                }
                let patch = patch
                    .as_object()
                    .ok_or_else(|| Error::Validation("文献 patch 必须为对象".into()))?;
                fields.extend(patch.clone());
                crate::mutations::put_reference(
                    tx,
                    Some(id),
                    Some(expected_revision),
                    Box::new(serde_json::from_value(current)?),
                    None,
                )?
            }
            Action::DeleteReference {
                id,
                expected_revision,
                expected_change_seq,
            } => {
                revision(tx, "bibliography", &id, expected_revision)?;
                check_seq(tx, expected_change_seq)?;
                let reference = one(
                    tx,
                    &format!("{} WHERE id=?", crate::references::REFERENCE_SELECT),
                    &id,
                )?;
                let links = query_json(
                    tx,
                    "SELECT json_object('card_id',card_id,'source_locator_id',source_locator_id,'role',role,'note',note) FROM card_references WHERE reference_id=?",
                    [&id],
                )?;
                let boards = query_json(
                    tx,
                    "SELECT json_object('board_id',board_id) FROM board_reference_selection WHERE reference_id=?",
                    [&id],
                )?;
                tx.execute("UPDATE cards SET revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id IN (SELECT card_id FROM card_references WHERE reference_id=?)",params![actor,id])?;
                tx.execute("DELETE FROM card_references WHERE reference_id=?", [&id])?;
                tx.execute(
                    "DELETE FROM board_reference_selection WHERE reference_id=?",
                    [&id],
                )?;
                tx.execute(
                    "DELETE FROM workspace_reference_selection WHERE reference_id=?",
                    [&id],
                )?;
                tx.execute("DELETE FROM bibliography WHERE id=?", [&id])?;
                (
                    id.clone(),
                    Some(json!({"reference":reference,"links":links,"boards":boards})),
                    json!({"id":id,"deleted":true}),
                    expected_revision + 1,
                )
            }
            Action::SetCardReferences {
                card_id,
                expected_revision,
                reference_ids,
                annotations,
            } => {
                revision(tx, "cards", &card_id, expected_revision)?;
                let mut fields = std::collections::BTreeSet::new();
                if annotations.len() > 500
                    || annotations.iter().any(|a| {
                        !reference_ids.contains(&a.reference_id)
                            || !fields.insert(&a.reference_id)
                            || a.role.as_ref().is_some_and(|v| v.len() > 100)
                            || a.note.len() > 100_000
                    })
                {
                    return Err(Error::Validation(
                        "出处必须关联到本卡，且用途不超过 100 字节、备注不超过 100000 字节".into(),
                    ));
                }
                if reference_ids.len() > 500 {
                    return Err(Error::Validation("单卡文献关联过多".into()));
                }
                let before = query_json(
                    tx,
                    "SELECT json_object('reference_id',reference_id,'source_locator_id',source_locator_id,'role',role,'note',note) FROM card_references WHERE card_id=?",
                    [&card_id],
                )?;
                for id in &reference_ids {
                    exists(tx, "bibliography", id)?;
                }
                for link in before.as_array().unwrap() {
                    let id = link["reference_id"].as_str().unwrap();
                    if !reference_ids.iter().any(|r| r == id) {
                        tx.execute(
                            "DELETE FROM card_references WHERE card_id=? AND reference_id=?",
                            params![card_id, id],
                        )?;
                    }
                }
                let card = read_card(tx, &card_id)?;
                for id in &reference_ids {
                    crate::mutations::project_reference(tx, &card.board_id, id)?;
                    tx.execute(
                        "INSERT OR IGNORE INTO card_references(card_id,reference_id) VALUES(?,?)",
                        params![card_id, id],
                    )?;
                }
                for a in annotations {
                    tx.execute("UPDATE card_references SET role=?,note=? WHERE card_id=? AND reference_id=?",params![a.role,a.note,card_id,a.reference_id])?;
                }
                tx.execute("UPDATE cards SET revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=?",params![actor,card_id])?;
                let after = query_json(
                    tx,
                    "SELECT json_object('reference_id',reference_id,'source_locator_id',source_locator_id,'role',role,'note',note) FROM card_references WHERE card_id=?",
                    [&card_id],
                )?;
                (
                    card_id.clone(),
                    Some(json!({"card":card,"links":before})),
                    json!({"card":read_card(tx,&card_id)?,"links":after}),
                    expected_revision + 1,
                )
            }
            Action::SetBoardReference {
                board_id,
                expected_revision,
                reference_id,
                included,
            } => {
                revision(tx, "boards", &board_id, expected_revision)?;
                exists(tx, "bibliography", &reference_id)?;
                let workspace: String = tx.query_row(
                    "SELECT workspace_id FROM boards WHERE id=?",
                    [&board_id],
                    |r| r.get(0),
                )?;
                if included {
                    crate::mutations::project_reference(tx, &board_id, &reference_id)?;
                } else {
                    tx.execute("DELETE FROM workspace_reference_selection WHERE workspace_id=? AND reference_id=?",params![workspace,reference_id])?;
                }
                tx.execute(
                    "UPDATE boards SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                    [&board_id],
                )?;
                tx.execute("UPDATE workspaces SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",[workspace])?;
                (
                    board_id.clone(),
                    None,
                    json!({"board_id":board_id,"reference_id":reference_id,"included":included}),
                    expected_revision + 1,
                )
            }
            Action::CreateRegion {
                board_id,
                name: title,
                path,
            } => {
                name(&title)?;
                crate::geometry::validate_connected(&path)?;
                exists(tx, "boards", &board_id)?;
                let id = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO regions(id,board_id,name,path) VALUES(?,?,?,?)",
                    params![id, board_id, title.trim(), path],
                )?;
                (
                    id.clone(),
                    None,
                    json!({"id":id,"board_id":board_id,"name":title.trim(),"path":path,"revision":1}),
                    1,
                )
            }
            Action::StyleRegion {
                id,
                expected_revision,
                name: title,
                description,
                color,
                fill_visible,
                fill_opacity,
                border_visible,
                label_visible,
                label_font_size,
            } => {
                name(&title)?;
                revision(tx, "regions", &id, expected_revision)?;
                if color.len() != 7
                    || !color.starts_with('#')
                    || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
                    || !fill_opacity.is_finite()
                    || !(0. ..=1.).contains(&fill_opacity)
                    || description.len() > 100_000
                    || !label_font_size.is_finite()
                    || !(12. ..=40.).contains(&label_font_size)
                {
                    return Err(Error::Validation("区域颜色、透明度或描述无效".into()));
                }
                let before = one(
                    tx,
                    "SELECT json_object('name',name,'description',description,'color',color,'fill_visible',fill_visible,'fill_opacity',fill_opacity,'border_visible',border_visible,'label_visible',label_visible) FROM regions WHERE id=?",
                    &id,
                )?;
                tx.execute("UPDATE regions SET name=?,description=?,color=?,fill_visible=?,fill_opacity=?,border_visible=?,label_visible=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",params![title.trim(),description,color,fill_visible,fill_opacity,border_visible,label_visible,id])?;
                tx.execute(
                    "UPDATE regions SET label_font_size=? WHERE id=?",
                    params![label_font_size, id],
                )?;
                (
                    id.clone(),
                    Some(before),
                    json!({"id":id,"name":title.trim(),"description":description,"color":color,"fill_visible":fill_visible,"fill_opacity":fill_opacity,"border_visible":border_visible,"label_visible":label_visible,"label_font_size":label_font_size}),
                    expected_revision + 1,
                )
            }
            Action::SetPreferences {
                expected_revision,
                preferences,
            } => {
                revision(tx, "preferences", "1", expected_revision)?;
                if !preferences.sidebar_width.is_finite()
                    || !(240. ..=1600.).contains(&preferences.sidebar_width)
                    || !preferences.brush_radius.is_finite()
                    || !(4. ..=200.).contains(&preferences.brush_radius)
                    || !["auto", "two"].contains(&preferences.library_columns.as_str())
                {
                    return Err(Error::Validation("界面设置超出范围".into()));
                }
                if let Some(id) = &preferences.active_board {
                    exists(tx, "boards", id)?;
                }
                let old: String =
                    tx.query_row("SELECT value_json FROM preferences WHERE id=1", [], |r| {
                        r.get(0)
                    })?;
                let after = serde_json::to_value(preferences)?;
                tx.execute(
                    "UPDATE preferences SET value_json=?,revision=revision+1 WHERE id=1",
                    [after.to_string()],
                )?;
                (
                    "preferences".into(),
                    Some(serde_json::from_str(&old)?),
                    after,
                    expected_revision + 1,
                )
            }
            action @ (Action::UpdateCard { .. }
            | Action::EditCardText { .. }
            | Action::CreateRichCard { .. }
            | Action::EditRegionGeometry { .. }
            | Action::ResizeRegion { .. }
            | Action::SetWorkspaceReference { .. }
            | Action::LinkCardReference { .. }) => crate::mutations::execute(tx, action, actor)?,
            action @ Action::CopyRegion { .. } => crate::copy::execute(self, tx, action, actor)?,
            action => crate::regions::execute(tx, action, actor)?,
        };
        let result = record(
            tx,
            &command.command_id,
            actor,
            &entity,
            &kind,
            &request,
            before,
            after,
            rev,
        )?;
        if let Some((before, scoped)) = history_before {
            crate::history::commit_scope(
                tx,
                &command.command_id,
                &kind,
                before,
                scoped.then_some(entity.as_str()),
            )?;
        }
        Ok(result)
    }
    pub fn preview_references(&self, text: &str) -> Result<Value> {
        crate::references::parse_references(text)
    }
}
