use crate::commands::{exists, name, revision};
use crate::{Action, Error, Result, Store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(crate) fn execute(
    db: &Connection,
    action: Action,
    actor: &str,
) -> Result<(String, Option<Value>, Value, i64)> {
    match action {
        Action::StyleCardTitle {
            id,
            expected_revision,
            title,
            title_font_size,
        } => {
            name(&title)?;
            if !title_font_size.is_finite() || !(12. ..=40.).contains(&title_font_size) {
                return Err(Error::Validation("标题字号需为 12–40".into()));
            }
            revision(db, "cards", &id, expected_revision)?;
            let before = crate::store::read_card(db, &id)?;
            db.execute("UPDATE cards SET title=?,title_font_size=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=?",params![title.trim(),title_font_size,actor,id])?;
            Ok((
                id.clone(),
                Some(json!(before)),
                json!(crate::store::read_card(db, &id)?),
                expected_revision + 1,
            ))
        }
        Action::SetRegionMembers {
            id,
            expected_revision,
            include_ids,
            exclude_ids,
        } => {
            revision(db, "regions", &id, expected_revision)?;
            if include_ids.len() + exclude_ids.len() > 10000
                || include_ids.iter().any(|i| exclude_ids.contains(i))
            {
                return Err(Error::Validation("成员清单无效".into()));
            }
            let board: String =
                db.query_row("SELECT board_id FROM regions WHERE id=?", [&id], |r| {
                    r.get(0)
                })?;
            for card in include_ids.iter().chain(exclude_ids.iter()) {
                if !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM cards WHERE id=? AND board_id=?)",
                    params![card, board],
                    |r| r.get::<_, bool>(0),
                )? {
                    return Err(Error::Validation("成员必须属于当前画板".into()));
                }
            }
            for (ids, source) in [
                (&include_ids, "manual_include"),
                (&exclude_ids, "manual_exclude"),
            ] {
                for card in ids {
                    db.execute("INSERT INTO region_memberships(region_id,card_id,board_id,source) VALUES(?,?,?,?) ON CONFLICT(region_id,card_id) DO UPDATE SET source=excluded.source",params![id,card,board,source])?;
                }
            }
            db.execute(
                "UPDATE regions SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                [&id],
            )?;
            Ok((
                id.clone(),
                None,
                json!({"id":id,"included":include_ids,"excluded":exclude_ids}),
                expected_revision + 1,
            ))
        }
        Action::MoveRegion {
            id,
            expected_revision,
            dx,
            dy,
            members,
        } => {
            revision(db, "regions", &id, expected_revision)?;
            if ![dx, dy].iter().all(|v| v.is_finite() && v.abs() < 1e7) {
                return Err(Error::Validation("位移无效".into()));
            }
            let (path, board): (String, String) =
                db.query_row("SELECT path,board_id FROM regions WHERE id=?", [&id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            let actual = db.prepare("SELECT c.id,c.revision FROM cards c JOIN region_memberships m ON m.card_id=c.id WHERE m.region_id=? AND m.source!='manual_exclude'")?.query_map([&id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?)))?.collect::<std::result::Result<BTreeMap<_,_>,_>>()?;
            let expected: BTreeMap<_, _> =
                members.iter().map(|m| (m.id.clone(), m.revision)).collect();
            if expected.len() != members.len() || expected != actual {
                return Err(Error::Validation(
                    "区域成员或卡片已变化，请重新拖动；当前资料未改变".into(),
                ));
            }
            for member in &members {
                let c = crate::store::read_card(db, &member.id)?;
                if c.board_id != board || (c.x + dx).abs() >= 1e7 || (c.y + dy).abs() >= 1e7 {
                    return Err(Error::Validation("移动超出画板范围".into()));
                }
            }
            let moved = crate::geometry::translated(&path, dx, dy)?;
            db.execute("UPDATE regions SET path=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",params![moved,id])?;
            for member in &members {
                db.execute("UPDATE cards SET x=x+?,y=y+?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=?",params![dx,dy,actor,member.id])?;
            }
            Ok((
                id.clone(),
                Some(json!({"path":path})),
                json!({"id":id,"path":moved,"moved_card_ids":members.iter().map(|m|&m.id).collect::<Vec<_>>(),"dx":dx,"dy":dy}),
                expected_revision + 1,
            ))
        }
        Action::DeleteRegion {
            id,
            expected_revision,
        } => {
            revision(db, "regions", &id, expected_revision)?;
            db.execute("DELETE FROM region_memberships WHERE region_id=?", [&id])?;
            db.execute("DELETE FROM regions WHERE id=?", [&id])?;
            Ok((
                id.clone(),
                None,
                json!({"id":id,"deleted":true}),
                expected_revision + 1,
            ))
        }
        Action::PutEdge {
            id,
            expected_revision,
            board_id,
            source_id,
            target_id,
            bullets,
            detail,
            directed,
            source_arrow,
            source_side,
            target_side,
            label_visible,
        } => {
            exists(db, "boards", &board_id)?;
            if source_id == target_id
                || bullets.len() > 50
                || bullets.iter().any(|s| s.len() > 2000)
                || detail.len() > 100_000
            {
                return Err(Error::Validation("连线端点、要点或说明无效".into()));
            }
            for card in [&source_id, &target_id] {
                if !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM cards WHERE id=? AND board_id=?)",
                    params![card, board_id],
                    |r| r.get::<_, bool>(0),
                )? {
                    return Err(Error::Validation("连线两端必须属于同一画板".into()));
                }
            }
            let old_style: Option<(bool, String, String)> = if let Some(id) = &id {
                db.query_row(
                    "SELECT source_arrow,source_side,target_side FROM edges WHERE id=?",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
            } else {
                None
            };
            let (old_arrow, old_source, old_target) =
                old_style.unwrap_or((false, "right".into(), "left".into()));
            let source_arrow = source_arrow.unwrap_or(old_arrow);
            let source_side = source_side.unwrap_or(old_source);
            let target_side = target_side.unwrap_or(old_target);
            if [&source_side, &target_side]
                .iter()
                .any(|s| !["top", "right", "bottom", "left"].contains(&s.as_str()))
            {
                return Err(Error::Validation("连线连接点无效".into()));
            }
            let (id, rev) = if let Some(id) = id {
                let expected = expected_revision
                    .ok_or_else(|| Error::Validation("修改连线需要版本号".into()))?;
                revision(db, "edges", &id, expected)?;
                let old_board: String =
                    db.query_row("SELECT board_id FROM edges WHERE id=?", [&id], |r| r.get(0))?;
                if old_board != board_id {
                    return Err(Error::Validation("不能将连线移到其他画板".into()));
                }
                (id, expected + 1)
            } else {
                if expected_revision.is_some() {
                    return Err(Error::Validation("新连线不应指定版本号".into()));
                }
                (uuid::Uuid::new_v4().to_string(), 1)
            };
            db.execute("INSERT INTO edges(id,board_id,source_id,target_id,bullets_json,detail,directed,label_visible,source_arrow,source_side,target_side,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET source_id=excluded.source_id,target_id=excluded.target_id,bullets_json=excluded.bullets_json,detail=excluded.detail,directed=excluded.directed,label_visible=excluded.label_visible,source_arrow=excluded.source_arrow,source_side=excluded.source_side,target_side=excluded.target_side,revision=excluded.revision,updated_at=CURRENT_TIMESTAMP",params![id,board_id,source_id,target_id,serde_json::to_string(&bullets)?,detail,directed,label_visible,source_arrow,source_side,target_side,rev])?;
            Ok((
                id.clone(),
                None,
                json!({"id":id,"board_id":board_id,"source_id":source_id,"target_id":target_id,"bullets":bullets,"detail":detail,"directed":directed,"source_arrow":source_arrow,"source_side":source_side,"target_side":target_side,"label_visible":label_visible,"revision":rev}),
                rev,
            ))
        }
        Action::DeleteEdge {
            id,
            expected_revision,
        } => {
            revision(db, "edges", &id, expected_revision)?;
            db.execute("DELETE FROM edges WHERE id=?", [&id])?;
            Ok((
                id.clone(),
                None,
                json!({"id":id,"deleted":true}),
                expected_revision + 1,
            ))
        }
        _ => Err(Error::Validation("无效 M2 命令".into())),
    }
}
impl Store {
    pub fn region_details(&self, id: &str) -> Result<Value> {
        let mut connection = self.connect()?;
        let db = connection.transaction()?;
        let (board, path, revision): (String, String, i64) = db
            .query_row(
                "SELECT board_id,path,revision FROM regions WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(|| Error::NotFound(id.into()))?;
        let shape = crate::geometry::parse(&path)?;
        let mut stmt=db.prepare("SELECT c.id,c.title,c.x+c.width/2,c.y+c.height/2,c.revision,m.source FROM cards c LEFT JOIN region_memberships m ON m.card_id=c.id AND m.region_id=? WHERE c.board_id=? ORDER BY c.title,c.id")?;
        let cards=stmt.query_map(params![id,board],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,f64>(2)?,r.get::<_,f64>(3)?,r.get::<_,i64>(4)?,r.get::<_,Option<String>>(5)?)))?.map(|r| {
            let (id,title,x,y,revision,source)=r?;
            let inside=crate::geometry::inside(&shape,x,y);
            Ok(json!({"id":id,"title":title,"revision":revision,"inside":inside,"member":source.as_deref().is_some_and(|s|s!="manual_exclude"),"source":source}))
        }).collect::<Result<Vec<_>>>()?;
        Ok(json!({"ok":true,"region_id":id,"revision":revision,"cards":cards}))
    }
}
