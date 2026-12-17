use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use thoughtboard_core::{
    AgentGrant, AgentPolicy, AgentRead, AgentTextRead, BOARD_ID, CARD_A, CARD_B, DomainCommand,
    RegionContextRead, Store, WORKSPACE_ID,
};

const REGION: &str = "00000000-0000-4000-8000-000000000031";
fn run(s: &Store, action: Value) -> Value {
    let command: DomainCommand = serde_json::from_value(
        json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}),
    )
    .unwrap();
    s.execute(command, "user").unwrap()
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
fn read(s: &Store, kind: &str, args: Value) -> thoughtboard_core::Result<Value> {
    s.agent_read(
        kind,
        serde_json::from_value::<AgentRead>(args).unwrap(),
        &AgentPolicy::default(),
    )
}
fn context(s: &Store, args: Value) -> thoughtboard_core::Result<Value> {
    s.agent_region_context(
        serde_json::from_value::<RegionContextRead>(args).unwrap(),
        &AgentPolicy::default(),
    )
}
fn region(s: &Store, board: &str, name: &str, description: &str) -> String {
    let result = run(
        s,
        json!({"kind":"create_region","board_id":board,"name":name,"path":"M0 0H100V100H0Z"}),
    );
    run(
        s,
        json!({"kind":"style_region","id":result["data"]["id"],"expected_revision":result["revision"],"name":name,"description":description,"color":"#245b50","fill_visible":true,"fill_opacity":0.08,"border_visible":true,"label_visible":true}),
    );
    result["data"]["id"].as_str().unwrap().into()
}
fn assert_bytes(page: &Value, cap: usize) {
    let bytes = serde_json::to_vec(page).unwrap().len();
    assert!(bytes <= cap, "{bytes} > {cap}");
    assert_eq!(page["budget"]["serialized_bytes"], bytes);
}

