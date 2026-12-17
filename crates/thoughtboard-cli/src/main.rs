use clap::{Parser, Subcommand};
use serde_json::{Value, json};
use thoughtboard_core::{Store, UpdateCard, default_data_dir};
#[derive(Parser)]
struct Args {
    #[arg(long)]
    data_dir: Option<std::path::PathBuf>,
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    DataDir,
    InitDemo,
    InitReadingDemo,
    Snapshot,
    Diagnose,
    UpdateCard {
        #[arg(long)]
        json: String,
    },
    ExportPack {
        path: std::path::PathBuf,
        #[arg(long, conflicts_with = "all", required_unless_present = "all")]
        workspace: Option<String>,
        #[arg(long)]
        all: bool,
    },
    PreviewPack {
        path: std::path::PathBuf,
    },
    RestorePack {
        path: std::path::PathBuf,
        #[arg(long)]
        sha256: String,
        #[arg(long)]
        command_id: Option<String>,
    },
    Bridge,
}
fn run() -> thoughtboard_core::Result<Value> {
    let args = Args::parse();
    let path = match args.data_dir {
        Some(path) => path,
        None => default_data_dir()?,
    };
    if matches!(args.command, Command::DataDir) {
        return Ok(json!({"ok":true,"data_dir":path}));
    }
    let store = Store::open(path)?;
    match args.command {
        Command::InitDemo => store.seed_demo(),
        Command::InitReadingDemo => store.seed_reading_demo(),
        Command::Snapshot => store.snapshot(),
        Command::Diagnose => store.diagnostics(),
        Command::UpdateCard { json } => {
            store.update_card(serde_json::from_str::<UpdateCard>(&json)?, "cli")
        }
        Command::DataDir => unreachable!(),
        Command::ExportPack {
            path, workspace, ..
        } => store.export_pack(&path, workspace.as_deref()),
        Command::PreviewPack { path } => store.preview_pack(&path),
        Command::RestorePack {
            path,
            sha256,
            command_id,
        } => match command_id {
            Some(id) => store.restore_pack_command(&path, &sha256, &id),
            None => store.restore_pack(&path, &sha256),
        },
        Command::Bridge => {
            use std::io::Read;
            let mut input = String::new();
            std::io::stdin()
                .take(50 * 1024 * 1024)
                .read_to_string(&mut input)?;
            let request: Value = serde_json::from_str(&input)?;
            let args = &request["args"];
            match request["command"].as_str() {
                Some("get_object_reference") => store.object_reference(
                    args["kind"].as_str().unwrap_or(""),
                    args["id"].as_str().unwrap_or(""),
                ),
                Some("resolve_object_reference") => {
                    store.resolve_object_reference(args["reference"].as_str().unwrap_or(""))
                }
                Some("get_agent_status") => store.agent_status(),
                Some("get_history_receipt") => {
                    store.history_receipt(args["historyId"].as_i64().unwrap_or(0))
                }
                Some("get_agent_access") => store.agent_access(),
                Some("set_agent_access") => store.set_agent_access(
                    args["expectedRevision"].as_i64().unwrap_or(0),
                    serde_json::from_value(args["grants"].clone())?,
                ),
                Some("export_pack") => store.export_pack_at(
                    std::path::Path::new(args["path"].as_str().unwrap_or("")),
                    args["workspaceId"].as_str(),
                    serde_json::from_value(args["anchor"].clone())?,
                ),
                Some("preview_pack") => {
                    store.preview_pack(std::path::Path::new(args["path"].as_str().unwrap_or("")))
                }
                Some("preview_demo") => {
                    store.preview_sample(args["english"].as_bool().unwrap_or(false))
                }
                Some("create_practice") => store.create_practice(
                    args["english"].as_bool().unwrap_or(false),
                    args["commandId"].as_str().unwrap_or(""),
                    args["name"].as_str().unwrap_or(""),
                ),
                Some("restore_demo") => store.restore_sample(
                    args["english"].as_bool().unwrap_or(false),
                    args["sha256"].as_str().unwrap_or(""),
                    args["commandId"].as_str().unwrap_or(""),
                    serde_json::from_value(args["names"].clone())?,
                ),
                Some("restore_pack") => store.restore_pack_named(
                    std::path::Path::new(args["path"].as_str().unwrap_or("")),
                    args["sha256"].as_str().unwrap_or(""),
                    args["commandId"].as_str().unwrap_or(""),
                    serde_json::from_value(args["names"].clone())?,
                ),
                Some("agent_connection") => store.agent_connection(),
                Some("probe_agent_connection") => store.probe_agent_connection(),
                Some("agent_setup_plan") => store.agent_setup_plan(
                    &serde_json::from_value(args["setup"].clone())?,
                    &thoughtboard_core::setup_home()?,
                ),
                Some("install_agent_setup") => store.install_agent_setup(
                    &serde_json::from_value(args["setup"].clone())?,
                    &thoughtboard_core::setup_home()?,
                ),
                Some("execute") => {
                    store.execute(serde_json::from_value(args["command"].clone())?, "user")
                }
                Some("preview_references") => {
                    store.preview_references(args["text"].as_str().unwrap_or(""))
                }
                Some("card_history") => {
                    store.card_history(args["expectedSeq"].as_i64().unwrap_or(-1))
                }
                Some("get_snapshot") => store.snapshot(),
                Some("data_directory") => Ok(Value::String(store.data_dir().display().to_string())),
                Some("get_region_copy_preview") => {
                    store.region_copy_preview(args["id"].as_str().unwrap_or(""))
                }
                Some("get_region_details") => {
                    store.region_details(args["id"].as_str().unwrap_or(""))
                }
                Some("seed_demo") => store.seed_demo(),
                Some("get_changes") => store.changes(args["afterSeq"].as_i64().unwrap_or(0)),
                Some("update_card") => {
                    store.update_card(serde_json::from_value(args["command"].clone())?, "user")
                }
                Some("update_region") => {
                    store.update_region(serde_json::from_value(args["command"].clone())?, "user")
                }
                Some("import_asset") => {
                    let bytes: Vec<u8> = serde_json::from_value(args["bytes"].clone())?;
                    Ok(serde_json::to_value(store.import_asset(&bytes)?)?)
                }
                Some("asset_bytes") => Ok(serde_json::to_value(
                    store.asset_bytes(args["id"].as_str().unwrap_or(""))?,
                )?),
                _ => Err(thoughtboard_core::Error::Validation(
                    "未知 bridge command".into(),
                )),
            }
        }
    }
}
fn main() {
    match run() {
        Ok(value) => println!("{value}"),
        Err(error) => {
            println!("{}", error.response());
            std::process::exit(1);
        }
    }
}
