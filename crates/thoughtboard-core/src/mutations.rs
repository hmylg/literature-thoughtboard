//! Commands shared by the desktop and scoped agent transactions.
use crate::commands::{exists, name, revision};
use crate::store::{read_card, sync_asset_usages, text_content, validate_content};
use crate::{Action, CardPatch, Error, Result};
use kurbo::{Affine, Shape};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
#[path = "card_placement.rs"]
mod card_placement;
#[path = "card_text_edit.rs"]
mod card_text_edit;

pub(crate) fn project_reference(db: &Connection, board: &str, reference: &str) -> Result<()> {
    if db.execute("INSERT OR IGNORE INTO workspace_reference_selection(workspace_id,reference_id) SELECT workspace_id,?2 FROM boards WHERE id=?1", params![board,reference])? > 0 {
        db.execute("UPDATE workspaces SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=(SELECT workspace_id FROM boards WHERE id=?)", [board])?;
    }
    Ok(())
}
pub(crate) fn update_card(
    db: &Connection,
    id: &str,
    expected: i64,
    p: CardPatch,
    actor: &str,
) -> Result<Value> {
    revision(db, "cards", id, expected)?;
    let mut card = read_card(db, id)?;
    if let Some(title) = p.title {
        name(&title)?;
        card.title = title;
        card.title_content_json = None;
    }
    if let Some(content) = p.title_content_json {
        let children = content["root"]["children"]
            .as_array()
            .ok_or_else(|| Error::Validation("标题格式无效".into()))?;
        if children.len() != 1
            || children[0]["type"] != "paragraph"
            || children[0]["children"]
                .as_array()
                .is_none_or(|c| c.iter().any(|n| n["type"] != "text"))
        {
            return Err(Error::Validation("标题仅允许一段带格式的文字".into()));
        }
        validate_content(db, &content)?;
        let title = children[0]["children"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|n| n["text"].as_str())
            .collect::<String>();
        name(&title)?;
        if title.contains(['\n', '\r']) {
            return Err(Error::Validation("标题不能包含换行".into()));
        }
        card.title = title;
        card.title_content_json = Some(content);
    }
    if let Some(content) = p.content_json {
        card.plain_text = validate_content(db, &content)?;
        card.content_json = content;
    }
    card.x = p.x.unwrap_or(card.x);
    card.y = p.y.unwrap_or(card.y);
    card.width = p.width.unwrap_or(card.width);
    card.height = p.height.unwrap_or(card.height);
    card.title_font_size = p.title_font_size.unwrap_or(card.title_font_size);
    if ![card.x, card.y, card.width, card.height]
        .iter()
        .all(|v| v.is_finite() && v.abs() < 1e7)
        || card.width < 200.
        || card.height < 140.
    {
        return Err(Error::Validation("卡片位置或尺寸无效".into()));
    }
    if !card.title_font_size.is_finite() || !(12. ..=40.).contains(&card.title_font_size) {
        return Err(Error::Validation("标题字号需为 12–40".into()));
    }
    card.revision += 1;
    db.execute("UPDATE cards SET title=?,title_content_json=?,content_json=?,plain_text=?,x=?,y=?,width=?,height=?,title_font_size=?,revision=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",params![card.title,card.title_content_json.as_ref().map(Value::to_string),card.content_json.to_string(),card.plain_text,card.x,card.y,card.width,card.height,card.title_font_size,card.revision,actor,id])?;
    sync_asset_usages(db, &card)?;
    Ok(serde_json::to_value(card)?)
}

