use thoughtboard_core::{CARD_A, Store, UpdateCard, UpdateRegion};

#[test]
fn simultaneous_first_opens_share_one_initialized_library() {
    use std::{sync::Barrier, thread};

    for _ in 0..8 {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path();
        let ready = Barrier::new(3);
        let open = || {
            ready.wait();
            let store = Store::open(path).unwrap();
            store.snapshot().unwrap()["data"]["library_id"].clone()
        };
        thread::scope(|scope| {
            let first = scope.spawn(open);
            let second = scope.spawn(open);
            let id = open();
            uuid::Uuid::parse_str(id.as_str().unwrap()).unwrap();
            assert_eq!(first.join().unwrap(), id);
            assert_eq!(second.join().unwrap(), id);
        });
        let db = Store::open(path).unwrap().diagnostics().unwrap();
        assert_eq!(db["journal_mode"], "wal");
        assert_eq!(db["integrity"], "ok");
        assert_eq!(db["foreign_key_errors"], 0);
    }
}

fn update(revision: i64) -> UpdateCard {
    UpdateCard {
        title_content_json: None,
        title_font_size: None,
        card_id: CARD_A.into(),
        expected_revision: revision,
        command_id: uuid::Uuid::new_v4().to_string(),
        title: Some("新的工作假设".into()),
        content_json: None,
        x: Some(360.),
        y: None,
        width: None,
        height: None,
    }
}
#[test]
fn restart_conflict_idempotency_and_failed_transaction() {
    let temp = tempfile::tempdir().unwrap();
    let s = Store::open(temp.path()).unwrap();
    s.seed_demo().unwrap();
    let command = update(1);
    let first = s.update_card(command.clone(), "user").unwrap();
    assert_eq!(s.update_card(command.clone(), "user").unwrap(), first);
    let mut collision = command;
    collision.title = Some("不能用同 ID 偷换内容".into());
    assert!(s.update_card(collision, "user").is_err());
    assert!(matches!(
        s.update_card(update(1), "mcp"),
        Err(thoughtboard_core::Error::Conflict(2))
    ));
    let mut invalid = update(2);
    invalid.width = Some(-1.);
    assert!(s.update_card(invalid, "user").is_err());
    drop(s);
    let s = Store::open(temp.path()).unwrap();
    let card = s.get_card(CARD_A).unwrap();
    assert_eq!(card.revision, 2);
    assert_eq!(card.x, 360.);
    assert_eq!(s.changes(1).unwrap()["data"].as_array().unwrap().len(), 1);
    assert_eq!(s.diagnostics().unwrap()["foreign_key_errors"], 0);
    assert_eq!(s.diagnostics().unwrap()["journal_mode"], "wal");
}
#[test]
fn assets_roundtrip_and_geometry_do_not_change_memberships() {
    let temp = tempfile::tempdir().unwrap();
    let s = Store::open(temp.path()).unwrap();
    let before = s.seed_demo().unwrap();
    let bytes = include_bytes!("../../../examples/fixtures/thermal-demo.png");
    let asset = s.import_asset(bytes).unwrap();
    assert_eq!(s.asset_bytes(&asset.id).unwrap(), bytes);
    assert_eq!(s.import_asset(bytes).unwrap().id, asset.id);
    assert!(s.import_asset(b"not an image").is_err());
    assert!(s.asset_bytes("../../etc/passwd").is_err());
    s.update_region(
        UpdateRegion {
            region_id: "00000000-0000-4000-8000-000000000031".into(),
            expected_revision: 1,
            command_id: uuid::Uuid::new_v4().to_string(),
            path: "M 0 0 L 10 0 L 10 10 Z".into(),
        },
        "user",
    )
    .unwrap();
    let after = s.snapshot().unwrap();
    assert_eq!(before["data"]["memberships"], after["data"]["memberships"]);
    assert_eq!(before["data"]["cards"], after["data"]["cards"]);
    std::fs::write(temp.path().join(asset.relative_path), b"corrupt").unwrap();
    assert!(s.asset_bytes(&asset.id).is_err());
}
