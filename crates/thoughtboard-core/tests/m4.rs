use serde_json::{Value, json};
use thoughtboard_core::{
    AgentBatch, AgentGrant, AgentPolicy, AgentRead, BOARD_ID, CARD_A, CARD_B, DomainCommand, Store,
    WORKSPACE_ID,
};
fn command(action: Value) -> DomainCommand {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}))
        .unwrap()
}
fn run(s: &Store, a: Value) -> Value {
    s.execute(command(a), "user").unwrap()
}
fn snapshot(s: &Store) -> Value {
    s.snapshot().unwrap()
}
fn grant(s: &Store, entries: Vec<(&str, &str)>) {
    s.set_agent_access(
        s.agent_access().unwrap()["revision"].as_i64().unwrap(),
        entries
            .into_iter()
            .map(|(id, mode)| AgentGrant {
                workspace_id: id.into(),
                mode: mode.into(),
            })
            .collect(),
    )
    .unwrap();
}
fn policy() -> AgentPolicy {
    AgentPolicy {
        allow_write: true,
        workspace_ids: None,
    }
}
fn read(s: &Store, kind: &str, args: Value) -> thoughtboard_core::Result<Value> {
    s.agent_read(
        kind,
        serde_json::from_value::<AgentRead>(args).unwrap(),
        &policy(),
    )
}
fn batch(commands: Value, dry_run: bool) -> AgentBatch {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"commands":commands,"dry_run":dry_run})).unwrap()
}
fn history(s: &Store, redo: bool) {
    run(
        s,
        json!({"kind":if redo{"redo"}else{"undo"},"expected_history_version":snapshot(s)["data"]["history"]["version"]}),
    );
}
fn update(s: &Store, id: &str, title: &str) -> DomainCommand {
    command(
        json!({"kind":"update_card","id":id,"expected_revision":s.get_card(id).unwrap().revision,"patch":{"title":title}}),
    )
}

#[test]
fn grants_are_default_deny_live_revocable_and_launch_ceiling_cannot_expand_them() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    assert_eq!(
        read(&s, "list_workspaces", json!({})).unwrap()["data"],
        json!([])
    );
    for (kind, args) in [
        ("get_card", json!({"card_id":CARD_A})),
        ("get_board_outline", json!({"board_id":BOARD_ID})),
    ] {
        assert_eq!(
            read(&s, kind, args).unwrap_err().response()["error"]["code"],
            "NOT_AUTHORIZED"
        );
    }
    grant(&s, vec![(WORKSPACE_ID, "read")]);
    assert_eq!(
        read(&s, "get_card", json!({"card_id":CARD_A})).unwrap()["data"]["title"],
        "温度场的差异"
    );
    assert!(
        s.agent_execute(update(&s, CARD_A, "Denied"), &policy(), "mcp:test")
            .is_err()
    );
    grant(&s, vec![(WORKSPACE_ID, "write")]);
    assert!(
        s.agent_execute(
            update(&s, CARD_A, "Denied"),
            &AgentPolicy::default(),
            "mcp:test"
        )
        .is_err()
    );
    let capped = AgentPolicy {
        allow_write: true,
        workspace_ids: Some(vec!["unknown".into()]),
    };
    assert_eq!(
        s.agent_read("list_workspaces", AgentRead::default(), &capped)
            .unwrap()["data"],
        json!([])
    );
    let c = update(&s, CARD_A, "Agent edit");
    s.agent_execute(c.clone(), &policy(), "mcp:test").unwrap();
    grant(&s, vec![]);
    assert!(s.agent_execute(c, &policy(), "mcp:test").is_err());
    history(&s, false);
    assert_eq!(s.agent_access().unwrap()["data"][0]["mode"], "none");
    let v = s.agent_access().unwrap()["revision"].as_i64().unwrap();
    assert!(s.set_agent_access(v - 1, vec![]).is_err());
}

