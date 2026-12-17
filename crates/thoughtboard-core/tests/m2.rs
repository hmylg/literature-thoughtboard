use serde_json::{Value, json};
use thoughtboard_core::{BOARD_ID, CARD_A, CARD_B, DomainCommand, Store, UpdateCard};
fn cmd(action: Value) -> DomainCommand {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}))
        .unwrap()
}
fn run(s: &Store, action: Value) -> Value {
    s.execute(cmd(action), "user").unwrap()
}
fn snap(s: &Store) -> Value {
    s.snapshot().unwrap()
}
fn version(s: &Store) -> i64 {
    snap(s)["data"]["history"]["version"].as_i64().unwrap()
}
fn history(s: &Store, redo: bool) {
    run(
        s,
        json!({"kind":if redo {"redo"} else {"undo"},"expected_history_version":version(s)}),
    );
}
fn region(s: &Store, id: &str) -> Value {
    snap(s)["data"]["regions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
        .clone()
}
fn membership(s: &Store, id: &str, include: Vec<&str>, exclude: Vec<&str>) {
    run(
        s,
        json!({"kind":"set_region_members","id":id,"expected_revision":region(s,id)["revision"],"include_ids":include,"exclude_ids":exclude}),
    );
}
fn move_command(s: &Store, id: &str, dx: f64, dy: f64) -> Value {
    let details = s.region_details(id).unwrap();
    let members: Vec<_> = details["cards"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["member"] == true)
        .map(|c| json!({"id":c["id"],"revision":c["revision"]}))
        .collect();
    json!({"kind":"move_region","id":id,"expected_revision":region(s,id)["revision"],"dx":dx,"dy":dy,"members":members})
}
fn update(s: &Store, id: &str, text: &str) {
    let c = s.get_card(id).unwrap();
    s.update_card(serde_json::from_value::<UpdateCard>(json!({"card_id":id,"expected_revision":c.revision,"command_id":uuid::Uuid::new_v4().to_string(),"title":text})).unwrap(),"user").unwrap();
}
fn semantic(mut v: Value) -> Value {
    fn strip(v: &mut Value) {
        match v {
            Value::Object(m) => {
                for k in [
                    "revision",
                    "history",
                    "preferences",
                    "updated_at",
                    "updated_by",
                ] {
                    m.remove(k);
                }
                for x in m.values_mut() {
                    strip(x)
                }
            }
            Value::Array(a) => {
                for x in a.iter_mut() {
                    strip(x)
                }
            }
            _ => (),
        }
    }
    strip(&mut v);
    for key in [
        "workspaces",
        "boards",
        "cards",
        "references",
        "links",
        "board_references",
        "workspace_references",
        "regions",
        "memberships",
        "edges",
    ] {
        if let Some(a) = v[key].as_array_mut() {
            a.sort_by_key(Value::to_string);
        }
    }
    v
}
#[test]
fn members_move_once_keep_other_regions_and_edges_and_reject_stale_drag() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let a = snap(&s)["data"]["regions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let b = run(
        &s,
        json!({"kind":"create_region","board_id":BOARD_ID,"name":"B","path":"M0 0H1000V1000H0Z"}),
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    membership(&s, &a, vec![CARD_B], vec![]);
    membership(&s, &b, vec![CARD_A], vec![]);
    let outsider=run(&s,json!({"kind":"create_card","board_id":BOARD_ID,"title":"Not pulled in during drag","x":1000,"y":500}))["data"]["id"].as_str().unwrap().to_string();
    run(
        &s,
        json!({"kind":"put_edge","id":null,"expected_revision":null,"board_id":BOARD_ID,"source_id":CARD_A,"target_id":outsider,"bullets":["external"],"detail":"keep endpoint","directed":true,"label_visible":false}),
    );
    let before = snap(&s);
    let a_before = s.get_card(CARD_A).unwrap();
    let b_before = s.get_card(CARD_B).unwrap();
    let outsider_before = s.get_card(&outsider).unwrap();
    let request = move_command(&s, &a, 900., 200.);
    let command = cmd(request.clone());
    let first = s.execute(command.clone(), "user").unwrap();
    assert_eq!(first, s.execute(command, "user").unwrap());
    assert_eq!(s.get_card(CARD_A).unwrap().x, a_before.x + 900.);
    assert_eq!(s.get_card(CARD_B).unwrap().y, b_before.y + 200.);
    assert_eq!(s.get_card(&outsider).unwrap(), outsider_before);
    assert_eq!(
        region(&s, &b),
        before["data"]["regions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == b)
            .unwrap()
            .clone()
    );
    assert_eq!(
        snap(&s)["data"]["memberships"],
        before["data"]["memberships"]
    );
    assert_eq!(snap(&s)["data"]["edges"], before["data"]["edges"]);
    history(&s, false);
    assert_eq!(
        semantic(snap(&s)["data"].clone()),
        semantic(before["data"].clone())
    );
    history(&s, true);
    assert_eq!(s.get_card(CARD_A).unwrap().x, a_before.x + 900.);
    let stale = cmd(move_command(&s, &a, 50., 50.));
    update(&s, CARD_A, "External change after drag start");
    let now = snap(&s);
    assert!(s.execute(stale, "user").is_err());
    assert_eq!(snap(&s), now);
    let stale = cmd(move_command(&s, &a, 50., 50.));
    membership(&s, &a, vec![&outsider], vec![]);
    let now = snap(&s);
    assert!(s.execute(stale, "user").is_err());
    assert_eq!(snap(&s), now);
}
#[test]
fn candidates_use_centres_evenodd_and_keep_explicit_exclusions() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let r=run(&s,json!({"kind":"create_region","board_id":BOARD_ID,"name":"With hole","path":"M0 0H1000V1000H0Z M100 100H400V500H100Z"}))["data"]["id"].as_str().unwrap().to_string();
    membership(&s, &r, vec![CARD_A], vec![CARD_B]);
    let details = s.region_details(&r).unwrap();
    let cards = details["cards"].as_array().unwrap();
    let a = cards.iter().find(|c| c["id"] == CARD_A).unwrap();
    let b = cards.iter().find(|c| c["id"] == CARD_B).unwrap();
    assert_eq!(a["inside"], false);
    assert_eq!(a["member"], true);
    assert_eq!(b["inside"], true);
    assert_eq!(b["member"], false);
    assert_eq!(b["source"], "manual_exclude");
    let before = snap(&s);
    assert!(s.execute(cmd(json!({"kind":"create_region","board_id":BOARD_ID,"name":"Invalid","path":"M0 bananas"})),"user").is_err());
    assert_eq!(snap(&s), before);
}
#[test]
fn twenty_five_commands_undo_redo_across_every_restart_with_monotonic_revisions() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let baseline = semantic(snap(&s)["data"].clone());
    drop(s);
    let mut last_rev = 1;
    for i in 0..25 {
        let s = Store::open(d.path()).unwrap();
        let c = s.get_card(CARD_A).unwrap();
        s.update_card(serde_json::from_value(json!({"card_id":CARD_A,"expected_revision":c.revision,"command_id":uuid::Uuid::new_v4().to_string(),"title":format!("step {i}"),"x":120.+i as f64*3.,"content_json":thoughtboard_core::text_content(&format!("paragraph {i}\nkept"))})).unwrap(),"user").unwrap();
        last_rev = s.get_card(CARD_A).unwrap().revision;
    }
    let s = Store::open(d.path()).unwrap();
    let final_state = semantic(snap(&s)["data"].clone());
    assert_eq!(snap(&s)["data"]["history"]["undo_count"], 25);
    drop(s);
    for _ in 0..25 {
        let s = Store::open(d.path()).unwrap();
        history(&s, false);
        let rev = s.get_card(CARD_A).unwrap().revision;
        assert!(rev > last_rev);
        last_rev = rev;
    }
    let s = Store::open(d.path()).unwrap();
    assert_eq!(semantic(snap(&s)["data"].clone()), baseline);
    assert_eq!(snap(&s)["data"]["history"]["redo_count"], 25);
    drop(s);
    for _ in 0..25 {
        let s = Store::open(d.path()).unwrap();
        history(&s, true);
        let rev = s.get_card(CARD_A).unwrap().revision;
        assert!(rev > last_rev);
        last_rev = rev;
    }
    let s = Store::open(d.path()).unwrap();
    assert_eq!(semantic(snap(&s)["data"].clone()), final_state);
    history(&s, false);
    update(&s, CARD_A, "New branch");
    assert_eq!(snap(&s)["data"]["history"]["redo_count"], 0);
}
#[test]
fn deletion_restores_assets_links_edges_and_tombstone_revisions() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_reading_demo().unwrap();
    let before = snap(&s);
    let old = s.get_card(CARD_A).unwrap();
    let image = old.content_json["root"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "thought-image")
        .unwrap()["assetId"]
        .as_str()
        .unwrap()
        .to_string();
    let bytes = s.asset_bytes(&image).unwrap();
    run(
        &s,
        json!({"kind":"delete_card","id":CARD_A,"expected_revision":old.revision,"expected_change_seq":before["change_seq"]}),
    );
    assert!(s.get_card(CARD_A).is_err());
    history(&s, false);
    assert_eq!(
        semantic(snap(&s)["data"].clone()),
        semantic(before["data"].clone())
    );
    assert_eq!(s.asset_bytes(&image).unwrap(), bytes);
    let stale:UpdateCard=serde_json::from_value(json!({"card_id":CARD_A,"expected_revision":old.revision,"command_id":uuid::Uuid::new_v4().to_string(),"title":"Stale cannot pass"})).unwrap();
    assert!(s.update_card(stale, "mcp").is_err());
    history(&s, true);
    history(&s, false);
    let before = snap(&s);
    let r = before["data"]["references"][0].clone();
    run(
        &s,
        json!({"kind":"delete_reference","id":r["id"],"expected_revision":r["revision"],"expected_change_seq":before["change_seq"]}),
    );
    history(&s, false);
    assert_eq!(
        semantic(snap(&s)["data"].clone()),
        semantic(before["data"].clone())
    );
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
}
#[test]
fn shared_history_rejects_stale_requests_is_idempotent_and_excludes_navigation() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    update(&s, CARD_A, "User edit");
    let old_version = version(&s);
    let c = s.get_card(CARD_B).unwrap();
    s.update_card(serde_json::from_value(json!({"card_id":CARD_B,"expected_revision":c.revision,"command_id":uuid::Uuid::new_v4().to_string(),"title":"MCP edit"})).unwrap(),"mcp").unwrap();
    let before = snap(&s);
    assert!(
        s.execute(
            cmd(json!({"kind":"undo","expected_history_version":old_version})),
            "user"
        )
        .is_err()
    );
    assert_eq!(snap(&s), before);
    let undo = cmd(json!({"kind":"undo","expected_history_version":version(&s)}));
    let first = s.execute(undo.clone(), "user").unwrap();
    assert_eq!(first, s.execute(undo, "user").unwrap());
    let v = version(&s);
    let prefs = snap(&s)["data"]["preferences"].clone();
    run(
        &s,
        json!({"kind":"set_preferences","expected_revision":prefs["revision"],"preferences":{"sidebar_width":400,"sidebar_open":true,"active_board":BOARD_ID,"brush_radius":24,"library_columns":"two"}}),
    );
    assert_eq!(version(&s), v);
    let created = run(
        &s,
        json!({"kind":"put_reference","include_board_id":BOARD_ID,"reference":{"title":"Added to current collection"}}),
    );
    assert!(
        snap(&s)["data"]["board_references"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["reference_id"] == created["data"]["id"])
    );
    history(&s, false);
    assert!(
        !snap(&s)["data"]["references"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == created["data"]["id"])
    );
}
#[test]
fn edge_edit_delete_and_title_appearance_are_undoable_and_validate_board_boundaries() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let before = semantic(snap(&s)["data"].clone());
    let edge = run(
        &s,
        json!({"kind":"put_edge","board_id":BOARD_ID,"source_id":CARD_B,"target_id":CARD_A,"bullets":["one","two"],"detail":"A\nB","directed":false,"label_visible":false}),
    );
    let id = &edge["data"]["id"];
    run(
        &s,
        json!({"kind":"put_edge","id":id,"expected_revision":1,"board_id":BOARD_ID,"source_id":CARD_A,"target_id":CARD_B,"bullets":["changed"],"detail":"detail","directed":true,"label_visible":true}),
    );
    run(
        &s,
        json!({"kind":"delete_edge","id":id,"expected_revision":2}),
    );
    for _ in 0..3 {
        history(&s, false);
    }
    assert_eq!(semantic(snap(&s)["data"].clone()), before);
    run(
        &s,
        json!({"kind":"style_card_title","id":CARD_A,"expected_revision":s.get_card(CARD_A).unwrap().revision,"title":"Larger heading","title_font_size":24}),
    );
    assert_eq!(s.get_card(CARD_A).unwrap().title_font_size, 24.);
    history(&s, false);
    assert_eq!(s.get_card(CARD_A).unwrap().title_font_size, 16.);
    let b = run(
        &s,
        json!({"kind":"create_board","workspace_id":thoughtboard_core::WORKSPACE_ID,"name":"Other board"}),
    );
    let c = run(
        &s,
        json!({"kind":"create_card","board_id":b["data"]["id"],"title":"Other","x":0,"y":0}),
    );
    let before = snap(&s);
    assert!(s.execute(cmd(json!({"kind":"put_edge","board_id":BOARD_ID,"source_id":CARD_A,"target_id":c["data"]["id"],"bullets":[],"detail":"","directed":true,"label_visible":true})),"user").is_err());
    assert_eq!(snap(&s), before);
}

