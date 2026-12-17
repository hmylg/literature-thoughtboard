//! Optional checks for a freshly installed copy. No library path, JS, command,
//! credentials or project from the caller is accepted by either probe.
use serde_json::Value;
use tauri::Manager;
use thoughtboard_core::Store;

pub fn sample(store: &Store) -> Result<Value, Box<dyn std::error::Error>> {
    let demo = store.preview_demo()?;
    let digest = demo["sha256"].as_str().ok_or("Missing demo checksum")?;
    store.restore_demo(digest, "00000000-0000-4000-8000-000000000001", None)?;
    Ok(demo)
}

pub fn check_install() -> Result<Value, Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("test library");
    let store = Store::open(&root)?;
    let demo = sample(&store)?;
    let digest = demo["sha256"].as_str().ok_or("Missing demo checksum")?;
    drop(store);
    let store = Store::open(&root)?;
    let default_folder = super::folders::archive_directory(&root)?;
    let destination = dir.path().join("导出 备份");
    std::fs::create_dir(&destination)?;
    let path = destination.join("backup.thoughtpack");
    let saved = super::folders::export(&store, &path, None, None)
        .map_err(|_| "Failed to export a synthetic archive")?;
    if !default_folder.is_dir()
        || super::folders::archive_directory(&root)? != destination
        || store.preview_pack(&path)?["sha256"] != saved["sha256"]
    {
        return Err("Archive verification or folder preference check failed".into());
    }
    if saved["verified"] != true
        || saved["counts"] != demo["counts"]
        || saved["counts"]["assets"] != 1
        || saved["counts"]["cards"] != 7
        || store.agent_access()?["data"][0]["mode"] != "none"
    {
        return Err("Unexpected contents or permissions after restart".into());
    }
    for (english, command) in [
        (false, "00000000-0000-4000-8000-000000000002"),
        (true, "00000000-0000-4000-8000-000000000003"),
    ] {
        let practice =
            store.create_practice(english, command, if english { "Practice" } else { "练习" })?;
        let data = &practice["data"];
        let snapshot = store.snapshot()?;
        let cards = snapshot["data"]["cards"]
            .as_array()
            .ok_or("Missing cards")?;
        if cards
            .iter()
            .filter(|card| card["board_id"] == data["board_id"])
            .count()
            != 6
            || !store.agent_access()?["data"]
                .as_array()
                .ok_or("Missing access settings")?
                .iter()
                .any(|grant| {
                    grant["workspace_id"] == data["workspace_ids"][0] && grant["mode"] == "none"
                })
        {
            return Err("Unexpected practice board or agent access".into());
        }
    }
    let probe = store.probe_agent_connection()?;
    if probe["server"]["name"] != "thoughtboard-mcp"
        || probe["server"]["version"] != env!("CARGO_PKG_VERSION")
        || probe["tool_count"] != 33
    {
        return Err("Missing or mismatched agent component".into());
    }
    Ok(
        serde_json::json!({"ok":true, "architecture":std::env::consts::ARCH, "version":env!("CARGO_PKG_VERSION"), "archive_folder_verified":true,
                           "practice_verified":true, "demo_sha256":digest, "counts":saved["counts"], "mcp":probe}),
    )
}

/// Observe the real bundled frontend without adding a test bridge or enabling
/// remote debugging. Only the opt-in temporary window sees this script.
pub fn check_window(app: &tauri::App, profile: std::path::PathBuf) -> tauri::Result<()> {
    let builder = tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
        .incognito(true)
        .data_directory(profile)
        .focused(false)
        .title("文献思想工作板 · 安装自检")
        .initialization_script(
            r#"
            window.addEventListener('DOMContentLoaded', () => {
                let stage = 0;
                const timer = setInterval(() => {
                    if (stage === 3) {
                        const button = document.querySelector('.help-dialog .start-practice .primary');
                        if (!button) return;
                        stage = 4;
                        button.click();
                        return;
                    }
                    const cards = document.querySelectorAll('[data-card-id]');
                    const photo = document.querySelector('.card-image img');
                    if (cards.length !== 6 || !photo || photo.naturalWidth !== 720 ||
                        !photo.getBoundingClientRect().width ||
                        document.querySelectorAll('.reference-summary').length !== (stage === 4 ? 1 : 3)) return;
                    const english = stage === 1;
                    const status = document.querySelector('.save-status')?.textContent;
                    if (status !== (english ? 'Saved' : '已保存') ||
                        document.documentElement.lang !== (english ? 'en' : 'zh-CN')) return;
                    if (stage < 3) {
                        const menu = document.querySelector('.topbar .more-menu-trigger');
                        if (!menu || menu.getAttribute('aria-label') !== (english ? 'More' : '更多操作')) return;
                        if (menu.getAttribute('aria-expanded') !== 'true') {
                            menu.click();
                            return;
                        }
                        const wanted = ['English', '简体中文', '使用帮助'][stage];
                        const target = [...document.querySelectorAll('.topbar [role="menuitem"]')]
                            .find(el => el.textContent.trim() === wanted);
                        if (!target) return;
                        stage += 1;
                        target.click();
                        return;
                    }
                    if (!document.querySelector('.practice-guide') ||
                        !document.querySelector('.practice-board')?.textContent.includes('移动这张卡') ||
                        !document.querySelector('.practice-board .card-citations')) return;
                    clearInterval(timer);
                    document.title = 'thoughtboard-render-verified';
                }, 150);
            }, {once:true});
        "#,
        )
        .on_document_title_changed(|window, title| {
            if title == "thoughtboard-render-verified" {
                println!("Native WebView rendered the local sample, switched zh-CN → en → zh-CN and opened the practice board from Help");
                window.app_handle().exit(0);
            }
        });
    builder.build()?;
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(45));
        eprintln!("Timed out waiting for the installed WebView to render the sample");
        handle.exit(1);
    });
    Ok(())
}