pub(crate) fn execute(
    db: &Connection,
    action: Action,
    actor: &str,
) -> Result<(String, Option<Value>, Value, i64)> {
    match action {
        Action::EditCardText {
            id,
            expected_revision,
            edits,
        } => {
            revision(db, "cards", &id, expected_revision)?;
            let before = serde_json::to_value(read_card(db, &id)?)?;
            let mut content = before["content_json"].clone();
            card_text_edit::edit(&mut content, edits)?;
            let after = update_card(
                db,
                &id,
                expected_revision,
                CardPatch {
                    content_json: Some(content),
                    ..Default::default()
                },
                actor,
            )?;
            Ok((id, Some(before), after, expected_revision + 1))
        }
        Action::UpdateCard {
            id,
            expected_revision,
            patch,
        } => {
            let before = serde_json::to_value(read_card(db, &id)?)?;
            let after = update_card(db, &id, expected_revision, patch, actor)?;
            Ok((id, Some(before), after, expected_revision + 1))
        }
        Action::CreateRichCard {
            board_id,
            title,
            content_json,
            plain_text,
            reference_ids,
            x,
            y,
            near_region_id,
            placement_view,
            width,
            height,
        } => {
            name(&title)?;
            exists(db, "boards", &board_id)?;
            if content_json.is_some() && plain_text.is_some() {
                return Err(Error::Validation("正文请选择结构化内容或纯文本之一".into()));
            }
            if reference_ids.len() > 500 {
                return Err(Error::Validation("单卡文献关联过多".into()));
            }
            let (x, y) = card_placement::position(
                db,
                &board_id,
                (x, y),
                near_region_id.as_deref(),
                placement_view,
                width.unwrap_or(320.),
                height.unwrap_or(260.),
            )?;
            let id = uuid::Uuid::new_v4().to_string();
            db.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height,updated_by) VALUES(?,?,?,?,'',0,0,320,260,?)",params![id,board_id,title,text_content("").to_string(),actor])?;
            let after = update_card(
                db,
                &id,
                1,
                CardPatch {
                    content_json: Some(
                        content_json
                            .unwrap_or_else(|| text_content(plain_text.as_deref().unwrap_or(""))),
                    ),
                    x: Some(x),
                    y: Some(y),
                    width,
                    height,
                    ..Default::default()
                },
                actor,
            )?;
            for reference in reference_ids {
                exists(db, "bibliography", &reference)?;
                db.execute(
                    "INSERT OR IGNORE INTO card_references(card_id,reference_id) VALUES(?,?)",
                    params![id, reference],
                )?;
                project_reference(db, &board_id, &reference)?;
            }
            Ok((id, None, after, 2))
        }
        Action::EditRegionGeometry {
            id,
            expected_revision,
            path,
        } => set_path(db, id, expected_revision, path),
        Action::ResizeRegion {
            id,
            expected_revision,
            x,
            y,
            width,
            height,
        } => {
            revision(db, "regions", &id, expected_revision)?;
            if ![x, y, width, height]
                .iter()
                .all(|v| v.is_finite() && v.abs() < 1e7)
                || width < 12.
                || height < 12.
            {
                return Err(Error::Validation("区域位置或尺寸无效，最小为 12".into()));
            }
            let path: String =
                db.query_row("SELECT path FROM regions WHERE id=?", [&id], |r| r.get(0))?;
            let mut shape = crate::geometry::parse(&path)?;
            let b = shape.bounding_box();
            if b.width() < 0.001 || b.height() < 0.001 {
                return Err(Error::Validation("请先绘制区域轮廓".into()));
            }
            let sx = width / b.width();
            let sy = height / b.height();
            shape.apply_affine(Affine::new([sx, 0., 0., sy, x - b.x0 * sx, y - b.y0 * sy]));
            set_path(db, id, expected_revision, shape.to_svg())
        }
        Action::SetWorkspaceReference {
            workspace_id,
            expected_revision,
            reference_id,
            included,
        } => {
            revision(db, "workspaces", &workspace_id, expected_revision)?;
            exists(db, "bibliography", &reference_id)?;
            if included {
                db.execute(
                    "INSERT OR IGNORE INTO workspace_reference_selection VALUES(?,?)",
                    params![workspace_id, reference_id],
                )?;
            } else {
                db.execute("DELETE FROM workspace_reference_selection WHERE workspace_id=? AND reference_id=?",params![workspace_id,reference_id])?;
            }
            db.execute(
                "UPDATE workspaces SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                [&workspace_id],
            )?;
            Ok((
                workspace_id.clone(),
                None,
                json!({"workspace_id":workspace_id,"reference_id":reference_id,"included":included}),
                expected_revision + 1,
            ))
        }
        Action::LinkCardReference {
            card_id,
            expected_revision,
            reference_id,
            linked,
            role,
            note,
        } => {
            revision(db, "cards", &card_id, expected_revision)?;
            exists(db, "bibliography", &reference_id)?;
            if role
                .as_ref()
                .and_then(Option::as_ref)
                .is_some_and(|r| r.len() > 100)
                || note
                    .as_ref()
                    .and_then(Option::as_ref)
                    .is_some_and(|n| n.len() > 100_000)
            {
                return Err(Error::Validation("引用角色或备注过长".into()));
            }
            if linked {
                let update_role = role.is_some();
                let update_note = note.is_some();
                db.execute("INSERT INTO card_references(card_id,reference_id,role,note) VALUES(?,?,?,?) ON CONFLICT(card_id,reference_id) DO UPDATE SET role=CASE WHEN ?5 THEN excluded.role ELSE card_references.role END,note=CASE WHEN ?6 THEN excluded.note ELSE card_references.note END",params![card_id,reference_id,role.flatten(),note.flatten().unwrap_or_default(),update_role,update_note])?;
                project_reference(db, &read_card(db, &card_id)?.board_id, &reference_id)?;
            } else {
                db.execute(
                    "DELETE FROM card_references WHERE card_id=? AND reference_id=?",
                    params![card_id, reference_id],
                )?;
            }
            db.execute("UPDATE cards SET revision=revision+1,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",params![actor,card_id])?;
            Ok((
                card_id.clone(),
                None,
                json!({"card_id":card_id,"reference_id":reference_id,"linked":linked}),
                expected_revision + 1,
            ))
        }
        _ => Err(Error::Validation("不支持的操作".into())),
    }
}
fn set_path(
    db: &Connection,
    id: String,
    expected: i64,
    path: String,
) -> Result<(String, Option<Value>, Value, i64)> {
    revision(db, "regions", &id, expected)?;
    crate::geometry::validate_connected(&path)?;
    db.execute(
        "UPDATE regions SET path=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        params![path, id],
    )?;
    Ok((id.clone(), None, json!({"id":id,"path":path}), expected + 1))
}

