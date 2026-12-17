use serde_json::{Value, json};
use thoughtboard_core::{BOARD_ID, CARD_A, CARD_B, DomainCommand, Store, UpdateCard, UpdateRegion};
fn command(a: Value) -> DomainCommand {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":a}))
        .unwrap()
}
fn run(s: &Store, a: Value) -> Value {
    s.execute(command(a), "user").unwrap()
}
fn snap(s: &Store) -> Value {
    s.snapshot().unwrap()
}
fn undo(s: &Store, redo: bool) {
    run(
        s,
        json!({"kind":if redo{"redo"}else{"undo"},"expected_history_version":snap(s)["data"]["history"]["version"]}),
    );
}
fn update(s: &Store, id: &str, fields: Value) {
    let mut v = json!({"card_id":id,"expected_revision":s.get_card(id).unwrap().revision,"command_id":uuid::Uuid::new_v4().to_string()});
    v.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    s.update_card(serde_json::from_value::<UpdateCard>(v).unwrap(), "user")
        .unwrap();
}
fn copy_action(s: &Store, id: &str, board: &str) -> Value {
    let p = s.region_copy_preview(id).unwrap();
    json!({"kind":"copy_region","id":id,"expected_revision":p["revision"],"expected_change_seq":p["change_seq"],"target_board_id":board,"dx":200,"dy":300})
}

#[test]
fn copy_missing_asset_does_not_create_half_a_collection() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let id = snap(&s)["data"]["regions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let original = std::fs::read_dir(d.path().join("assets"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    std::fs::remove_file(original).unwrap();
    let before = snap(&s);
    assert!(
        s.execute(command(copy_action(&s, &id, BOARD_ID)), "user")
            .is_err()
    );
    assert_eq!(snap(&s), before);
}

#[test]
fn independent_copy_keeps_semantics_assets_ports_origins_and_one_step_history() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let region = snap(&s)["data"]["regions"][0].clone();
    let id = region["id"].as_str().unwrap();
    let c = run(
        &s,
        json!({"kind":"create_card","board_id":BOARD_ID,"title":"Third","x":650,"y":400}),
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let asset = s.import_asset(png.get_ref()).unwrap();
    let mut content = s.get_card(CARD_A).unwrap().content_json;
    let images = content["root"]["children"].as_array_mut().unwrap();
    let mut image = images
        .iter()
        .find(|v| v["type"] == "thought-image")
        .unwrap()
        .clone();
    image["assetId"] = json!(asset.id);
    image["crop"] = json!({"x":0.1,"y":0.2,"w":0.8,"h":0.7});
    images.push(image);
    // Each placement has a distinct ID within its card, including duplicated originals.
    let last = images.last_mut().unwrap();
    last["blockId"] = json!(uuid::Uuid::new_v4().to_string());
    update(&s, &c, json!({"content_json":content,"title_font_size":24}));
    run(
        &s,
        json!({"kind":"set_region_members","id":id,"expected_revision":region["revision"],"include_ids":[CARD_A,CARD_B,c],"exclude_ids":[]}),
    );
    run(
        &s,
        json!({"kind":"put_edge","board_id":BOARD_ID,"source_id":CARD_B,"target_id":c,"bullets":["inside"],"detail":"keep","directed":true,"source_arrow":true,"source_side":"bottom","target_side":"top","label_visible":false}),
    );
    let outside = run(
        &s,
        json!({"kind":"create_card","board_id":BOARD_ID,"title":"Outside","x":900,"y":900}),
    )["data"]["id"]
        .clone();
    run(
        &s,
        json!({"kind":"put_edge","board_id":BOARD_ID,"source_id":c,"target_id":outside,"bullets":["outside"],"detail":"","directed":false,"label_visible":true}),
    );
    let workspace = run(&s, json!({"kind":"create_workspace","name":"Destination"}));
    let board = workspace["data"]["board_id"].as_str().unwrap();
    let p = s.region_copy_preview(id).unwrap();
    assert_eq!(p["cards"].as_array().unwrap().len(), 3);
    assert_eq!(p["internal_edge_ids"].as_array().unwrap().len(), 2);
    assert_eq!(p["external_edge_count"], 1);
    assert_eq!(p["reference_ids"].as_array().unwrap().len(), 2);
    assert_eq!(p["asset_ids"].as_array().unwrap().len(), 2);
    let before = snap(&s);
    let cmd = command(copy_action(&s, id, board));
    let result = s.execute(cmd.clone(), "user").unwrap();
    assert_eq!(s.execute(cmd, "user").unwrap(), result);
    let data = &result["data"];
    let map = data["card_id_map"].as_object().unwrap();
    assert_eq!(data["ignored_external_edges"], 1);
    for (old, new) in map {
        assert_ne!(old, new.as_str().unwrap());
        let a = s.get_card(old).unwrap();
        let b = s.get_card(new.as_str().unwrap()).unwrap();
        assert_eq!(a.content_json, b.content_json);
        assert_eq!(b.x, a.x + 200.);
        assert_eq!(b.y, a.y + 300.);
        assert_eq!(b.title_font_size, a.title_font_size);
    }
    let after = snap(&s);
    let copied: Vec<_> = after["data"]["edges"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["board_id"] == board)
        .collect();
    assert_eq!(copied.len(), 2);
    for e in copied {
        assert!(map.values().any(|v| *v == e["source_id"]));
        assert!(map.values().any(|v| *v == e["target_id"]));
        assert!(e["origin_id"].is_string());
    }
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM asset_usages u JOIN cards c ON c.id=u.card_id WHERE c.board_id=?",
            [board],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    undo(&Store::open(d.path()).unwrap(), false);
    assert_eq!(
        snap(&s)["data"]["cards"].as_array().unwrap().len(),
        before["data"]["cards"].as_array().unwrap().len()
    );
    assert!(
        snap(&s)["data"]["board_references"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["board_id"] != board)
    );
    undo(&Store::open(d.path()).unwrap(), true);
    let target = map[CARD_A].as_str().unwrap();
    update(&s, target, json!({"title":"Only copy changes"}));
    assert_ne!(s.get_card(CARD_A).unwrap().title, "Only copy changes");
    assert_eq!(s.asset_bytes(&asset.id).unwrap(), *png.get_ref());
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
    // Same-board and another-board copies also receive fresh IDs.
    let same = run(&s, copy_action(&s, id, BOARD_ID));
    assert_ne!(same["data"]["id"], data["id"]);
    let b = run(
        &s,
        json!({"kind":"create_board","workspace_id":snap(&s)["data"]["workspaces"][0]["id"],"name":"Second"}),
    );
    run(&s, copy_action(&s, id, b["data"]["id"].as_str().unwrap()));
}

