use serde_json::{Value, json};
use thoughtboard_core::{AgentGrant, AgentPolicy, AgentRead, DomainCommand, Store};
fn run(store: &Store, action: Value) -> Value {
    store
        .execute(
            serde_json::from_value::<DomainCommand>(
                json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}),
            )
            .unwrap(),
            "user",
        )
        .unwrap()
}
fn text(text: &str, format: i64) -> Value {
    json!({"type":"text","version":1,"text":text,"format":format,"style":"color: red","mode":"normal","detail":0})
}
fn rich() -> Value {
    json!({"root":{"type":"root","version":1,"children":[
        {"type":"paragraph","version":1,"children":[text("热",0),text("应力",1),text("与裂纹",0)]},
        {"type":"paragraph","version":1,"children":[]},
        {"type":"paragraph","version":1,"children":[text("第二段",0),{"type":"linebreak","version":1},text("换行",0)]},
        {"type":"list","version":1,"listType":"bullet","tag":"ul","start":1,"children":[
          {"type":"listitem","version":1,"value":1,"children":[text("项目一",0)]},
          {"type":"listitem","version":1,"value":2,"children":[text("项目二",0),{"type":"list","version":1,"listType":"bullet","tag":"ul","start":1,"children":[{"type":"listitem","version":1,"value":1,"children":[text("子项目",0)]}]}]}
        ]}
    ]}})
}
#[test]
fn inline_formats_blocks_images_and_search_have_independent_expected_text() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    let ws = run(&s, json!({"kind":"create_workspace","name":"文字投影"}));
    let b = &ws["data"]["board_id"];
    let asset = s
        .import_asset(include_bytes!(
            "../../../examples/fixtures/thermal-demo.png"
        ))
        .unwrap();
    let mut content = rich();
    content["root"]["children"].as_array_mut().unwrap().push(json!({"type":"paragraph","version":1,"children":[text("图前",0),{"type":"thought-image","version":1,"assetId":asset.id,"blockId":"image-block","crop":{"x":0,"y":0,"w":1,"h":1},"width":200,"alt":"保留原图"},text("图后",0)]}));
    let c = run(
        &s,
        json!({"kind":"create_rich_card","board_id":b,"title":"样本","content_json":content}),
    );
    let id = c["data"]["id"].as_str().unwrap();
    let saved = s.get_card(id).unwrap();
    assert_eq!(
        saved.plain_text,
        "热应力与裂纹\n\n第二段\n换行\n项目一\n项目二\n子项目\n图前\n图后"
    );
    assert_eq!(saved.content_json, content);
    let access = s.agent_access().unwrap();
    s.set_agent_access(
        access["revision"].as_i64().unwrap(),
        vec![AgentGrant {
            workspace_id: ws["data"]["id"].as_str().unwrap().into(),
            mode: "read".into(),
        }],
    )
    .unwrap();
    let found = s
        .agent_read(
            "search",
            AgentRead {
                query: "热应力".into(),
                scope: "cards".into(),
                ..Default::default()
            },
            &AgentPolicy::default(),
        )
        .unwrap();
    assert_eq!(found["data"][0]["id"], id);
}
fn old_projection(v: &Value, texts: &mut Vec<String>) {
    if v["type"] == "text" {
        texts.push(v["text"].as_str().unwrap().into());
    }
    if let Some(cs) = v["children"].as_array() {
        for c in cs {
            old_projection(c, texts);
        }
    }
}
fn old_plain(raw: &str) -> String {
    let v: Value = serde_json::from_str(raw).unwrap();
    let mut t = vec![];
    old_projection(&v["root"], &mut t);
    t.join("\n")
}
#[test]
fn v5_projection_upgrade_preserves_canonical_content_backup_and_undo_redo_branch() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    let ws = run(&s, json!({"kind":"create_workspace","name":"升级测试"}));
    let c = run(
        &s,
        json!({"kind":"create_rich_card","board_id":ws["data"]["board_id"],"title":"旧卡","content_json":rich()}),
    );
    let id = c["data"]["id"].as_str().unwrap();
    let mut next = rich();
    next["root"]["children"][0]["children"][0]["text"] = json!("新热");
    run(
        &s,
        json!({"kind":"update_card","id":id,"expected_revision":c["revision"],"patch":{"content_json":next}}),
    );
    let h = s.snapshot().unwrap()["data"]["history"]["version"].clone();
    run(&s, json!({"kind":"undo","expected_history_version":h}));
    let canonical = s.get_card(id).unwrap();
    let snap = s.snapshot().unwrap();
    let db = rusqlite::Connection::open(dir.path().join("data.sqlite")).unwrap();
    db.execute(
        "UPDATE cards SET plain_text=? WHERE id=?",
        rusqlite::params![old_plain(&canonical.content_json.to_string()), id],
    )
    .unwrap();
    let histories = db
        .prepare("SELECT id,delta_json FROM history_entries")
        .unwrap()
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .unwrap()
        .collect::<std::result::Result<Vec<_>, _>>()
        .unwrap();
    for (hid, raw) in histories {
        let mut ds: Vec<Value> = serde_json::from_str(&raw).unwrap();
        for d in &mut ds {
            if d["table"] == "cards" {
                for side in ["before", "after"] {
                    if let Some(raw) = d[side]["content_json"].as_str() {
                        let p = old_plain(raw);
                        d[side]["plain_text"] = json!(p);
                    }
                }
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            rusqlite::params![serde_json::to_string(&ds).unwrap(), hid],
        )
        .unwrap();
    }
    db.execute_batch(
        "DROP TABLE library_metadata; DROP TABLE agent_activity; PRAGMA user_version=5;",
    )
    .unwrap();
    drop(db);
    let fixed = Store::open(dir.path()).unwrap();
    assert_eq!(fixed.diagnostics().unwrap()["schema_version"], 6);
    let card = fixed.get_card(id).unwrap();
    assert_eq!(card, canonical);
    assert_eq!(
        fixed.snapshot().unwrap()["data"]["history"],
        snap["data"]["history"]
    );
    let backup = std::fs::read_dir(dir.path().join("backups"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let old = rusqlite::Connection::open(backup).unwrap();
    assert_eq!(
        old.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        5
    );
    assert_ne!(
        old.query_row("SELECT plain_text FROM cards WHERE id=?", [id], |r| r
            .get::<_, String>(0))
            .unwrap(),
        canonical.plain_text
    );
    let h = fixed.snapshot().unwrap()["data"]["history"]["version"].clone();
    run(&fixed, json!({"kind":"redo","expected_history_version":h}));
    assert_eq!(fixed.get_card(id).unwrap().content_json, next);
    assert!(
        fixed
            .get_card(id)
            .unwrap()
            .plain_text
            .starts_with("新热应力")
    );
    let h = fixed.snapshot().unwrap()["data"]["history"]["version"].clone();
    run(&fixed, json!({"kind":"undo","expected_history_version":h}));
    assert_eq!(
        Store::open(dir.path())
            .unwrap()
            .get_card(id)
            .unwrap()
            .content_json,
        canonical.content_json
    );
    assert_eq!(fixed.diagnostics().unwrap()["foreign_key_errors"], 0);
}
#[test]
fn object_references_bind_library_hierarchy_revision_and_current_permission() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    let id = thoughtboard_core::CARD_A;
    let reference = s.object_reference("card", id).unwrap();
    let token = reference["data"]["reference"].as_str().unwrap();
    assert_eq!(
        s.resolve_object_reference(token).unwrap()["data"]["stale"],
        false
    );
    assert!(
        s.agent_resolve_reference(token, &AgentPolicy::default())
            .is_err()
    );
    let a = s.agent_access().unwrap();
    s.set_agent_access(
        a["revision"].as_i64().unwrap(),
        vec![AgentGrant {
            workspace_id: thoughtboard_core::WORKSPACE_ID.into(),
            mode: "read".into(),
        }],
    )
    .unwrap();
    assert_eq!(
        s.agent_resolve_reference(token, &AgentPolicy::default())
            .unwrap()["data"]["id"],
        id
    );
    run(
        &s,
        json!({"kind":"update_card","id":id,"expected_revision":1,"patch":{"title":"新题目"}}),
    );
    assert_eq!(
        s.resolve_object_reference(token).unwrap()["data"]["stale"],
        true
    );
    let other = tempfile::tempdir().unwrap();
    assert!(
        Store::open(other.path())
            .unwrap()
            .resolve_object_reference(token)
            .is_err()
    );
    assert!(
        s.resolve_object_reference(
            &token.replace(thoughtboard_core::BOARD_ID, thoughtboard_core::CARD_B)
        )
        .is_err()
    );
    let reopened = Store::open(dir.path()).unwrap();
    assert_eq!(
        reopened.object_reference("card", id).unwrap()["data"]["library_id"],
        reference["data"]["library_id"]
    );
    let a = s.agent_access().unwrap();
    s.set_agent_access(a["revision"].as_i64().unwrap(), vec![])
        .unwrap();
    assert!(
        s.agent_resolve_reference(token, &AgentPolicy::default())
            .is_err()
    );
    let entry = &s.snapshot().unwrap()["data"]["history"]["entries"][0];
    let receipt = s.history_receipt(entry["id"].as_i64().unwrap()).unwrap();
    assert_eq!(receipt["data"]["objects"][0]["id"], id);
    assert_eq!(receipt["data"]["counts"]["updated"], 1);
    assert!(
        receipt["data"]["objects"][0]["after"]
            .as_str()
            .unwrap()
            .contains("新题目")
    );
    let seq = s.snapshot().unwrap()["change_seq"].clone();
    s.record_agent_request("test-client", "tb_get_card")
        .unwrap();
    assert_eq!(s.snapshot().unwrap()["change_seq"], seq);
    assert_eq!(
        s.agent_status().unwrap()["data"]["clients"][0]["last_tool"],
        "tb_get_card"
    );
}

#[test]
fn v5_legacy_empty_blocks_in_live_cards_and_history_do_not_block_upgrade() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let ws = run(
        &store,
        json!({"kind":"create_workspace","name":"Legacy empty blocks"}),
    );
    let bad = json!({"root":{"type":"root","version":1,"children":[{"type":"paragraph","version":1},{"type":"list","version":1,"children":null}]}});
    let mut ids = Vec::new();
    for _ in 0..2 {
        let c = run(
            &store,
            json!({"kind":"create_rich_card","board_id":ws["data"]["board_id"],"title":"Legacy","plain_text":""}),
        );
        let id = c["data"]["id"].as_str().unwrap().to_owned();
        let db = rusqlite::Connection::open(dir.path().join("data.sqlite")).unwrap();
        db.execute(
            "UPDATE cards SET content_json=? WHERE id=?",
            rusqlite::params![bad.to_string(), id],
        )
        .unwrap();
        let (hid, raw): (i64, String) = db
            .query_row(
                "SELECT id,delta_json FROM history_entries ORDER BY id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let mut delta: Value = serde_json::from_str(&raw).unwrap();
        for d in delta.as_array_mut().unwrap() {
            if d["table"] == "cards" && d["after"]["id"] == id {
                d["after"]["content_json"] = json!(bad.to_string());
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            rusqlite::params![delta.to_string(), hid],
        )
        .unwrap();
        ids.push(id);
    }
    // First card is now valid; its old before-image exists only in history.
    let old = store.get_card(&ids[0]).unwrap();
    run(
        &store,
        json!({"kind":"update_card","id":ids[0],"expected_revision":old.revision,"patch":{"content_json":thoughtboard_core::text_content("valid now")}}),
    );
    let db = rusqlite::Connection::open(dir.path().join("data.sqlite")).unwrap();
    db.execute_batch(
        "DROP TABLE library_metadata; DROP TABLE agent_activity; PRAGMA user_version=5;",
    )
    .unwrap();
    drop(db);
    let upgraded = Store::open(dir.path()).unwrap();
    assert_eq!(upgraded.get_card(&ids[1]).unwrap().content_json, bad);
    assert_eq!(upgraded.get_card(&ids[1]).unwrap().plain_text, "\n");
    let h = upgraded.snapshot().unwrap()["data"]["history"]["version"].clone();
    run(
        &upgraded,
        json!({"kind":"undo","expected_history_version":h}),
    );
    assert_eq!(upgraded.get_card(&ids[0]).unwrap().content_json, bad);
    assert_eq!(upgraded.get_card(&ids[0]).unwrap().plain_text, "\n");
    let attempt:DomainCommand=serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":{"kind":"update_card","id":ids[0],"expected_revision":upgraded.get_card(&ids[0]).unwrap().revision,"patch":{"content_json":bad}}})).unwrap();
    assert!(upgraded.execute(attempt, "user").is_err());
}