pub(crate) fn put_reference(
    db: &Connection,
    id: Option<String>,
    expected_revision: Option<i64>,
    reference: Box<crate::ReferenceInput>,
    include_board_id: Option<String>,
) -> Result<(String, Option<Value>, Value, i64)> {
    reference.validate()?;
    let (id, before, rev) = if let Some(id) = id {
        revision(
            db,
            "bibliography",
            &id,
            expected_revision
                .ok_or_else(|| Error::Validation("更新需要 expected_revision".into()))?,
        )?;
        let before = crate::commands::one(
            db,
            &format!("{} WHERE id=?", crate::references::REFERENCE_SELECT),
            &id,
        )?;
        let rev = before["revision"].as_i64().unwrap() + 1;
        (id, Some(before), rev)
    } else {
        if expected_revision.is_some() {
            return Err(Error::Validation("新文献不能指定版本".into()));
        }
        (uuid::Uuid::new_v4().to_string(), None, 1)
    };
    db.execute("INSERT INTO bibliography(id,title,authors_json,year,doi,raw_citation,metadata_status,metadata_source,publication_date,venue,url,notes,tags_json,parse_confidence,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,authors_json=excluded.authors_json,year=excluded.year,doi=excluded.doi,raw_citation=excluded.raw_citation,metadata_status=excluded.metadata_status,metadata_source=excluded.metadata_source,publication_date=excluded.publication_date,venue=excluded.venue,url=excluded.url,notes=excluded.notes,tags_json=excluded.tags_json,parse_confidence=excluded.parse_confidence,revision=excluded.revision,updated_at=CURRENT_TIMESTAMP",params![id,reference.title.trim(),serde_json::to_string(&reference.authors)?,reference.year,reference.doi,reference.raw_citation,reference.metadata_status,reference.metadata_source,reference.publication_date,reference.venue,reference.url,reference.notes,serde_json::to_string(&reference.tags)?,reference.parse_confidence,rev])?;
    let after = crate::commands::one(
        db,
        &format!("{} WHERE id=?", crate::references::REFERENCE_SELECT),
        &id,
    )?;
    if let Some(board_id) = include_board_id {
        exists(db, "boards", &board_id)?;
        crate::mutations::project_reference(db, &board_id, &id)?;
        db.execute(
            "UPDATE boards SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            [board_id],
        )?;
    }
    Ok((id, before, after, rev))
}
