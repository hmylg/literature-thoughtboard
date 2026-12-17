//! One-click MCP client setup. Trusted desktop/CLI only; never an MCP tool.
//!
//! The app (not an agent) writes the client configuration, because only the
//! app knows the exact component and library paths. Every write:
//! backs the file up beside itself, changes only the `thoughtboard` entry by
//! splicing text (other keys keep their bytes and order — serde_json would
//! reorder them), re-reads and verifies, and restores the backup on failure.
use crate::{Error, Result, Store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const SERVER: &str = "thoughtboard";
const NEXT_STEP: &str = "新开一个对话，然后说「列出 thoughtboard 获准的项目」确认连接。";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupClient {
    Claude,
    Codex,
    Antigravity,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupScope {
    /// Only conversations opened in one folder (default; protects other projects).
    Project,
    /// Every folder (user-level configuration).
    User,
}
#[derive(Debug, Clone, Deserialize)]
pub struct AgentSetup {
    pub client: SetupClient,
    pub scope: SetupScope,
    #[serde(default)]
    pub folder: Option<String>,
}
impl SetupClient {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            _ => Err(Error::Validation(
                "--client 只能是 claude、codex 或 antigravity".into(),
            )),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }
}
impl SetupScope {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "project" => Ok(Self::Project),
            "user" => Ok(Self::User),
            _ => Err(Error::Validation("--scope 只能是 project 或 user".into())),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::User => "user",
        }
    }
}

/// Home directory used for user-level files. `THOUGHTBOARD_SETUP_HOME` lets
/// tests point this at a temporary folder so they never touch real configs.
pub fn setup_home() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("THOUGHTBOARD_SETUP_HOME") {
        return Ok(PathBuf::from(path));
    }
    directories::BaseDirs::new()
        .map(|d| d.home_dir().to_path_buf())
        .ok_or_else(|| Error::Validation("无法确定用户目录".into()))
}

impl Store {
    /// The host shell command equivalent to the one-click button and
    /// the files it would touch. Nothing is written.
    pub fn agent_setup_plan(&self, setup: &AgentSetup, home: &Path) -> Result<Value> {
        let (binary, _) = self.launch_args(setup.client.name())?;
        let folder = resolve_folder(setup)?;
        let data = crate::connection::plain_path(self.data_dir().canonicalize()?);
        let invoke = if cfg!(windows) { "& " } else { "" };
        let mut command = format!(
            "{invoke}{} --data-dir {} setup --client {} --scope {}",
            shell_quote(&binary),
            shell_quote(&data),
            setup.client.name(),
            setup.scope.name()
        );
        if let Some(folder) = &folder {
            command.push_str(&format!(" --folder {}", shell_quote(folder)));
        }
        let files: Vec<String> = targets(setup.client, folder.as_deref(), home)
            .iter()
            .map(|t| t.path.display().to_string())
            .collect();
        Ok(
            json!({"ok":true,"command":command,"files":files,"warnings":self.setup_warnings(setup.scope)}),
        )
    }
    pub fn install_agent_setup(&self, setup: &AgentSetup, home: &Path) -> Result<Value> {
        let (binary, args) = self.launch_args(setup.client.name())?;
        let folder = resolve_folder(setup)?;
        let mut report = install(
            setup.client,
            folder.as_deref(),
            home,
            &binary,
            &args,
            setup.scope == SetupScope::User,
        )?;
        let mut warnings = self.setup_warnings(setup.scope);
        if let Some(extra) = report["warnings"].as_array() {
            warnings.extend(extra.iter().filter_map(|w| w.as_str().map(String::from)));
        }
        report["warnings"] = json!(warnings);
        Ok(report)
    }
    fn setup_warnings(&self, scope: SetupScope) -> Vec<String> {
        let mut warnings = virtualization_warnings(self.data_dir());
        if scope == SetupScope::User {
            warnings.push("所有文件夹的配置由客户端运行时频繁改写；若写入后被改回，请完全退出该客户端再点一次。".into());
        }
        warnings
    }
}

fn resolve_folder(setup: &AgentSetup) -> Result<Option<PathBuf>> {
    if setup.scope == SetupScope::User {
        return Ok(None);
    }
    let raw = setup.folder.as_deref().unwrap_or("").trim();
    // Explorer's “复制为路径” wraps the path in quotes.
    let raw = raw
        .strip_prefix('"')
        .and_then(|path| path.strip_suffix('"'))
        .or_else(|| {
            raw.strip_prefix('\'')
                .and_then(|path| path.strip_suffix('\''))
        })
        .unwrap_or(raw);
    if raw.is_empty() {
        return Err(Error::Validation("请填写要连接的项目文件夹".into()));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(Error::Validation("请填写项目文件夹的完整路径".into()));
    }
    if !path.is_dir() {
        return Err(Error::Validation(format!("找不到文件夹：{raw}")));
    }
    Ok(Some(crate::connection::plain_path(path.canonicalize()?)))
}

fn shell_quote(path: &Path) -> String {
    let apostrophe = if cfg!(windows) { "''" } else { "'\\''" };
    format!("'{}'", path.display().to_string().replace('\'', apostrophe))
}

