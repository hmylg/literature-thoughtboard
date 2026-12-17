use serde_json::{Value, json};
use std::process::{Command, Stdio};
use thoughtboard_core::{CARD_A, CARD_B, Store};
#[test]
fn two_os_processes_write_one_database_and_stale_write_is_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path()).unwrap();
    store.seed_demo().unwrap();
    let spawn = |card: &str, title: &str, id: &str| {
        Command::new(env!("CARGO_BIN_EXE_thoughtboard-cli"))
            .args([
                "--data-dir",
                temp.path().to_str().unwrap(),
                "update-card",
                "--json",
                &json!({"card_id":card,"title":title,"expected_revision":1,"command_id":id})
                    .to_string(),
            ])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap()
    };
    let a = spawn(CARD_A, "进程 A", "00000000-0000-4000-8000-000000000101");
    let b = spawn(CARD_A, "进程 B", "00000000-0000-4000-8000-000000000102");
    let outputs = [a.wait_with_output().unwrap(), b.wait_with_output().unwrap()];
    assert_eq!(outputs.iter().filter(|o| o.status.success()).count(), 1);
    let failed: Value =
        serde_json::from_slice(&outputs.iter().find(|o| !o.status.success()).unwrap().stdout)
            .unwrap();
    assert_eq!(failed["error"]["code"], "CONFLICT");
    let c = spawn(
        CARD_B,
        "另一个对象可以提交",
        "00000000-0000-4000-8000-000000000103",
    );
    assert!(c.wait_with_output().unwrap().status.success());
    assert_eq!(store.get_card(CARD_A).unwrap().revision, 2);
    assert_eq!(store.get_card(CARD_B).unwrap().revision, 2);
    assert_eq!(
        store.changes(1).unwrap()["data"].as_array().unwrap().len(),
        2
    );
    assert_eq!(store.diagnostics().unwrap()["integrity"], "ok");
}