#[test]
fn copy_rejects_stale_preview_and_invalid_target_without_partial_writes() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let id = snap(&s)["data"]["regions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let action = copy_action(&s, &id, BOARD_ID);
    update(&s, CARD_A, json!({"title":"New content"}));
    let before = snap(&s);
    assert!(s.execute(command(action), "user").is_err());
    assert_eq!(snap(&s), before);
    assert!(
        s.execute(command(copy_action(&s, &id, "missing")), "user")
            .is_err()
    );
    assert_eq!(snap(&s), before);
}

#[test]
fn region_rejects_detached_additions_and_splits_but_keeps_holes() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    let r = snap(&s)["data"]["regions"][0].clone();
    let before = snap(&s);
    for path in [
        "M0 0H100V100H0Z M300 0H400V100H300Z",
        "M0 0H300V300H0Z M20 20H280V280H20Z M60 60H80V80H60Z",
    ] {
        assert!(
            s.update_region(
                UpdateRegion {
                    region_id: r["id"].as_str().unwrap().into(),
                    expected_revision: r["revision"].as_i64().unwrap(),
                    command_id: uuid::Uuid::new_v4().to_string(),
                    path: path.into()
                },
                "user"
            )
            .is_err()
        );
        assert_eq!(snap(&s), before);
    }
    s.update_region(
        UpdateRegion {
            region_id: r["id"].as_str().unwrap().into(),
            expected_revision: 1,
            command_id: uuid::Uuid::new_v4().to_string(),
            path: "M0 0H300V300H0Z M50 50V100H100V50Z".into(),
        },
        "user",
    )
    .unwrap();
    assert_eq!(
        snap(&s)["data"]["memberships"],
        before["data"]["memberships"]
    );
}

