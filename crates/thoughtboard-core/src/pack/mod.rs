//! Export a consistent research snapshot and restore a verified copy without overwriting projects.
mod archive;
mod graph;
use crate::{AgentPolicy, Error, Result, Store, agent, assets, history, store};
use rusqlite::{TransactionBehavior, params};
use serde_json::{Value, json};
use std::path::Path;

/// Portable anchor, never a machine-local viewport or permission.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadingAnchor {
    pub board_id: String,
    pub card_id: Option<String>,
}
impl ReadingAnchor {
    fn indices(&self, g: &graph::Graph) -> Result<(usize, Option<usize>)> {
        let board = g["boards"]
            .iter()
            .position(|b| b["id"] == self.board_id)
            .ok_or_else(|| bad("续读画板已变化，请重新选择项目"))?;
        let card = self
            .card_id
            .as_ref()
            .map(|id| {
                g["cards"]
                    .iter()
                    .position(|c| c["id"] == *id && c["board_id"] == self.board_id)
                    .ok_or_else(|| bad("续读卡片与画板不匹配，请重新选择"))
            })
            .transpose()?;
        Ok((board, card))
    }
}

fn bad(message: &str) -> Error {
    Error::Validation(message.into())
}
fn field<'a>(row: &'a Value, key: &str) -> Result<&'a str> {
    row[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad(&format!("项目文件字段 {key} 无效")))
}
fn pack_path(path: &Path) -> Result<()> {
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("thoughtpack"))
    {
        return Err(bad("请选择扩展名为 .thoughtpack 的项目文件"));
    }
    Ok(())
}
// Keep the release example on the same verification and history path as
// user-selected archives. Never search the working directory for a demo.
fn with_sample<T>(bytes: &[u8], read: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("sample.thoughtpack");
    std::fs::write(&file, bytes)?;
    read(&file)
}
fn demo(english: bool) -> &'static [u8] {
    if english {
        include_bytes!("../../../../examples/demo_workspace_en.thoughtpack")
    } else {
        include_bytes!("../../../../examples/demo_workspace.thoughtpack")
    }
}
impl Store {
    pub fn create_practice(&self, english: bool, command_id: &str, name: &str) -> Result<Value> {
        let bytes: &[u8] = if english {
            include_bytes!("../../../../examples/quick_start_en.thoughtpack")
        } else {
            include_bytes!("../../../../examples/quick_start.thoughtpack")
        };
        with_sample(bytes, |path| {
            self.restore_pack_named(
                path,
                &archive::sha(bytes),
                command_id,
                Some(vec![name.to_owned()]),
            )
        })
    }
    pub fn preview_demo(&self) -> Result<Value> {
        self.preview_sample(false)
    }
    pub fn preview_sample(&self, english: bool) -> Result<Value> {
        with_sample(demo(english), |path| self.preview_pack(path))
    }
    pub fn restore_demo(
        &self,
        sha256: &str,
        command_id: &str,
        names: Option<Vec<String>>,
    ) -> Result<Value> {
        self.restore_sample(false, sha256, command_id, names)
    }
    pub fn restore_sample(
        &self,
        english: bool,
        sha256: &str,
        command_id: &str,
        names: Option<Vec<String>>,
    ) -> Result<Value> {
        with_sample(demo(english), |path| {
            self.restore_pack_named(path, sha256, command_id, names)
        })
    }
    pub fn export_pack(&self, path: &Path, workspace: Option<&str>) -> Result<Value> {
        self.export_pack_at(path, workspace, None)
    }
    pub fn export_pack_at(
        &self,
        path: &Path,
        workspace: Option<&str>,
        anchor: Option<ReadingAnchor>,
    ) -> Result<Value> {
        self.write_pack(path, workspace, None, true, anchor)
    }
    pub fn export_agent_pack(
        &self,
        path: &Path,
        directory: &Path,
        workspace: &str,
        policy: &AgentPolicy,
    ) -> Result<Value> {
        if !path.is_absolute()
            || path.parent().and_then(|p| p.canonicalize().ok()).as_ref()
                != Some(&directory.canonicalize()?)
        {
            return Err(bad("请选择启动客户端时授权的导出文件夹"));
        }
        self.write_pack(path, Some(workspace), Some(policy), false, None)
    }
    fn write_pack(
        &self,
        path: &Path,
        workspace: Option<&str>,
        policy: Option<&AgentPolicy>,
        replace: bool,
        anchor: Option<ReadingAnchor>,
    ) -> Result<Value> {
        pack_path(path)?;
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        if let (Some(p), Some(id)) = (policy, workspace) {
            agent::require_workspace(&tx, p, id, false)?;
        }
        let graph = graph::snapshot(&tx, workspace)?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        if let Some(a) = &anchor {
            a.indices(&graph)?;
        }
        archive::write(temp.as_file_mut(), self, &tx, &graph, workspace, anchor)?;
        tx.commit()?;
        temp.as_file().sync_all()?;
        let verified = archive::read(temp.path())?;
        let counts = graph::counts(&graph, verified.assets.len());
        if replace {
            temp.persist(path)
        } else {
            temp.persist_noclobber(path)
        }
        .map_err(|e| e.error)?;
        Ok(json!({"ok":true,"path":path,"sha256":verified.digest,"verified":true,"counts":counts}))
    }
    pub fn preview_pack(&self, path: &Path) -> Result<Value> {
        pack_path(path)?;
        Ok(archive::read(path)?.preview())
    }
    pub fn restore_pack(&self, path: &Path, expected_sha256: &str) -> Result<Value> {
        self.restore_pack_command(path, expected_sha256, &uuid::Uuid::new_v4().to_string())
    }
    pub fn restore_pack_command(
        &self,
        path: &Path,
        expected_sha256: &str,
        command_id: &str,
    ) -> Result<Value> {
        self.restore_pack_named(path, expected_sha256, command_id, None)
    }
    pub fn restore_pack_named(
        &self,
        path: &Path,
        expected_sha256: &str,
        command_id: &str,
        names: Option<Vec<String>>,
    ) -> Result<Value> {
        store::validate_command_id(command_id)?;
        let mut request = json!({"kind":"restore_pack","sha256":expected_sha256});
        if let Some(names) = &names {
            request["names"] = json!(names);
        }
        let request = request.to_string();
        pack_path(path)?;
        let mut v = archive::read(path)?;
        if v.digest != expected_sha256 {
            return Err(bad("文件在预览后已变化，请重新打开并核对"));
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(result) = store::replay(&tx, command_id, &request, "user")? {
            return Ok(result);
        }
        let mut files = assets::InstalledFiles::default();
        let before = history::capture(&tx)?;
        // Order of boards/cards is preserved by remap; only bibliography is deduplicated.
        let resume = v.anchor.as_ref().map(|a| a.indices(&v.graph)).transpose()?;
        if let Some(names) = names {
            let rows = v.graph.get_mut("workspaces").unwrap();
            if names.len() != rows.len() {
                return Err(bad("请重新确认恢复项目的名称"));
            }
            for (row, name) in rows.iter_mut().zip(names) {
                crate::commands::name(&name)?;
                row["name"] = json!(name.trim());
            }
        }
        graph::remap(&mut v.graph, &before)?;
        for asset in &v.assets {
            let bytes = v.stage.asset_bytes(&asset.id)?;
            files.put(&tx, &self.root, asset, &bytes)?;
        }
        for &(table, _) in history::TABLES {
            graph::insert(&tx, table, &v.graph[table])?;
        }
        let workspaces: Vec<_> = v.graph["workspaces"]
            .iter()
            .map(|r| r["id"].clone())
            .collect();
        let board = v.graph["boards"]
            .get(resume.map_or(0, |r| r.0))
            .map(|r| &r["id"]);
        let card = resume.and_then(|r| r.1).map(|i| &v.graph["cards"][i]["id"]);
        let result = store::record(
            &tx,
            command_id,
            "user",
            "pack",
            "restore_pack",
            &request,
            None,
            json!({"board_id":board,"card_id":card,"workspace_ids":workspaces}),
            1,
        )?;
        for w in &workspaces {
            tx.execute(
                "INSERT OR IGNORE INTO operation_workspaces VALUES(?,?)",
                params![result["change_seq"].as_i64(), w.as_str()],
            )?;
        }
        history::commit(&tx, command_id, "restore_pack", before)?;
        files.commit(tx)?;
        Ok(result)
    }
}
