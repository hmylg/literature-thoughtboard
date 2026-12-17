#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod folders;
mod installation;
use serde_json::Value;
use tauri::{Emitter, Manager};
use thoughtboard_core::{Asset, DomainCommand, Store, UpdateCard, UpdateRegion};
type BridgeResult<T> = Result<T, Value>;
#[tauri::command]
async fn choose_pack_file(
    store: tauri::State<'_, Store>,
    save: bool,
    name: String,
    english: bool,
) -> Result<Option<String>, String> {
    let mut dialog = rfd::AsyncFileDialog::new().add_filter(
        if english {
            "Thoughtboard project"
        } else {
            "文献思想工作板项目"
        },
        &["thoughtpack"],
    );
    if save && let Ok(directory) = folders::archive_directory(store.data_dir()) {
        dialog = dialog.set_directory(directory);
    }
    let file = if save {
        dialog.set_file_name(name).save_file().await
    } else {
        dialog.pick_file().await
    };
    file.map(|f| {
        f.path()
            .to_str()
            .map(str::to_owned)
            .ok_or_else(|| "无法识别文件路径，请换一个位置。".to_owned())
    })
    .transpose()
}
#[tauri::command]
async fn export_pack(
    store: tauri::State<'_, Store>,
    path: std::path::PathBuf,
    workspace_id: Option<String>,
    anchor: Option<thoughtboard_core::ReadingAnchor>,
) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        folders::export(&store, &path, workspace_id.as_deref(), anchor)
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"项目文件导出中断"}}))?
}
#[tauri::command]
async fn preview_pack(
    store: tauri::State<'_, Store>,
    path: std::path::PathBuf,
) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.preview_pack(&path).map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"项目文件预览中断"}}))?
}
#[tauri::command]
async fn restore_pack(
    store: tauri::State<'_, Store>,
    path: std::path::PathBuf,
    sha256: String,
    command_id: String,
    names: Option<Vec<String>>,
) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .restore_pack_named(&path, &sha256, &command_id, names)
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"项目文件恢复中断"}}))?
}
#[tauri::command]
fn execute(store: tauri::State<Store>, command: DomainCommand) -> BridgeResult<Value> {
    store.execute(command, "user").map_err(|e| e.response())
}
#[tauri::command]
fn preview_references(store: tauri::State<Store>, text: String) -> BridgeResult<Value> {
    store.preview_references(&text).map_err(|e| e.response())
}
#[tauri::command]
fn card_history(store: tauri::State<Store>, expected_seq: i64) -> BridgeResult<Value> {
    store.card_history(expected_seq).map_err(|e| e.response())
}
#[tauri::command]
fn get_snapshot(store: tauri::State<Store>) -> BridgeResult<Value> {
    store.snapshot().map_err(|e| e.response())
}
#[tauri::command]
fn get_region_copy_preview(store: tauri::State<Store>, id: String) -> BridgeResult<Value> {
    store.region_copy_preview(&id).map_err(|e| e.response())
}
#[tauri::command]
fn get_region_details(store: tauri::State<Store>, id: String) -> BridgeResult<Value> {
    store.region_details(&id).map_err(|e| e.response())
}
#[tauri::command]
async fn preview_demo(store: tauri::State<'_, Store>, english: bool) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.preview_sample(english).map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"示例预览中断"}}))?
}
#[tauri::command]
async fn create_practice(
    english: bool,
    store: tauri::State<'_, Store>,
    command_id: String,
    name: String,
) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .create_practice(english, &command_id, &name)
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"示例导入中断"}}))?
}
#[tauri::command]
async fn restore_demo(
    english: bool,
    store: tauri::State<'_, Store>,
    sha256: String,
    command_id: String,
    names: Option<Vec<String>>,
) -> BridgeResult<Value> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .restore_sample(english, &sha256, &command_id, names)
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"示例导入中断"}}))?
}
#[tauri::command]
fn get_changes(store: tauri::State<Store>, after_seq: i64) -> BridgeResult<Value> {
    store.changes(after_seq).map_err(|e| e.response())
}
#[tauri::command]
fn update_card(store: tauri::State<Store>, command: UpdateCard) -> BridgeResult<Value> {
    store.update_card(command, "user").map_err(|e| e.response())
}
#[tauri::command]
fn update_region(store: tauri::State<Store>, command: UpdateRegion) -> BridgeResult<Value> {
    store
        .update_region(command, "user")
        .map_err(|e| e.response())
}
#[tauri::command]
fn import_asset(store: tauri::State<Store>, bytes: Vec<u8>) -> BridgeResult<Asset> {
    store.import_asset(&bytes).map_err(|e| e.response())
}
#[tauri::command]
async fn asset_bytes(
    store: tauri::State<'_, Store>,
    id: String,
) -> BridgeResult<tauri::ipc::Response> {
    // Keep disk checks off the window thread and send the verified original
    // as bytes, avoiding one JSON number and one JS array slot per byte.
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .asset_bytes(&id)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"error":{"message":"图片读取中断"}}))?
}
#[tauri::command]
fn data_directory(store: tauri::State<Store>) -> String {
    store.data_dir().display().to_string()
}

