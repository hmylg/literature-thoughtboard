use rusqlite::{Connection, params};
use serde_json::{Value, json};
use thoughtboard_core::{
    AgentGrant, AgentPolicy, AgentRead, AgentTextRead, BOARD_ID, CARD_A, DomainCommand,
    RegionContextRead, Store, WORKSPACE_ID,
};
const REGION: &str = "00000000-0000-4000-8000-000000000031";
fn run(s: &Store, a: Value) -> Value {
    s.execute(
        serde_json::from_value::<DomainCommand>(
            json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":a}),
        )
        .unwrap(),
        "user",
    )
    .unwrap()
}
fn grant(s: &Store, ids: &[&str]) {
    s.set_agent_access(
        s.agent_access().unwrap()["revision"].as_i64().unwrap(),
        ids.iter()
            .map(|id| AgentGrant {
                workspace_id: (*id).into(),
                mode: "read".into(),
            })
            .collect(),
    )
    .unwrap();
}
fn text(s: &Store, a: Value) -> thoughtboard_core::Result<Value> {
    s.agent_text(
        serde_json::from_value::<AgentTextRead>(a).unwrap(),
        &AgentPolicy::default(),
    )
}
fn read(s: &Store, kind: &str, a: Value) -> Value {
    s.agent_read(
        kind,
        serde_json::from_value::<AgentRead>(a).unwrap(),
        &AgentPolicy::default(),
    )
    .unwrap()
}
fn collect(s: &Store, mut args: Value) -> (String, Value) {
    let mut joined = String::new();
    let mut count = 0;
    loop {
        let chunk = text(s, args.clone()).unwrap();
        count += 1;
        assert!(count < 2000);
        let n = serde_json::to_vec(&chunk).unwrap().len();
        assert!(n <= args["max_bytes"].as_u64().unwrap() as usize);
        assert_eq!(chunk["budget"]["serialized_bytes"], n);
        assert_eq!(chunk["data"]["offset_bytes"], joined.len());
        joined.push_str(chunk["data"]["text"].as_str().unwrap());
        assert_eq!(chunk["data"]["next_offset_bytes"], joined.len());
        if chunk["has_more"] == false {
            assert!(chunk["next_cursor"].is_null());
            assert_eq!(chunk["data"]["total_bytes"], joined.len());
            return (joined, chunk);
        }
        args["cursor"] = chunk["next_cursor"].clone();
    }
}
#[test]
fn text_chunks_reconstruct_unicode_json_escaping_empty_and_json_documents() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let body = "中文🙂\n\t\"\\\u{0}甲".repeat(6000);
    let doc = json!({"root":{"type":"root","children":[{"type":"paragraph","children":[{"type":"text","text":body}]}]},"version":1});
    let db = Connection::open(dir.path().join("data.sqlite")).unwrap();
    db.execute(
        "UPDATE cards SET plain_text=?,content_json=? WHERE id=?",
        params![body, doc.to_string(), CARD_A],
    )
    .unwrap();
    for (field, expected, encoding) in [
        ("plain_text", body, "utf8_text"),
        ("content_json", doc.to_string(), "json"),
    ] {
        let (actual, chunk) = collect(
            &s,
            json!({"entity_type":"card","entity_id":CARD_A,"field":field,"max_bytes":2048}),
        );
        assert_eq!(actual, expected);
        assert_eq!(chunk["data"]["encoding"], encoding);
    }
    db.execute("UPDATE cards SET plain_text='' WHERE id=?", [CARD_A])
        .unwrap();
    let empty = text(
        &s,
        json!({"entity_type":"card","entity_id":CARD_A,"field":"plain_text","max_bytes":2048}),
    )
    .unwrap();
    assert_eq!(empty["data"]["text"], "");
    assert_eq!(empty["has_more"], false);
}
#[test]
fn every_oversized_context_field_recovers_through_bounded_versioned_reads() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_reading_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let db = Connection::open(dir.path().join("data.sqlite")).unwrap();
    let reference: String = db
        .query_row(
            "SELECT reference_id FROM card_references WHERE card_id=? LIMIT 1",
            [CARD_A],
            |r| r.get(0),
        )
        .unwrap();
    let edge: String = db
        .query_row(
            "SELECT id FROM edges WHERE source_id=? OR target_id=? LIMIT 1",
            params![CARD_A, CARD_A],
            |r| r.get(0),
        )
        .unwrap();
    let long = "中文🙂\n\"\\".repeat(6000);
    for (sql, id) in [
        ("UPDATE regions SET description=? WHERE id=?", REGION),
        ("UPDATE cards SET plain_text=? WHERE id=?", CARD_A),
        (
            "UPDATE bibliography SET notes=? WHERE id=?",
            reference.as_str(),
        ),
        ("UPDATE edges SET detail=? WHERE id=?", edge.as_str()),
        ("UPDATE card_references SET note=? WHERE card_id=?", CARD_A),
        ("UPDATE asset_usages SET alt=? WHERE card_id=?", CARD_A),
    ] {
        assert!(db.execute(sql, params![long, id]).unwrap() > 0);
    }
    let mut cursor = Value::Null;
    let mut recovered = std::collections::BTreeSet::new();
    loop {
        let page = s
            .agent_region_context(
                serde_json::from_value::<RegionContextRead>(
                    json!({"region_id":REGION,"max_bytes":16384,"cursor":cursor}),
                )
                .unwrap(),
                &AgentPolicy::default(),
            )
            .unwrap();
        let mut records = vec![&page["data"]["region"]];
        for section in ["cards", "references", "edges", "card_references", "images"] {
            records.extend(page["data"][section].as_array().unwrap());
        }
        for record in records {
            if let Some(recoveries) = record["omitted"]["recoveries"].as_array() {
                for recovery in recoveries {
                    assert_eq!(recovery["name"], "tb_get_text");
                    let args = recovery["arguments"].clone();
                    assert!(args["expected_sha256"].is_string());
                    let (actual, _) = collect(&s, args.clone());
                    assert_eq!(actual, long);
                    recovered.insert(args["entity_type"].as_str().unwrap().to_owned());
                }
            }
        }
        if page["has_more"] == false {
            break;
        }
        cursor = page["next_cursor"].clone();
    }
    for kind in [
        "region",
        "card",
        "reference",
        "edge",
        "card_reference",
        "image_usage",
    ] {
        assert!(recovered.contains(kind), "missing {kind}");
    }
}
#[test]
fn text_continuation_checks_version_exact_value_parameters_and_current_grants() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let db = Connection::open(dir.path().join("data.sqlite")).unwrap();
    db.execute(
        "UPDATE cards SET plain_text=? WHERE id=?",
        params!["中🙂".repeat(5000), CARD_A],
    )
    .unwrap();
    let args =
        json!({"entity_type":"card","entity_id":CARD_A,"field":"plain_text","max_bytes":2048});
    let page = text(&s, args.clone()).unwrap();
    let mut next = args.clone();
    next["cursor"] = page["next_cursor"].clone();
    let mut wrong = next.clone();
    wrong["field"] = json!("title");
    assert_eq!(
        text(&s, wrong).unwrap_err().response()["error"]["code"],
        "VALIDATION_ERROR"
    );
    let mut first = args.clone();
    first["expected_sha256"] = page["data"]["value_sha256"].clone();
    // Even a field alteration without a revision change cannot mix chunks.
    db.execute(
        "UPDATE cards SET plain_text=? WHERE id=?",
        params!["另🙂".repeat(5000), CARD_A],
    )
    .unwrap();
    for a in [next.clone(), first] {
        assert_eq!(
            text(&s, a).unwrap_err().response()["error"]["code"],
            "STALE_CURSOR"
        );
    }
    grant(&s, &[]);
    assert_eq!(
        text(&s, next).unwrap_err().response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    grant(&s, &[WORKSPACE_ID]);
    let ceiling = AgentPolicy {
        allow_write: false,
        workspace_ids: Some(vec![]),
    };
    assert_eq!(
        s.agent_text(
            serde_json::from_value::<AgentTextRead>(args).unwrap(),
            &ceiling
        )
        .unwrap_err()
        .response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    assert_eq!(
        text(
            &s,
            json!({"entity_type":"card","entity_id":CARD_A,"field":"plain_text; DROP TABLE cards"})
        )
        .unwrap_err()
        .response()["error"]["code"],
        "VALIDATION_ERROR"
    );
}
#[test]
fn visible_shared_changes_emit_redacted_invalidation_and_preserve_incremental_paging() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    let reference = run(
        &s,
        json!({"kind":"put_reference","include_board_id":BOARD_ID,"reference":{"title":"Shared","raw_citation":"Shared citation"}}),
    );
    let hidden = run(
        &s,
        json!({"kind":"create_workspace","name":"SECRET_PROJECT"}),
    );
    run(
        &s,
        json!({"kind":"create_rich_card","board_id":hidden["data"]["board_id"],"title":"SECRET_CARD","plain_text":"SECRET","reference_ids":[reference["data"]["id"]]}),
    );
    grant(&s, &[WORKSPACE_ID]);
    let before = read(&s, "get_changes", json!({}))["change_seq"]
        .as_i64()
        .unwrap();
    run(
        &s,
        json!({"kind":"patch_reference","id":reference["data"]["id"],"expected_revision":reference["revision"],"patch":{"notes":"Changed shared notes"}}),
    );
    run(
        &s,
        json!({"kind":"update_card","id":CARD_A,"expected_revision":s.get_card(CARD_A).unwrap().revision,"patch":{"title":"Visible change"}}),
    );
    let first = read(&s, "get_changes", json!({"after_seq":before,"limit":1}));
    assert_eq!(first["data"][0]["kind"], "scope_invalidated");
    assert_eq!(first["data"][0]["requires_refresh"], true);
    assert_eq!(first["data"][0].as_object().unwrap().len(), 3);
    assert!(!first.to_string().contains("SECRET"));
    assert!(
        !first
            .to_string()
            .contains(hidden["data"]["id"].as_str().unwrap())
    );
    assert_eq!(first["has_more"], true);
    let next = read(
        &s,
        "get_changes",
        json!({"after_seq":first["change_seq"],"limit":1}),
    );
    assert_eq!(next["data"][0]["entity_id"], CARD_A);
    assert_eq!(next["has_more"], false);
    assert_eq!(
        read(
            &s,
            "get_reference",
            json!({"reference_id":reference["data"]["id"]})
        )["data"]["notes"],
        "Changed shared notes"
    );
}
