use crate::commands::{exists, revision};
use crate::store::{query_json, read_card, sync_asset_usages};
use crate::{Action, Error, Result, Store};
use kurbo::Shape;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn preview(db: &Connection, id: &str) -> Result<Value> {
    let (board, path, revision): (String, String, i64) = db
        .query_row(
            "SELECT board_id,path,revision FROM regions WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| Error::NotFound(id.into()))?;
    let cards = query_json(
        db,
        "SELECT json_object('id',c.id,'title',c.title,'revision',c.revision,'x',c.x,'y',c.y,'width',c.width,'height',c.height) FROM cards c JOIN region_memberships m ON c.id=m.card_id WHERE m.region_id=? AND m.source!='manual_exclude' ORDER BY c.id",
        [id],
    )?;
    let ids: BTreeSet<&str> = cards
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    let all_edges = query_json(
        db,
        "SELECT json_object('id',id,'source',source_id,'target',target_id) FROM edges WHERE board_id=?",
        [&board],
    )?;
    let mut internal = Vec::new();
    let mut external = 0;
    for e in all_edges.as_array().unwrap() {
        let a = ids.contains(e["source"].as_str().unwrap());
        let b = ids.contains(e["target"].as_str().unwrap());
        if a && b {
            internal.push(e["id"].clone());
        } else if a || b {
            external += 1;
        }
    }
    let mut references = BTreeSet::<String>::new();
    let mut assets = BTreeSet::<String>::new();
    let mut placements = 0;
    let bounds = crate::geometry::parse(&path)?.bounding_box();
    let mut b = if path.is_empty() { None } else { Some(bounds) };
    for card in cards.as_array().unwrap() {
        let id = card["id"].as_str().unwrap();
        for value in db
            .prepare("SELECT reference_id FROM card_references WHERE card_id=?")?
            .query_map([id], |r| r.get::<_, String>(0))?
        {
            references.insert(value?);
        }
        for value in db
            .prepare("SELECT asset_id FROM asset_usages WHERE card_id=?")?
            .query_map([id], |r| r.get::<_, String>(0))?
        {
            assets.insert(value?);
            placements += 1;
        }
        let x = card["x"].as_f64().unwrap();
        let y = card["y"].as_f64().unwrap();
        let rect = kurbo::Rect::new(
            x,
            y,
            x + card["width"].as_f64().unwrap(),
            y + card["height"].as_f64().unwrap(),
        );
        b = Some(b.map_or(rect, |b| b.union(rect)));
    }
    let b = b.unwrap_or(kurbo::Rect::new(0., 0., 320., 240.));
    let seq: i64 = db.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
        r.get(0)
    })?;
    Ok(
        json!({"ok":true,"region_id":id,"revision":revision,"source_board_id":board,"change_seq":seq,"cards":cards,"internal_edge_ids":internal,"external_edge_count":external,"reference_ids":references,"asset_ids":assets,"image_placements":placements,"bounds":{"x":b.x0,"y":b.y0,"width":b.width(),"height":b.height()}}),
    )
}

impl Store {
    pub fn region_copy_preview(&self, id: &str) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        preview(&tx, id)
    }
}