#[test]
fn migration_from_v2_preserves_rows_and_wal_backup_and_does_not_invent_history() {
    let d = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.execute_batch(include_str!("../../../migrations/0001_initial.sql"))
        .unwrap();
    db.execute_batch(include_str!("../../../migrations/0002_m1.sql"))
        .unwrap();
    db.execute("INSERT INTO workspaces(id,name) VALUES('w','Existing')", [])
        .unwrap();
    db.execute(
        "INSERT INTO boards(id,workspace_id,name) VALUES('b','w','B')",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height) VALUES('c','b','Keep',?,'keep',-12.5,30.25,321,260)",[thoughtboard_core::text_content("keep").to_string()]).unwrap();
    db.execute("INSERT INTO regions(id,board_id,name,path,fill_visible,border_visible) VALUES('r','b','Keep contour','M0 0H500V500H0Z',0,0)",[]).unwrap();
    db.execute(
        "INSERT INTO region_memberships(region_id,card_id,board_id,source) VALUES('r','c','b','manual_include')",
        [],
    )
    .unwrap();
    let s = Store::open(d.path()).unwrap();
    assert_eq!(s.get_card("c").unwrap().x, -12.5);
    assert_eq!(s.get_card("c").unwrap().title_font_size, 16.);
    assert_eq!(region(&s, "r")["border_visible"], false);
    assert_eq!(snap(&s)["data"]["history"]["undo_count"], 0);
    assert_eq!(snap(&s)["data"]["memberships"][0]["card_id"], "c");
    let backups: Vec<_> = std::fs::read_dir(d.path().join("backups"))
        .unwrap()
        .map(|f| f.unwrap().path())
        .collect();
    assert_eq!(backups.len(), 1);
    let backup = rusqlite::Connection::open(&backups[0]).unwrap();
    assert_eq!(
        backup
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        backup
            .query_row("SELECT x FROM cards WHERE id='c'", [], |r| r
                .get::<_, f64>(0))
            .unwrap(),
        -12.5
    );
    Store::open(d.path()).unwrap();
    assert_eq!(
        std::fs::read_dir(d.path().join("backups"))
            .unwrap()
            .filter(|f| f
                .as_ref()
                .unwrap()
                .path()
                .extension()
                .is_some_and(|e| e == "sqlite"))
            .count(),
        1
    );
}

