use serde_json::{Value, json};
use thoughtboard_core::{BOARD_ID, CARD_A, CARD_B, DomainCommand, Error, Store, parse_references};
fn command(action: Value) -> DomainCommand {
    serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),"action":action}))
        .unwrap()
}
fn run(s: &Store, action: Value) -> Value {
    s.execute(command(action), "user").unwrap()
}
#[test]
fn m1_creates_shared_references_and_isolated_boards_with_atomic_relations() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    let ws = run(&s, json!({"kind":"create_workspace","name":"Workspace A"}));
    let ws2 = run(&s, json!({"kind":"create_workspace","name":"Workspace B"}));
    let b = ws["data"]["board_id"].as_str().unwrap();
    let b2 = ws2["data"]["board_id"].as_str().unwrap();
    let reference = run(
        &s,
        json!({"kind":"put_reference","id":null,"expected_revision":null,"reference":{"title":"Synthetic reference","authors":[{"family":"Zhang","given":"A"},{"family":"Li","given":"B"}],"raw_citation":"raw evidence","year":2026}}),
    );
    let r = reference["data"]["id"].as_str().unwrap();
    let card = run(
        &s,
        json!({"kind":"create_card","board_id":b,"title":"Idea","x":-45.5,"y":112.25}),
    );
    let c = card["data"]["id"].as_str().unwrap();
    let c2 = run(
        &s,
        json!({"kind":"create_card","board_id":b2,"title":"Independent idea","x":20,"y":30}),
    );
    run(
        &s,
        json!({"kind":"set_card_references","card_id":c,"expected_revision":1,"reference_ids":[r,r]}),
    );
    run(
        &s,
        json!({"kind":"set_card_references","card_id":c2["data"]["id"],"expected_revision":1,"reference_ids":[r]}),
    );
    assert!(matches!(s.execute(command(json!({"kind":"set_card_references","card_id":c,"expected_revision":1,"reference_ids":[]})),"user"),Err(Error::Conflict(2))));
    let before = s.snapshot().unwrap();
    assert!(s.execute(command(json!({"kind":"set_card_references","card_id":c,"expected_revision":2,"reference_ids":[r,"missing-reference"]})),"user").is_err());
    assert_eq!(s.snapshot().unwrap(), before);
    let board_revision = before["data"]["boards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == b)
        .unwrap()["revision"]
        .as_i64()
        .unwrap();
    run(
        &s,
        json!({"kind":"set_board_reference","board_id":b,"expected_revision":board_revision,"reference_id":r,"included":false}),
    );
    let reopened = Store::open(dir.path()).unwrap().snapshot().unwrap();
    assert_eq!(reopened["data"]["references"].as_array().unwrap().len(), 1);
    assert_eq!(reopened["data"]["links"].as_array().unwrap().len(), 2);
    assert_eq!(reopened["data"]["cards"][0]["x"], -45.5);
    assert_eq!(
        reopened["data"]["references"][0]["authors"][1]["family"],
        "Li"
    );
    assert_eq!(
        reopened["data"]["board_references"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let c3 = command(json!({"kind":"create_card","board_id":b,"title":"Idempotent","x":0,"y":0}));
    assert_eq!(
        s.execute(c3.clone(), "user").unwrap(),
        s.execute(c3, "user").unwrap()
    );
}
#[test]
fn delete_preview_is_invalidated_by_external_changes_and_cleans_foreign_keys() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    let snap = s.snapshot().unwrap();
    let deletion = command(
        json!({"kind":"delete_card","id":CARD_A,"expected_revision":1,"expected_change_seq":snap["change_seq"]}),
    );
    run(
        &s,
        json!({"kind":"create_card","board_id":BOARD_ID,"title":"New structure","x":0,"y":0}),
    );
    assert!(s.execute(deletion, "user").is_err());
    assert!(s.get_card(CARD_A).is_ok());
    run(
        &s,
        json!({"kind":"delete_card","id":CARD_A,"expected_revision":1,"expected_change_seq":s.snapshot().unwrap()["change_seq"]}),
    );
    let snap = s.snapshot().unwrap();
    assert_eq!(snap["data"]["edges"], json!([]));
    assert_eq!(snap["data"]["memberships"], json!([]));
    assert_eq!(snap["data"]["references"].as_array().unwrap().len(), 2);
    let id = snap["data"]["references"][0]["id"].clone();
    run(
        &s,
        json!({"kind":"delete_reference","id":id,"expected_revision":1,"expected_change_seq":snap["change_seq"]}),
    );
    assert_eq!(s.get_card(CARD_B).unwrap().revision, 2);
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
}
#[test]
fn region_styles_preferences_and_overlapping_paths_preserve_cards_and_memberships() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.seed_demo().unwrap();
    let before = s.snapshot().unwrap();
    let reg = run(
        &s,
        json!({"kind":"create_region","board_id":BOARD_ID,"name":"Second region"}),
    );
    let action = command(
        json!({"kind":"style_region","id":reg["data"]["id"],"expected_revision":1,"name":"Custom","description":"Meaning","color":"#aabbcc","fill_visible":false,"fill_opacity":0.22,"border_visible":false,"label_visible":true}),
    );
    let result = s.execute(action.clone(), "user").unwrap();
    assert_eq!(s.execute(action, "user").unwrap(), result);
    let prefs = json!({"sidebar_width":654.25,"sidebar_open":true,"active_board":BOARD_ID,"brush_radius":73.0,"library_columns":"auto"});
    run(
        &s,
        json!({"kind":"set_preferences","expected_revision":1,"preferences":prefs}),
    );
    let after = Store::open(dir.path()).unwrap().snapshot().unwrap();
    assert_eq!(before["data"]["cards"], after["data"]["cards"]);
    assert_eq!(before["data"]["memberships"], after["data"]["memberships"]);
    assert_eq!(after["data"]["regions"][1]["fill_visible"], false);
    assert_eq!(after["data"]["preferences"]["value"], prefs);
}
#[test]
fn migration_keeps_v1_ids_and_creates_a_recoverable_wal_backup() {
    let dir = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(dir.path().join("data.sqlite")).unwrap();
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.execute_batch(include_str!("../../../migrations/0001_initial.sql"))
        .unwrap();
    db.execute(
        "INSERT INTO workspaces(id,name) VALUES('original-w','Original')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO boards(id,workspace_id,name) VALUES('original-b','original-w','B')",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height) VALUES('original-c','original-b','Keep',?,'keep',12.5,-78.25,400,280)",[thoughtboard_core::text_content("keep").to_string()]).unwrap();
    db.execute(
        "INSERT INTO bibliography(id,title,authors_json) VALUES('original-r','Reference','[]')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO card_references(card_id,reference_id) VALUES('original-c','original-r')",
        [],
    )
    .unwrap();
    let s = Store::open(dir.path()).unwrap();
    assert_eq!(s.get_card("original-c").unwrap().x, 12.5);
    assert_eq!(
        s.snapshot().unwrap()["data"]["links"][0]["reference_id"],
        "original-r"
    );
    let files: Vec<_> = std::fs::read_dir(dir.path().join("backups"))
        .unwrap()
        .map(|f| f.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1);
    let backup = rusqlite::Connection::open(&files[0]).unwrap();
    assert_eq!(
        backup
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        backup
            .query_row("SELECT title FROM cards WHERE id='original-c'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
        "Keep"
    );
    Store::open(dir.path()).unwrap();
    assert_eq!(
        std::fs::read_dir(dir.path().join("backups"))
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
fn citation_preview_retains_raw_order_and_uncertainty_without_writing() {
    let bib = "@article{one, title={A {Nested} Study}, author={Doe, Jane and 王五}, year={2025}, journal={Test Journal}, doi={10.0000/synthetic}}\n@book{two, title=\"Second title\", author={Researcher, A}, year=2024}";
    let parsed = parse_references(bib).unwrap();
    assert_eq!(parsed["data"].as_array().unwrap().len(), 2);
    assert_eq!(parsed["data"][0]["reference"]["title"], "A Nested Study");
    assert_eq!(
        parsed["data"][0]["reference"]["authors"][0]["given"],
        "Jane"
    );
    assert_eq!(
        parsed["data"][0]["reference"]["authors"][1]["family"],
        "王五"
    );
    assert!(
        parsed["data"][0]["reference"]["raw_citation"]
            .as_str()
            .unwrap()
            .contains("{Nested}")
    );
    assert_eq!(
        parsed["data"][0]["reference"]["metadata_status"],
        "unverified"
    );
    let ris = "TY  - JOUR\nTI  - 多行\n  题名\nAU  - Wang, Ming\nAU  - Li, Q\nPY  - 2023/05/02\nKW  - Heating\nER  -\n";
    let p = parse_references(ris).unwrap();
    assert_eq!(p["data"][0]["reference"]["title"], "多行 题名");
    assert_eq!(
        p["data"][0]["reference"]["authors"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(p["data"][0]["reference"]["year"], 2023);
    let p = parse_references("Zhang, A. (2025). Synthetic finding. Journal of Examples.").unwrap();
    assert_eq!(p["data"][0]["reference"]["title"], "Synthetic finding");
    assert_eq!(p["data"][0]["reference"]["metadata_status"], "unverified");
    assert!(parse_references("@article{x,title={Unclosed}").is_err());
    assert!(parse_references("TY  - JOUR\nTI  - Missing end").is_err());
}
