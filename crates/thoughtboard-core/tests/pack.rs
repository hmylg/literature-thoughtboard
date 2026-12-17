use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Write},
    path::Path,
};
use thoughtboard_core::{BOARD_ID, CARD_A, CARD_B, Store, WORKSPACE_ID};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

fn db(store: &Store) -> Connection {
    Connection::open(store.data_dir().join("data.sqlite")).unwrap()
}
fn entries(path: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut zip = ZipArchive::new(File::open(path).unwrap()).unwrap();
    (0..zip.len())
        .map(|i| {
            let mut z = zip.by_index(i).unwrap();
            let name = z.name().unwrap().into_owned();
            let mut b = Vec::new();
            z.read_to_end(&mut b).unwrap();
            (name, b)
        })
        .collect()
}
fn rewrite(path: &Path, mut files: BTreeMap<String, Vec<u8>>, update_checks: bool) {
    if update_checks {
        files.remove("checksums.sha256");
        let list = files
            .iter()
            .map(|(k, v)| {
                let hash = Sha256::digest(v)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                format!("{hash}  {k}\n")
            })
            .collect::<String>();
        files.insert("checksums.sha256".into(), list.into_bytes());
    }
    let mut z = ZipWriter::new(File::create(path).unwrap());
    for (k, v) in files {
        z.start_file(k, SimpleFileOptions::default()).unwrap();
        z.write_all(&v).unwrap();
    }
    z.finish().unwrap();
}
// Compare every portable field after substituting human-readable fixture identities
// for regenerated IDs. The synthetic fixture has unique names within each entity type.
fn semantic_graph(pack: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<String>> {
    let mut tables: BTreeMap<_, Vec<Value>> = pack
        .iter()
        .filter(|(k, _)| k.starts_with("data/"))
        .map(|(k, v)| (k.as_str(), serde_json::from_slice(v).unwrap()))
        .collect();
    let mut names = BTreeMap::new();
    for (name, rows) in &tables {
        for r in rows {
            if let Some(id) = r["id"].as_str() {
                let identity = r["title"]
                    .as_str()
                    .or(r["name"].as_str())
                    .or(r["detail"].as_str())
                    .unwrap();
                names.insert(id.to_owned(), format!("{name}/{identity}"));
            }
        }
    }
    tables
        .iter_mut()
        .map(|(name, rs)| {
            let mut out = Vec::new();
            for r in rs {
                let fields = r.as_object_mut().unwrap();
                for key in ["revision", "updated_at", "updated_by"] {
                    fields.remove(key);
                }
                for value in fields.values_mut() {
                    if let Some(replacement) = value.as_str().and_then(|id| names.get(id)) {
                        *value = json!(replacement);
                    }
                }
                out.push(r.to_string());
            }
            out.sort();
            (name.to_string(), out)
        })
        .collect()
}
fn setup() -> (tempfile::TempDir, Store, Store) {
    let dir = tempfile::tempdir().unwrap();
    let a = Store::open(dir.path().join("发件人")).unwrap();
    a.seed_demo().unwrap();
    let b = Store::open(dir.path().join("收件人")).unwrap();
    (dir, a, b)
}
#[test]
fn workspace_round_trip_preserves_content_and_relations_with_new_project_ids() {
    let (dir, a, b) = setup();
    let d = db(&a);
    d.execute(
        "INSERT INTO boards(id,workspace_id,name) VALUES('extra',?,'另一个画板')",
        [WORKSPACE_ID],
    )
    .unwrap();
    d.execute(
        "INSERT INTO workspaces(id,name) VALUES('other','不属于分享的项目')",
        [],
    )
    .unwrap();
    d.execute(
        "INSERT INTO bibliography(id,title,authors_json) VALUES('private','未引用的私人文献','[]')",
        [],
    )
    .unwrap();
    d.execute(
        "UPDATE card_references SET role='opposes',note='不同意见',source_locator_id='页7'",
        [],
    )
    .unwrap();
    d.execute("INSERT OR REPLACE INTO region_memberships(region_id,card_id,board_id,source) SELECT id,?,?, 'manual_exclude' FROM regions LIMIT 1",params![CARD_B,BOARD_ID]).unwrap();
    let mut title = thoughtboard_core::text_content("带格式的标题");
    title["root"]["children"][0]["children"][0]["format"] = json!(1);
    d.execute(
        "UPDATE cards SET title='带格式的标题',title_content_json=? WHERE id=?",
        params![title.to_string(), CARD_A],
    )
    .unwrap();
    d.execute("INSERT INTO workspace_reference_selection SELECT 'other',id FROM bibliography WHERE id!='private' ORDER BY id LIMIT 1",[]).unwrap();
    let path = dir.path().join("共享 文件.thoughtpack");
    let out = a.export_pack(&path, Some(WORKSPACE_ID)).unwrap();
    let preview = b.preview_pack(&path).unwrap();
    assert_eq!(out["sha256"], preview["sha256"]);
    assert_eq!(preview["counts"]["boards"], 2);
    assert_eq!(preview["counts"]["references"], 2);
    assert!(!preview.to_string().contains("私人"));
    assert!(b.list_workspaces().unwrap().as_array().unwrap().is_empty());
    let package = entries(&path);
    assert!(
        package
            .keys()
            .all(|k| !k.contains("access") && !k.contains("histor"))
    );
    let request = uuid::Uuid::new_v4().to_string();
    let result = b
        .restore_pack_command(&path, preview["sha256"].as_str().unwrap(), &request)
        .unwrap();
    assert_eq!(
        result,
        b.restore_pack_command(&path, preview["sha256"].as_str().unwrap(), &request)
            .unwrap()
    );
    let new_id = result["data"]["workspace_ids"][0].as_str().unwrap();
    assert_ne!(new_id, WORKSPACE_ID);
    let new_board = result["data"]["board_id"].as_str().unwrap();
    assert_ne!(new_board, BOARD_ID);
    let dest = db(&b);
    assert_eq!(
        dest.query_row(
            "SELECT count(*) FROM cards WHERE id IN (?,?)",
            params![CARD_A, CARD_B],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(dest.query_row("SELECT count(*) FROM card_references WHERE role='opposes' AND note='不同意见' AND source_locator_id='页7'",[],|r|r.get::<_,i64>(0)).unwrap(),3);
    assert_eq!(
        dest.query_row(
            "SELECT count(*) FROM region_memberships WHERE source='manual_exclude'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        dest.query_row("SELECT count(*) FROM agent_access", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let later = dir.path().join("再次导出.thoughtpack");
    assert_eq!(
        b.export_pack(&later, Some(new_id)).unwrap()["counts"],
        out["counts"]
    );
    assert_eq!(semantic_graph(&package), semantic_graph(&entries(&later)));
    for (k, v) in &package {
        if k.starts_with("assets/") {
            assert_eq!(entries(&later)[k], *v);
        }
    }
    b.restore_pack(&path, preview["sha256"].as_str().unwrap())
        .unwrap();
    assert_eq!(
        dest.query_row("SELECT count(*) FROM bibliography", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        dest.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        dest.query_row("SELECT count(*) FROM workspaces", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        dest.query_row("SELECT count(*) FROM history_entries", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    let all = dir.path().join("全库.thoughtpack");
    a.export_pack(&all, None).unwrap();
    let full = b.preview_pack(&all).unwrap();
    assert_eq!(full["counts"]["references"], 3);
    assert_eq!(full["counts"]["workspaces"], 2);
    let restored = b
        .restore_pack(&all, full["sha256"].as_str().unwrap())
        .unwrap();
    let spaces = restored["data"]["workspace_ids"].as_array().unwrap();
    assert_eq!(dest.query_row("SELECT count(*) FROM (SELECT reference_id FROM workspace_reference_selection WHERE workspace_id IN (?,?) GROUP BY reference_id HAVING count(*)=2)",
        params![spaces[0].as_str(),spaces[1].as_str()],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(
        dest.query_row(
            "SELECT title FROM bibliography WHERE title='未引用的私人文献'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "未引用的私人文献"
    );
}
#[test]
fn changed_references_keep_both_versions_and_repeat_restore_shares_exact_records() {
    let (dir, a, b) = setup();
    b.seed_demo().unwrap();
    let d = db(&b);
    d.execute("UPDATE bibliography SET notes='收件人自己的批注'", [])
        .unwrap();
    let p = dir.path().join("项目.thoughtpack");
    let out = a.export_pack(&p, Some(WORKSPACE_ID)).unwrap();
    for _ in 0..2 {
        b.restore_pack(&p, out["sha256"].as_str().unwrap()).unwrap();
    }
    assert_eq!(
        d.query_row("SELECT count(*) FROM bibliography", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        4
    );
    assert_eq!(
        d.query_row(
            "SELECT count(*) FROM bibliography WHERE notes='收件人自己的批注'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
}
#[test]
fn invalid_files_and_changed_preview_leave_live_data_and_images_untouched() {
    let (dir, a, b) = setup();
    let path = dir.path().join("检验.thoughtpack");
    let out = a.export_pack(&path, Some(WORKSPACE_ID)).unwrap();
    let original = entries(&path);
    let before = b.snapshot().unwrap();
    let reject = || {
        assert!(b.preview_pack(&path).is_err());
        assert!(
            b.restore_pack(&path, out["sha256"].as_str().unwrap())
                .is_err()
        );
        assert_eq!(b.snapshot().unwrap(), before);
        assert_eq!(
            std::fs::read_dir(b.data_dir().join("assets"))
                .unwrap()
                .count(),
            0
        );
    };
    let mut damaged = original.clone();
    damaged.insert("README.txt".into(), b"changed".to_vec());
    rewrite(&path, damaged, false);
    reject();
    let mut newer = original.clone();
    let mut m: Value = serde_json::from_slice(&newer["manifest.json"]).unwrap();
    m["min_reader_version"] = json!("9.0.0");
    newer.insert("manifest.json".into(), serde_json::to_vec(&m).unwrap());
    rewrite(&path, newer, true);
    reject();
    let mut missing = original.clone();
    let k = "data/edges.json";
    let mut edges: Value = serde_json::from_slice(&missing[k]).unwrap();
    edges[0]["target_id"] = json!("missing");
    missing.insert(k.into(), serde_json::to_vec(&edges).unwrap());
    rewrite(&path, missing, true);
    reject();
    let mut unexpected = original.clone();
    unexpected.insert("unexpected/file.txt".into(), vec![]);
    rewrite(&path, unexpected, true);
    reject();
    rewrite(&path, original, true);
    assert_ne!(b.preview_pack(&path).unwrap()["sha256"], out["sha256"]);
    assert!(
        b.restore_pack(&path, out["sha256"].as_str().unwrap())
            .is_err()
    );
    assert_eq!(b.snapshot().unwrap(), before);
}
#[test]
fn restore_error_after_installing_assets_rolls_back_database_and_new_files() {
    let (dir, a, b) = setup();
    let p = dir.path().join("rollback.thoughtpack");
    let out = a.export_pack(&p, None).unwrap();
    let before = b.snapshot().unwrap();
    db(&b).execute_batch("CREATE TRIGGER fixture_reject BEFORE INSERT ON edges BEGIN SELECT RAISE(ABORT,'fixture'); END").unwrap();
    assert!(b.restore_pack(&p, out["sha256"].as_str().unwrap()).is_err());
    assert_eq!(b.snapshot().unwrap(), before);
    assert_eq!(
        std::fs::read_dir(b.data_dir().join("assets"))
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn export_respects_live_project_grants_and_keeps_existing_files_on_failure() {
    use thoughtboard_core::{AgentGrant, AgentPolicy};
    let (dir, source, _) = setup();
    let allowed = dir.path().join("授权输出");
    std::fs::create_dir(&allowed).unwrap();
    let dest = allowed.join("分享.thoughtpack");
    let policy = AgentPolicy::default();
    let export = |path: &Path| source.export_agent_pack(path, &allowed, WORKSPACE_ID, &policy);
    assert!(export(&dest).is_err());
    assert!(!dest.exists());
    let rev = source.agent_access().unwrap()["revision"].as_i64().unwrap();
    source
        .set_agent_access(
            rev,
            vec![AgentGrant {
                workspace_id: WORKSPACE_ID.into(),
                mode: "read".into(),
            }],
        )
        .unwrap();
    assert!(export(&dir.path().join("外部.thoughtpack")).is_err());
    assert!(export(&dest).is_ok());
    let bytes = std::fs::read(&dest).unwrap();
    assert!(export(&dest).is_err());
    assert_eq!(std::fs::read(&dest).unwrap(), bytes);
    let rev = source.agent_access().unwrap()["revision"].as_i64().unwrap();
    source.set_agent_access(rev, vec![]).unwrap();
    assert!(export(&allowed.join("撤回.thoughtpack")).is_err());
    let asset_path: String = db(&source)
        .query_row("SELECT relative_path FROM assets LIMIT 1", [], |r| r.get(0))
        .unwrap();
    std::fs::remove_file(source.data_dir().join(asset_path)).unwrap();
    assert!(source.export_pack(&dest, Some(WORKSPACE_ID)).is_err());
    assert_eq!(std::fs::read(&dest).unwrap(), bytes);
}

#[test]
fn reading_anchor_is_validated_and_remapped_with_its_board() {
    use thoughtboard_core::ReadingAnchor;
    let (dir, a, b) = setup();
    let path = dir.path().join("续读.thoughtpack");
    let anchor = |card: &str| {
        Some(ReadingAnchor {
            board_id: BOARD_ID.into(),
            card_id: Some(card.into()),
        })
    };
    assert!(
        a.export_pack_at(&path, Some(WORKSPACE_ID), anchor("other-board"))
            .is_err()
    );
    assert!(!path.exists());
    let result = a
        .export_pack_at(&path, Some(WORKSPACE_ID), anchor(CARD_B))
        .unwrap();
    let digest = result["sha256"].as_str().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let restore = |names| b.restore_pack_named(&path, digest, &id, Some(names));
    assert!(restore(vec![]).is_err());
    assert!(restore(vec!["".into()]).is_err());
    let saved = restore(vec!["读完第 17 页".into()]).unwrap();
    assert_eq!(restore(vec!["读完第 17 页".into()]).unwrap(), saved);
    assert!(restore(vec!["另一次提交".into()]).is_err());
    let snap = b.snapshot().unwrap();
    let board = &saved["data"]["board_id"];
    let card = &saved["data"]["card_id"];
    assert_ne!(board, BOARD_ID);
    assert_ne!(card, CARD_B);
    let restored = snap["data"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == *card)
        .unwrap();
    assert_eq!(restored["board_id"], *board);
    assert_eq!(restored["title"], a.get_card(CARD_B).unwrap().title);
    assert_eq!(snap["data"]["workspaces"][0]["name"], "读完第 17 页");
    assert_eq!(snap["data"]["workspaces"][0]["pack_digest"], digest);
    assert_eq!(b.agent_access().unwrap()["data"][0]["mode"], "none");
    let mut files = entries(&path);
    let mut manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    manifest["reading_anchor"]["card_id"] = json!("out-of-scope");
    files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    rewrite(&path, files, true);
    assert!(b.preview_pack(&path).is_err());
    assert_eq!(b.snapshot().unwrap(), snap);
}

#[test]
fn localized_samples_have_distinct_digests_and_preserve_existing_contents() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let zh = store.preview_demo().unwrap();
    let en = store.preview_sample(true).unwrap();
    assert_eq!(zh["counts"], en["counts"]);
    assert_ne!(zh["sha256"], en["sha256"]);
    let before = store.snapshot().unwrap();
    let command = uuid::Uuid::new_v4().to_string();
    let digest = en["sha256"].as_str().unwrap();
    assert!(store.restore_sample(false, digest, &command, None).is_err());
    assert_eq!(store.snapshot().unwrap(), before);
    store.restore_sample(true, digest, &command, None).unwrap();
    store
        .restore_demo(
            zh["sha256"].as_str().unwrap(),
            &uuid::Uuid::new_v4().to_string(),
            None,
        )
        .unwrap();
    let data = &store.snapshot().unwrap()["data"];
    assert_eq!(data["workspaces"].as_array().unwrap().len(), 2);
    let cards = data["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 14);
    for title in ["Temperature differences", "温度场的差异"] {
        assert!(cards.iter().any(|card| card["title"] == title));
    }
}

#[test]
fn bundled_demo_is_verified_repeatable_and_undoable_without_changing_the_existing_project() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    let before = store.snapshot().unwrap();
    let preview = store.preview_demo().unwrap();
    for (key, value) in [
        ("workspaces", 1),
        ("boards", 2),
        ("cards", 7),
        ("references", 3),
        ("regions", 2),
        ("edges", 5),
        ("assets", 1),
        ("region_memberships", 8),
    ] {
        assert_eq!(preview["counts"][key], value);
    }
    let digest = preview["sha256"].as_str().unwrap();
    let command = uuid::Uuid::new_v4().to_string();
    assert!(store.restore_demo("bad digest", &command, None).is_err());
    assert_eq!(store.snapshot().unwrap(), before);
    let import = || {
        store
            .restore_demo(digest, &command, Some(vec!["My sample".into()]))
            .unwrap()
    };
    let first = import();
    assert_eq!(import(), first);
    let id = first["data"]["workspace_ids"][0].as_str().unwrap();
    assert_ne!(id, WORKSPACE_ID);
    assert_ne!(first["data"]["board_id"], BOARD_ID);
    assert!(
        store.agent_access().unwrap()["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["workspace_id"] == id && w["mode"] == "none")
    );
    let db = db(&store);
    let sql =
        "SELECT count(*) FROM cards c JOIN boards b ON b.id=c.board_id WHERE b.workspace_id=?";
    assert_eq!(db.query_row(sql, [id], |r| r.get::<_, i64>(0)).unwrap(), 7);
    assert_eq!(
        db.query_row(sql, [WORKSPACE_ID], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert!(db.query_row(
        "SELECT EXISTS(SELECT card_id FROM region_memberships WHERE source='manual_include' GROUP BY card_id HAVING COUNT(DISTINCT region_id)>1)",
        [], |r| r.get::<_,bool>(0)).unwrap());
    let edit = |kind| {
        let s = Store::open(dir.path()).unwrap();
        let h = s.snapshot().unwrap()["data"]["history"]["version"].clone();
        let command = serde_json::from_value(json!({"command_id":uuid::Uuid::new_v4().to_string(),
            "action":{"kind":kind,"expected_history_version":h}}))
        .unwrap();
        s.execute(command, "user").unwrap();
    };
    edit("undo");
    assert_eq!(db.query_row(sql, [id], |r| r.get::<_, i64>(0)).unwrap(), 0);
    assert_eq!(
        db.query_row(sql, [WORKSPACE_ID], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    edit("redo");
    assert_eq!(db.query_row(sql, [id], |r| r.get::<_, i64>(0)).unwrap(), 7);
    let export = dir.path().join("re-export.thoughtpack");
    assert_eq!(
        store.export_pack(&export, Some(id)).unwrap()["counts"],
        preview["counts"]
    );
    let file = entries(&export);
    let edges: Vec<Value> = serde_json::from_slice(&file["data/edges.json"]).unwrap();
    assert!(
        edges
            .iter()
            .any(|e| e["bullets_json"].as_array().unwrap().len() >= 2
                && !e["detail"].as_str().unwrap().is_empty())
    );
}

#[test]
fn patch_releases_do_not_raise_the_pack_reader_floor() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    for anchored in [false, true] {
        let file = dir.path().join("versions.thoughtpack");
        let anchor = anchored.then(|| thoughtboard_core::ReadingAnchor {
            board_id: BOARD_ID.into(),
            card_id: Some(CARD_A.into()),
        });
        store
            .export_pack_at(&file, Some(WORKSPACE_ID), anchor)
            .unwrap();
        let m: Value = serde_json::from_slice(&entries(&file)["manifest.json"]).unwrap();
        assert_eq!(m["app_version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(m["min_reader_version"], "0.1.0");
        assert_eq!(
            m["format_version"],
            if anchored { "1.1.0" } else { "1.0.0" }
        );
    }
}

#[test]
fn redoing_an_import_after_restart_reopens_its_anchor_in_an_empty_library() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let preview = store.preview_demo().unwrap();
    let original = store
        .restore_demo(
            preview["sha256"].as_str().unwrap(),
            &uuid::Uuid::new_v4().to_string(),
            None,
        )
        .unwrap();
    let board = &original["data"]["board_id"];
    assert!(board.is_string());
    drop(store);
    for kind in ["undo", "redo"] {
        let store = Store::open(dir.path()).unwrap();
        let version = store.snapshot().unwrap()["data"]["history"]["version"].clone();
        let action = json!({"kind":kind,"expected_history_version":version});
        let command = json!({"command_id":uuid::Uuid::new_v4().to_string(), "action":action});
        store
            .execute(serde_json::from_value(command).unwrap(), "user")
            .unwrap();
    }
    let fresh = Store::open(dir.path()).unwrap().snapshot().unwrap();
    assert_eq!(
        &fresh["data"]["preferences"]["value"]["active_board"],
        board
    );
}

#[test]
fn practice_board_is_local_editable_and_portable_in_both_languages() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.seed_demo().unwrap();
    for (english, first_title) in [(false, "01  移动这张卡"), (true, "01  Move this card")] {
        let command = uuid::Uuid::new_v4().to_string();
        let practice = || {
            store
                .create_practice(english, &command, "Tutorial")
                .unwrap()
        };
        let result = practice();
        assert_eq!(result, practice());
        let project = result["data"]["workspace_ids"][0].as_str().unwrap();
        let id = &result["data"]["board_id"];
        assert_ne!(id, BOARD_ID);
        assert!(
            store.agent_access().unwrap()["data"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w["workspace_id"] == project && w["mode"] == "none")
        );
        let snap = store.snapshot().unwrap();
        let cards = snap["data"]["cards"].as_array().unwrap();
        assert_eq!(
            cards.iter().filter(|c| c["board_id"] == BOARD_ID).count(),
            2
        );
        assert!(
            cards
                .iter()
                .any(|c| &c["board_id"] == id && c["title"] == first_title)
        );
        let file = dir.path().join(format!("practice-{english}.thoughtpack"));
        store.export_pack(&file, Some(project)).unwrap();
        let preview = store.preview_pack(&file).unwrap();
        for (key, count) in [
            ("boards", 1),
            ("cards", 6),
            ("regions", 2),
            ("edges", 3),
            ("references", 1),
            ("assets", 1),
            ("region_memberships", 6),
            ("card_references", 1),
        ] {
            assert_eq!(preview["counts"][key], count, "{key}");
        }
    }
}
