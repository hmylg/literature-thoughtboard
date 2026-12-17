use serde_json::{Value, json};
use thoughtboard_core::{
    AgentBatch, AgentGrant, AgentPolicy, AgentRead, BOARD_ID, CARD_A, CARD_B, DomainCommand, Store,
    WORKSPACE_ID,
};

fn command(action: Value) -> DomainCommand {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}))
        .unwrap()
}
fn run(store: &Store, action: Value) -> Value {
    store.execute(command(action), "user").unwrap()
}
fn policy() -> AgentPolicy {
    AgentPolicy {
        allow_write: true,
        workspace_ids: None,
    }
}
fn grant(store: &Store, entries: Vec<(&str, &str)>) {
    store
        .set_agent_access(
            store.agent_access().unwrap()["revision"].as_i64().unwrap(),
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
fn batch(commands: Value, dry_run: bool) -> AgentBatch {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"commands":commands,"dry_run":dry_run})).unwrap()
}
fn read(store: &Store, kind: &str, args: Value) -> Value {
    store
        .agent_read(
            kind,
            serde_json::from_value::<AgentRead>(args).unwrap(),
            &policy(),
        )
        .unwrap()
}
fn snapshot(store: &Store) -> Value {
    store.snapshot().unwrap()
}
fn history(store: &Store, redo: bool) {
    run(
        store,
        json!({"kind":if redo {"redo"} else {"undo"},"expected_history_version":snapshot(store)["data"]["history"]["version"]}),
    );
}

#[test]
fn shared_reference_link_batch_retries_and_notifies_without_granting_hidden_owner() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    let reference = snapshot(&store)["data"]["references"][0]["id"].clone();
    let other = run(&store, json!({"kind":"create_workspace","name":"Hidden"}));
    run(
        &store,
        json!({"kind":"set_workspace_reference","workspace_id":other["data"]["id"],"expected_revision":1,"reference_id":reference,"included":true}),
    );
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let before_seq = snapshot(&store)["change_seq"].clone();
    let request = batch(
        json!([{"key":"citation","action":{"kind":"link_card_reference","card_id":CARD_A,"expected_revision":1,"reference_id":reference,"linked":true,"role":"evidence","note":"Keep this explanation"}}]),
        false,
    );
    let result = store
        .apply_agent_batch(request.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(
        store
            .apply_agent_batch(request.clone(), &policy(), "mcp:test")
            .unwrap(),
        result
    );
    let changes = read(&store, "get_changes", json!({"after_seq":before_seq}));
    assert!(!changes["data"].as_array().unwrap().is_empty());
    assert!(
        !changes
            .to_string()
            .contains(other["data"]["id"].as_str().unwrap())
    );
    assert!(store.agent_execute(command(json!({"kind":"patch_reference","id":reference,"expected_revision":1,"patch":{"title":"Forbidden global mutation"}})),&policy(),"mcp:test").is_err());
    let capped = AgentPolicy {
        allow_write: true,
        workspace_ids: Some(vec![other["data"]["id"].as_str().unwrap().into()]),
    };
    assert!(
        store
            .apply_agent_batch(request.clone(), &capped, "mcp:test")
            .is_err()
    );
    grant(&store, vec![]);
    assert!(
        store
            .apply_agent_batch(request, &policy(), "mcp:test")
            .is_err()
    );
}

#[test]
fn citation_patch_distinguishes_omission_null_and_values_in_single_and_batch() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let reference = snapshot(&store)["data"]["references"][0]["id"].clone();
    let link = |revision, extra: Value| {
        let mut a = json!({"kind":"link_card_reference","card_id":CARD_A,"expected_revision":revision,"reference_id":reference,"linked":true});
        a.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        a
    };
    store
        .agent_execute(
            command(link(
                1,
                json!({"role":"evidence","note":"Original explanation"}),
            )),
            &policy(),
            "mcp:test",
        )
        .unwrap();
    store
        .agent_execute(command(link(2, json!({}))), &policy(), "mcp:test")
        .unwrap();
    let citation = |store: &Store| {
        read(store, "get_card", json!({"card_id":CARD_A}))["data"]["references"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == reference || r["reference_id"] == reference)
            .unwrap()
            .clone()
    };
    assert_eq!(citation(&store)["role"], "evidence");
    assert_eq!(citation(&store)["note"], "Original explanation");
    store
        .apply_agent_batch(
            batch(
                json!([{"key":"clear_role","action":link(3,json!({"role":null}))}]),
                false,
            ),
            &policy(),
            "mcp:test",
        )
        .unwrap();
    assert!(citation(&store)["role"].is_null());
    assert_eq!(citation(&store)["note"], "Original explanation");
    store
        .agent_execute(
            command(link(4, json!({"note":null}))),
            &policy(),
            "mcp:test",
        )
        .unwrap();
    assert_eq!(citation(&store)["note"], "");
    history(&store, false);
    assert_eq!(citation(&store)["note"], "Original explanation");
    let current = store.get_card(CARD_A).unwrap().revision;
    store.apply_agent_batch(batch(json!([{"key":"replace","action":link(current,json!({"note":"Replacement","role":"contrast"}))},{"key":"ensure","action":link(current+1,json!({}))}]),false),&policy(),"mcp:test").unwrap();
    assert_eq!(citation(&store)["role"], "contrast");
    assert_eq!(citation(&store)["note"], "Replacement");
}