#[test]
fn reads_search_assets_paging_and_changes_do_not_leak_hidden_projects() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let secret = run(
        &s,
        json!({"kind":"create_workspace","name":"SECRET_PROJECT"}),
    );
    let sb = &secret["data"]["board_id"];
    let hidden = run(
        &s,
        json!({"kind":"create_rich_card","board_id":sb,"title":"SECRET_CARD","plain_text":"SECRET_CONTENT"}),
    );
    let hidden_ref = run(
        &s,
        json!({"kind":"put_reference","include_board_id":sb,"reference":{"title":"SECRET_REFERENCE","raw_citation":"SECRET_CITATION"}}),
    );
    grant(&s, vec![(WORKSPACE_ID, "write")]);
    for value in [
        read(&s, "list_workspaces", json!({})).unwrap(),
        read(&s, "search", json!({})).unwrap(),
        read(&s, "get_changes", json!({})).unwrap(),
    ] {
        assert!(!value.to_string().contains("SECRET"));
        assert!(
            !value
                .to_string()
                .contains(hidden["data"]["id"].as_str().unwrap())
        );
    }
    assert!(
        read(
            &s,
            "get_reference",
            json!({"reference_id":hidden_ref["data"]["id"]})
        )
        .is_err()
    );
    assert!(read(&s, "get_card", json!({"card_id":hidden["data"]["id"]})).is_err());
    let body = s.get_card(CARD_A).unwrap().content_json;
    let asset = body["root"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "thought-image")
        .unwrap()["assetId"]
        .clone();
    assert!(
        s.agent_asset_bytes(asset.as_str().unwrap(), &policy())
            .is_ok()
    );
    let page = read(
        &s,
        "get_board_outline",
        json!({"board_id":BOARD_ID,"limit":1}),
    )
    .unwrap();
    assert_eq!(page["data"]["cards"].as_array().unwrap().len(), 1);
    assert!(page["data"]["cards"][0].get("content_json").is_none());
    assert!(page["data"]["cards"][0].get("x").is_none());
    assert!(page["data"]["regions"][0]["member_ids"].is_array());
    let cursor = page["next_cursor"].clone();
    assert_eq!(
        read(
            &s,
            "get_board_outline",
            json!({"board_id":BOARD_ID,"limit":1,"cursor":cursor})
        )
        .unwrap()["data"]["cards"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    s.agent_execute(update(&s, CARD_A, "New"), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(
        read(
            &s,
            "get_board_outline",
            json!({"board_id":BOARD_ID,"cursor":cursor})
        )
        .unwrap_err()
        .response()["error"]["code"],
        "STALE_CURSOR"
    );
    grant(&s, vec![]);
    assert!(
        s.agent_asset_bytes(asset.as_str().unwrap(), &policy())
            .is_err()
    );
}

#[test]
fn batch_failure_dry_run_retry_single_undo_and_restart_are_atomic() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, vec![(WORKSPACE_ID, "write")]);
    let actions = json!([
    {"key":"a","action":{"kind":"create_rich_card","board_id":BOARD_ID,"title":"Batch A","plain_text":"$a.id and $E=mc^2$ are literal text"}},
    {"key":"b","action":{"kind":"create_rich_card","board_id":BOARD_ID,"title":"Batch B","plain_text":"Check evidence"}},
    {"key":"edge","action":{"kind":"put_edge","board_id":BOARD_ID,"source_id":"$a.id","target_id":"$b.id","bullets":["test"],"detail":"test","directed":false,"source_arrow":true,"label_visible":true}}
    ]);
    let before = snapshot(&s);
    let b = batch(actions.clone(), true);
    let dry = s
        .apply_agent_batch(b.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(dry["committed"], false);
    assert_eq!(dry["change_seq"], before["change_seq"]);
    assert_eq!(snapshot(&s), before);
    let mut bad = actions.clone();
    bad[2]["action"]["target_id"] = json!("hidden");
    assert!(
        s.apply_agent_batch(batch(bad, false), &policy(), "mcp:test")
            .is_err()
    );
    assert_eq!(snapshot(&s), before);
    let mut commit = b;
    commit.dry_run = false;
    let result = s
        .apply_agent_batch(commit.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(
        snapshot(&s)["data"]["history"]["undo_count"],
        before["data"]["history"]["undo_count"].as_i64().unwrap() + 1
    );
    assert_eq!(
        s.apply_agent_batch(commit.clone(), &policy(), "mcp:test")
            .unwrap(),
        result
    );
    assert!(
        snapshot(&s)["data"]["cards"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["plain_text"] == "$a.id and $E=mc^2$ are literal text")
    );
    let s = Store::open(d.path()).unwrap();
    history(&s, false);
    assert_eq!(snapshot(&s)["data"]["cards"].as_array().unwrap().len(), 2);
    history(&s, true);
    assert_eq!(snapshot(&s)["data"]["cards"].as_array().unwrap().len(), 4);
    grant(&s, vec![]);
    assert!(s.apply_agent_batch(commit, &policy(), "mcp:test").is_err());
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
}

#[test]
fn shared_references_require_every_owner_to_allow_writes_and_unauthorized_copy_rolls_back() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let project = run(&s, json!({"kind":"create_workspace","name":"Other"}));
    let other = project["data"]["id"].as_str().unwrap();
    let board = &project["data"]["board_id"];
    let reference = snapshot(&s)["data"]["references"][0].clone();
    run(
        &s,
        json!({"kind":"set_workspace_reference","workspace_id":other,"expected_revision":1,"reference_id":reference["id"],"included":true}),
    );
    grant(&s, vec![(WORKSPACE_ID, "write")]);
    let edit = command(
        json!({"kind":"put_reference","id":reference["id"],"expected_revision":reference["revision"],"reference":{"title":"Changed shared"}}),
    );
    assert!(
        s.agent_execute(edit.clone(), &policy(), "mcp:test")
            .is_err()
    );
    let region = snapshot(&s)["data"]["regions"][0].clone();
    let before = snapshot(&s);
    let copy = command(
        json!({"kind":"copy_region","id":region["id"],"expected_revision":region["revision"],"expected_change_seq":before["change_seq"],"target_board_id":board,"dx":10,"dy":20}),
    );
    assert!(s.agent_execute(copy, &policy(), "mcp:test").is_err());
    assert_eq!(snapshot(&s), before);
    grant(&s, vec![(WORKSPACE_ID, "write"), (other, "write")]);
    s.agent_execute(edit, &policy(), "mcp:test").unwrap();
    // Removing a collection item preserves the explicit citation and remains searchable.
    let w = snapshot(&s)["data"]["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == WORKSPACE_ID)
        .unwrap()
        .clone();
    run(
        &s,
        json!({"kind":"set_workspace_reference","workspace_id":WORKSPACE_ID,"expected_revision":w["revision"],"reference_id":reference["id"],"included":false}),
    );
    assert!(
        read(
            &s,
            "search",
            json!({"query":"Changed shared","workspace_id":WORKSPACE_ID})
        )
        .unwrap()["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == reference["id"])
    );
}

#[test]
fn rich_titles_and_region_resizing_preserve_semantics_copy_and_history() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let rich = json!({"root":{"type":"root","version":1,"children":[{"type":"paragraph","version":1,"children":[{"type":"text","version":1,"text":"带颜色的标题","format":1,"style":"color: #aa2233; font-size: 28px;","mode":"normal","detail":0}]}]}});
    run(
        &s,
        json!({"kind":"update_card","id":CARD_A,"expected_revision":1,"patch":{"title_content_json":rich}}),
    );
    assert_eq!(s.get_card(CARD_A).unwrap().title, "带颜色的标题");
    let region = snapshot(&s)["data"]["regions"][0].clone();
    let before = snapshot(&s);
    run(
        &s,
        json!({"kind":"resize_region","id":region["id"],"expected_revision":region["revision"],"x":20,"y":20,"width":900,"height":500}),
    );
    let after = snapshot(&s);
    assert_eq!(after["data"]["cards"], before["data"]["cards"]);
    assert_eq!(after["data"]["memberships"], before["data"]["memberships"]);
    assert_ne!(after["data"]["regions"][0]["path"], region["path"]);
    history(&s, false);
    assert_eq!(snapshot(&s)["data"]["regions"][0]["path"], region["path"]);
    let r = snapshot(&s)["data"]["regions"][0].clone();
    let copy = run(
        &s,
        json!({"kind":"copy_region","id":r["id"],"expected_revision":r["revision"],"expected_change_seq":snapshot(&s)["change_seq"],"target_board_id":BOARD_ID,"dx":500,"dy":400}),
    );
    let id = copy["data"]["card_id_map"][CARD_A].as_str().unwrap();
    assert_eq!(s.get_card(id).unwrap().title_content_json, Some(rich));
    assert_eq!(s.get_card(CARD_B).unwrap().revision, 1);
}

#[test]
fn v4_project_union_migrates_applied_and_redo_collection_history() {
    let d = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    for sql in [
        include_str!("../../../migrations/0001_initial.sql"),
        include_str!("../../../migrations/0002_m1.sql"),
        include_str!("../../../migrations/0003_m2.sql"),
        include_str!("../../../migrations/0004_m3.sql"),
    ] {
        db.execute_batch(sql).unwrap();
    }
    db.execute_batch("INSERT INTO workspaces(id,name) VALUES('w','Project');INSERT INTO boards(id,workspace_id,name) VALUES('b1','w','One'),('b2','w','Two');INSERT INTO bibliography(id,title,authors_json) VALUES('r1','One','[]'),('r2','Two','[]');INSERT INTO board_reference_selection VALUES('b1','r1'),('b2','r1');").unwrap();
    for (board, reference, applied) in [("b1", "r1", 1), ("b2", "r1", 1), ("b2", "r2", 0)] {
        let row = json!({"board_id":board,"reference_id":reference});
        let delta =
            json!([{"table":"board_reference_selection","key":row,"before":null,"after":row}]);
        db.execute("INSERT INTO history_entries(command_id,label,delta_json,applied) VALUES(?,'old collection',?,?)",rusqlite::params![uuid::Uuid::new_v4().to_string(),delta.to_string(),applied]).unwrap();
    }
    drop(db);
    let s = Store::open(d.path()).unwrap();
    assert_eq!(
        snapshot(&s)["data"]["workspace_references"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    history(&s, true);
    assert_eq!(
        snapshot(&s)["data"]["workspace_references"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    history(&s, false);
    history(&s, false);
    assert_eq!(
        snapshot(&s)["data"]["workspace_references"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    history(&s, false);
    assert_eq!(snapshot(&s)["data"]["workspace_references"], json!([]));
    let s = Store::open(d.path()).unwrap();
    history(&s, true);
    history(&s, true);
    history(&s, true);
    assert_eq!(
        snapshot(&s)["data"]["board_references"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert_eq!(s.agent_access().unwrap()["data"][0]["mode"], "none");
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
}

#[test]
fn reference_patch_is_atomic_and_retry_does_not_rebase_onto_later_edits() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    grant(&s, vec![(WORKSPACE_ID, "write")]);
    let r = snapshot(&s)["data"]["references"][0].clone();
    let c = command(
        json!({"kind":"patch_reference","id":r["id"],"expected_revision":r["revision"],"patch":{"notes":"agent note"}}),
    );
    let first = s.agent_execute(c.clone(), &policy(), "mcp:test").unwrap();
    run(
        &s,
        json!({"kind":"patch_reference","id":r["id"],"expected_revision":first["revision"],"patch":{"title":"later user title"}}),
    );
    assert_eq!(s.agent_execute(c, &policy(), "mcp:test").unwrap(), first);
    let now = read(&s, "get_reference", json!({"reference_id":r["id"]})).unwrap();
    assert_eq!(now["data"]["title"], "later user title");
    assert_eq!(now["data"]["notes"], "agent note");
    assert_eq!(now["data"]["authors"], r["authors"]);
}