pub(crate) fn execute(
    store: &Store,
    db: &Connection,
    action: Action,
    actor: &str,
) -> Result<(String, Option<Value>, Value, i64)> {
    let Action::CopyRegion {
        id,
        expected_revision,
        expected_change_seq,
        target_board_id,
        dx,
        dy,
    } = action
    else {
        return Err(Error::Validation("无效复制命令".into()));
    };
    revision(db, "regions", &id, expected_revision)?;
    exists(db, "boards", &target_board_id)?;
    if ![dx, dy].iter().all(|v| v.is_finite() && v.abs() < 1e7) {
        return Err(Error::Validation("复制位置无效".into()));
    }
    let plan = preview(db, &id)?;
    if plan["change_seq"].as_i64() != Some(expected_change_seq) {
        return Err(Error::Validation(
            "复制范围已变化，请刷新预览；当前资料未改变".into(),
        ));
    }
    for asset in plan["asset_ids"].as_array().unwrap() {
        store.asset_bytes(asset.as_str().unwrap())?;
    }
    let path: String = db.query_row("SELECT path FROM regions WHERE id=?", [&id], |r| r.get(0))?;
    let path = crate::geometry::translated(&path, dx, dy)?;
    crate::geometry::validate_connected(&path)?;
    let new_region = uuid::Uuid::new_v4().to_string();
    let mut card_map = BTreeMap::<String, String>::new();
    for card in plan["cards"].as_array().unwrap() {
        let old = card["id"].as_str().unwrap();
        let c = read_card(db, old)?;
        if (c.x + dx).abs() >= 1e7 || (c.y + dy).abs() >= 1e7 {
            return Err(Error::Validation("复制位置超出范围".into()));
        }
        let new = uuid::Uuid::new_v4().to_string();
        db.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,editor_schema_version,x,y,width,height,origin_id,updated_by,title_font_size,title_content_json) SELECT ?,?,title,content_json,plain_text,editor_schema_version,x+?,y+?,width,height,id,?,title_font_size,title_content_json FROM cards WHERE id=?",params![new,target_board_id,dx,dy,actor,old])?;
        db.execute("INSERT INTO card_references(card_id,reference_id,source_locator_id,role,note) SELECT ?,reference_id,source_locator_id,role,note FROM card_references WHERE card_id=?",params![new,old])?;
        sync_asset_usages(db, &read_card(db, &new)?)?;
        card_map.insert(old.into(), new);
    }
    db.execute("INSERT INTO regions(id,board_id,name,description,path,geometry_version,color,fill_visible,fill_opacity,border_visible,label_visible,label_font_size,origin_id) SELECT ?,?,name||' · 副本',description,?,geometry_version,color,fill_visible,fill_opacity,border_visible,label_visible,label_font_size,id FROM regions WHERE id=?",params![new_region,target_board_id,path,id])?;
    for (old, new) in &card_map {
        db.execute("INSERT INTO region_memberships(region_id,card_id,board_id,source) SELECT ?,?,?,source FROM region_memberships WHERE region_id=? AND card_id=?",params![new_region,new,target_board_id,id,old])?;
    }
    let mut edge_map = BTreeMap::<String, String>::new();
    for edge in plan["internal_edge_ids"].as_array().unwrap() {
        let old = edge.as_str().unwrap();
        let (source, target): (String, String) = db.query_row(
            "SELECT source_id,target_id FROM edges WHERE id=?",
            [old],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let new = uuid::Uuid::new_v4().to_string();
        db.execute("INSERT INTO edges(id,board_id,source_id,target_id,bullets_json,detail,directed,label_visible,source_arrow,source_side,target_side,origin_id) SELECT ?,?,?,?,bullets_json,detail,directed,label_visible,source_arrow,source_side,target_side,id FROM edges WHERE id=?",params![new,target_board_id,card_map[&source],card_map[&target],old])?;
        edge_map.insert(old.into(), new);
    }
    for reference in plan["reference_ids"].as_array().unwrap() {
        crate::mutations::project_reference(db, &target_board_id, reference.as_str().unwrap())?;
    }
    // Keep the legacy board revision while the shared project revision is updated above. Bump its revision on change to
    // invalidate an older collection edit from another GUI/MCP process.
    if !plan["reference_ids"].as_array().unwrap().is_empty() {
        db.execute(
            "UPDATE boards SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            [&target_board_id],
        )?;
    }
    Ok((
        new_region.clone(),
        None,
        json!({"id":new_region,"origin_id":id,"board_id":target_board_id,"card_id_map":card_map,"edge_id_map":edge_map,"ignored_external_edges":plan["external_edge_count"],"revision":1}),
        1,
    ))
}