#[test]
fn region_search_disambiguates_chinese_names_filters_scopes_and_never_leaks_hidden_paths() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    let first = region(&s, BOARD_ID, "热应力", "比较温差与裂纹");
    let second_board = run(
        &s,
        json!({"kind":"create_board","workspace_id":WORKSPACE_ID,"name":"复核画板"}),
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let second = region(&s, &second_board, "热应力", "另一组想法");
    let hidden = run(
        &s,
        json!({"kind":"create_workspace","name":"SECRET_PROJECT"}),
    );
    let hidden_id = region(
        &s,
        hidden["data"]["board_id"].as_str().unwrap(),
        "热应力 SECRET_REGION",
        "SECRET_DESCRIPTION",
    );
    grant(&s, &[WORKSPACE_ID]);
    let found = read(&s, "search", json!({"scope":"regions","query":"热应力"})).unwrap();
    assert_eq!(found["data"].as_array().unwrap().len(), 2);
    assert!(!found.to_string().contains("SECRET"));
    assert!(!found.to_string().contains(&hidden_id));
    for item in found["data"].as_array().unwrap() {
        assert_eq!(item["workspace_id"], WORKSPACE_ID);
        assert!(item["workspace_name"].is_string());
        assert!(item["board_name"].is_string());
        assert_eq!(item["name"], "热应力");
    }
    for (args, id) in [
        (json!({"scope":"regions","query":"温差与裂纹"}), &first),
        (
            json!({"scope":"regions","query":"热应力","workspace_id":WORKSPACE_ID,"board_id":second_board}),
            &second,
        ),
    ] {
        let result = read(&s, "search", args).unwrap();
        assert_eq!(result["data"].as_array().unwrap().len(), 1);
        assert_eq!(result["data"][0]["id"], *id);
    }
    assert_eq!(
        read(
            &s,
            "search",
            json!({"scope":"regions","query":"不存在的区域"})
        )
        .unwrap()["data"],
        json!([])
    );
    assert_eq!(
        read(&s, "search", json!({"scope":"cards","query":"热应力"})).unwrap()["data"],
        json!([])
    );
    assert_eq!(
        read(&s, "search", json!({"scope":"references","query":"热应力"})).unwrap()["data"],
        json!([])
    );
    assert_eq!(
        read(&s, "search", json!({"query":"热应力"})).unwrap()["data"],
        found["data"]
    );
    let page = read(
        &s,
        "search",
        json!({"scope":"regions","query":"热应力","limit":1}),
    )
    .unwrap();
    let next = read(
        &s,
        "search",
        json!({"scope":"regions","query":"热应力","limit":1,"cursor":page["next_cursor"]}),
    )
    .unwrap();
    assert_ne!(page["data"][0]["id"], next["data"][0]["id"]);
    assert!(next["next_cursor"].is_null());
    assert_eq!(
        read(
            &s,
            "search",
            json!({"scope":"regions","query":"热应力","board_id":hidden["data"]["board_id"]})
        )
        .unwrap_err()
        .response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    let capped = AgentPolicy {
        allow_write: false,
        workspace_ids: Some(vec![]),
    };
    assert_eq!(
        s.agent_read(
            "search",
            serde_json::from_value(json!({"scope":"regions","query":"热应力"})).unwrap(),
            &capped
        )
        .unwrap()["data"],
        json!([])
    );
}

#[test]
fn context_preserves_semantics_bodies_citations_arrows_and_external_endpoints_without_writes() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_reading_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let revision = read(&s, "get_region", json!({"region_id":REGION})).unwrap()["revision"].clone();
    let free = "00000000-0000-4000-8000-000000000016";
    run(
        &s,
        json!({"kind":"set_region_members","id":REGION,"expected_revision":revision,"include_ids":[free],"exclude_ids":[CARD_B]}),
    );
    let before = s.snapshot().unwrap();
    let page = context(&s, json!({"region_id":REGION})).unwrap();
    assert_bytes(&page, 262_144);
    assert_eq!(page["coverage"]["all_text_in_this_response"], true);
    assert_eq!(page["has_more"], false);
    let data = &page["data"];
    let cards = data["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 4);
    assert!(cards.iter().any(|c| c["id"] == free)); // Outside the region's geometry; no citations.
    assert!(!cards.iter().any(|c| c["id"] == CARD_B)); // Explicit exclusion wins.
    let members: BTreeSet<&str> = cards.iter().map(|c| c["id"].as_str().unwrap()).collect();
    for card in cards {
        let original = s.get_card(card["id"].as_str().unwrap()).unwrap();
        assert_eq!(card["plain_text"], original.plain_text);
        assert_eq!(card["revision"], original.revision);
        assert!(card.get("content_json").is_none());
    }
    let memberships = data["memberships"].as_array().unwrap();
    assert!(memberships.iter().all(|m| m["source"] != "manual_exclude"));
    assert!(memberships.iter().any(|m| m["region_id"] != REGION));
    assert!(
        !data["card_references"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["card_id"] == free)
    );
    let ref_ids: BTreeSet<&str> = data["card_references"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["reference_id"].as_str().unwrap())
        .collect();
    assert_eq!(data["references"].as_array().unwrap().len(), ref_ids.len());
    for reference in data["references"].as_array().unwrap() {
        let original = read(&s, "get_reference", json!({"reference_id":reference["id"]})).unwrap();
        for (key, value) in reference.as_object().unwrap() {
            assert_eq!(value, &original["data"][key]);
        }
    }
    let all_edges = read(&s, "get_edges", json!({"board_id":BOARD_ID})).unwrap();
    let expected: Vec<_> = all_edges["data"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| {
            members.contains(e["source_id"].as_str().unwrap())
                || members.contains(e["target_id"].as_str().unwrap())
        })
        .collect();
    assert_eq!(data["edges"].as_array().unwrap().len(), expected.len());
    for edge in &expected {
        let actual = data["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == edge["id"])
            .unwrap();
        for (key, value) in edge.as_object().unwrap() {
            assert_eq!(&actual[key], value);
        }
    }
    assert!(
        data["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["scope"] == "internal")
    );
    assert!(
        data["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["scope"] == "external")
    );
    assert_eq!(data["external_cards"].as_array().unwrap().len(), 1);
    assert_eq!(data["external_cards"][0]["id"], CARD_B);
    assert!(data["external_cards"][0].get("plain_text").is_none());
    assert_eq!(data["images"][0]["card_id"], CARD_A);
    assert!(data["images"][0]["asset_id"].is_string());
    assert!(data["images"][0].get("relative_path").is_none());
    assert_eq!(s.snapshot().unwrap(), before);
}

#[test]
fn context_pages_over_100_members_and_dense_links_with_independent_offsets_and_byte_budget() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    // Large synthetic fixture avoids expensive command-history snapshots during setup.
    let mut db = Connection::open(dir.path().join("data.sqlite")).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute("DELETE FROM region_memberships WHERE region_id=?", [REGION])
        .unwrap();
    for i in 0..107 {
        let id = format!("bulk-{i:04}");
        tx.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height) VALUES(?,?,?,'{}',?,0,0,280,200)",params![id,BOARD_ID,format!("卡 {i}"),"材料".repeat(500)]).unwrap();
        tx.execute("INSERT INTO region_memberships(region_id,card_id,board_id,source) VALUES(?,?,?,'manual_include')",params![REGION,id,BOARD_ID]).unwrap();
        tx.execute("INSERT INTO edges(id,board_id,source_id,target_id,bullets_json,detail) VALUES(?,?,?,?,'[\"关系\"]',?)",params![format!("edge-{i:04}"),BOARD_ID,id,CARD_B,"证据说明".repeat(300)]).unwrap();
    }
    tx.commit().unwrap();
    let mut cursor = Value::Null;
    let mut cards = BTreeSet::new();
    let mut edges = BTreeSet::new();
    let mut links = BTreeSet::new();
    let mut external = BTreeSet::new();
    let mut pages = 0;
    loop {
        let page = context(
            &s,
            json!({"region_id":REGION,"limit":100,"max_bytes":16384,"cursor":cursor}),
        )
        .unwrap();
        pages += 1;
        assert!(pages < 200);
        assert_bytes(&page, 16384);
        assert_eq!(page["coverage"]["records_with_omissions"], 0);
        assert_eq!(page["coverage"]["sections"]["cards"]["total"], 107);
        assert_eq!(page["coverage"]["all_records_in_this_response"], false);
        for (key, set) in [
            ("cards", &mut cards),
            ("edges", &mut edges),
            ("external_cards", &mut external),
        ] {
            for item in page["data"][key].as_array().unwrap() {
                assert!(set.insert(item["id"].as_str().unwrap().to_owned()));
            }
        }
        for item in page["data"]["memberships"].as_array().unwrap() {
            assert!(links.insert((item["card_id"].to_string(), item["region_id"].to_string())));
        }
        cursor = page["next_cursor"].clone();
        if !page["has_more"].as_bool().unwrap() {
            assert!(cursor.is_null());
            for value in page["coverage"]["sections"].as_object().unwrap().values() {
                assert_eq!(value["remaining"], 0);
            }
            break;
        }
    }
    assert!(pages > 2);
    assert_eq!(
        (cards.len(), edges.len(), links.len(), external.len()),
        (107, 107, 107, 1)
    );
}

#[test]
fn oversized_fields_have_explicit_recovery_and_empty_regions_are_complete() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let empty = region(&s, BOARD_ID, "空区域", "");
    let page = context(&s, json!({"region_id":empty,"max_bytes":16384})).unwrap();
    assert_eq!(page["coverage"]["all_text_in_this_response"], true);
    assert_eq!(page["data"]["cards"], json!([]));
    let db = Connection::open(dir.path().join("data.sqlite")).unwrap();
    let body = "超长但仍完整保存的中文内容".repeat(8000);
    db.execute(
        "UPDATE cards SET plain_text=? WHERE id=?",
        params![body, CARD_A],
    )
    .unwrap();
    db.execute(
        "UPDATE regions SET description=? WHERE id=?",
        params!["长说明".repeat(10000), REGION],
    )
    .unwrap();
    let page = context(&s, json!({"region_id":REGION,"max_bytes":16384})).unwrap();
    assert_bytes(&page, 16384);
    assert_eq!(page["coverage"]["all_text_in_this_response"], false);
    assert_eq!(
        page["data"]["region"]["omitted"]["fields"],
        json!(["description"])
    );
    let card = page["data"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == CARD_A)
        .unwrap();
    assert!(card.get("plain_text").is_none());
    assert_eq!(card["omitted"]["fields"], json!(["plain_text"]));
    assert_eq!(card["omitted"]["fetch"]["name"], "tb_get_text");
    let mut args = card["omitted"]["fetch"]["arguments"].clone();
    let mut joined = String::new();
    loop {
        let chunk = s
            .agent_text(
                serde_json::from_value::<AgentTextRead>(args.clone()).unwrap(),
                &AgentPolicy::default(),
            )
            .unwrap();
        assert_bytes(&chunk, 16384);
        joined.push_str(chunk["data"]["text"].as_str().unwrap());
        if chunk["has_more"] == false {
            break;
        }
        args["cursor"] = chunk["next_cursor"].clone();
    }
    assert_eq!(joined, body);
    assert_eq!(
        read(&s, "get_card", json!({"card_id":CARD_A})).unwrap()["data"]["plain_text"],
        body
    );
}

#[test]
fn context_cursors_are_bound_stale_on_edits_and_revocation_is_checked_before_cursor_details() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_reading_demo().unwrap();
    assert_eq!(
        context(&s, json!({"region_id":REGION}))
            .unwrap_err()
            .response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    grant(&s, &[WORKSPACE_ID]);
    let page = context(&s, json!({"region_id":REGION,"limit":1})).unwrap();
    let cursor = &page["next_cursor"];
    assert!(cursor.is_string());
    for args in [
        json!({"region_id":REGION,"limit":2,"cursor":cursor}),
        json!({"region_id":REGION,"limit":1,"max_bytes":16384,"cursor":cursor}),
        json!({"region_id":"00000000-0000-4000-8000-000000000032","limit":1,"cursor":cursor}),
        json!({"region_id":REGION,"cursor":"bad"}),
        json!({"region_id":REGION,"limit":101}),
        json!({"region_id":REGION,"max_bytes":100}),
    ] {
        assert_eq!(
            context(&s, args).unwrap_err().response()["error"]["code"],
            "VALIDATION_ERROR"
        );
    }
    let capped = AgentPolicy {
        allow_write: false,
        workspace_ids: Some(vec![]),
    };
    assert_eq!(
        s.agent_region_context(
            serde_json::from_value(json!({"region_id":REGION})).unwrap(),
            &capped
        )
        .unwrap_err()
        .response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    run(
        &s,
        json!({"kind":"update_card","id":CARD_A,"expected_revision":s.get_card(CARD_A).unwrap().revision,"patch":{"title":"新版本"}}),
    );
    assert_eq!(
        context(&s, json!({"region_id":REGION,"limit":1,"cursor":cursor}))
            .unwrap_err()
            .response()["error"]["code"],
        "STALE_CURSOR"
    );
    grant(&s, &[]);
    assert_eq!(
        context(&s, json!({"region_id":REGION,"limit":1,"cursor":cursor}))
            .unwrap_err()
            .response()["error"]["code"],
        "NOT_AUTHORIZED"
    );
    assert_eq!(
        context(&s, json!({"region_id":"not-real"}))
            .unwrap_err()
            .response()["error"],
        context(&s, json!({"region_id":REGION}))
            .unwrap_err()
            .response()["error"]
    );
}

#[test]
fn context_pages_ignore_preferences_unrelated_cards_and_hidden_projects() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_reading_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let first = context(&s, json!({"region_id":REGION,"limit":1})).unwrap();
    let mut prefs = s.snapshot().unwrap()["data"]["preferences"].clone();
    prefs["value"]["sidebar_width"] = json!(410);
    run(
        &s,
        json!({"kind":"set_preferences","expected_revision":prefs["revision"],"preferences":prefs["value"]}),
    );
    let hidden = run(
        &s,
        json!({"kind":"create_workspace","name":"SECRET_PROJECT"}),
    );
    run(
        &s,
        json!({"kind":"create_rich_card","board_id":hidden["data"]["board_id"],"title":"SECRET_CARD","plain_text":"private"}),
    );
    run(
        &s,
        json!({"kind":"create_rich_card","board_id":BOARD_ID,"title":"Unrelated free card","plain_text":"not a member or endpoint"}),
    );
    let continued = context(
        &s,
        json!({"region_id":REGION,"limit":1,"cursor":first["next_cursor"]}),
    )
    .unwrap();
    assert_eq!(continued["snapshot_id"], first["snapshot_id"]);
    assert!(continued["change_seq"].as_i64().unwrap() > first["change_seq"].as_i64().unwrap());
    assert!(!continued.to_string().contains("SECRET"));
    assert_eq!(continued["coverage"]["sections"]["cards"]["offset"], 1);
}

#[test]
fn related_reference_membership_edge_image_and_path_changes_invalidate_context() {
    for sql in [
        "UPDATE bibliography SET notes='updated',revision=revision+1 WHERE id IN(SELECT reference_id FROM card_references WHERE card_id='00000000-0000-4000-8000-000000000011')",
        "UPDATE region_memberships SET source='manual_exclude' WHERE region_id='00000000-0000-4000-8000-000000000031' AND card_id='00000000-0000-4000-8000-000000000011'",
        "UPDATE edges SET detail='changed',revision=revision+1 WHERE source_id='00000000-0000-4000-8000-000000000011' OR target_id='00000000-0000-4000-8000-000000000011'",
        "UPDATE asset_usages SET alt='updated caption' WHERE card_id='00000000-0000-4000-8000-000000000011'",
        "UPDATE card_references SET note='updated association' WHERE card_id='00000000-0000-4000-8000-000000000011'",
        "UPDATE boards SET name='renamed path',revision=revision+1 WHERE id='00000000-0000-4000-8000-000000000002'",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(dir.path()).unwrap();
        s.seed_reading_demo().unwrap();
        grant(&s, &[WORKSPACE_ID]);
        let page = context(&s, json!({"region_id":REGION,"limit":1})).unwrap();
        let db = Connection::open(dir.path().join("data.sqlite")).unwrap();
        assert!(
            db.execute(sql, []).unwrap() > 0,
            "fixture must change a dependency: {sql}"
        );
        assert_eq!(
            context(
                &s,
                json!({"region_id":REGION,"limit":1,"cursor":page["next_cursor"]})
            )
            .unwrap_err()
            .response()["error"]["code"],
            "STALE_CURSOR",
            "{sql}"
        );
    }
}

#[test]
fn local_annotation_is_scoped_searchable_and_undoable() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    let seed = s.seed_demo().unwrap();
    grant(&s, &[WORKSPACE_ID]);
    let rid = seed["data"]["links"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["card_id"] == CARD_A)
        .unwrap()["reference_id"]
        .clone();
    let action = |target: Value| json!({"kind":"set_card_references","card_id":CARD_A,"reference_ids":[rid],"expected_revision":1,"annotations":[{"reference_id":target,"role":"opposes","note":"第 17 页 · 图 3b"}]});
    let cmd = |a: Value| {
        serde_json::from_value::<DomainCommand>(
            json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":a}),
        )
        .unwrap()
    };
    assert!(s.execute(cmd(action(json!("unlinked"))), "user").is_err());
    let edited = run(&s, action(rid.clone()));
    assert!(s.execute(cmd(action(rid.clone())), "user").is_err());
    let args = json!({"reference_id":rid,"board_id":BOARD_ID,"role":"opposes"});
    let rows = read(&s, "get_reference", args.clone()).unwrap();
    assert_eq!(rows["data"]["cards"][0]["note"], "第 17 页 · 图 3b");
    assert_eq!(
        read(&s, "search", json!({"scope":"cards","query":"图 3b"})).unwrap()["data"][0]["id"],
        CARD_A
    );
    let seq = edited["change_seq"].as_i64().unwrap();
    let history = s.card_history(seq).unwrap();
    assert_eq!(history, s.snapshot().unwrap()["data"]["history"]);
    run(
        &s,
        json!({"kind":"undo","expected_history_version":history["version"]}),
    );
    assert!(s.card_history(seq).unwrap().is_null());
    assert_eq!(
        read(&s, "get_reference", args.clone()).unwrap()["data"]["cards"],
        json!([])
    );
    grant(&s, &[]);
    assert!(read(&s, "get_reference", args).is_err());
}