#[test]
fn local_text_edit_preserves_images_styles_history_and_rejects_ambiguous_or_stale_edits() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let original = store.get_card(CARD_A).unwrap();
    let image = original.content_json["root"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "thought-image")
        .unwrap()
        .clone();
    let mut content = thoughtboard_core::text_content("热");
    let mut bold = content["root"]["children"][0]["children"][0].clone();
    bold["text"] = json!("应力");
    bold["format"] = json!(1);
    bold["style"] = json!("color: #aa2233;");
    let mut suffix = bold.clone();
    suffix["text"] = json!("保留文字");
    suffix["format"] = json!(2);
    content["root"]["children"][0]["children"]
        .as_array_mut()
        .unwrap()
        .extend([bold, suffix.clone()]);
    content["root"]["children"]
        .as_array_mut()
        .unwrap()
        .push(image.clone());
    run(
        &store,
        json!({"kind":"update_card","id":CARD_A,"expected_revision":1,"patch":{"content_json":content}}),
    );
    let edit = command(
        json!({"kind":"edit_card_text","id":CARD_A,"expected_revision":2,"edits":[{"op":"replace_unique","find":"热应力","replace":"残余应力"},{"op":"append_paragraph","text":"新增证据说明"}]}),
    );
    let first = store
        .agent_execute(edit.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(
        store.agent_execute(edit, &policy(), "mcp:test").unwrap(),
        first
    );
    let after = store.get_card(CARD_A).unwrap();
    assert_eq!(after.content_json["root"]["children"][1], image);
    assert_eq!(
        after.content_json["root"]["children"][0]["children"][2],
        suffix
    );
    assert_eq!(
        after.content_json["root"]["children"][0]["children"][1]["style"],
        "color: #aa2233;"
    );
    assert!(after.plain_text.contains("残余应力保留文字"));
    assert!(after.plain_text.contains("新增证据说明"));
    let stale = command(
        json!({"kind":"edit_card_text","id":CARD_A,"expected_revision":2,"edits":[{"op":"append_paragraph","text":"Must reject"}]}),
    );
    assert_eq!(
        store
            .agent_execute(stale, &policy(), "mcp:test")
            .unwrap_err()
            .response()["error"]["code"],
        "CONFLICT"
    );
    for edits in [
        json!([{"op":"append_paragraph","text":"aaa"},{"op":"replace_unique","find":"aa","replace":"b"}]),
        json!([{"op":"replace_unique","find":"保留文字新增证据说明","replace":"Must reject"}]),
        json!([{"op":"replace_unique","find":"Missing","replace":"Must reject"}]),
    ] {
        let before = snapshot(&store);
        let request = command(
            json!({"kind":"edit_card_text","id":CARD_A,"expected_revision":after.revision,"edits":edits}),
        );
        assert!(store.agent_execute(request, &policy(), "mcp:test").is_err());
        assert_eq!(snapshot(&store), before);
    }
    let store = Store::open(dir.path()).unwrap();
    history(&store, false);
    assert_eq!(store.get_card(CARD_A).unwrap().content_json, content);
    history(&store, true);
    assert_eq!(
        store.get_card(CARD_A).unwrap().content_json,
        after.content_json
    );
    grant(&store, vec![(WORKSPACE_ID, "read")]);
    assert!(store.agent_execute(command(json!({"kind":"edit_card_text","id":CARD_A,"expected_revision":store.get_card(CARD_A).unwrap().revision,"edits":[{"op":"append_paragraph","text":"Denied"}]})),&policy(),"mcp:test").is_err());
}