#[derive(Debug)]
enum Edit {
    /// Upsert `mcpServers.thoughtboard` in a JSON object file.
    JsonServer,
    /// Ensure `enabledMcpjsonServers` contains `thoughtboard`.
    JsonEnable,
    /// Upsert `[mcp_servers.thoughtboard]` in a TOML file.
    TomlServer,
}
#[derive(Debug)]
struct Target {
    path: PathBuf,
    edit: Edit,
}
fn codex_home(home: &Path) -> PathBuf {
    if std::env::var_os("THOUGHTBOARD_SETUP_HOME").is_none()
        && let Some(configured) = std::env::var_os("CODEX_HOME")
        && directories::BaseDirs::new().is_some_and(|dirs| dirs.home_dir() == home)
    {
        return PathBuf::from(configured);
    }
    home.join(".codex")
}
fn targets(client: SetupClient, folder: Option<&Path>, home: &Path) -> Vec<Target> {
    match (client, folder) {
        (SetupClient::Claude, Some(dir)) => vec![
            Target {
                path: dir.join(".mcp.json"),
                edit: Edit::JsonServer,
            },
            // The desktop Code tab never asks to enable project servers.
            Target {
                path: dir.join(".claude").join("settings.local.json"),
                edit: Edit::JsonEnable,
            },
        ],
        (SetupClient::Claude, None) => vec![Target {
            path: home.join(".claude.json"),
            edit: Edit::JsonServer,
        }],
        (SetupClient::Codex, Some(dir)) => vec![Target {
            path: dir.join(".codex").join("config.toml"),
            edit: Edit::TomlServer,
        }],
        (SetupClient::Codex, None) => vec![Target {
            path: codex_home(home).join("config.toml"),
            edit: Edit::TomlServer,
        }],
        (SetupClient::Antigravity, folder) => vec![Target {
            path: match folder {
                Some(dir) => dir.join(".agents"),
                None => home.join(".gemini").join("config"),
            }
            .join("mcp_config.json"),
            edit: Edit::JsonServer,
        }],
    }
}

// Retain Antigravity's tool filters, disabled state and other local preferences.
// A remote server of the same name must not turn into a different transport.
fn antigravity_entry(previous: &Value, entry: &Value) -> Result<Value> {
    if !previous.is_object()
        || ["serverUrl", "url", "httpUrl"]
            .iter()
            .any(|key| previous.get(key).is_some())
        || previous.get("type").is_some_and(|kind| kind != "stdio")
    {
        return Err(Error::Validation(
            "Antigravity 已有同名的非本地或格式异常的 thoughtboard 配置，请先手动核对。原文件未修改。".into(),
        ));
    }
    // Hand-written arguments can narrow access (e.g. --workspace or read-only).
    // Only rewrite the argument layout produced by this app.
    let managed_args = match previous.get("args") {
        None => true,
        Some(Value::Array(args)) => match args.as_slice() {
            [] => true,
            [data, _, write, client, _] => {
                data == "--data-dir" && write == "--allow-write" && client == "--client-name"
            }
            _ => false,
        },
        Some(_) => false,
    };
    if !managed_args {
        return Err(Error::Validation(
            "Antigravity 的 thoughtboard 包含自定义启动参数。请使用手动方式合并，保留原有权限限制。原文件未修改。".into(),
        ));
    }
    let mut updated = previous.clone();
    updated["command"] = entry["command"].clone();
    updated["args"] = entry["args"].clone();
    Ok(updated)
}