#[test]
fn v3_migration_repairs_only_legacy_geometry_and_repair_can_be_undone() {
    let d = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    for sql in [
        include_str!("../../../migrations/0001_initial.sql"),
        include_str!("../../../migrations/0002_m1.sql"),
        include_str!("../../../migrations/0003_m2.sql"),
    ] {
        db.execute_batch(sql).unwrap();
    }
    let original = "M0 0H2V2H0Z M300 50H600V350H300Z M350 100V120H370V100Z";
    db.execute_batch("INSERT INTO workspaces(id,name) VALUES('w','W');INSERT INTO boards(id,workspace_id,name) VALUES('b','w','B');").unwrap();
    db.execute(
        "INSERT INTO regions(id,board_id,name,path) VALUES('r','b','Name',?)",
        [original],
    )
    .unwrap();
    let s = Store::open(d.path()).unwrap();
    let now = snap(&s);
    assert!(
        !now["data"]["regions"][0]["path"]
            .as_str()
            .unwrap()
            .starts_with("M0")
    );
    assert_eq!(now["data"]["history"]["undo_label"], "整理旧区域轮廓");
    undo(&s, false);
    assert_eq!(snap(&s)["data"]["regions"][0]["path"], original);
    let reopened = Store::open(d.path()).unwrap();
    assert_eq!(snap(&reopened)["data"]["regions"][0]["path"], original);
    undo(&reopened, true);
    assert_eq!(
        snap(&s)["data"]["regions"][0]["path"],
        now["data"]["regions"][0]["path"]
    );
}

#[test]
fn migration_preserves_both_applied_and_redo_history_rows() {
    let d = tempfile::tempdir().unwrap();
    let s = Store::open(d.path()).unwrap();
    s.seed_demo().unwrap();
    update(&s, CARD_A, json!({"title":"M2 edit"}));
    let e = snap(&s)["data"]["edges"][0].clone();
    run(
        &s,
        json!({"kind":"put_edge","id":e["id"],"expected_revision":e["revision"],"board_id":BOARD_ID,"source_id":CARD_A,"target_id":CARD_B,"bullets":["M2 edge"],"detail":"","directed":false,"label_visible":true}),
    );
    undo(&s, false);
    let db = rusqlite::Connection::open(d.path().join("data.sqlite")).unwrap();
    let rows = db
        .prepare("SELECT id,delta_json FROM history_entries")
        .unwrap()
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .unwrap()
        .collect::<std::result::Result<Vec<_>, _>>()
        .unwrap();
    for (id, raw) in rows {
        let mut v: Value = serde_json::from_str(&raw).unwrap();
        for delta in v.as_array_mut().unwrap() {
            let table = delta["table"].clone();
            for key in ["before", "after"] {
                if let Some(row) = delta[key].as_object_mut() {
                    if table == "cards" {
                        row.remove("title_content_json");
                    }
                    if table == "regions" || table == "edges" {
                        row.remove("origin_id");
                    }
                    if table == "edges" {
                        for key in ["source_arrow", "source_side", "target_side"] {
                            row.remove(key);
                        }
                    }
                }
            }
        }
        db.execute(
            "UPDATE history_entries SET delta_json=? WHERE id=?",
            rusqlite::params![v.to_string(), id],
        )
        .unwrap();
    }
    db.execute_batch("DROP TABLE agent_access; DROP TABLE agent_access_state; DROP TABLE operation_workspaces; DROP TABLE workspace_reference_selection; ALTER TABLE cards DROP COLUMN title_content_json; ALTER TABLE regions DROP COLUMN origin_id;ALTER TABLE edges DROP COLUMN origin_id;ALTER TABLE edges DROP COLUMN source_arrow;ALTER TABLE edges DROP COLUMN source_side;ALTER TABLE edges DROP COLUMN target_side;PRAGMA user_version=3;").unwrap();
    let s = Store::open(d.path()).unwrap();
    assert_eq!(snap(&s)["data"]["history"]["redo_count"], 1);
    undo(&s, true);
    assert_eq!(snap(&s)["data"]["edges"][0]["bullets"], json!(["M2 edge"]));
    undo(&s, false);
    undo(&s, false);
    assert_eq!(s.get_card(CARD_A).unwrap().title, "温度场的差异");
    undo(&s, true);
    undo(&s, true);
    assert_eq!(s.get_card(CARD_A).unwrap().title, "M2 edit");
}