#[test]
fn automatic_placement_is_atomic_nonoverlapping_and_never_moves_existing_cards() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let before = snapshot(&store);
    let old_a = store.get_card(CARD_A).unwrap();
    let old_b = store.get_card(CARD_B).unwrap();
    let region = before["data"]["regions"][0]["id"].clone();
    let mut actions:Vec<Value>=(0..20).map(|i|json!({"key":format!("new_{i}"),"action":{"kind":"create_rich_card","board_id":BOARD_ID,"near_region_id":region,"title":format!("New card {i}"),"width":250.+f64::from(i%3)*80.,"height":180.+f64::from(i%2)*60.}})).collect();
    actions.extend([
        json!({"key":"citation","action":{"kind":"link_card_reference","card_id":"$new_0.id","expected_revision":"$new_0.revision","reference_id":before["data"]["references"][0]["id"],"linked":true,"note":"Batch source"}}),
        json!({"key":"edge","action":{"kind":"put_edge","board_id":BOARD_ID,"source_id":"$new_0.id","target_id":"$new_1.id","bullets":["Batch relation"],"detail":"","directed":true,"label_visible":true}}),
        json!({"key":"members","action":{"kind":"set_region_members","id":region,"expected_revision":before["data"]["regions"][0]["revision"],"include_ids":["$new_0.id","$new_1.id"],"exclude_ids":[]}}),
    ]);
    let mut request = batch(json!(actions), true);
    let dry = store
        .apply_agent_batch(request.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(dry["committed"], false);
    assert_eq!(snapshot(&store), before);
    request.dry_run = false;
    let result = store
        .apply_agent_batch(request.clone(), &policy(), "mcp:test")
        .unwrap();
    assert_eq!(
        store
            .apply_agent_batch(request, &policy(), "mcp:test")
            .unwrap(),
        result
    );
    assert_eq!(store.get_card(CARD_A).unwrap(), old_a);
    assert_eq!(store.get_card(CARD_B).unwrap(), old_b);
    let after = snapshot(&store);
    let cards = after["data"]["cards"].as_array().unwrap();
    for a in cards
        .iter()
        .filter(|c| c["title"].as_str().unwrap().starts_with("New card"))
    {
        let (x, y, w, h) = (
            a["x"].as_f64().unwrap(),
            a["y"].as_f64().unwrap(),
            a["width"].as_f64().unwrap(),
            a["height"].as_f64().unwrap(),
        );
        for b in cards.iter().filter(|c| c["id"] != a["id"]) {
            let (bx, by, bw, bh) = (
                b["x"].as_f64().unwrap(),
                b["y"].as_f64().unwrap(),
                b["width"].as_f64().unwrap(),
                b["height"].as_f64().unwrap(),
            );
            assert!(
                x + w + 32. <= bx || bx + bw + 32. <= x || y + h + 32. <= by || by + bh + 32. <= y
            );
        }
    }
    assert_eq!(
        after["data"]["memberships"].as_array().unwrap().len(),
        before["data"]["memberships"].as_array().unwrap().len() + 2
    );
    assert_eq!(
        after["data"]["edges"].as_array().unwrap().len(),
        before["data"]["edges"].as_array().unwrap().len() + 1
    );
    assert_eq!(
        after["data"]["links"].as_array().unwrap().len(),
        before["data"]["links"].as_array().unwrap().len() + 1
    );
    assert_eq!(
        after["data"]["history"]["undo_count"].as_i64().unwrap(),
        before["data"]["history"]["undo_count"].as_i64().unwrap() + 1
    );
    let store = Store::open(dir.path()).unwrap();
    history(&store, false);
    assert_eq!(
        snapshot(&store)["data"]["cards"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        snapshot(&store)["data"]["memberships"],
        before["data"]["memberships"]
    );
    assert_eq!(
        snapshot(&store)["data"]["edges"].as_array().unwrap().len(),
        before["data"]["edges"].as_array().unwrap().len()
    );
    assert_eq!(snapshot(&store)["data"]["links"], before["data"]["links"]);
    history(&store, true);
    assert_eq!(
        snapshot(&store)["data"]["cards"].as_array().unwrap().len(),
        22
    );
    for bad in [
        json!({"x":1.}),
        json!({"x":1.,"y":2.,"near_region_id":region}),
        json!({"width":199.}),
    ] {
        let mut action = json!({"kind":"create_rich_card","board_id":BOARD_ID,"title":"Invalid"});
        action
            .as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        let before = snapshot(&store);
        assert!(
            store
                .agent_execute(command(action), &policy(), "mcp:test")
                .is_err()
        );
        assert_eq!(snapshot(&store), before);
    }
}

#[test]
fn batch_errors_identify_domain_validation_and_alias_steps_and_roll_back() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let before = snapshot(&store);
    let first = json!({"key":"valid","action":{"kind":"update_card","id":CARD_A,"expected_revision":1,"patch":{"title":"Must roll back"}}});
    for (action, code) in [
        (
            json!({"kind":"update_card","id":CARD_B,"expected_revision":99,"patch":{"title":"Conflict"}}),
            "CONFLICT",
        ),
        (
            json!({"kind":"update_card","id":"$unknown.id","expected_revision":1,"patch":{}}),
            "VALIDATION_ERROR",
        ),
        (
            json!({"kind":"edit_card_text","id":CARD_A,"expected_revision":2,"edits":[]}),
            "VALIDATION_ERROR",
        ),
        (
            json!({"kind":"update_card","id":"hidden","expected_revision":1,"patch":{}}),
            "NOT_AUTHORIZED",
        ),
    ] {
        let error = store
            .apply_agent_batch(
                batch(json!([first,{"key":"failed_step","action":action}]), false),
                &policy(),
                "mcp:test",
            )
            .unwrap_err()
            .response();
        assert_eq!(error["error"]["code"], code);
        assert_eq!(error["error"]["step_key"], "failed_step");
        assert_eq!(error["error"]["step_index"], 1);
        assert_eq!(error["committed"], false);
        assert_eq!(snapshot(&store), before);
    }
}

