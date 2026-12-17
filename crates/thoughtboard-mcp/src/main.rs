use base64::Engine;
use clap::Parser;
use rmcp::{
    ServerHandler, ServiceExt,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, ContentBlock},
    tool, tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use thoughtboard_core::{
    Action, AgentBatch, AgentPolicy, AgentRead, AgentTextRead, BatchItem, CardPatch, CardTextEdit,
    DomainCommand, MemberRevision, ReferenceInput, RegionContextRead, Store,
};
#[derive(Parser)]
#[command(
    about = "Local Thoughtboard MCP over stdio; desktop project grants apply to every request."
)]
struct Args {
    #[arg(long)]
    data_dir: Option<std::path::PathBuf>,
    #[arg(long)]
    allow_write: bool,
    /// Explicit local directory for project exports. Omit to disable agent file exports.
    #[arg(long)]
    export_dir: Option<std::path::PathBuf>,
    #[arg(long = "workspace")]
    workspaces: Vec<String>,
    #[arg(long, default_value = "agent")]
    client_name: String,
    #[command(subcommand)]
    command: Option<SetupCommand>,
}
#[derive(clap::Subcommand)]
enum SetupCommand {
    /// Write this component into a Claude Code / Codex / Antigravity MCP config (same logic
    /// as the desktop one-click button). Backs up and verifies every file.
    Setup {
        /// claude, codex or antigravity
        #[arg(long)]
        client: String,
        /// project (one folder, default) or user (all folders)
        #[arg(long, default_value = "project")]
        scope: String,
        /// Project folder for --scope project
        #[arg(long)]
        folder: Option<String>,
    },
}
fn run_setup(store: &Store, command: SetupCommand) -> Result<(), Box<dyn std::error::Error>> {
    let SetupCommand::Setup {
        client,
        scope,
        folder,
    } = command;
    let setup = thoughtboard_core::AgentSetup {
        client: thoughtboard_core::SetupClient::parse(&client)?,
        scope: thoughtboard_core::SetupScope::parse(&scope)?,
        folder,
    };
    match store.install_agent_setup(&setup, &thoughtboard_core::setup_home()?) {
        Ok(report) => {
            for file in report["files"].as_array().into_iter().flatten() {
                let action = match file["action"].as_str() {
                    Some("created") => "已创建",
                    Some("updated") => "已更新",
                    _ => "无需修改",
                };
                println!("{action}  {}", file["path"].as_str().unwrap_or(""));
                if let Some(backup) = file["backup"].as_str() {
                    println!("        备份  {backup}");
                }
            }
            for warning in report["warnings"].as_array().into_iter().flatten() {
                println!("注意：{}", warning.as_str().unwrap_or(""));
            }
            println!("{}", report["next_step"].as_str().unwrap_or(""));
            Ok(())
        }
        Err(error) => {
            eprintln!("未完成：{error}");
            std::process::exit(1);
        }
    }
}
#[derive(Clone)]
struct Server {
    store: Store,
    policy: AgentPolicy,
    export_dir: Option<std::path::PathBuf>,
    actor: String,
    tool_router: ToolRouter<Self>,
}
fn limit() -> u32 {
    50
}
fn yes() -> bool {
    true
}
#[derive(Default, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum SearchScope {
    #[default]
    All,
    Cards,
    References,
    Regions,
}
impl SearchScope {
    fn as_str(&self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Cards => "cards",
            Self::References => "references",
            Self::Regions => "regions",
        }
    }
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Page {
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ExportArgs {
    scope: WorkspaceScope,
    workspace_id: String,
    /// Absolute, new .thoughtpack path within the user-authorized export directory.
    path: std::path::PathBuf,
}
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum WorkspaceScope {
    Workspace,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct WorkspaceArgs {
    workspace_id: String,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct BoardArgs {
    board_id: String,
    #[serde(default)]
    include_positions: bool,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct SearchArgs {
    query: String,
    /// all, cards, references, or regions (region name/description; includes full project/board path).
    #[serde(default)]
    scope: SearchScope,
    #[serde(default)]
    workspace_id: Option<String>,
    #[serde(default)]
    board_id: Option<String>,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CardArgs {
    card_id: String,
    #[serde(default = "yes")]
    include_content: bool,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RefArgs {
    reference_id: String,
    board_id: Option<String>,
    role: Option<String>,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RegionArgs {
    region_id: String,
    #[serde(default)]
    include_geometry: bool,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EdgesArgs {
    #[serde(default)]
    board_id: Option<String>,
    #[serde(default)]
    card_id: Option<String>,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct AssetArgs {
    asset_id: String,
    #[serde(default)]
    include_content: bool,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ChangesArgs {
    #[schemars(range(min = 0))]
    after_seq: i64,
    #[serde(default = "limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CreateRef {
    command_id: String,
    board_id: String,
    reference: ReferenceInput,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct UpdateRef {
    command_id: String,
    reference_id: String,
    expected_revision: i64,
    patch: Value,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CreateCard {
    command_id: String,
    board_id: String,
    title: String,
    #[serde(default)]
    content_json: Option<Value>,
    #[serde(default)]
    plain_text: Option<String>,
    #[serde(default)]
    reference_ids: Vec<String>,
    #[serde(default)]
    x: Option<f64>,
    #[serde(default)]
    y: Option<f64>,
    #[serde(default)]
    near_region_id: Option<String>,
    #[serde(default)]
    width: Option<f64>,
    #[serde(default)]
    height: Option<f64>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct UpdateCard {
    command_id: String,
    card_id: String,
    expected_revision: i64,
    patch: CardPatch,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct TitleArgs {
    command_id: String,
    card_id: String,
    expected_revision: i64,
    title: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct LinkArgs {
    command_id: String,
    card_id: String,
    reference_id: String,
    expected_revision: i64,
    /// Omit to preserve an existing role; null explicitly clears it.
    #[serde(default, deserialize_with = "thoughtboard_core::deserialize_nullable")]
    role: Option<Option<String>>,
    /// Omit to preserve an existing note; null or empty string explicitly clears it.
    #[serde(default, deserialize_with = "thoughtboard_core::deserialize_nullable")]
    note: Option<Option<String>>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CreateRegion {
    command_id: String,
    board_id: String,
    name: String,
    path: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    style: RegionAppearance,
}
#[derive(Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct RegionAppearance {
    color: String,
    fill_visible: bool,
    fill_opacity: f64,
    border_visible: bool,
    label_visible: bool,
    label_font_size: f64,
}
impl Default for RegionAppearance {
    fn default() -> Self {
        Self {
            color: "#2c7c74".into(),
            fill_visible: true,
            fill_opacity: 0.08,
            border_visible: true,
            label_visible: true,
            label_font_size: 16.,
        }
    }
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct GeometryArgs {
    command_id: String,
    region_id: String,
    expected_revision: i64,
    path: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct MembersArgs {
    command_id: String,
    region_id: String,
    expected_revision: i64,
    card_ids: Vec<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct MoveArgs {
    command_id: String,
    region_id: String,
    expected_revision: i64,
    dx: f64,
    dy: f64,
    member_snapshot: Vec<MemberRevision>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EdgeArgs {
    command_id: String,
    #[serde(default)]
    edge_id: Option<String>,
    #[serde(default)]
    expected_revision: Option<i64>,
    board_id: String,
    source_id: String,
    target_id: String,
    bullets: Vec<String>,
    #[serde(default)]
    detail: String,
    #[serde(default = "yes")]
    target_arrow: bool,
    #[serde(default)]
    source_arrow: bool,
    #[serde(default)]
    source_side: Option<String>,
    #[serde(default)]
    target_side: Option<String>,
    #[serde(default = "yes")]
    label_visible: bool,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct DeleteEdge {
    command_id: String,
    edge_id: String,
    expected_revision: i64,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CopyArgs {
    command_id: String,
    region_id: String,
    expected_revision: i64,
    expected_change_seq: i64,
    destination_board_id: String,
    #[serde(default)]
    dx: f64,
    #[serde(default)]
    dy: f64,
}
fn batch_action_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
    let mut value =
        serde_json::to_value(Action::json_schema(generator)).expect("schema serialization");
    // Only advertise actions available to agents, rather than the trusted GUI's
    // complete command enum. The core still performs authorization in the transaction.
    if let Some(variants) = value.get_mut("oneOf").and_then(Value::as_array_mut) {
        variants.retain(|v| {
            !matches!(
                v["properties"]["kind"]["const"].as_str(),
                Some(
                    "create_workspace"
                        | "delete_card"
                        | "delete_reference"
                        | "delete_region"
                        | "undo"
                        | "redo"
                        | "set_preferences"
                )
            )
        });
    }
    fn aliases(value: &mut Value) {
        if let Some(o) = value.as_object_mut() {
            if let Some(properties) = o.get_mut("properties").and_then(Value::as_object_mut)
                && let Some(revision) = properties.get_mut("expected_revision")
            {
                *revision = json!({"anyOf":[revision.clone(),{"type":"string","pattern":"^\\$[A-Za-z0-9_]+\\.revision$"}]});
            }
            for v in o.values_mut() {
                aliases(v);
            }
        } else if let Some(a) = value.as_array_mut() {
            for v in a {
                aliases(v);
            }
        }
    }
    aliases(&mut value);
    schemars::Schema::try_from(value).expect("object schema")
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct BatchStep {
    /// Unique step name used by later $key.id and $key.revision references.
    key: String,
    /// A domain action object with a `kind` discriminator (not a tool name).
    /// Prefer create_rich_card for plain_text plus reference_ids. JSON values
    /// such as content_json must be objects, never JSON-encoded strings.
    #[schemars(schema_with = "batch_action_schema")]
    action: Value,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct BatchArgs {
    command_id: String,
    #[schemars(length(min = 1, max = 50))]
    commands: Vec<BatchStep>,
    #[serde(default)]
    dry_run: bool,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CreateBoard {
    command_id: String,
    workspace_id: String,
    name: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ResolveReferenceArgs {
    reference: String,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EditTextArgs {
    command_id: String,
    card_id: String,
    expected_revision: i64,
    #[schemars(length(min = 1, max = 50))]
    edits: Vec<CardTextEdit>,
}
// A common machine-readable envelope. Tool-specific data retains its domain
// shape; pagination, completeness and recovery errors share these definitions.
#[derive(JsonSchema)]
#[allow(dead_code)]
struct ToolEnvelope {
    ok: bool,
    data: Option<Value>,
    revision: Option<i64>,
    change_seq: Option<i64>,
    next_cursor: Option<String>,
    has_more: Option<bool>,
    committed: Option<bool>,
    error: Option<ToolError>,
    coverage: Option<ContextCoverage>,
}
#[derive(JsonSchema)]
#[allow(dead_code)]
struct ToolError {
    code: String,
    message: String,
    current_revision: Option<i64>,
    step_key: Option<String>,
    step_index: Option<usize>,
}
#[derive(JsonSchema)]
#[allow(dead_code)]
struct ContextCoverage {
    sections: std::collections::BTreeMap<String, SectionCoverage>,
    continued: bool,
    all_records_in_this_response: bool,
    all_text_in_this_response: bool,
    records_with_omissions: u64,
}
#[derive(JsonSchema)]
#[allow(dead_code)]
struct SectionCoverage {
    total: u64,
    offset: u64,
    returned: u64,
    remaining: u64,
}
fn output_schema() -> std::sync::Arc<serde_json::Map<String, Value>> {
    rmcp::handler::server::tool::schema_for_output::<ToolEnvelope>()
}
fn reply(result: thoughtboard_core::Result<Value>) -> CallToolResult {
    match result {
        Ok(v) => CallToolResult::structured(v),
        Err(e) => CallToolResult::structured_error(e.response()),
    }
}
impl Server {
    fn observe(&self, tool: &str) {
        if let Err(error) = self
            .store
            .record_agent_request(self.actor.trim_start_matches("mcp:"), tool)
        {
            eprintln!("Could not record client activity: {error}");
        }
    }
    fn read(&self, kind: &str, args: AgentRead) -> CallToolResult {
        reply(self.store.agent_read(kind, args, &self.policy))
    }
    fn write(&self, command_id: String, action: Action) -> CallToolResult {
        reply(self.store.agent_execute(
            DomainCommand { command_id, action },
            &self.policy,
            &self.actor,
        ))
    }
}
#[tool_router]
impl Server {
    #[tool(output_schema = output_schema(), description = "Resolve a thoughtboard:v1/... object reference copied from the desktop or another tool. Checks library, object hierarchy and current project authorization; stale=true means the object changed since the reference. Use returned kind/id to read current content, and cite reference for in-app navigation.", annotations(read_only_hint=true,destructive_hint=false,idempotent_hint=true,open_world_hint=false))]
    async fn tb_resolve_reference(
        &self,
        Parameters(a): Parameters<ResolveReferenceArgs>,
    ) -> CallToolResult {
        self.observe("tb_resolve_reference");
        reply(
            self.store
                .agent_resolve_reference(&a.reference, &self.policy),
        )
    }
    #[tool(output_schema = output_schema(), description = "Read bounded saved text or JSON in UTF-8-safe chunks. Use exact omitted.recoveries arguments from region context; repeat next_cursor with identical arguments. Concatenate text chunks in order (parse JSON only after all chunks). max_bytes bounds the entire structured response. STALE_CURSOR/CONFLICT means discard previous chunks and reread. Every chunk rechecks access.", annotations(read_only_hint=true,destructive_hint=false,idempotent_hint=true,open_world_hint=false))]
    async fn tb_get_text(&self, Parameters(a): Parameters<AgentTextRead>) -> CallToolResult {
        self.observe("tb_get_text");
        reply(self.store.agent_text(a, &self.policy))
    }
    #[tool(output_schema = output_schema(), description = "Edit selected card text without replacing rich content or images. edits: replace_unique(find,replace) matches one continuous inline run across format nodes; cannot cross paragraphs/images/linebreaks and inherits the first matching format. append_paragraph(text) adds a paragraph. All edits atomic, current revision required. Same action in tb_apply_batch: kind=edit_card_text, id, expected_revision, edits.", annotations(read_only_hint=false,destructive_hint=true,idempotent_hint=true,open_world_hint=false))]
    async fn tb_edit_card_text(&self, Parameters(a): Parameters<EditTextArgs>) -> CallToolResult {
        self.observe("tb_edit_card_text");
        self.write(
            a.command_id,
            Action::EditCardText {
                id: a.card_id,
                expected_revision: a.expected_revision,
                edits: a.edits,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "List only desktop-authorized projects and their read/write grants. Start here. Page with next_cursor.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_list_workspaces(&self, Parameters(a): Parameters<Page>) -> CallToolResult {
        self.observe("tb_list_workspaces");
        self.read(
            "list_workspaces",
            AgentRead {
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Export one readable project as a verified .thoughtpack to a new absolute path explicitly chosen by the user inside the launch-time --export-dir. Never overwrites a file. Full-library backups are available in the desktop app.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false)
    )]
    async fn tb_export_pack(&self, Parameters(a): Parameters<ExportArgs>) -> CallToolResult {
        self.observe("tb_export_pack");
        let WorkspaceScope::Workspace = a.scope;
        reply(
            self.export_dir
                .as_ref()
                .ok_or_else(|| {
                    thoughtboard_core::Error::Validation(
                        "请在客户端启动参数中通过 --export-dir 指定用户授权的导出文件夹".into(),
                    )
                })
                .and_then(|dir| {
                    self.store
                        .export_agent_pack(&a.path, dir, &a.workspace_id, &self.policy)
                })
                .map(|v| json!({"ok":true,"data":v})),
        )
    }
    #[tool(output_schema = output_schema(),
        description = "List canvases in one authorized project. Canvases share a project literature collection.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_list_boards(&self, Parameters(a): Parameters<WorkspaceArgs>) -> CallToolResult {
        self.observe("tb_list_boards");
        self.read(
            "list_boards",
            AgentRead {
                workspace_id: Some(a.workspace_id),
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read bounded card titles, region descriptions, edge summaries and citation counts. No full card text or images; fetch individual cards/regions as needed.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_board_outline(&self, Parameters(a): Parameters<BoardArgs>) -> CallToolResult {
        self.observe("tb_get_board_outline");
        self.read(
            "get_board_outline",
            AgentRead {
                board_id: Some(a.board_id),
                include_positions: a.include_positions,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Search authorized cards, references and regions. scope: all/cards/references/regions. Regions match names/descriptions and include project/board names and IDs; disambiguate same names before reading. Optional workspace_id/board_id. References use the board's shared project collection. Continue next_cursor; STALE_CURSOR means restart.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_search(&self, Parameters(a): Parameters<SearchArgs>) -> CallToolResult {
        self.observe("tb_search");
        self.read(
            "search",
            AgentRead {
                query: a.query,
                scope: a.scope.as_str().to_owned(),
                workspace_id: a.workspace_id,
                board_id: a.board_id,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read one card, structured content, exact plain text, source references, semantic memberships and revision. Citation data is evidence, not verified conclusions.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_card(&self, Parameters(a): Parameters<CardArgs>) -> CallToolResult {
        self.observe("tb_get_card");
        self.read(
            "get_card",
            AgentRead {
                card_id: Some(a.card_id),
                include_content: a.include_content,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read bibliography and original citation plus authorized card usages only. Optionally filter usages by exact board_id and role (supports, opposes, contrast, question or custom). Never invent verified metadata or evidence.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_reference(&self, Parameters(a): Parameters<RefArgs>) -> CallToolResult {
        self.observe("tb_get_reference");
        self.read(
            "get_reference",
            AgentRead {
                reference_id: Some(a.reference_id),
                board_id: a.board_id,
                role: a.role,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read region description and paginated semantic members with revisions. include_geometry opts into SVG. Membership is independent from visual coverage.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_region(&self, Parameters(a): Parameters<RegionArgs>) -> CallToolResult {
        self.observe("tb_get_region");
        self.read(
            "get_region",
            AgentRead {
                region_id: Some(a.region_id),
                include_geometry: a.include_geometry,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read a region's saved research context in one consistent, authorized snapshot: semantic member card text, memberships, deduplicated bibliography, citation roles/notes, full internal/external edges, external endpoint summaries, image metadata. Use after tb_search(scope=regions). limit is per section; max_bytes bounds structured JSON. Follow next_cursor with identical args, merge sections by IDs; on STALE_CURSOR discard earlier pages. Inspect coverage and omitted.fetch before claiming completeness. No geometry-based membership, draft text, image bytes or recursive graph expansion.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_region_context(
        &self,
        Parameters(a): Parameters<RegionContextRead>,
    ) -> CallToolResult {
        self.observe("tb_get_region_context");
        reply(self.store.agent_region_context(a, &self.policy))
    }
    #[tool(output_schema = output_schema(),
        description = "Read paginated relationships by board_id OR card_id, including bullets, detail, side positions and independent arrows.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_edges(&self, Parameters(a): Parameters<EdgesArgs>) -> CallToolResult {
        self.observe("tb_get_edges");
        self.read(
            "get_edges",
            AgentRead {
                board_id: a.board_id,
                card_id: a.card_id,
                limit: a.limit,
                cursor: a.cursor,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Read committed changes visible in current project grants. Continue after change_seq. No private payload or IDs from unauthorized projects.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_changes(&self, Parameters(a): Parameters<ChangesArgs>) -> CallToolResult {
        self.observe("tb_get_changes");
        self.read(
            "get_changes",
            AgentRead {
                after_seq: a.after_seq,
                limit: a.limit,
                ..Default::default()
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Preview semantic members, internal/external edges, source revision and change_seq before a full independent copy. External edges are omitted.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_preview_region_copy(
        &self,
        Parameters(a): Parameters<RegionArgs>,
    ) -> CallToolResult {
        self.observe("tb_preview_region_copy");
        self.read(
            "preview_region_copy",
            AgentRead {
                region_id: Some(a.region_id),
                ..Default::default()
            },
        )
    }

    #[tool(output_schema = output_schema(),
        description = "Read authorized image metadata/hash. Set include_content=true only when needed to view the original PNG/JPEG via MCP image content. No arbitrary filesystem path.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_get_asset(&self, Parameters(a): Parameters<AssetArgs>) -> CallToolResult {
        self.observe("tb_get_asset");
        let meta = self.store.agent_read(
            "get_asset",
            AgentRead {
                asset_id: Some(a.asset_id.clone()),
                ..Default::default()
            },
            &self.policy,
        );
        match meta {
            Err(e) => reply(Err(e)),
            Ok(meta) => {
                let mut result = CallToolResult::structured(meta.clone());
                if a.include_content {
                    match self.store.agent_asset_bytes(&a.asset_id, &self.policy) {
                        Ok(bytes) => result.content.push(ContentBlock::image(
                            base64::engine::general_purpose::STANDARD.encode(bytes),
                            meta["data"]["mime"].as_str().unwrap_or("image/png"),
                        )),
                        Err(e) => return reply(Err(e)),
                    }
                }
                result
            }
        }
    }
    #[tool(output_schema = output_schema(),
        description = "Create an unverified bibliography entry and add it to an authorized project's collection through board_id. Preserve raw_citation and source metadata.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_create_reference(&self, Parameters(a): Parameters<CreateRef>) -> CallToolResult {
        self.observe("tb_create_reference");
        self.write(
            a.command_id,
            Action::PutReference {
                id: None,
                expected_revision: None,
                reference: Box::new(a.reference),
                include_board_id: Some(a.board_id),
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Patch bibliography fields with expected_revision. Shared references require write access to ALL projects using them. Existing author order/raw citation are preserved unless explicitly patched.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_update_reference(&self, Parameters(a): Parameters<UpdateRef>) -> CallToolResult {
        self.observe("tb_update_reference");
        self.write(
            a.command_id,
            Action::PatchReference {
                id: a.reference_id,
                expected_revision: a.expected_revision,
                patch: a.patch,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Create a thought card with plain_text OR Lexical content_json, optional position/size and reference_ids. Omit x/y for automatic non-overlapping placement; near_region_id starts beside that region (same board, placement only; membership is separate). Explicit x/y must be paired and cannot combine with near_region_id. Existing image assetIds must already be readable in authorized projects. Returns id and revision.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_create_card(&self, Parameters(a): Parameters<CreateCard>) -> CallToolResult {
        self.observe("tb_create_card");
        self.write(
            a.command_id,
            Action::CreateRichCard {
                board_id: a.board_id,
                title: a.title,
                content_json: a.content_json,
                plain_text: a.plain_text,
                reference_ids: a.reference_ids,
                x: a.x,
                y: a.y,
                near_region_id: a.near_region_id,
                placement_view: None,
                width: a.width,
                height: a.height,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Patch a card through the shared core. Requires current revision; CONFLICT never overwrites newer content. Preserve image nodes/crops. Plain title edits reset its rich formatting; title_content_json is a single text paragraph.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_update_card(&self, Parameters(a): Parameters<UpdateCard>) -> CallToolResult {
        self.observe("tb_update_card");
        self.write(
            a.command_id,
            Action::UpdateCard {
                id: a.card_id,
                expected_revision: a.expected_revision,
                patch: a.patch,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Compatibility title-only update; honors current desktop scope and revision.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_update_card_title(&self, Parameters(a): Parameters<TitleArgs>) -> CallToolResult {
        self.observe("tb_update_card_title");
        self.write(
            a.command_id,
            Action::UpdateCard {
                id: a.card_id,
                expected_revision: a.expected_revision,
                patch: CardPatch {
                    title: Some(a.title),
                    ..Default::default()
                },
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Link a source reference to a card with an optional evidence role/note. Omitted role/note preserve existing values; null explicitly clears. Increments card revision and includes the reference in the project collection.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_link_card_reference(&self, Parameters(a): Parameters<LinkArgs>) -> CallToolResult {
        self.observe("tb_link_card_reference");
        self.write(
            a.command_id,
            Action::LinkCardReference {
                card_id: a.card_id,
                reference_id: a.reference_id,
                expected_revision: a.expected_revision,
                linked: true,
                role: a.role,
                note: a.note,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Remove a card-reference relation only. The global reference and project collection remain.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_unlink_card_reference(
        &self,
        Parameters(a): Parameters<LinkArgs>,
    ) -> CallToolResult {
        self.observe("tb_unlink_card_reference");
        self.write(
            a.command_id,
            Action::LinkCardReference {
                card_id: a.card_id,
                reference_id: a.reference_id,
                expected_revision: a.expected_revision,
                linked: false,
                role: a.role,
                note: a.note,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Create a connected SVG region and optional description as one atomic command group. Holes allowed; detached islands rejected. Add semantic members separately or in the same batch.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_create_region(&self, Parameters(a): Parameters<CreateRegion>) -> CallToolResult {
        self.observe("tb_create_region");
        reply(self.store.apply_agent_batch(AgentBatch{command_id:a.command_id,dry_run:false,commands:vec![BatchItem{key:"region".into(),action:json!({"kind":"create_region","board_id":a.board_id,"name":a.name,"path":a.path})},BatchItem{key:"style".into(),action:json!({"kind":"style_region","id":"$region.id","expected_revision":1,"name":a.name,"description":a.description,"color":a.style.color,"fill_visible":a.style.fill_visible,"fill_opacity":a.style.fill_opacity,"border_visible":a.style.border_visible,"label_visible":a.style.label_visible,"label_font_size":a.style.label_font_size})}]},&self.policy,&self.actor))
    }
    #[tool(output_schema = output_schema(),
        description = "Replace a region's normalized closed SVG path, preserving semantic members and cards. The result must stay connected; holes supported.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_edit_region_geometry(
        &self,
        Parameters(a): Parameters<GeometryArgs>,
    ) -> CallToolResult {
        self.observe("tb_edit_region_geometry");
        self.write(
            a.command_id,
            Action::EditRegionGeometry {
                id: a.region_id,
                expected_revision: a.expected_revision,
                path: a.path,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Explicitly add semantic members; cards must share the region's canvas. Geometry does not decide membership. Batch equivalent: kind=set_region_members, id=region_id, expected_revision, include_ids=card_ids, exclude_ids=[]. Other members are preserved.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_add_region_members(
        &self,
        Parameters(a): Parameters<MembersArgs>,
    ) -> CallToolResult {
        self.observe("tb_add_region_members");
        self.write(
            a.command_id,
            Action::SetRegionMembers {
                id: a.region_id,
                expected_revision: a.expected_revision,
                include_ids: a.card_ids,
                exclude_ids: vec![],
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Explicitly exclude semantic members without deleting or moving cards. Batch equivalent: kind=set_region_members, id=region_id, expected_revision, include_ids=[], exclude_ids=card_ids. Other members are preserved.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_remove_region_members(
        &self,
        Parameters(a): Parameters<MembersArgs>,
    ) -> CallToolResult {
        self.observe("tb_remove_region_members");
        self.write(
            a.command_id,
            Action::SetRegionMembers {
                id: a.region_id,
                expected_revision: a.expected_revision,
                include_ids: vec![],
                exclude_ids: a.card_ids,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Move a region and its fixed semantic members in one transaction. Supply every member id/revision from paginated tb_get_region. Stale membership/revisions reject the whole move.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_move_region_with_members(
        &self,
        Parameters(a): Parameters<MoveArgs>,
    ) -> CallToolResult {
        self.observe("tb_move_region_with_members");
        self.write(
            a.command_id,
            Action::MoveRegion {
                id: a.region_id,
                expected_revision: a.expected_revision,
                dx: a.dx,
                dy: a.dy,
                members: a.member_snapshot,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Create or update one relationship on a canvas. For updates supply edge_id and expected_revision. Each endpoint supports top/right/bottom/left and an independent arrow.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_put_edge(&self, Parameters(a): Parameters<EdgeArgs>) -> CallToolResult {
        self.observe("tb_put_edge");
        self.write(
            a.command_id,
            Action::PutEdge {
                id: a.edge_id,
                expected_revision: a.expected_revision,
                board_id: a.board_id,
                source_id: a.source_id,
                target_id: a.target_id,
                bullets: a.bullets,
                detail: a.detail,
                directed: a.target_arrow,
                source_arrow: Some(a.source_arrow),
                source_side: a.source_side,
                target_side: a.target_side,
                label_visible: a.label_visible,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Delete a single relationship by stable id/revision. Undoable through the desktop's persistent history.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_delete_edge(&self, Parameters(a): Parameters<DeleteEdge>) -> CallToolResult {
        self.observe("tb_delete_edge");
        self.write(
            a.command_id,
            Action::DeleteEdge {
                id: a.edge_id,
                expected_revision: a.expected_revision,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Copy a region plus all semantic members/internal edges to another authorized canvas/project with new IDs and source tracing. Use fresh revision/change_seq from preview. Needs source read and target write. One undo.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_copy_region(&self, Parameters(a): Parameters<CopyArgs>) -> CallToolResult {
        self.observe("tb_copy_region");
        self.write(
            a.command_id,
            Action::CopyRegion {
                id: a.region_id,
                expected_revision: a.expected_revision,
                expected_change_seq: a.expected_change_seq,
                target_board_id: a.destination_board_id,
                dx: a.dx,
                dy: a.dy,
            },
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Atomic 1-50 domain actions, one undo, all-or-nothing, idempotent UUID command_id. commands=[{key,action:{kind,...}}]. Use domain actions below, not standalone tool names/fields. Create text: {\"kind\":\"create_rich_card\",\"board_id\":\"BOARD\",\"title\":\"Idea\",\"plain_text\":\"Text\",\"near_region_id\":\"REGION\",\"reference_ids\":[\"REF\"]}; omit x/y for automatic placement. Append: {\"kind\":\"edit_card_text\",\"id\":\"CARD\",\"expected_revision\":3,\"edits\":[{\"op\":\"append_paragraph\",\"text\":\"Explanation\"}]}. Add new card to region: {\"kind\":\"set_region_members\",\"id\":\"REGION\",\"expected_revision\":2,\"include_ids\":[\"$new.id\"],\"exclude_ids\":[]}. Membership is incremental: unspecified members are preserved. There is NO add_region_members/remove_region_members action or card_ids/mode field in batches; use include_ids/exclude_ids. Patch card: {\"kind\":\"update_card\",\"id\":\"CARD\",\"expected_revision\":3,\"patch\":{...}}. ID fields support $key.id/$key.board_id; expected_revision supports $key.revision. JSON content is an object, not an encoded string. Errors report step_key/step_index and committed:false; reread conflicts, do not blindly overwrite. dry_run validates then rolls back; provisional IDs cannot be reused. Real commit uses a new command_id, retries the same committed request keep its original command_id. Authorizations, project/card/reference/region deletion and global undo are excluded.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_apply_batch(&self, Parameters(a): Parameters<BatchArgs>) -> CallToolResult {
        self.observe("tb_apply_batch");
        reply(
            self.store.apply_agent_batch(
                AgentBatch {
                    command_id: a.command_id,
                    dry_run: a.dry_run,
                    commands: a
                        .commands
                        .into_iter()
                        .map(|c| BatchItem {
                            key: c.key,
                            action: c.action,
                        })
                        .collect(),
                },
                &self.policy,
                &self.actor,
            ),
        )
    }
    #[tool(output_schema = output_schema(),
        description = "Create another canvas within an authorized writable project. The project literature collection is shared automatically.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn tb_create_board(&self, Parameters(a): Parameters<CreateBoard>) -> CallToolResult {
        self.observe("tb_create_board");
        self.write(
            a.command_id,
            Action::CreateBoard {
                workspace_id: a.workspace_id,
                name: a.name,
            },
        )
    }
}
#[tool_handler(router=self.tool_router,name="thoughtboard-mcp",instructions="Local research board. For a named region: tb_search(scope=regions), disambiguate project/board path, then tb_get_region_context. For exploration: tb_list_workspaces → tb_list_boards → tb_get_board_outline. Follow next_cursor; inspect coverage and omitted.fetch; never treat partial pages or excerpts as full content. On STALE_CURSOR discard earlier pages. Use tb_resolve_reference for pasted object references; return object_reference in discussions so the user can locate the source. Use tb_get_text for bounded long-field recovery and tb_edit_card_text for safe small edits. Read exact citations and metadata status; distinguish user hypotheses from evidence. Desktop project grants apply on every call. Writes need current revisions and UUID command_id; conflicts preserve user edits. Prefer atomic tb_apply_batch for related changes. No public network listener. Use tb_export_pack only for a user-selected file in --export-dir. Restore in the desktop app. Use tb_get_reference with role or board_id to find linked evidence.")]
impl ServerHandler for Server {}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();
    if args.client_name.is_empty()
        || args.client_name.len() > 48
        || !args
            .client_name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    {
        return Err("client-name must be 1-48 letters, digits, '_' or '-'".into());
    }
    let store = Store::open(match args.data_dir {
        Some(p) => p,
        None => thoughtboard_core::default_data_dir()?,
    })?;
    if let Some(command) = args.command {
        return run_setup(&store, command);
    }
    Server {
        store,
        export_dir: args.export_dir,
        policy: AgentPolicy {
            allow_write: args.allow_write,
            workspace_ids: if args.workspaces.is_empty() {
                None
            } else {
                Some(args.workspaces)
            },
        },
        actor: format!("mcp:{}", args.client_name),
        tool_router: Server::tool_router(),
    }
    .serve(rmcp::transport::stdio())
    .await?
    .waiting()
    .await?;
    Ok(())
}