#[tauri::command]
fn get_agent_access(store: tauri::State<Store>) -> BridgeResult<Value> {
    store.agent_access().map_err(|e| e.response())
}
#[tauri::command]
fn set_agent_access(
    store: tauri::State<Store>,
    expected_revision: i64,
    grants: Vec<thoughtboard_core::AgentGrant>,
) -> BridgeResult<Value> {
    store
        .set_agent_access(expected_revision, grants)
        .map_err(|e| e.response())
}
#[tauri::command]
fn agent_connection(store: tauri::State<Store>) -> BridgeResult<Value> {
    store.agent_connection().map_err(|e| e.response())
}
#[tauri::command]
fn agent_setup_plan(
    store: tauri::State<Store>,
    setup: thoughtboard_core::AgentSetup,
) -> BridgeResult<Value> {
    thoughtboard_core::setup_home()
        .and_then(|home| store.agent_setup_plan(&setup, &home))
        .map_err(|e| e.response())
}
/// Writes client config files; runs off the UI thread (it may wait to
/// confirm a running client did not overwrite its user-level file).
#[tauri::command]
async fn install_agent_setup(
    store: tauri::State<'_, Store>,
    setup: thoughtboard_core::AgentSetup,
) -> BridgeResult<Value> {
    let path = store.data_dir().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        Store::open(path)
            .and_then(|store| store.install_agent_setup(&setup, &thoughtboard_core::setup_home()?))
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"message":"一键配置未完成"}))?
}
#[tauri::command]
async fn probe_agent_connection(store: tauri::State<'_, Store>) -> BridgeResult<Value> {
    let path = store.data_dir().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        Store::open(path)
            .and_then(|store| store.probe_agent_connection())
            .map_err(|e| e.response())
    })
    .await
    .map_err(|_| serde_json::json!({"message":"连接检查未完成"}))?
}

#[tauri::command]
fn get_object_reference(
    store: tauri::State<Store>,
    kind: String,
    id: String,
) -> BridgeResult<Value> {
    store.object_reference(&kind, &id).map_err(|e| e.response())
}
#[tauri::command]
fn resolve_object_reference(store: tauri::State<Store>, reference: String) -> BridgeResult<Value> {
    store
        .resolve_object_reference(&reference)
        .map_err(|e| e.response())
}
#[tauri::command]
fn get_agent_status(store: tauri::State<Store>) -> BridgeResult<Value> {
    store.agent_status().map_err(|e| e.response())
}
#[tauri::command]
fn get_history_receipt(store: tauri::State<Store>, history_id: i64) -> BridgeResult<Value> {
    store.history_receipt(history_id).map_err(|e| e.response())
}

