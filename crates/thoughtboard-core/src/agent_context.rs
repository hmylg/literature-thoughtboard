//! One authorized SQLite snapshot, bounded by both row count and serialized bytes.
//! Cursors carry independent section offsets so dense links cannot be silently lost.
use crate::agent::require_entity;
use crate::agent_text::{field_text, text_sha256};
use crate::workspace_context::object_reference_in;
use crate::{AgentPolicy, Error, Result, Store};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn default_limit() -> u32 {
    50
}
fn default_bytes() -> u32 {
    262_144
}
#[derive(Clone, Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RegionContextRead {
    pub region_id: String,
    /// Maximum records PER section, 1–100 (default 50).
    #[serde(default = "default_limit")]
    #[schemars(range(min = 1, max = 100))]
    pub limit: u32,
    /// Maximum UTF-8 bytes of structured result, 16384–1048576; excludes MCP framing.
    #[serde(default = "default_bytes")]
    #[schemars(range(min = 16384, max = 1048576))]
    pub max_bytes: u32,
    /// Pass next_cursor unchanged with the same region, limit and max_bytes.
    #[serde(default)]
    pub cursor: Option<String>,
}

const N: usize = 7;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    version: u8,
    snapshot_id: String,
    region_id: String,
    limit: u32,
    max_bytes: u32,
    offsets: [u64; N],
}

// Explicit board predicates keep endpoint summaries inside the authorized board,
// even if a damaged database contains a cross-board relationship.
const CTE: &str = "WITH members AS (
    SELECT c.id,m.source FROM region_memberships m JOIN cards c ON c.id=m.card_id
    WHERE m.region_id=?1 AND m.source!='manual_exclude' AND c.board_id=?2
), related_edges AS (
    SELECT e.* FROM edges e JOIN cards s ON s.id=e.source_id JOIN cards t ON t.id=e.target_id
    WHERE e.board_id=?2 AND s.board_id=?2 AND t.board_id=?2
    AND (e.source_id IN(SELECT id FROM members) OR e.target_id IN(SELECT id FROM members))
), external_ids AS (
    SELECT source_id AS id FROM related_edges UNION SELECT target_id FROM related_edges
    EXCEPT SELECT id FROM members
)";

struct Section {
    name: &'static str,
    select: &'static str,
    from: &'static str,
    order: &'static str,
    stamp: &'static str,
}
const SECTIONS: [Section; N] = [
    Section {
        name: "cards",
        stamp: "json_array(c.id,c.revision,m.source)",
        select: "json_object('id',c.id,'board_id',c.board_id,'title',c.title,'plain_text',c.plain_text,'revision',c.revision,'origin_id',c.origin_id,'membership_source',m.source)",
        from: "cards c JOIN members m ON m.id=c.id",
        order: "c.id",
    },
    Section {
        name: "memberships",
        stamp: "json_array(m.card_id,r.id,r.revision,m.source)",
        select: "json_object('card_id',m.card_id,'region_id',r.id,'region_name',r.name,'region_revision',r.revision,'source',m.source)",
        from: "region_memberships m JOIN regions r ON r.id=m.region_id WHERE m.card_id IN(SELECT id FROM members) AND m.source!='manual_exclude' AND r.board_id=?2",
        order: "m.card_id,r.id",
    },
    Section {
        name: "card_references",
        stamp: "json_array(l.card_id,l.reference_id,l.role,l.note,l.source_locator_id)",
        select: "json_object('card_id',l.card_id,'reference_id',l.reference_id,'role',l.role,'note',l.note,'source_locator_id',l.source_locator_id)",
        from: "card_references l WHERE l.card_id IN(SELECT id FROM members)",
        order: "l.card_id,l.reference_id",
    },
    Section {
        name: "references",
        stamp: "json_array(r.id,r.revision)",
        select: "json_object('id',r.id,'title',r.title,'authors',json(r.authors_json),'year',r.year,'doi',r.doi,'raw_citation',r.raw_citation,'metadata_status',r.metadata_status,'metadata_source',r.metadata_source,'publication_date',r.publication_date,'venue',r.venue,'url',r.url,'notes',r.notes,'tags',json(r.tags_json),'parse_confidence',r.parse_confidence,'revision',r.revision)",
        from: "bibliography r WHERE r.id IN(SELECT reference_id FROM card_references WHERE card_id IN(SELECT id FROM members))",
        order: "r.id",
    },
    Section {
        name: "edges",
        stamp: "json_array(e.id,e.revision,e.source_id,e.target_id)",
        select: "json_object('id',e.id,'board_id',e.board_id,'source_id',e.source_id,'target_id',e.target_id,'bullets',json(e.bullets_json),'detail',e.detail,'source_arrow',e.source_arrow,'target_arrow',e.directed,'source_side',e.source_side,'target_side',e.target_side,'label_visible',e.label_visible,'revision',e.revision,'origin_id',e.origin_id,'scope',CASE WHEN e.source_id IN(SELECT id FROM members) AND e.target_id IN(SELECT id FROM members) THEN 'internal' ELSE 'external' END)",
        from: "related_edges e",
        order: "e.id",
    },
    Section {
        name: "external_cards",
        stamp: "json_array(c.id,c.revision)",
        select: "json_object('id',c.id,'board_id',c.board_id,'title',c.title,'revision',c.revision,'content_included',json('false'))",
        from: "cards c WHERE c.id IN(SELECT id FROM external_ids) AND c.board_id=?2",
        order: "c.id",
    },
    Section {
        name: "images",
        stamp: "json_array(u.card_id,u.block_id,u.asset_id,u.width,u.crop_json,u.alt,a.sha256,a.mime,a.byte_length,a.width,a.height)",
        select: "json_object('card_id',u.card_id,'block_id',u.block_id,'asset_id',a.id,'sha256',a.sha256,'mime',a.mime,'byte_length',a.byte_length,'width',a.width,'height',a.height,'display_width',u.width,'crop',json(u.crop_json),'alt',u.alt)",
        from: "asset_usages u JOIN assets a ON a.id=u.asset_id WHERE u.card_id IN(SELECT id FROM members)",
        order: "u.card_id,u.block_id",
    },
];