#[test]
fn workspace_creation_can_be_undone_to_empty_and_redone_and_out_of_band_changes_block_undo() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    let created = run(&s, json!({"kind":"create_workspace","name":"Restart"}));
    let b = created["data"]["board_id"].as_str().unwrap();
    run(
        &s,
        json!({"kind":"set_preferences","expected_revision":1,"preferences":{"sidebar_width":280,"sidebar_open":true,"brush_radius":26,"active_board":b,"library_columns":"auto"}}),
    );
    history(&s, false);
    assert_eq!(snap(&s)["data"]["boards"], json!([]));
    assert!(snap(&s)["data"]["preferences"]["value"]["active_board"].is_null());
    history(&s, true);
    assert_eq!(snap(&s)["data"]["boards"][0]["id"], b);
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    db.execute("UPDATE boards SET name='Out-of-band' WHERE id=?", [b])
        .unwrap();
    let before = snap(&s);
    assert!(
        s.execute(
            cmd(json!({"kind":"undo","expected_history_version":version(&s)})),
            "user"
        )
        .is_err()
    );
    assert_eq!(snap(&s), before);
}

#[test]
fn scale_200_cards_keeps_history_bounded_and_stores_only_changed_rows() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    for i in 0..198 {
        run(
            &s,
            json!({"kind":"create_card","board_id":BOARD_ID,"title":format!("Synthetic {i}"),"x":(i%20)*360,"y":(i/20)*300}),
        );
    }
    let data = snap(&s);
    let cards = data["data"]["cards"].as_array().unwrap();
    for i in 0..99 {
        run(
            &s,
            json!({"kind":"put_edge","id":null,"expected_revision":null,"board_id":BOARD_ID,"source_id":cards[i]["id"],"target_id":cards[i+1]["id"],"bullets":["synthetic"],"detail":"scale only","directed":true,"label_visible":true}),
        );
    }
    for i in 0..29 {
        run(
            &s,
            json!({"kind":"create_region","board_id":BOARD_ID,"name":format!("Region {i}"),"path":"M0 0H1000V1000H0Z"}),
        );
    }
    for i in 0..98 {
        run(
            &s,
            json!({"kind":"put_reference","id":null,"expected_revision":null,"reference":{"title":format!("Synthetic reference {i}"),"authors":[],"raw_citation":"","metadata_status":"unverified"}}),
        );
    }
    let start = std::time::Instant::now();
    update(&s, CARD_A, "Scale measurement");
    let edit = start.elapsed();
    let start = std::time::Instant::now();
    let result = snap(&s);
    let read = start.elapsed();
    assert_eq!(result["data"]["cards"].as_array().unwrap().len(), 200);
    assert_eq!(result["data"]["references"].as_array().unwrap().len(), 100);
    assert_eq!(result["data"]["regions"].as_array().unwrap().len(), 30);
    assert_eq!(result["data"]["edges"].as_array().unwrap().len(), 100);
    assert_eq!(result["data"]["history"]["undo_count"], 100);
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    let delta: String = db
        .query_row(
            "SELECT delta_json FROM history_entries ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&delta)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let start = std::time::Instant::now();
    history(&s, false);
    let undo = start.elapsed();
    eprintln!(
        "M2 scale 100 refs / 200 cards / 100 edges / 30 regions: edit={edit:?} snapshot={read:?} undo={undo:?} last_delta_bytes={}",
        delta.len()
    );
}
