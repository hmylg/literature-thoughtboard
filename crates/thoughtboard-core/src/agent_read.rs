//! Bounded, scope-filtered context for MCP clients. No whole-library snapshot tool.
use crate::agent::{
    allowed, denied, require_asset, require_board, require_entity, require_reference,
    require_workspace,
};
use crate::store::{query_json, read_card};
use crate::workspace_context::object_reference_in;
use crate::{AgentPolicy, Error, Result, Store};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn limit() -> u32 {
    50
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AgentRead {
    pub workspace_id: Option<String>,
    pub board_id: Option<String>,
    pub card_id: Option<String>,
    pub region_id: Option<String>,
    pub reference_id: Option<String>,
    pub role: Option<String>,
    pub asset_id: Option<String>,
    pub query: String,
    pub scope: String,
    pub limit: u32,
    pub cursor: Option<String>,
    pub after_seq: i64,
    pub include_content: bool,
    pub include_geometry: bool,
    pub include_positions: bool,
}
impl Default for AgentRead {
    fn default() -> Self {
        Self {
            workspace_id: None,
            board_id: None,
            card_id: None,
            region_id: None,
            reference_id: None,
            role: None,
            asset_id: None,
            query: String::new(),
            scope: "all".into(),
            limit: limit(),
            cursor: None,
            after_seq: 0,
            include_content: true,
            include_geometry: false,
            include_positions: false,
        }
    }
}
fn id(value: &Option<String>) -> Result<&str> {
    value
        .as_deref()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or_else(|| Error::Validation("需要有效对象 ID".into()))
}
fn row(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<Value> {
    query_json(db, sql, params)?
        .as_array()
        .and_then(|a| a.first())
        .cloned()
        .ok_or_else(|| denied(false))
}
const EDGE_SELECT: &str = "SELECT json_object('id',e.id,'board_id',e.board_id,'source_id',e.source_id,'target_id',e.target_id,'bullets',json(e.bullets_json),'detail',e.detail,'source_arrow',e.source_arrow,'target_arrow',e.directed,'source_side',e.source_side,'target_side',e.target_side,'label_visible',e.label_visible,'revision',e.revision,'origin_id',e.origin_id) FROM edges e";

impl Store {
    pub fn agent_read(&self, kind: &str, args: AgentRead, p: &AgentPolicy) -> Result<Value> {
        if args.limit == 0 || args.limit > 100 || args.query.len() > 1000 || args.after_seq < 0 {
            return Err(Error::Validation(
                "limit 为 1–100，查询小于 1000 字节，序号非负".into(),
            ));
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
            r.get(0)
        })?;
        let offset = if let Some(cursor) = &args.cursor {
            let (version, offset) = cursor
                .split_once(':')
                .ok_or_else(|| Error::Validation("分页 cursor 无效".into()))?;
            if version.parse::<i64>().ok() != Some(seq) {
                return Err(Error::Access {
                    code: "STALE_CURSOR",
                    message: "资料已变化，请从第一页重新读取".into(),
                });
            }
            offset
                .parse::<u32>()
                .ok()
                .filter(|v| *v <= 1_000_000)
                .ok_or_else(|| Error::Validation("分页 cursor 无效".into()))?
        } else {
            0
        };
        let scopes = serde_json::to_string(&allowed(&tx, p)?.keys().collect::<Vec<_>>())?;
        let take = args.limit + 1;
        let mut data = match kind {
            "list_workspaces" => query_json(
                &tx,
                "SELECT json_object('id',w.id,'name',w.name,'revision',w.revision,'access',a.mode,'board_count',(SELECT COUNT(*) FROM boards WHERE workspace_id=w.id),'reference_count',(SELECT COUNT(*) FROM workspace_reference_selection WHERE workspace_id=w.id)) FROM workspaces w JOIN agent_access a ON a.workspace_id=w.id WHERE w.id IN(SELECT value FROM json_each(?)) ORDER BY w.id LIMIT ? OFFSET ?",
                params![scopes, take, offset],
            )?,
            "list_boards" => {
                let workspace = id(&args.workspace_id)?;
                require_workspace(&tx, p, workspace, false)?;
                query_json(
                    &tx,
                    "SELECT json_object('id',b.id,'workspace_id',b.workspace_id,'name',b.name,'revision',b.revision,'card_count',(SELECT COUNT(*) FROM cards WHERE board_id=b.id),'region_count',(SELECT COUNT(*) FROM regions WHERE board_id=b.id),'edge_count',(SELECT COUNT(*) FROM edges WHERE board_id=b.id)) FROM boards b WHERE workspace_id=? ORDER BY id LIMIT ? OFFSET ?",
                    params![workspace, take, offset],
                )?
            }
            "get_board_outline" => {
                let board = id(&args.board_id)?;
                require_board(&tx, p, board, false)?;
                let meta = row(
                    &tx,
                    "SELECT json_object('id',id,'workspace_id',workspace_id,'name',name,'revision',revision) FROM boards WHERE id=?",
                    [board],
                )?;
                let mut cards = query_json(
                    &tx,
                    "SELECT json_object('id',id,'title',title,'revision',revision,'x',x,'y',y,'width',width,'height',height) FROM cards WHERE board_id=? ORDER BY id LIMIT ? OFFSET ?",
                    params![board, take, offset],
                )?;
                if !args.include_positions {
                    for c in cards.as_array_mut().unwrap() {
                        for key in ["x", "y", "width", "height"] {
                            c.as_object_mut().unwrap().remove(key);
                        }
                    }
                }
                let regions = query_json(
                    &tx,
                    "SELECT json_object('id',r.id,'name',r.name,'description',r.description,'revision',r.revision,'member_count',(SELECT COUNT(*) FROM region_memberships WHERE region_id=r.id AND source!='manual_exclude'),'member_ids',json((SELECT COALESCE(json_group_array(card_id),'[]') FROM (SELECT card_id FROM region_memberships WHERE region_id=r.id AND source!='manual_exclude' ORDER BY card_id LIMIT 100)))) FROM regions r WHERE board_id=? ORDER BY id LIMIT ? OFFSET ?",
                    params![board, take, offset],
                )?;
                let edges = query_json(
                    &tx,
                    "SELECT json_object('id',id,'source_id',source_id,'target_id',target_id,'bullets',json(bullets_json),'revision',revision) FROM edges WHERE board_id=? ORDER BY id LIMIT ? OFFSET ?",
                    params![board, take, offset],
                )?;
                let references = query_json(
                    &tx,
                    "SELECT json_object('id',r.id,'title',r.title,'metadata_status',r.metadata_status,'revision',r.revision,'card_count',(SELECT COUNT(DISTINCT cr.card_id) FROM card_references cr JOIN cards c ON c.id=cr.card_id WHERE cr.reference_id=r.id AND c.board_id=?1)) FROM bibliography r JOIN workspace_reference_selection s ON s.reference_id=r.id WHERE s.workspace_id=(SELECT workspace_id FROM boards WHERE id=?1) ORDER BY r.id LIMIT ?2 OFFSET ?3",
                    params![board, take, offset],
                )?;
                json!({"board":meta,"cards":cards,"regions":regions,"edges":edges,"references":references,"guidance":"先查看概览和待验证问题；按需 get_card / get_region 读取正文、成员和出处。区域成员是语义关系，轮廓覆盖不代表成员。"})
            }
            "search" => {
                if !["all", "cards", "references", "regions"].contains(&args.scope.as_str()) {
                    return Err(Error::Validation(
                        "scope 为 all/cards/references/regions".into(),
                    ));
                }
                if let Some(w) = &args.workspace_id {
                    require_workspace(&tx, p, w, false)?;
                }
                if let Some(b) = &args.board_id {
                    require_board(&tx, p, b, false)?;
                }
                query_json(
                    &tx,
                    "SELECT result FROM (
                        SELECT c.id AS sort_id, 'card' AS entity_type,json_object('type','card','id',c.id,'board_id',c.board_id,'workspace_id',b.workspace_id,'title',c.title,'excerpt',substr(c.plain_text,1,320),'revision',c.revision) AS result
                        FROM cards c JOIN boards b ON b.id=c.board_id
                        WHERE ?4 IN ('all','cards') AND b.workspace_id IN(SELECT value FROM json_each(?1)) AND (?5 IS NULL OR b.workspace_id=?5) AND (?6 IS NULL OR c.board_id=?6) AND (instr(lower(c.title||' '||c.plain_text),lower(?2))>0 OR EXISTS(
                            SELECT 1 FROM card_references l WHERE l.card_id=c.id
                            AND instr(lower(COALESCE(l.note,'')||' '||COALESCE(l.role,'')||' '||COALESCE(l.source_locator_id,'')),lower(?2))>0))
                        UNION ALL
                        SELECT r.id,'reference',json_object('type','reference','id',r.id,'title',r.title,'authors',json(r.authors_json),'year',r.year,'metadata_status',r.metadata_status,'metadata_source',r.metadata_source,'revision',r.revision)
                        FROM bibliography r
                        WHERE ?4 IN ('all','references') AND EXISTS(SELECT 1 FROM (SELECT workspace_id,reference_id FROM workspace_reference_selection UNION SELECT b.workspace_id,cr.reference_id FROM card_references cr JOIN cards c ON c.id=cr.card_id JOIN boards b ON b.id=c.board_id) s WHERE s.reference_id=r.id AND s.workspace_id IN(SELECT value FROM json_each(?1)) AND (?5 IS NULL OR s.workspace_id=?5) AND (?6 IS NULL OR s.workspace_id=(SELECT workspace_id FROM boards WHERE id=?6))) AND instr(lower(r.title||' '||r.authors_json||' '||COALESCE(r.doi,'')||' '||r.notes||' '||COALESCE(r.year,'')||' '||r.venue||' '||r.tags_json),lower(?2))>0
                        UNION ALL
                        SELECT r.id,'region',json_object('type','region','id',r.id,'name',r.name,'description_excerpt',substr(r.description,1,320),'board_id',b.id,'board_name',b.name,'workspace_id',w.id,'workspace_name',w.name,'revision',r.revision,'member_count',(SELECT COUNT(*) FROM region_memberships WHERE region_id=r.id AND source!='manual_exclude'))
                        FROM regions r JOIN boards b ON b.id=r.board_id JOIN workspaces w ON w.id=b.workspace_id
                        WHERE ?4 IN ('all','regions') AND w.id IN(SELECT value FROM json_each(?1)) AND (?5 IS NULL OR w.id=?5) AND (?6 IS NULL OR b.id=?6) AND instr(lower(r.name||' '||r.description),lower(?2))>0
                    ) ORDER BY entity_type,sort_id LIMIT ?3 OFFSET ?7",
                    params![
                        scopes,
                        args.query,
                        take,
                        args.scope,
                        args.workspace_id,
                        args.board_id,
                        offset
                    ],
                )?
            }
            "get_card" => {
                let card = id(&args.card_id)?;
                require_entity(&tx, p, "cards", card, false)?;
                let mut c = serde_json::to_value(read_card(&tx, card)?)?;
                c["object_reference"] =
                    object_reference_in(&tx, "card", card)?["reference"].clone();
                if !args.include_content {
                    c.as_object_mut().unwrap().remove("content_json");
                    c.as_object_mut().unwrap().remove("plain_text");
                    c.as_object_mut().unwrap().remove("title_content_json");
                }
                c["references"] = query_json(
                    &tx,
                    "SELECT json_object('reference_id',l.reference_id,'title',r.title,'raw_citation',r.raw_citation,'metadata_status',r.metadata_status,'metadata_source',r.metadata_source,'role',l.role,'note',l.note,'source_locator_id',l.source_locator_id) FROM card_references l JOIN bibliography r ON r.id=l.reference_id WHERE l.card_id=? ORDER BY l.reference_id LIMIT ? OFFSET ?",
                    params![card, take, offset],
                )?;
                c["regions"] = query_json(
                    &tx,
                    "SELECT json_object('id',r.id,'name',r.name,'source',m.source) FROM region_memberships m JOIN regions r ON r.id=m.region_id WHERE m.card_id=? ORDER BY r.id LIMIT ? OFFSET ?",
                    params![card, take, offset],
                )?;
                c
            }
            "get_reference" => {
                let reference = id(&args.reference_id)?;
                require_reference(&tx, p, reference, false)?;
                let mut r = row(
                    &tx,
                    &format!("{} WHERE id=?", crate::references::REFERENCE_SELECT),
                    [reference],
                )?;
                if let Some(board) = &args.board_id {
                    require_board(&tx, p, board, false)?;
                }
                r["cards"] = query_json(
                    &tx,
                    "SELECT json_object('id',c.id,'title',c.title,'board_id',c.board_id,'workspace_id',b.workspace_id,'role',l.role,'note',l.note,'source_locator_id',l.source_locator_id) FROM card_references l JOIN cards c ON c.id=l.card_id JOIN boards b ON b.id=c.board_id WHERE l.reference_id=?1 AND b.workspace_id IN(SELECT value FROM json_each(?2)) AND (?5 IS NULL OR c.board_id=?5) AND (?6 IS NULL OR l.role=?6) ORDER BY c.id LIMIT ?3 OFFSET ?4",
                    params![reference, scopes, take, offset, args.board_id, args.role],
                )?;
                r
            }
            "get_region" => {
                let region = id(&args.region_id)?;
                require_entity(&tx, p, "regions", region, false)?;
                let mut r = row(
                    &tx,
                    "SELECT json_object('id',id,'board_id',board_id,'name',name,'description',description,'revision',revision,'color',color,'fill_visible',fill_visible,'fill_opacity',fill_opacity,'border_visible',border_visible,'label_visible',label_visible,'label_font_size',label_font_size,'origin_id',origin_id,'path',path) FROM regions WHERE id=?",
                    [region],
                )?;
                r["object_reference"] =
                    object_reference_in(&tx, "region", region)?["reference"].clone();
                if !args.include_geometry {
                    r.as_object_mut().unwrap().remove("path");
                }
                r["members"] = query_json(
                    &tx,
                    "SELECT json_object('id',c.id,'title',c.title,'revision',c.revision,'source',m.source) FROM region_memberships m JOIN cards c ON c.id=m.card_id WHERE m.region_id=? AND m.source!='manual_exclude' ORDER BY c.id LIMIT ? OFFSET ?",
                    params![region, take, offset],
                )?;
                r
            }
            "get_edges" => {
                if let Some(card) = &args.card_id {
                    let board = require_entity(&tx, p, "cards", card, false)?;
                    query_json(
                        &tx,
                        &format!(
                            "{EDGE_SELECT} WHERE (e.source_id=?1 OR e.target_id=?1) AND e.board_id=?4 ORDER BY e.id LIMIT ?2 OFFSET ?3"
                        ),
                        params![card, take, offset, board],
                    )?
                } else {
                    let board = id(&args.board_id)?;
                    require_board(&tx, p, board, false)?;
                    query_json(
                        &tx,
                        &format!("{EDGE_SELECT} WHERE e.board_id=? ORDER BY e.id LIMIT ? OFFSET ?"),
                        params![board, take, offset],
                    )?
                }
            }
            "get_asset" => {
                let asset = id(&args.asset_id)?;
                require_asset(&tx, p, asset)?;
                row(
                    &tx,
                    "SELECT json_object('id',id,'sha256',sha256,'mime',mime,'byte_length',byte_length,'width',width,'height',height) FROM assets WHERE id=?",
                    [asset],
                )?
            }
            "preview_region_copy" => {
                let region = id(&args.region_id)?;
                require_entity(&tx, p, "regions", region, false)?;
                crate::copy::preview(&tx, region)?
            }
            "get_changes" => {
                let mut changes = query_json(
                    &tx,
                    "SELECT CASE WHEN EXISTS(SELECT 1 FROM operation_workspaces other WHERE other.seq=o.seq AND other.workspace_id NOT IN(SELECT value FROM json_each(?2))) THEN json_object('seq',o.seq,'kind','scope_invalidated','requires_refresh',json('true')) ELSE json_object('seq',o.seq,'actor',o.actor,'entity_id',o.entity_id,'kind',o.kind,'created_at',o.created_at) END FROM operations o WHERE o.seq>?1 AND o.kind!='set_agent_access' AND EXISTS(SELECT 1 FROM operation_workspaces s WHERE s.seq=o.seq AND s.workspace_id IN(SELECT value FROM json_each(?2))) ORDER BY o.seq LIMIT ?3",
                    params![args.after_seq, scopes, take],
                )?;
                let a = changes.as_array_mut().unwrap();
                let more = a.len() > args.limit as usize;
                a.truncate(args.limit as usize);
                let next = if more {
                    a.last()
                        .and_then(|v| v["seq"].as_i64())
                        .unwrap_or(args.after_seq)
                } else {
                    seq
                };
                return Ok(json!({"ok":true,"data":changes,"change_seq":next,"has_more":more}));
            }
            _ => return Err(Error::Validation("未知读取操作".into())),
        };
        let mut more = false;
        fn trim(value: &mut Value, limit: usize, more: &mut bool) {
            if let Some(a) = value.as_array_mut()
                && a.len() > limit
            {
                *more = true;
                a.truncate(limit);
            }
        }
        if data.is_array() {
            trim(&mut data, args.limit as usize, &mut more);
        } else {
            for key in ["cards", "references", "regions", "edges", "members"] {
                if let Some(v) = data.get_mut(key) {
                    trim(v, args.limit as usize, &mut more);
                }
            }
        }
        if kind == "get_edges" {
            for edge in data.as_array_mut().unwrap() {
                let edge_id = edge["id"].as_str().unwrap();
                require_entity(&tx, p, "edges", edge_id, false)?;
                edge["object_reference"] =
                    object_reference_in(&tx, "edge", edge_id)?["reference"].clone();
            }
        }
        let revision = data.get("revision").cloned();
        let cursor = if more {
            Some(format!("{seq}:{}", offset + args.limit))
        } else {
            None
        };
        Ok(json!({"ok":true,"data":data,"revision":revision,"change_seq":seq,"next_cursor":cursor}))
    }
    pub fn agent_asset_bytes(&self, id: &str, p: &AgentPolicy) -> Result<Vec<u8>> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        require_asset(&tx, p, id)?;
        self.asset_bytes(id)
    }
}