#[cfg(target_os = "macos")]
fn install_safe_quit_menu(app: &tauri::AppHandle, english: bool) -> tauri::Result<()> {
    let label = |zh: &'static str, en: &'static str| if english { en } else { zh };
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
    let quit = MenuItem::with_id(
        app,
        "thoughtboard.quit",
        label("退出文献思想工作板", "Quit Literature Thoughtboard"),
        true,
        Some("CmdOrCtrl+Q"),
    )?;
    let app_menu = Submenu::with_items(
        app,
        label("文献思想工作板", "Literature Thoughtboard"),
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    // Tauri's default macOS menu starts with the application submenu.
    // Its predefined Quit invokes NSApplication.terminate directly, bypassing
    // both CloseRequested and ExitRequested. Keep other native menus intact.
    let menu = Menu::default(app)?;
    menu.remove_at(0)?;
    menu.insert(&app_menu, 0)?;
    // WebKit's native Undo would create a second, in-memory text history.
    // Route Edit/keyboard actions to the same persistent command history.
    let edit = Submenu::with_items(
        app,
        label("编辑", "Edit"),
        true,
        &[
            &MenuItem::with_id(
                app,
                "thoughtboard.undo",
                label("撤销", "Undo"),
                true,
                Some("CmdOrCtrl+Z"),
            )?,
            &MenuItem::with_id(
                app,
                "thoughtboard.redo",
                label("重做", "Redo"),
                true,
                Some("CmdOrCtrl+Shift+Z"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    for (index, item) in menu.items()?.iter().enumerate() {
        if let MenuItemKind::Submenu(submenu) = item
            && submenu.text()? == "Edit"
        {
            menu.remove_at(index)?;
            menu.insert(&edit, index)?;
            break;
        }
    }
    app.set_menu(menu)?;
    Ok(())
}

#[tauri::command]
async fn set_ui_language(window: tauri::WebviewWindow, english: bool) -> Result<(), String> {
    let title = if english {
        "Literature Thoughtboard"
    } else {
        "文献思想工作板"
    };
    window.set_title(title).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    install_safe_quit_menu(window.app_handle(), english).map_err(|e| e.to_string())?;
    Ok(())
}

fn main() {
    // Smoke-test the installed binaries without opening the user's library,
    // creating a WebView profile, granting access or changing client settings.
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--check-install")
    {
        match installation::check_install() {
            Ok(report) => println!("{report}"),
            Err(e) => {
                eprintln!("Installation check failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    let smoke = std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--check-window");
    let mut context = tauri::generate_context!();
    let mut isolated =
        smoke.then(|| tempfile::tempdir().expect("Cannot prepare temporary profile"));
    let profile = isolated.as_ref().map(|d| d.path().join("webview"));
    let store = if let Some(dir) = &isolated {
        context.config_mut().app.windows[0].create = false;
        let test = Store::open(dir.path().join("library")).expect("Cannot open test library");
        installation::sample(&test).expect("Cannot import test data");
        test
    } else {
        match thoughtboard_core::default_data_dir().and_then(Store::open) {
            Ok(db) => db,
            Err(error) => {
                rfd::MessageDialog::new().set_level(rfd::MessageLevel::Error)
                    .set_title("文献思想工作板 · Cannot open library")
                    .set_description(format!("请确认磁盘空间和目录读写权限，关闭其他版本后重试。请保留原资料库和备份。\nCheck disk space and permissions. Close other versions and try again. Keep the library and backups intact.\n\n{error}"))
                    .show();
                std::process::exit(1);
            }
        }
    };
    tauri::Builder::default()
        .manage(store)
        .setup(move |app| {
            if let Some(dir) = profile {
                return Ok(installation::check_window(app, dir)?);
            }
            #[cfg(target_os = "macos")]
            install_safe_quit_menu(app.handle(), false)?;
            #[cfg(not(target_os = "macos"))]
            let _ = app;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if (id == "thoughtboard.undo" || id == "thoughtboard.redo")
                && let Err(error) = app.emit(
                    "thoughtboard-history",
                    serde_json::json!({"redo":id=="thoughtboard.redo"}),
                )
            {
                eprintln!("Cannot deliver history action: {error}");
            }
            if event.id().as_ref() == "thoughtboard.quit"
                && let Some(window) = app.get_webview_window("main")
                && let Err(error) = window.close()
            {
                eprintln!("Cannot request a safe window close: {error}");
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_ui_language,
            folders::open_storage_folder,
            choose_pack_file,
            export_pack,
            preview_pack,
            restore_pack,
            get_object_reference,
            resolve_object_reference,
            get_agent_status,
            get_history_receipt,
            execute,
            preview_references,
            card_history,
            get_snapshot,
            get_region_details,
            get_region_copy_preview,
            preview_demo,
            create_practice,
            restore_demo,
            get_changes,
            update_card,
            update_region,
            import_asset,
            asset_bytes,
            data_directory,
            get_agent_access,
            set_agent_access,
            agent_connection,
            agent_setup_plan,
            install_agent_setup,
            probe_agent_connection
        ])
        .build(context)
        .expect("Cannot build Thoughtboard desktop")
        .run(move |app, event| {
            if smoke {
                match event {
                    tauri::RunEvent::ExitRequested {
                        code: None, api, ..
                    } => {
                        api.prevent_exit();
                        app.exit(1);
                    }
                    tauri::RunEvent::Exit => drop(isolated.take()),
                    _ => {}
                }
                return;
            }
            // Native Quit (including macOS Cmd+Q) otherwise skips the webview's
            // CloseRequested draft guard. Route it through the same close path.
            // Once the window is destroyed, allow the final exit event through.
            if let tauri::RunEvent::ExitRequested { api, .. } = event
                && let Some(window) = app.get_webview_window("main")
            {
                api.prevent_exit();
                if let Err(error) = window.close() {
                    eprintln!("Cannot request a safe window close: {error}");
                }
            }
        });
}