// Do not follow an .agents link supplied by a workspace into another project
// or the global configuration. The selected root has already been resolved.
fn check_config_location(root: &Path, path: &Path) -> Result<()> {
    let mut current = root.to_path_buf();
    for part in path
        .strip_prefix(root)
        .map_err(|_| Error::Validation("配置路径无效".into()))?
    {
        current.push(part);
        match current.symlink_metadata() {
            Ok(meta) => {
                let linked = meta.is_symlink();
                #[cfg(windows)]
                let linked = linked || {
                    use std::os::windows::fs::MetadataExt;
                    // Junctions can redirect writes. Cloud files may also be
                    // reparse points without changing the target path.
                    meta.file_attributes() & 0x400 != 0
                        && crate::connection::plain_path(current.canonicalize()?) != current
                };
                if linked {
                    return Err(Error::Validation(format!(
                        "{} 是链接，请核对实际位置后手动配置。原文件未修改。",
                        current.display()
                    )));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

fn install(
    client: SetupClient,
    folder: Option<&Path>,
    home: &Path,
    binary: &Path,
    args: &[String],
    user_level: bool,
) -> Result<Value> {
    let entry = json!({"command": binary, "args": args});
    let block = codex_block(binary, args)?;
    let mut files = Vec::new();
    let mut warnings = Vec::new();
    let mut done: Vec<Written> = Vec::new();
    for target in targets(client, folder, home) {
        if client == SetupClient::Antigravity {
            check_config_location(folder.unwrap_or(home), &target.path)?;
        }
        let result = match target.edit {
            Edit::JsonServer => write_checked(&target.path, user_level, |text| {
                let previous = json_root(text)?
                    .get("mcpServers")
                    .and_then(|s| s.get(SERVER))
                    .cloned();
                let next = match (client, previous.as_ref()) {
                    (SetupClient::Antigravity, Some(old)) => {
                        json_set_server(text, &antigravity_entry(old, &entry)?)?
                    }
                    _ => json_set_server(text, &entry)?,
                };
                Ok((next, previous))
            }),
            Edit::JsonEnable => {
                write_checked(&target.path, false, |text| Ok((json_enable(text)?, None)))
            }
            Edit::TomlServer => write_checked(&target.path, user_level, |text| {
                let previous = toml_split(text)?.1.map(Value::String);
                Ok((toml_set_server(text, &block)?, previous))
            }),
        };
        match result {
            Ok(written) => {
                if client == SetupClient::Antigravity
                    && written
                        .previous
                        .as_ref()
                        .is_some_and(|value| value["disabled"] == true)
                {
                    warnings.push("已保留 thoughtboard 的停用设置。如需连接，请在 Antigravity 的 MCP Servers 中启用它。".into());
                }
                if matches!(target.edit, Edit::JsonEnable) && disabled_in(&target.path) {
                    warnings.push(format!(
                        "{} 的 disabledMcpjsonServers 里仍有 thoughtboard，请在 Claude 中把它重新启用。",
                        target.path.display()
                    ));
                }
                files.push(written.report());
                done.push(written);
            }
            Err(error) => {
                // Keep the pair consistent: undo files already written in this run.
                for item in done.iter().rev() {
                    item.restore();
                }
                return Err(error);
            }
        }
    }
    if client == SetupClient::Codex
        && let Some(dir) = folder
        && !codex_trusted(home, dir)
    {
        warnings.push("Codex 只在「受信任」的文件夹读取项目配置：第一次在 Codex 打开这个文件夹时，请选择信任。".into());
    }
    let next_step = match (client, folder) {
        (SetupClient::Antigravity, Some(_)) => {
            format!("在 Antigravity 中打开所选文件夹，刷新 MCP Servers。{NEXT_STEP}")
        }
        (SetupClient::Antigravity, None) => {
            format!("重新打开 Antigravity 或刷新 MCP Servers。{NEXT_STEP}")
        }
        _ => NEXT_STEP.to_owned(),
    };
    Ok(json!({
        "ok": true,
        "client": client.name(),
        "scope": if folder.is_some() { "project" } else { "user" },
        "folder": folder,
        "files": files,
        "warnings": warnings,
        "next_step": next_step,
    }))
}

fn disabled_in(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| json_root(&t).ok())
        .and_then(|r| r.get("disabledMcpjsonServers").cloned())
        .and_then(|v| v.as_array().map(|a| a.iter().any(|v| v == SERVER)))
        .unwrap_or(false)
}
fn codex_block(binary: &Path, args: &[String]) -> Result<String> {
    Ok(format!(
        "[mcp_servers.thoughtboard]\ncommand = {}\nargs = {}\nstartup_timeout_sec = 20\ntool_timeout_sec = 30\n",
        serde_json::to_string(binary)?,
        serde_json::to_string(args)?
    ))
}

fn codex_trusted(home: &Path, dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(codex_home(home).join("config.toml")) else {
        return false;
    };
    let wanted = dir.display().to_string().to_lowercase();
    let mut in_project = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            let name = line.trim_start_matches('[').trim_end_matches(']').trim();
            in_project = name
                .strip_prefix("projects.")
                .map(|p| p.trim_matches(|c| c == '\'' || c == '"').to_lowercase() == wanted)
                .unwrap_or(false);
        } else if in_project && line.replace(' ', "") == "trust_level=\"trusted\"" {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------- writing

struct Written {
    path: PathBuf,
    action: &'static str,
    backup: Option<PathBuf>,
    previous: Option<Value>,
}
impl Written {
    fn report(&self) -> Value {
        json!({
            "path": self.path,
            "action": self.action,
            "backup": self.backup,
            "replaced_previous": self.previous.is_some() && self.action == "updated",
        })
    }
    fn restore(&self) {
        if self.action == "unchanged" {
            return;
        }
        match &self.backup {
            Some(backup) => {
                let _ = std::fs::copy(backup, &self.path);
            }
            None => {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

/// Backup → atomic replace → re-read and verify → restore on failure.
/// `change` gets the current text ("" when the file does not exist) and
/// returns the new text; verification re-applies `change` to the re-read file
/// and requires it to be a no-op (our entry is present and exactly right).
fn write_checked(
    path: &Path,
    client_rewrites: bool,
    mut change: impl FnMut(&str) -> Result<(String, Option<Value>)>,
) -> Result<Written> {
    let old = match std::fs::read(path) {
        Ok(bytes) => Some(String::from_utf8(bytes).map_err(|_| {
            Error::Validation(format!("{} 不是 UTF-8 文本，未修改", path.display()))
        })?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let (new, previous) = change(old.as_deref().unwrap_or(""))?;
    if old.as_deref() == Some(new.as_str()) {
        return Ok(Written {
            path: path.to_owned(),
            action: "unchanged",
            backup: None,
            previous,
        });
    }
    let parent = path
        .parent()
        .ok_or_else(|| Error::Validation("配置路径无效".into()))?;
    std::fs::create_dir_all(parent)?;
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    let id = uuid::Uuid::new_v4().simple();
    let backup = match &old {
        Some(_) => {
            let backup = parent.join(format!("{name}.thoughtboard-backup-{}-{id}", stamp()));
            std::fs::copy(path, &backup)?;
            Some(backup)
        }
        None => None,
    };
    let written = Written {
        path: path.to_owned(),
        action: if old.is_some() { "updated" } else { "created" },
        backup,
        previous,
    };
    let temp = parent.join(format!(".{name}.thoughtboard-tmp-{id}"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut staged = options.open(&temp)?;
    let replace = (|| -> std::io::Result<()> {
        staged.write_all(new.as_bytes())?;
        #[cfg(unix)]
        if let Some(backup) = &written.backup {
            staged.set_permissions(std::fs::metadata(backup)?.permissions())?;
        }
        drop(staged);
        std::fs::rename(&temp, path)
    })();
    if let Err(error) = replace {
        let _ = std::fs::remove_file(&temp);
        return Err(error.into());
    }
    if let Err(error) = verify(path, &mut change) {
        written.restore();
        return Err(Error::Validation(format!(
            "写入 {} 后核对失败，已还原原文件：{error}",
            path.display()
        )));
    }
    if client_rewrites {
        // Running clients rewrite their user-level file from memory. Look again
        // after a moment; never restore over the client's own newer content.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        if verify(path, &mut change).is_err() {
            return Err(Error::Validation(format!(
                "{} 写入后被客户端改回。请完全退出正在配置的客户端后再点一次。原文件备份在同一文件夹。",
                path.display()
            )));
        }
    }
    Ok(written)
}
fn verify(
    path: &Path,
    change: &mut impl FnMut(&str) -> Result<(String, Option<Value>)>,
) -> Result<()> {
    let text = std::fs::read_to_string(path)?;
    if change(&text)?.0 != text {
        return Err(Error::Validation(
            "重新读取后 thoughtboard 配置不一致".into(),
        ));
    }
    Ok(())
}
fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil-from-days (H. Hinnant), UTC.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

// ------------------------------------------------------- JSON text splicing

fn split_bom(text: &str) -> (&str, &str) {
    match text.strip_prefix('\u{feff}') {
        Some(rest) => ("\u{feff}", rest),
        None => ("", text),
    }
}
fn json_root(text: &str) -> Result<Value> {
    let body = split_bom(text).1;
    if body.trim().is_empty() {
        return Ok(json!({}));
    }
    let value: Value = serde_json::from_str(body)
        .map_err(|e| Error::Validation(format!("现有文件不是有效 JSON，未修改：{e}")))?;
    if !value.is_object() {
        return Err(Error::Validation(
            "现有文件顶层不是 JSON 对象，未修改".into(),
        ));
    }
    Ok(value)
}
struct Member {
    key: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
}
fn skip_ws(s: &[u8], mut i: usize) -> usize {
    while i < s.len() && matches!(s[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    i
}
fn string_end(s: &[u8], mut i: usize) -> Result<usize> {
    i += 1;
    while i < s.len() {
        match s[i] {
            b'\\' => i += 2,
            b'"' => return Ok(i + 1),
            _ => i += 1,
        }
    }
    Err(Error::Validation("JSON 字符串未结束".into()))
}
fn value_end(s: &[u8], i: usize) -> Result<usize> {
    match s.get(i) {
        Some(b'"') => string_end(s, i),
        Some(b'{' | b'[') => {
            let mut depth = 0usize;
            let mut j = i;
            while j < s.len() {
                match s[j] {
                    b'"' => {
                        j = string_end(s, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Ok(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            Err(Error::Validation("JSON 括号未闭合".into()))
        }
        Some(_) => {
            let mut j = i;
            while j < s.len() && !matches!(s[j], b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r')
            {
                j += 1;
            }
            Ok(j)
        }
        None => Err(Error::Validation("JSON 意外结束".into())),
    }
}
/// Members of the object whose `{` is at `open`, and the index of its `}`.
fn members(text: &str, open: usize) -> Result<(Vec<Member>, usize)> {
    let s = text.as_bytes();
    let mut out = Vec::new();
    let mut i = skip_ws(s, open + 1);
    if s.get(i) == Some(&b'}') {
        return Ok((out, i));
    }
    loop {
        let key_start = i;
        let key_end = string_end(s, i)?;
        let key: String = serde_json::from_str(&text[key_start..key_end])?;
        i = skip_ws(s, key_end);
        if s.get(i) != Some(&b':') {
            return Err(Error::Validation("JSON 缺少冒号".into()));
        }
        let value_start = skip_ws(s, i + 1);
        let value_end = value_end(s, value_start)?;
        out.push(Member {
            key,
            key_start,
            value_start,
            value_end,
        });
        i = skip_ws(s, value_end);
        match s.get(i) {
            Some(b',') => i = skip_ws(s, i + 1),
            Some(b'}') => return Ok((out, i)),
            _ => return Err(Error::Validation("JSON 对象格式异常".into())),
        }
    }
}
fn line_indent(text: &str, at: usize) -> &str {
    let start = text[..at].rfind('\n').map_or(0, |p| p + 1);
    let line = &text[start..];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}
struct Style {
    nl: &'static str,
    unit: String,
}
fn style(text: &str, root_open: usize) -> Style {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let unit = members(text, root_open)
        .ok()
        .and_then(|(m, _)| m.first().map(|m| m.key_start))
        .filter(|&k| text[root_open..k].contains('\n'))
        .map(|k| line_indent(text, k).to_owned())
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| "  ".into());
    Style { nl, unit }
}
fn pretty(value: &Value, indent: &str, style: &Style) -> Result<String> {
    let mut buf = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(style.unit.as_bytes());
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
    serde::Serialize::serialize(value, &mut ser)?;
    let text = String::from_utf8(buf).expect("serde_json writes UTF-8");
    Ok(text
        .split('\n')
        .enumerate()
        .map(|(i, line)| {
            if i == 0 {
                line.to_owned()
            } else {
                format!("{indent}{line}")
            }
        })
        .collect::<Vec<_>>()
        .join(style.nl))
}
/// Set `key` = `value` inside the object at `open`, keeping all other bytes.
fn upsert(text: &str, open: usize, key: &str, value: &Value, style: &Style) -> Result<String> {
    let (list, close) = members(text, open)?;
    let found: Vec<&Member> = list.iter().filter(|m| m.key == key).collect();
    if found.len() > 1 {
        return Err(Error::Validation(format!(
            "文件里有重复的 \"{key}\" 键，未修改"
        )));
    }
    if let Some(m) = found.first() {
        let indent = line_indent(text, m.key_start);
        let compact = !text[open..m.key_start].contains('\n');
        let body = if compact {
            serde_json::to_string(value)?
        } else {
            pretty(value, indent, style)?
        };
        return Ok(format!(
            "{}{}{}",
            &text[..m.value_start],
            body,
            &text[m.value_end..]
        ));
    }
    let key_json = serde_json::to_string(key)?;
    match list.last() {
        Some(last) => {
            let compact = !text[open..list[0].key_start].contains('\n');
            let insert = if compact {
                format!(", {key_json}: {}", serde_json::to_string(value)?)
            } else {
                let indent = line_indent(text, list[0].key_start);
                format!(
                    ",{}{indent}{key_json}: {}",
                    style.nl,
                    pretty(value, indent, style)?
                )
            };
            Ok(format!(
                "{}{}{}",
                &text[..last.value_end],
                insert,
                &text[last.value_end..]
            ))
        }
        None => {
            let outer = line_indent(text, open);
            let indent = format!("{outer}{}", style.unit);
            Ok(format!(
                "{}{nl}{indent}{key_json}: {}{nl}{outer}{}",
                &text[..=open],
                pretty(value, &indent, style)?,
                &text[close..],
                nl = style.nl
            ))
        }
    }
}
/// Applies `edit` to the parsed root and to the text; both must agree.
fn json_edit(
    text: &str,
    apply_value: impl FnOnce(&mut serde_json::Map<String, Value>),
    apply_text: impl FnOnce(&str, usize, &Style) -> Result<String>,
) -> Result<String> {
    let (bom, body) = split_bom(text);
    let mut expected = json_root(text)?;
    apply_value(expected.as_object_mut().unwrap());
    let body = if body.trim().is_empty() { "{}\n" } else { body };
    let open = skip_ws(body.as_bytes(), 0);
    let style = style(body, open);
    let next = apply_text(body, open, &style)?;
    let parsed: Value = serde_json::from_str(&next)
        .map_err(|e| Error::Validation(format!("生成的 JSON 无效（未写入）：{e}")))?;
    if parsed != expected {
        return Err(Error::Validation(
            "生成的 JSON 与预期不一致（未写入）".into(),
        ));
    }
    Ok(format!("{bom}{next}"))
}
fn json_set_server(text: &str, entry: &Value) -> Result<String> {
    let root = json_root(text)?;
    if root.get("mcpServers").is_some_and(|v| !v.is_object()) {
        return Err(Error::Validation("mcpServers 不是对象，未修改".into()));
    }
    json_edit(
        text,
        |map| {
            let servers = map.entry("mcpServers").or_insert_with(|| json!({}));
            servers[SERVER] = entry.clone();
        },
        |body, open, style| {
            let (list, _) = members(body, open)?;
            let mut groups = list.iter().filter(|m| m.key == "mcpServers");
            let group = groups.next();
            if groups.next().is_some() {
                return Err(Error::Validation(
                    "文件里有重复的 mcpServers 键，未修改".into(),
                ));
            }
            match group {
                Some(m) => upsert(body, m.value_start, SERVER, entry, style),
                None => upsert(body, open, "mcpServers", &json!({SERVER: entry}), style),
            }
        },
    )
}
fn json_enable(text: &str) -> Result<String> {
    let root = json_root(text)?;
    match root.get("enabledMcpjsonServers") {
        Some(Value::Array(items)) if items.iter().any(|v| v == SERVER) => return Ok(text.into()),
        Some(Value::Array(_)) | None => {}
        Some(_) => {
            return Err(Error::Validation(
                "enabledMcpjsonServers 不是数组，未修改".into(),
            ));
        }
    }
    json_edit(
        text,
        |map| match map.get_mut("enabledMcpjsonServers") {
            Some(Value::Array(items)) => items.push(json!(SERVER)),
            _ => {
                map.insert("enabledMcpjsonServers".into(), json!([SERVER]));
            }
        },
        |body, open, style| {
            let (list, _) = members(body, open)?;
            match list.iter().find(|m| m.key == "enabledMcpjsonServers") {
                Some(m) => {
                    let s = body.as_bytes();
                    let close = m.value_end - 1;
                    let mut last = close;
                    while last > m.value_start
                        && matches!(s[last - 1], b' ' | b'\t' | b'\n' | b'\r')
                    {
                        last -= 1;
                    }
                    let insert = if last == m.value_start + 1 {
                        format!("\"{SERVER}\"")
                    } else {
                        format!(", \"{SERVER}\"")
                    };
                    Ok(format!("{}{}{}", &body[..last], insert, &body[last..]))
                }
                None => upsert(body, open, "enabledMcpjsonServers", &json!([SERVER]), style),
            }
        },
    )
}

// ------------------------------------------------------- TOML text splicing

fn toml_header(line: &str) -> Option<String> {
    let t = line.trim();
    if !t.starts_with('[') || t.starts_with("[[") {
        return None;
    }
    let end = t.find(']')?;
    Some(
        t[1..end]
            .split('.')
            .map(|seg| seg.trim().trim_matches(|c| c == '"' || c == '\''))
            .collect::<Vec<_>>()
            .join("."),
    )
}
fn is_ours(name: &str) -> bool {
    name == "mcp_servers.thoughtboard" || name.starts_with("mcp_servers.thoughtboard.")
}
/// Splits into (text without our tables, our old tables, insert position).
/// Refuses layouts it cannot edit safely by line (inline/dotted definitions).
fn toml_split(text: &str) -> Result<(String, Option<String>, Option<usize>)> {
    let mut rest = String::new();
    let mut ours = String::new();
    let mut position = None;
    let mut in_ours = false;
    let mut table = String::new();
    let mut multiline: Option<&str> = None;
    for line in text.split_inclusive('\n') {
        if let Some(delim) = multiline {
            if line.matches(delim).count() % 2 == 1 {
                multiline = None;
            }
        } else {
            if let Some(name) = toml_header(line) {
                in_ours = is_ours(&name);
                if in_ours && position.is_none() {
                    position = Some(rest.len());
                }
                table = name;
            } else {
                let key = line.trim_start();
                let compact = key.replace(' ', "");
                let inline_root = compact.starts_with("mcp_servers=")
                    || compact.starts_with("mcp_servers.thoughtboard");
                let inline_member =
                    compact.starts_with("thoughtboard") || compact.starts_with("\"thoughtboard\"");
                if !in_ours
                    && ((table == "mcp_servers" && inline_member)
                        || (table.is_empty() && inline_root))
                {
                    return Err(Error::Validation(
                        "config.toml 用内联方式定义了 mcp_servers，无法安全自动修改；请手动粘贴配置".into(),
                    ));
                }
            }
            for delim in ["'''", "\"\"\""] {
                if line.matches(delim).count() % 2 == 1 {
                    multiline = Some(delim);
                }
            }
        }
        if in_ours {
            ours.push_str(line);
        } else {
            rest.push_str(line);
        }
    }
    Ok((rest, (!ours.is_empty()).then_some(ours), position))
}
fn toml_set_server(text: &str, block: &str) -> Result<String> {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let block = block.replace('\n', nl);
    let (rest, old, position) = toml_split(text)?;
    if old.as_deref().map(str::trim_end) == Some(block.trim_end()) {
        return Ok(text.into());
    }
    let next = match position {
        Some(at) => {
            let tail = &rest[at..];
            let sep = if tail.is_empty() || tail.starts_with(['\r', '\n']) {
                ""
            } else {
                nl
            };
            format!("{}{block}{sep}{tail}", &rest[..at])
        }
        None if rest.trim().is_empty() => block.clone(),
        None => {
            let mut out = rest.clone();
            if !out.ends_with('\n') {
                out.push_str(nl);
            }
            if !out.ends_with(&format!("{nl}{nl}")) {
                out.push_str(nl);
            }
            out.push_str(&block);
            out
        }
    };
    // Everything outside our tables must be unchanged (apart from separators).
    let (after, mine, _) = toml_split(&next)?;
    if after.trim() != rest.trim() || mine.as_deref().map(str::trim_end) != Some(block.trim_end()) {
        return Err(Error::Validation(
            "生成的 config.toml 与预期不一致（未写入）".into(),
        ));
    }
    Ok(next)
}

// --------------------------------------------------- MSIX virtualization

/// WIN-RISK-6. Processes inside an MSIX package (e.g. Claude desktop) see a
/// new top-level folder they create under %LOCALAPPDATA% redirected to
/// `Packages\<pkg>\LocalCache`; files inside a folder that already exists for
/// real are shared. Child processes of Claude do NOT inherit package
/// identity (GetCurrentPackageFullName reports none), but inside the
/// container `canonicalize` resolves a redirected folder to its real
/// `Packages\<pkg>\LocalCache\...` path — that is the reliable signal.
/// Measured 2026-11-10 PST on Windows 11 26200 / Claude 4.23118.
fn virtualization_warnings(data_dir: &Path) -> Vec<String> {
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let data = crate::connection::plain_path(
            data_dir
                .canonicalize()
                .unwrap_or_else(|_| data_dir.to_owned()),
        );
        return isolation_warnings(&data, Path::new(&local));
    }
    let _ = data_dir;
    Vec::new()
}
#[cfg(any(windows, test))]
fn isolation_warnings(data: &Path, local: &Path) -> Vec<String> {
    let packages = local.join("Packages");
    let mut warnings = Vec::new();
    if let Ok(inside) = data.strip_prefix(&packages) {
        let mut parts = inside.components();
        let package = parts
            .next()
            .map(|c| c.as_os_str().to_string_lossy().into_owned());
        if let (Some(package), Some(cache)) = (package, parts.next())
            && cache.as_os_str() == "LocalCache"
        {
            warnings.push(format!(
                "资料库实际位于 {package} 的隔离目录（{}），在普通桌面打开的文献思想工作板看不到它。这通常是因为本应用是从 Claude 等程序里启动的：请关闭后从开始菜单或桌面图标重新打开，再点一键配置。",
                data.display()
            ));
        }
        return warnings;
    }
    let Ok(relative) = data.strip_prefix(local) else {
        return warnings;
    };
    for package in std::fs::read_dir(&packages).into_iter().flatten().flatten() {
        let copy = package
            .path()
            .join("LocalCache")
            .join("Local")
            .join(relative);
        if copy.join("data.sqlite").is_file() {
            warnings.push(format!(
                "发现另一份被 {} 隔离的资料库副本（{}），它和你在这里看到的资料库不是同一份。若智能体读不到你的内容，请从普通桌面打开本应用后重新配置。",
                package.file_name().to_string_lossy(),
                copy.display()
            ));
        }
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry() -> Value {
        json!({"command": "C:\\App\\thoughtboard-mcp.exe", "args": ["--data-dir", "C:\\资料", "--allow-write", "--client-name", "claude"]})
    }

    #[test]
    fn json_keeps_other_keys_bytes_and_order() {
        let original = "{\r\n    \"zeta\": 1,\r\n    \"alpha\": {\"keep\": [1, 2]},\r\n    \"mcpServers\": {\r\n        \"other\": {\"command\": \"x\"}\r\n    }\r\n}\r\n";
        let next = json_set_server(original, &entry()).unwrap();
        assert!(next.starts_with("{\r\n    \"zeta\": 1,\r\n    \"alpha\": {\"keep\": [1, 2]},"));
        assert!(next.contains("\"other\": {\"command\": \"x\"},\r\n        \"thoughtboard\": {"));
        assert!(
            !next.replace("\r\n", "").contains('\n'),
            "line endings kept"
        );
        let parsed: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(parsed["mcpServers"]["thoughtboard"], entry());
        // Idempotent: a second run changes nothing.
        assert_eq!(json_set_server(&next, &entry()).unwrap(), next);
    }

    #[test]
    fn json_replaces_existing_entry_and_handles_bom_and_empty() {
        let old =
            "\u{feff}{\"mcpServers\":{\"thoughtboard\":{\"command\":\"old\"},\"b\":2},\"z\":0}";
        let next = json_set_server(old, &entry()).unwrap();
        assert!(next.starts_with('\u{feff}'));
        assert!(next.ends_with(",\"b\":2},\"z\":0}"));
        assert_eq!(
            serde_json::from_str::<Value>(&next[3..]).unwrap()["mcpServers"]["thoughtboard"],
            entry()
        );
        for empty in ["", "  \n", "{}", "{\n}"] {
            let created = json_set_server(empty, &entry()).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&created).unwrap(),
                json!({"mcpServers": {"thoughtboard": entry()}})
            );
        }
        assert!(json_set_server("{\"a\":1,}", &entry()).is_err());
        assert!(json_set_server("[1]", &entry()).is_err());
        assert!(json_set_server("{\"mcpServers\": 3}", &entry()).is_err());
    }

    #[test]
    fn enable_list_appends_once() {
        let bom = "\u{feff}{ \"enabledMcpjsonServers\": [\"thoughtboard\"] }\r\n";
        assert_eq!(json_enable(bom).unwrap(), bom);
        let next = json_enable("{\n  \"permissions\": {\"allow\": []},\n  \"enabledMcpjsonServers\": [\n    \"a\"\n  ]\n}").unwrap();
        assert!(next.contains("\"a\", \"thoughtboard\"\n  ]"));
        let empty = json_enable("{\"enabledMcpjsonServers\": []}").unwrap();
        assert_eq!(empty, "{\"enabledMcpjsonServers\": [\"thoughtboard\"]}");
        let fresh = json_enable("").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&fresh).unwrap(),
            json!({"enabledMcpjsonServers": ["thoughtboard"]})
        );
    }

    #[test]
    fn toml_replaces_only_our_tables() {
        let block = "[mcp_servers.thoughtboard]\ncommand = \"new\"\n";
        let original = "model = \"x\"\n\n[mcp_servers.other]\ncommand = 'a'\n\n[mcp_servers.thoughtboard]\ncommand = \"old\"\n\n[mcp_servers.thoughtboard.env]\nA = \"1\"\n\n[projects.'C:\\p']\ntrust_level = \"trusted\"\n";
        let next = toml_set_server(original, block).unwrap();
        assert_eq!(
            next,
            "model = \"x\"\n\n[mcp_servers.other]\ncommand = 'a'\n\n[mcp_servers.thoughtboard]\ncommand = \"new\"\n\n[projects.'C:\\p']\ntrust_level = \"trusted\"\n"
        );
        assert_eq!(toml_set_server(&next, block).unwrap(), next);
        let appended = toml_set_server("a = 1", block).unwrap();
        assert_eq!(
            appended,
            "a = 1\n\n[mcp_servers.thoughtboard]\ncommand = \"new\"\n"
        );
        assert_eq!(toml_set_server("", block).unwrap(), block);
        let tricky = "s = '''\n[mcp_servers.thoughtboard]\n'''\n";
        assert!(toml_set_server(tricky, block).unwrap().starts_with(tricky));
        assert!(
            toml_set_server("[mcp_servers]\nthoughtboard = { command = \"x\" }\n", block).is_err()
        );
    }

    #[test]
    fn antigravity_updates_local_settings_and_keeps_tool_limits() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("论文 项目");
        let path = project.join(".agents").join("mcp_config.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let original = r#"{"mcpServers":{"other": { "command": "keep" }, "thoughtboard":{"command":"old","disabled":true,"disabledTools":["edit"],"timeoutSeconds":123}}}"#;
        std::fs::write(&path, original).unwrap();
        let bin = Path::new(r"C:\研究 工作板\thoughtboard-mcp.exe");
        let args = [
            "--data-dir",
            "test",
            "--allow-write",
            "--client-name",
            "antigravity",
        ]
        .map(String::from);
        let client = SetupClient::parse("antigravity").unwrap();
        let run = |folder: Option<&Path>| {
            install(client, folder, root.path(), bin, &args, false).unwrap()
        };
        let report = run(Some(&project));
        let file = &report["files"][0];
        assert_eq!(file["action"], "updated");
        assert_eq!(file["path"], json!(path));
        assert_eq!(
            std::fs::read_to_string(file["backup"].as_str().unwrap()).unwrap(),
            original
        );
        assert!(report["warnings"][0].as_str().unwrap().contains("停用"));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(r#""other": { "command": "keep" }"#));
        let config = json_root(&text).unwrap();
        let server = &config["mcpServers"][SERVER];
        assert_eq!(server["command"], json!(bin));
        assert_eq!(server["args"], json!(args));
        assert_eq!(server["disabled"], true);
        assert_eq!(server["disabledTools"], json!(["edit"]));
        assert_eq!(server["timeoutSeconds"], 123);
        assert_eq!(run(Some(&project))["files"][0]["action"], "unchanged");
        let user = root
            .path()
            .join(".gemini")
            .join("config")
            .join("mcp_config.json");
        assert!(!user.exists());
        assert_eq!(run(None)["files"][0]["path"], json!(user));
        let fresh = json_root(&std::fs::read_to_string(user).unwrap()).unwrap();
        assert_eq!(
            fresh,
            json!({"mcpServers":{"thoughtboard":{"command":bin,"args":args}}})
        );
        assert_eq!(std::fs::read_to_string(path).unwrap(), text);
    }

    #[test]
    fn antigravity_leaves_incompatible_or_restricted_configs_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".agents").join("mcp_config.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        for bad in [
            r#"{"mcpServers":{"thoughtboard":{"serverUrl":"remote"}}}"#,
            r#"{"mcpServers":{"thoughtboard":{"args":["--workspace","one"]}}}"#,
            r#"{"mcpServers":{"thoughtboard":{"args":["--data-dir","read-only"]}}}"#,
            r#"{"mcpServers":null,"mcpServers":{}}"#,
            r#"{"mcpServers":{"thoughtboard":{},"thoughtboard":{}}}"#,
            r#"{"mcpServers":[]}"#,
            "{invalid",
        ] {
            std::fs::write(&path, bad).unwrap();
            assert!(
                install(
                    SetupClient::Antigravity,
                    Some(dir.path()),
                    dir.path(),
                    Path::new("mcp"),
                    &[],
                    false
                )
                .is_err()
            );
            assert_eq!(std::fs::read_to_string(&path).unwrap(), bad);
            assert_eq!(
                std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
                1
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn antigravity_does_not_write_through_linked_workspace_config() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir(&project).unwrap();
        std::os::unix::fs::symlink(dir.path(), project.join(".agents")).unwrap();
        assert!(
            install(
                SetupClient::Antigravity,
                Some(&project),
                dir.path(),
                Path::new("mcp"),
                &[],
                false
            )
            .is_err()
        );
        assert!(!dir.path().join("mcp_config.json").exists());
    }

    #[test]
    fn install_writes_backs_up_verifies_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let project = dir.path().join("论文 项目");
        std::fs::create_dir_all(project.join(".claude")).unwrap();
        std::fs::write(
            project.join(".mcp.json"),
            "{\n  \"mcpServers\": {\n    \"keep\": {}\n  }\n}\n",
        )
        .unwrap();
        let bin = PathBuf::from("C:\\App\\thoughtboard-mcp.exe");
        let args = vec!["--client-name".to_owned(), "claude".to_owned()];
        let report = install(
            SetupClient::Claude,
            Some(&project),
            &home,
            &bin,
            &args,
            false,
        )
        .unwrap();
        let files = report["files"].as_array().unwrap();
        assert_eq!(files[0]["action"], "updated");
        assert_eq!(files[1]["action"], "created");
        let backup = PathBuf::from(files[0]["backup"].as_str().unwrap());
        assert!(
            std::fs::read_to_string(backup)
                .unwrap()
                .contains("\"keep\"")
        );
        let written: Value =
            serde_json::from_str(&std::fs::read_to_string(project.join(".mcp.json")).unwrap())
                .unwrap();
        assert_eq!(written["mcpServers"]["thoughtboard"]["args"][1], "claude");
        assert!(written["mcpServers"]["keep"].is_object());
        let again = install(
            SetupClient::Claude,
            Some(&project),
            &home,
            &bin,
            &args,
            false,
        )
        .unwrap();
        assert!(
            again["files"]
                .as_array()
                .unwrap()
                .iter()
                .all(|f| f["action"] == "unchanged")
        );
        // Codex user level lands in the (test) home and warns about nothing project-related.
        let codex = install(SetupClient::Codex, None, &home, &bin, &args, false).unwrap();
        assert_eq!(codex["files"][0]["action"], "created");
        assert!(
            std::fs::read_to_string(home.join(".codex/config.toml"))
                .unwrap()
                .starts_with("[mcp_servers.thoughtboard]\n")
        );
        let codex_project = install(
            SetupClient::Codex,
            Some(&project),
            &home,
            &bin,
            &args,
            false,
        )
        .unwrap();
        assert_eq!(codex_project["warnings"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn invalid_existing_file_is_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".mcp.json");
        std::fs::write(&path, "{ broken").unwrap();
        let bin = PathBuf::from("x");
        assert!(
            install(
                SetupClient::Claude,
                Some(dir.path()),
                dir.path(),
                &bin,
                &[],
                false
            )
            .is_err()
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
        assert!(
            !dir.path()
                .join(".claude")
                .join("settings.local.json")
                .exists()
        );
        assert_eq!(
            std::fs::read_dir(dir.path()).unwrap().count(),
            1,
            "no stray backups"
        );
    }

    #[cfg(unix)]
    #[test]
    fn setup_preserves_unix_permissions_and_restores_the_first_file_on_failure() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        let settings = project.join(".claude/settings.local.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        let config = project.join(".mcp.json");
        std::fs::write(&config, "{}\n").unwrap();
        std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(&settings, "invalid").unwrap();
        let configure = || {
            install(
                SetupClient::Claude,
                Some(&project),
                dir.path(),
                Path::new("/example/mcp"),
                &[],
                false,
            )
        };
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert!(configure().is_err());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "{}\n");
        assert_eq!(mode(&config), 0o600);
        std::fs::remove_file(&settings).unwrap();
        let result = configure().unwrap();
        let backup = Path::new(result["files"][0]["backup"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(backup).unwrap(), "{}\n");
        assert_eq!(mode(backup), 0o600);
        assert_eq!(mode(&config), 0o600);
        assert_eq!(mode(&settings), 0o600);
    }

    #[test]
    fn msix_isolated_library_is_reported() {
        let local = tempfile::tempdir().unwrap();
        let real = local.path().join("thoughtboard").join("data");
        std::fs::create_dir_all(&real).unwrap();
        assert!(isolation_warnings(&real, local.path()).is_empty());
        let cache = local
            .path()
            .join("Packages/Claude_x/LocalCache/Local/thoughtboard/data");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::write(cache.join("data.sqlite"), b"").unwrap();
        let outside = isolation_warnings(&real, local.path());
        assert_eq!(outside.len(), 1);
        assert!(outside[0].contains("Claude_x"));
        let inside = isolation_warnings(&cache, local.path());
        assert_eq!(inside.len(), 1);
        assert!(inside[0].contains("隔离目录"));
    }

    #[test]
    fn folder_input_accepts_quoted_paths() {
        let dir = tempfile::tempdir().unwrap();
        let setup = AgentSetup {
            client: SetupClient::Claude,
            scope: SetupScope::Project,
            folder: Some(format!(" \"{}\" ", dir.path().display())),
        };
        assert!(resolve_folder(&setup).unwrap().unwrap().is_dir());
        let relative = AgentSetup {
            folder: Some("docs".into()),
            ..setup.clone()
        };
        assert!(resolve_folder(&relative).is_err());
        assert!(stamp().ends_with('Z') && stamp().len() == 16);
    }
}