#[test]
fn v5_scope_repair_restores_old_link_replay_but_keeps_global_mutation_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    let reference = snapshot(&store)["data"]["references"][0]["id"].clone();
    let other = run(
        &store,
        json!({"kind":"create_workspace","name":"Hidden owner"}),
    );
    let other_id = other["data"]["id"].as_str().unwrap();
    run(
        &store,
        json!({"kind":"set_workspace_reference","workspace_id":other_id,"expected_revision":1,"reference_id":reference,"included":true}),
    );
    grant(&store, vec![(WORKSPACE_ID, "write"), (other_id, "write")]);
    let global = batch(
        json!([{"key":"metadata","action":{"kind":"patch_reference","id":reference,"expected_revision":1,"patch":{"notes":"Shared global note"}}}]),
        false,
    );
    store
        .apply_agent_batch(global.clone(), &policy(), "mcp:test")
        .unwrap();
    let local = batch(
        json!([{"key":"citation","action":{"kind":"link_card_reference","card_id":CARD_A,"expected_revision":1,"reference_id":reference,"linked":true,"note":"Local note"}}]),
        false,
    );
    let result = store
        .apply_agent_batch(local.clone(), &policy(), "mcp:test")
        .unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let before = snapshot(&store);
    let db = rusqlite::Connection::open(dir.path().join("data.sqlite")).unwrap();
    // Reproduce the old v5 index: the reference dependency wrongly included B.
    for seq in [
        result["change_seq"].as_i64().unwrap(),
        result["data"]["results"][0]["result"]["change_seq"]
            .as_i64()
            .unwrap(),
    ] {
        db.execute(
            "INSERT OR IGNORE INTO operation_workspaces VALUES(?,?)",
            rusqlite::params![seq, other_id],
        )
        .unwrap();
    }
    db.execute_batch(
        "DROP TABLE library_metadata; DROP TABLE agent_activity; PRAGMA user_version=5;",
    )
    .unwrap();
    drop(db);
    assert!(
        store
            .apply_agent_batch(local.clone(), &policy(), "mcp:test")
            .is_err()
    );
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(
        store
            .apply_agent_batch(local, &policy(), "mcp:test")
            .unwrap(),
        result
    );
    assert!(
        store
            .apply_agent_batch(global, &policy(), "mcp:test")
            .is_err()
    );
    // The simulated v5 library has no metadata table. Migration assigns a new
    // local identity, now visible to the desktop for device-only reading state.
    let mut after = snapshot(&store);
    assert_ne!(after["data"]["library_id"], before["data"]["library_id"]);
    assert!(uuid::Uuid::parse_str(after["data"]["library_id"].as_str().unwrap()).is_ok());
    after["data"]["library_id"] = before["data"]["library_id"].clone();
    assert_eq!(after, before);
    assert_eq!(store.diagnostics().unwrap()["foreign_key_errors"], 0);
    assert!(
        std::fs::read_dir(dir.path().join("backups"))
            .unwrap()
            .any(|f| f
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("before-v6-"))
    );
}

#[test]
fn automatic_placement_prefers_right_or_below_existing_content() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    grant(&store, vec![(WORKSPACE_ID, "write")]);
    let before = snapshot(&store);
    let corner = |key: &str| {
        before["data"]["cards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c[key].as_f64().unwrap())
            .fold(f64::INFINITY, f64::min)
    };
    let (min_x, min_y) = (corner("x"), corner("y"));
    let actions: Vec<Value> = (0..6)
        .map(|i| json!({"key":format!("p{i}"),"action":{"kind":"create_rich_card","board_id":BOARD_ID,"title":format!("Placed {i}"),"width":280.,"height":180.}}))
        .collect();
    store
        .apply_agent_batch(batch(json!(actions), false), &policy(), "mcp:test")
        .unwrap();
    let after = snapshot(&store);
    for c in after["data"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["title"].as_str().unwrap().starts_with("Placed"))
    {
        assert!(c["x"].as_f64().unwrap() >= min_x, "card left of content");
        assert!(c["y"].as_f64().unwrap() >= min_y, "card above content");
    }
}