fn invalid_cursor() -> Error {
    Error::Validation("区域上下文 cursor 无效或与请求不匹配；请从第一页读取".into())
}
fn recovery(section: &str, record: &Value, field: &str, value: &Value) -> Result<Option<Value>> {
    let (entity_type, id, related, target_field, revision) = match (section, field) {
        ("region", "board_name") => (
            "board",
            &record["board_id"],
            Value::Null,
            "name",
            Value::Null,
        ),
        ("region", "workspace_name") => (
            "workspace",
            &record["workspace_id"],
            Value::Null,
            "name",
            Value::Null,
        ),
        ("region", "name" | "description") => (
            "region",
            &record["id"],
            Value::Null,
            field,
            record["revision"].clone(),
        ),
        ("cards" | "external_cards", "title" | "plain_text") => (
            "card",
            &record["id"],
            Value::Null,
            field,
            record["revision"].clone(),
        ),
        (
            "references",
            "title" | "authors" | "year" | "doi" | "raw_citation" | "metadata_status"
            | "metadata_source" | "publication_date" | "venue" | "url" | "notes" | "tags"
            | "parse_confidence",
        ) => (
            "reference",
            &record["id"],
            Value::Null,
            field,
            record["revision"].clone(),
        ),
        ("edges", "detail" | "bullets") => (
            "edge",
            &record["id"],
            Value::Null,
            field,
            record["revision"].clone(),
        ),
        ("memberships", "region_name") => (
            "region",
            &record["region_id"],
            Value::Null,
            "name",
            record["region_revision"].clone(),
        ),
        ("card_references", "role" | "note") => (
            "card_reference",
            &record["card_id"],
            record["reference_id"].clone(),
            field,
            Value::Null,
        ),
        ("images", "alt" | "crop") => (
            "image_usage",
            &record["card_id"],
            record["block_id"].clone(),
            field,
            Value::Null,
        ),
        _ => return Ok(None),
    };
    let hash = text_sha256(&field_text(value)?.0);
    Ok(Some(
        json!({"field":field,"name":"tb_get_text","arguments":{"entity_type":entity_type,"entity_id":id,"related_id":related,"field":target_field,"expected_revision":revision,"expected_sha256":hash,"max_bytes":16384}}),
    ))
}
// Hash only this region's dependency set. Unrelated projects and UI preferences
// cannot invalidate it, while changes to membership/linked references/edges do.
fn snapshot_id(db: &Connection, region: &str, board: &str, region_json: &str) -> Result<String> {
    let mut hash = Sha256::new();
    hash.update(region_json.as_bytes());
    for section in &SECTIONS {
        hash.update(section.name.as_bytes());
        let mut stmt = db.prepare(&format!(
            "{CTE} SELECT {} FROM {} ORDER BY {}",
            section.stamp, section.from, section.order
        ))?;
        let mut rows = stmt.query(params![region, board])?;
        while let Some(row) = rows.next()? {
            let stamp: String = row.get(0)?;
            hash.update((stamp.len() as u64).to_le_bytes());
            hash.update(stamp.as_bytes());
        }
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
// Do not emit a body excerpt as if it were the full body. Unusually large fields
// are explicitly omitted, with bounded, version-bound field reads to recover them.
fn bound_record(mut record: Value, section: &str, cap: usize) -> Result<Value> {
    if serde_json::to_vec(&record)?.len() <= cap {
        return Ok(record);
    }
    let mut fields = Vec::new();
    let mut recoveries = Vec::new();
    loop {
        let largest = record
            .as_object()
            .unwrap()
            .iter()
            .filter(|(k, _)| {
                k.as_str() != "id"
                    && !k.ends_with("_id")
                    && !k.ends_with("revision")
                    && k.as_str() != "omitted"
                    && recovery(section, &record, k, &Value::Null)
                        .ok()
                        .flatten()
                        .is_some()
            })
            .map(|(k, v)| (k.clone(), v.to_string().len()))
            .max_by_key(|(_, size)| *size);
        let Some((key, _)) = largest else {
            return Err(Error::Validation("对象标识超出上下文返回预算".into()));
        };
        recoveries.push(recovery(section, &record, &key, &record[&key])?.unwrap());
        record.as_object_mut().unwrap().remove(&key);
        fields.push(key);
        record["omitted"] = json!({"reason":"record_exceeds_byte_budget","fields":fields,"fetch":{"name":"tb_get_text","arguments":recoveries[0]["arguments"]},"recoveries":recoveries});
        if serde_json::to_vec(&record)?.len() <= cap {
            return Ok(record);
        }
    }
}

impl Store {
    pub fn agent_region_context(
        &self,
        args: RegionContextRead,
        policy: &AgentPolicy,
    ) -> Result<Value> {
        if args.region_id.is_empty()
            || args.region_id.len() > 128
            || !(1..=100).contains(&args.limit)
            || !(16_384..=1_048_576).contains(&args.max_bytes)
        {
            return Err(Error::Validation(
                "有效 region_id；limit 为 1–100；max_bytes 为 16384–1048576".into(),
            ));
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        // Authorization is checked on every page, before cursor/version details.
        let board = require_entity(&tx, policy, "regions", &args.region_id, false)?;
        let seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
            r.get(0)
        })?;
        let raw: String = tx.query_row(
            "SELECT json_object('id',r.id,'name',r.name,'description',r.description,'revision',r.revision,'origin_id',r.origin_id,'board_id',b.id,'board_name',b.name,'workspace_id',w.id,'workspace_name',w.name) FROM regions r JOIN boards b ON b.id=r.board_id JOIN workspaces w ON w.id=b.workspace_id WHERE r.id=?",
            [&args.region_id], |r| r.get(0),
        )?;
        let snapshot = snapshot_id(&tx, &args.region_id, &board, &raw)?;
        let start = if let Some(token) = &args.cursor {
            if token.len() > 2048 {
                return Err(invalid_cursor());
            }
            let cursor: Cursor = serde_json::from_str(token).map_err(|_| invalid_cursor())?;
            if cursor.version != 2
                || cursor.region_id != args.region_id
                || cursor.limit != args.limit
                || cursor.max_bytes != args.max_bytes
            {
                return Err(invalid_cursor());
            }
            if cursor.snapshot_id != snapshot {
                return Err(Error::Access {
                    code: "STALE_CURSOR",
                    message: "该区域的相关资料已变化，请丢弃已收集页面并从第一页读取".into(),
                });
            }
            cursor.offsets
        } else {
            [0; N]
        };
        let mut region: Value = serde_json::from_str(&raw)?;
        region["object_reference"] =
            object_reference_in(&tx, "region", &args.region_id)?["reference"].clone();
        let region = bound_record(region, "region", args.max_bytes as usize / 4)?;
        let mut omitted = u64::from(region.get("omitted").is_some());
        let mut result = json!({
            "ok":true, "data":{"region":region}, "revision":region["revision"], "change_seq":seq, "snapshot_id":snapshot,
            "next_cursor":null, "has_more":false,
            "budget":{"max_bytes":args.max_bytes,"serialized_bytes":0,"max_records_per_section":args.limit},
            "coverage":{"sections":{},"continued":args.cursor.is_some(),"all_records_in_this_response":false,"all_text_in_this_response":false,"records_with_omissions":0},
            "semantics":{
                "membership":"Saved positive semantic membership, independent of geometry; manual_exclude is not a member.",
                "content":"Saved plain_text; rich formatting/positions omitted by design. Images are metadata only; tb_get_asset retrieves bytes. No unsaved GUI drafts.",
                "relations":"Edges touching members, each once; external_cards are endpoint summaries only. No recursive expansion. References are deduplicated; card_references preserve role/note.",
                "paging":"Follow next_cursor with identical arguments and merge every section by IDs (links by paired IDs; images by card_id/block_id). Totals describe the entire region, not just this page. Only relevant dependency changes invalidate this cursor. On STALE_CURSOR discard prior pages. Follow every omitted.recoveries entry via tb_get_text, concatenate text in order, then parse if encoding=json; never infer evidence from metadata status alone."
            }
        });
        let mut totals = [0_u64; N];
        for (i, section) in SECTIONS.iter().enumerate() {
            totals[i] = tx.query_row(
                &format!("{CTE} SELECT COUNT(*) FROM {}", section.from),
                params![args.region_id, board],
                |r| r.get::<_, i64>(0),
            )? as u64;
            if start[i] > totals[i] {
                return Err(invalid_cursor());
            }
            result["data"][section.name] = json!([]);
            result["coverage"]["sections"][section.name] = json!({"total":totals[i],"offset":start[i],"returned":0,"remaining":totals[i]-start[i]});
        }
        // Reserve room for a complete cursor and numeric/boolean envelope changes.
        // Each row is streamed, so large bodies are not collected for an entire page.
        let available = (args.max_bytes as usize)
            .checked_sub(serde_json::to_vec(&result)?.len() + 2048)
            .ok_or_else(|| Error::Validation("区域信息超出返回预算，请增大 max_bytes".into()))?;
        let record_cap = available.saturating_sub(1).min(65_536);
        let mut remaining_bytes = available;
        let mut offsets = start;
        for (i, section) in SECTIONS.iter().enumerate() {
            let mut stmt = tx.prepare(&format!(
                "{CTE} SELECT {} FROM {} ORDER BY {} LIMIT ?3 OFFSET ?4",
                section.select, section.from, section.order
            ))?;
            let mut rows =
                stmt.query(params![args.region_id, board, args.limit, start[i] as i64])?;
            while let Some(row) = rows.next()? {
                let raw: String = row.get(0)?;
                let mut record: Value = serde_json::from_str(&raw)?;
                let kind = match section.name {
                    "cards" | "external_cards" => Some("card"),
                    "edges" => Some("edge"),
                    _ => None,
                };
                if let Some(kind) = kind {
                    record["object_reference"] = object_reference_in(
                        &tx,
                        kind,
                        record["id"].as_str().unwrap(),
                    )?["reference"]
                        .clone();
                }
                let record = bound_record(record, section.name, record_cap)?;
                let bytes = serde_json::to_vec(&record)?.len() + 1;
                if bytes > remaining_bytes {
                    break;
                }
                remaining_bytes -= bytes;
                omitted += u64::from(record.get("omitted").is_some());
                result["data"][section.name]
                    .as_array_mut()
                    .unwrap()
                    .push(record);
                offsets[i] += 1;
            }
            result["coverage"]["sections"][section.name]["returned"] = json!(offsets[i] - start[i]);
            result["coverage"]["sections"][section.name]["remaining"] =
                json!(totals[i] - offsets[i]);
        }
        let more = offsets != totals;
        if more {
            // A bounded record always fits an otherwise empty page.
            if offsets == start {
                return Err(Error::Validation("返回预算不足以推进分页".into()));
            }
            result["next_cursor"] = json!(serde_json::to_string(&Cursor {
                version: 2,
                snapshot_id: snapshot,
                region_id: args.region_id,
                limit: args.limit,
                max_bytes: args.max_bytes,
                offsets
            })?);
        }
        result["has_more"] = json!(more);
        let all = start == [0; N] && !more;
        result["coverage"]["all_records_in_this_response"] = json!(all);
        result["coverage"]["all_text_in_this_response"] = json!(all && omitted == 0);
        result["coverage"]["records_with_omissions"] = json!(omitted);
        // Include the byte counter itself in its reported size.
        loop {
            let bytes = serde_json::to_vec(&result)?.len();
            if result["budget"]["serialized_bytes"] == json!(bytes) {
                break;
            }
            result["budget"]["serialized_bytes"] = json!(bytes);
        }
        if serde_json::to_vec(&result)?.len() > args.max_bytes as usize {
            return Err(Error::Validation("区域上下文超出返回预算".into()));
        }
        Ok(result)
    }
}
