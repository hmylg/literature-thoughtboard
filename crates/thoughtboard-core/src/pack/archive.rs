use super::{
    bad, field,
    graph::{self, Graph},
};
use crate::{Asset, Result, Store, assets, history};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};
use tempfile::TempDir;
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const MAX_TOTAL: u64 = 512 * 1024 * 1024;
const MAX_JSON: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 8192;
const APP: &str = env!("CARGO_PKG_VERSION");
// Compatibility follows the archive schema, not the package patch version.
// Both formats were implemented by the original 0.1.0 reading build.
const MIN_READER: &str = "0.1.0";
const CHECKS: &str = "checksums.sha256";
const README: &str = "在文献思想工作板首页选择「打开项目文件」，即可预览本包。选择「恢复并打开」会建立独立副本。文件包含原始内嵌图片和文献元数据。\n";
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    format_version: String,
    content_schema_version: u32,
    scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_workspace_id: Option<String>,
    app_version: String,
    min_reader_version: String,
    created_at: String,
    object_counts: BTreeMap<String, usize>,
    integrity: Integrity,
    external_files_included: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reading_anchor: Option<super::ReadingAnchor>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Integrity {
    algorithm: String,
    file: String,
}

fn zip_err(e: zip::result::ZipError) -> crate::Error {
    bad(&format!("无法读取或写入项目压缩包（{e}）"))
}
fn hex(hash: &[u8]) -> String {
    hash.iter().map(|b| format!("{b:02x}")).collect()
}
pub(super) fn sha(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}
fn entry(
    zip: &mut ZipWriter<&mut File>,
    checks: &mut BTreeMap<String, String>,
    name: &str,
    bytes: &[u8],
) -> Result<()> {
    let method = if name.starts_with("assets/") {
        zip::CompressionMethod::Stored
    } else {
        zip::CompressionMethod::Deflated
    };
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(method),
    )
    .map_err(zip_err)?;
    zip.write_all(bytes)?;
    checks.insert(name.to_owned(), sha(bytes));
    Ok(())
}
pub(super) fn write(
    file: &mut File,
    store: &Store,
    db: &Connection,
    graph: &Graph,
    workspace: Option<&str>,
    anchor: Option<super::ReadingAnchor>,
) -> Result<()> {
    let images = graph::asset_ids(graph);
    let created: String = db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now')", [], |r| {
        r.get(0)
    })?;
    let manifest = Manifest {
        format: "thoughtpack".into(),
        format_version: if anchor.is_some() { "1.1.0" } else { "1.0.0" }.into(),
        reading_anchor: anchor,
        content_schema_version: 1,
        scope: if workspace.is_some() {
            "workspace"
        } else {
            "all"
        }
        .into(),
        source_workspace_id: workspace.map(str::to_owned),
        app_version: APP.into(),
        min_reader_version: MIN_READER.into(),
        created_at: created,
        object_counts: serde_json::from_value(graph::counts(graph, images.len()))?,
        integrity: Integrity {
            algorithm: "sha256".into(),
            file: CHECKS.into(),
        },
        external_files_included: false,
    };
    let mut zip = ZipWriter::new(file);
    let mut checks = BTreeMap::new();
    entry(
        &mut zip,
        &mut checks,
        "manifest.json",
        &serde_json::to_vec_pretty(&manifest)?,
    )?;
    entry(&mut zip, &mut checks, "README.txt", README.as_bytes())?;
    for (table, rows) in graph {
        let mut rows = rows.clone();
        for r in &mut rows {
            graph::json_fields(r, false)?;
        }
        entry(
            &mut zip,
            &mut checks,
            &graph::filename(table),
            &serde_json::to_vec(&rows)?,
        )?;
    }
    for id in images {
        let bytes = store.asset_bytes(&id)?;
        let path: String =
            db.query_row("SELECT relative_path FROM assets WHERE id=?", [id], |r| {
                r.get(0)
            })?;
        entry(&mut zip, &mut checks, &path, &bytes)?;
    }
    let sum = checks
        .iter()
        .map(|(name, hash)| format!("{hash}  {name}\n"))
        .collect::<String>();
    entry(&mut zip, &mut checks, CHECKS, sum.as_bytes())?;
    zip.finish().map_err(zip_err)?;
    Ok(())
}
pub(super) struct Verified {
    _tmp: TempDir,
    pub stage: Store,
    pub graph: Graph,
    pub assets: Vec<Asset>,
    pub digest: String,
    pub anchor: Option<super::ReadingAnchor>,
    scope: String,
    created: String,
}
impl Verified {
    pub fn preview(&self) -> Value {
        let g = &self.graph;
        let workspaces: Vec<_> = g["workspaces"]
            .iter()
            .map(|w| {
                let boards: Vec<_> = g["boards"]
                    .iter()
                    .filter(|b| b["workspace_id"] == w["id"])
                    .map(|b| {
                        let cards: Vec<_> = g["cards"]
                            .iter()
                            .filter(|c| c["board_id"] == b["id"])
                            .map(|c| json!({"title":c["title"],"text":c["plain_text"]}))
                            .collect();
                        json!({"name":b["name"],"cards":cards})
                    })
                    .collect();
                json!({"name":w["name"],"boards":boards})
            })
            .collect();
        let refs: Vec<_> = g["bibliography"]
            .iter()
            .map(|r| json!({"title":r["title"],"year":r["year"]}))
            .collect();
        let resume=self.anchor.as_ref().and_then(|a|a.indices(g).ok()).map(|(b,c)|json!({"board":g["boards"][b]["name"],"card":c.map(|i|&g["cards"][i]["title"])}));
        json!({"resume":resume,"scope":self.scope,"created_at":self.created,"sha256":self.digest,"counts":graph::counts(g,self.assets.len()),"workspaces":workspaces,"references":refs})
    }
}
// Freeze the exact bytes being verified. A file replaced after preview has to pass the preview digest again.
fn frozen(source: &Path) -> Result<(File, String, usize)> {
    let mut input = File::open(source)?;
    if !input.metadata()?.is_file() || input.metadata()?.len() > MAX_TOTAL {
        return Err(bad("项目文件超过 512 MiB 或不是普通文件"));
    }
    let mut f = tempfile::tempfile()?;
    let mut hash = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total = 0u64;
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_TOTAL {
            return Err(bad("项目文件超过 512 MiB"));
        }
        hash.update(&buf[..n]);
        f.write_all(&buf[..n])?;
    }
    // ZIP32 end-of-central-directory count also detects duplicate names hidden by name-indexed readers.
    let end_len = total.min(65_557) as usize;
    f.seek(SeekFrom::End(-(end_len as i64)))?;
    let mut end = vec![0; end_len];
    f.read_exact(&mut end)?;
    let start = (0..end_len.saturating_sub(21))
        .rev()
        .find(|&i| {
            end[i..i + 4] == [80, 75, 5, 6]
                && i + 22 + u16::from_le_bytes([end[i + 20], end[i + 21]]) as usize == end_len
        })
        .ok_or_else(|| bad("项目压缩包不完整"))?;
    let trailer = &end[start..];
    let count = u16::from_le_bytes([trailer[10], trailer[11]]) as usize;
    if trailer[4..8] != [0, 0, 0, 0]
        || trailer[8..10] != trailer[10..12]
        || !(1..=MAX_ENTRIES).contains(&count)
    {
        return Err(bad("项目文件条目数或分卷格式不受支持"));
    }
    f.rewind()?;
    Ok((f, hex(&hash.finalize()), count))
}
fn version(v: &str) -> Option<[u32; 3]> {
    v.split('.')
        .map(str::parse)
        .collect::<std::result::Result<Vec<u32>, _>>()
        .ok()?
        .try_into()
        .ok()
}
fn image_name(name: &str) -> bool {
    name.strip_prefix("assets/")
        .and_then(|s| s.rsplit_once('.'))
        .is_some_and(|(id, ext)| {
            id.len() == 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                && matches!(ext, "png" | "jpg")
        })
}
pub(super) fn read(source: &Path) -> Result<Verified> {
    let (f, digest, count) = frozen(source)?;
    let mut zip = ZipArchive::new(f).map_err(zip_err)?;
    if zip.len() != count
        || zip.has_overlapping_files().map_err(zip_err)?
        || zip
            .decompressed_size()
            .is_none_or(|s| s > MAX_TOTAL as u128)
    {
        return Err(bad("压缩条目重复、重叠或展开后超过 512 MiB"));
    }
    let tmp = tempfile::tempdir()?;
    let stage = Store::open(tmp.path())?;
    let mut stage_db = stage.connect()?;
    let tx = stage_db.transaction()?;
    let mut files = assets::InstalledFiles::default();
    let mut graph = Graph::new();
    let mut assets = Vec::new();
    let tables: BTreeMap<_, _> = history::TABLES
        .iter()
        .map(|(t, _)| (graph::filename(t), *t))
        .collect();
    let mut actual = BTreeMap::new();
    let mut listed = BTreeMap::new();
    let mut manifest = None;
    let mut total = 0u64;
    for i in 0..zip.len() {
        let mut z = zip.by_index(i).map_err(zip_err)?;
        let name = z.name().map_err(zip_err)?.into_owned();
        if z.encrypted()
            || z.is_symlink()
            || !z.is_file()
            || z.unix_mode()
                .is_some_and(|m| !matches!(m & 0o170000, 0 | 0o100000))
        {
            return Err(bad("项目文件含有不支持的条目类型"));
        }
        let limit = if tables.contains_key(&name) {
            MAX_JSON
        } else if image_name(&name) {
            10 * 1024 * 1024
        } else if matches!(name.as_str(), "manifest.json" | "README.txt" | CHECKS) {
            2 * 1024 * 1024
        } else {
            return Err(bad("项目文件包含未识别的路径"));
        };
        let declared = z.size();
        if declared > limit {
            return Err(bad("包内单个文件超过大小上限"));
        }
        let mut bytes = Vec::new();
        (&mut z).take(declared + 1).read_to_end(&mut bytes)?;
        total += bytes.len() as u64;
        if bytes.len() as u64 != declared || total > MAX_TOTAL {
            return Err(bad("包内文件长度无效"));
        }
        if name != CHECKS && actual.insert(name.clone(), sha(&bytes)).is_some() {
            return Err(bad("包内路径重复"));
        }
        if let Some(table) = tables.get(&name) {
            let mut rows: Vec<Value> = serde_json::from_slice(&bytes)?;
            for row in &mut rows {
                graph::json_fields(row, true)?;
            }
            graph.insert((*table).to_owned(), rows);
        } else if name == "manifest.json" {
            manifest = Some(serde_json::from_slice::<Manifest>(&bytes)?);
        } else if name == CHECKS {
            for line in std::str::from_utf8(&bytes)
                .map_err(|_| bad("校验清单编码无效"))?
                .lines()
            {
                let (hash, path) = line
                    .split_once("  ")
                    .ok_or_else(|| bad("校验清单格式无效"))?;
                if listed.insert(path.to_owned(), hash.to_owned()).is_some() {
                    return Err(bad("校验清单包含重复文件"));
                }
            }
        } else if image_name(&name) {
            let asset = assets::describe(&bytes)?;
            if asset.relative_path != name {
                return Err(bad("图片名称与原始内容不符"));
            }
            files.put(&tx, stage.data_dir(), &asset, &bytes)?;
            assets.push(asset);
        }
    }
    let m = manifest.ok_or_else(|| bad("缺少项目文件清单"))?;
    if listed != actual || graph.len() != tables.len() {
        return Err(bad("文件校验未通过，内容可能已损坏或不完整"));
    }
    if m.format != "thoughtpack"
        || !matches!(
            (m.format_version.as_str(), m.reading_anchor.is_some()),
            ("1.0.0", false) | ("1.1.0", true)
        )
        || m.content_schema_version != 1
        || version(&m.min_reader_version).is_none_or(|v| Some(v) > version(APP))
        || m.external_files_included
        || m.integrity.algorithm != "sha256"
        || m.integrity.file != CHECKS
    {
        return Err(bad("项目文件格式或版本不受支持"));
    }
    let date_ok: bool = tx.query_row(
        "SELECT datetime(?1) IS NOT NULL AND ?1 GLOB '????-??-??T*Z'",
        [&m.created_at],
        |r| r.get(0),
    )?;
    if !date_ok
        || !matches!(m.scope.as_str(), "workspace" | "all")
        || match m.source_workspace_id.as_deref() {
            Some(id) => {
                m.scope != "workspace"
                    || graph["workspaces"].len() != 1
                    || field(&graph["workspaces"][0], "id")? != id
            }
            None => m.scope != "all",
        }
    {
        return Err(bad("项目范围或导出日期与清单不一致"));
    }
    let image_ids: BTreeSet<_> = assets.iter().map(|a| a.id.clone()).collect();
    if graph::asset_ids(&graph) != image_ids
        || serde_json::to_value(m.object_counts)? != graph::counts(&graph, assets.len())
    {
        return Err(bad("数据数量或图片清单不一致"));
    }
    graph::validate(&tx, &graph).map_err(|err| match err {
        crate::Error::Db(_) => bad("包内数据或对象关系不完整，请使用完整的原项目文件"),
        crate::Error::Json(_) => bad("包内卡片或文献的格式无效"),
        other => other,
    })?;
    if m.scope == "workspace" {
        let linked: BTreeSet<_> = [
            "card_references",
            "board_reference_selection",
            "workspace_reference_selection",
        ]
        .iter()
        .flat_map(|t| {
            graph[*t]
                .iter()
                .filter_map(|row| row["reference_id"].as_str())
        })
        .collect();
        if graph["bibliography"]
            .iter()
            .any(|r| !linked.contains(r["id"].as_str().unwrap_or("")))
        {
            return Err(bad("单个项目包包含未关联的文献"));
        }
    }
    if let Some(anchor) = &m.reading_anchor {
        anchor.indices(&graph)?;
    }
    files.commit(tx)?;
    Ok(Verified {
        anchor: m.reading_anchor,
        _tmp: tmp,
        stage,
        graph,
        assets,
        digest,
        scope: m.scope,
        created: m.created_at,
    })
}
