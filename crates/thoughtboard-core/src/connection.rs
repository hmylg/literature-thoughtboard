//! Trusted desktop/CLI connection assistance; never exposed as an MCP tool.
use crate::{Error, Result, Store};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};

fn executable() -> Result<PathBuf> {
    let here = std::env::current_exe()?;
    let parent = here
        .parent()
        .ok_or_else(|| Error::Validation("无法定位应用目录".into()))?;
    let name = if cfg!(windows) {
        "thoughtboard-mcp.exe"
    } else {
        "thoughtboard-mcp"
    };
    let path = parent.join(name);
    if !path.is_file() {
        return Err(Error::Validation(
            "未找到本地智能体组件，请重新构建或安装完整应用".into(),
        ));
    }
    Ok(plain_path(path.canonicalize()?))
}
/// Windows `canonicalize` returns verbatim paths (`\\?\C:\...`). They work, but
/// users read and paste these configs, so drop the prefix for drive paths.
/// UNC (`\\?\UNC\...`) and other verbatim forms are kept unchanged.
pub(crate) fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}
impl Store {
    /// Component path and arguments a client should launch; shared by the
    /// copyable configs and the one-click setup so both stay identical.
    pub(crate) fn launch_args(&self, client_name: &str) -> Result<(PathBuf, Vec<String>)> {
        Ok((
            executable()?,
            vec![
                "--data-dir".to_owned(),
                plain_path(self.data_dir().canonicalize()?)
                    .to_string_lossy()
                    .into_owned(),
                "--allow-write".into(),
                "--client-name".into(),
                client_name.into(),
            ],
        ))
    }
    pub fn agent_connection(&self) -> Result<Value> {
        let (binary, args) = self.launch_args("codex")?;
        let codex = format!(
            "[mcp_servers.thoughtboard]\ncommand = {}\nargs = {}\nstartup_timeout_sec = 20\ntool_timeout_sec = 30\n",
            serde_json::to_string(&binary)?,
            serde_json::to_string(&args)?
        );
        let json_config = |client: &str| -> Result<String> {
            let (_, client_args) = self.launch_args(client)?;
            Ok(serde_json::to_string_pretty(&json!({
                "mcpServers": {"thoughtboard": {"command": binary, "args": client_args}}
            }))?)
        };
        Ok(json!({
            "ok": true, "binary": binary, "platform": std::env::consts::OS,
            "codex": codex, "claude": json_config("claude")?,
            "antigravity": json_config("antigravity")?, "transport": "stdio", "args": args
        }))
    }
    pub fn probe_agent_connection(&self) -> Result<Value> {
        let mut child = Command::new(executable()?)
            .args(["--data-dir"])
            .arg(self.data_dir())
            .args(["--client-name", "connection-check"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            let work = || -> Result<Value> {
                let mut input = input;
                let mut output = BufReader::new(output);
                writeln!(
                    input,
                    "{}",
                    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"thoughtboard-desktop","version":env!("CARGO_PKG_VERSION")}}})
                )?;
                input.flush()?;
                let mut line = String::new();
                output.read_line(&mut line)?;
                let init: Value = serde_json::from_str(&line)?;
                if init["result"]["serverInfo"]["name"].as_str().is_none() {
                    return Err(Error::Validation("本地组件未完成 MCP 握手".into()));
                }
                writeln!(
                    input,
                    "{}",
                    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
                )?;
                writeln!(
                    input,
                    "{}",
                    json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
                )?;
                input.flush()?;
                line.clear();
                output.read_line(&mut line)?;
                let list: Value = serde_json::from_str(&line)?;
                let count = list["result"]["tools"]
                    .as_array()
                    .ok_or_else(|| Error::Validation("无法读取本地工具列表".into()))?
                    .len();
                Ok(
                    json!({"ok":true,"tool_count":count,"server":init["result"]["serverInfo"],"protocol":init["result"]["protocolVersion"]}),
                )
            };
            let _ = sender.send(work());
        });
        let result = receiver
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| Error::Validation("本地组件连接超时".into()));
        let _ = child.kill();
        let _ = child.wait();
        let _ = thread.join();
        result?
    }
}
#[cfg(test)]
mod tests {
    use super::plain_path;
    use std::path::PathBuf;
    #[test]
    fn verbatim_drive_prefix_is_removed_and_unc_is_kept() {
        let plain = |s: &str| plain_path(PathBuf::from(s)).to_string_lossy().into_owned();
        assert_eq!(plain(r"\\?\C:\资料\data"), r"C:\资料\data");
        assert_eq!(plain(r"\\?\UNC\server\share\x"), r"\\?\UNC\server\share\x");
        assert_eq!(plain("/opt/example/data"), "/opt/example/data");
    }
}
