//! Native desktop paths stay local to this library. Neither the WebView nor
//! an imported project may supply a command or an arbitrary path to open.
use serde_json::Value;
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};
use thoughtboard_core::{ReadingAnchor, Store};

const LOCATION: &str = "last-export-directory.json";

fn remember(root: &Path, file: &Path) -> io::Result<()> {
    let parent = file
        .parent()
        .filter(|p| p.is_absolute() && p.is_dir())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let mut tmp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(tmp.as_file_mut(), parent)?;
    tmp.as_file().sync_all()?;
    tmp.persist(root.join(LOCATION)).map_err(|e| e.error)?;
    Ok(())
}

pub fn export(
    store: &Store,
    file: &Path,
    workspace: Option<&str>,
    anchor: Option<ReadingAnchor>,
) -> super::BridgeResult<Value> {
    let mut receipt = store
        .export_pack_at(file, workspace, anchor)
        .map_err(|e| e.response())?;
    // A failed convenience preference must not misreport a verified export.
    if remember(store.data_dir(), file).is_err() {
        receipt["folder_warning"] =
            Value::String("文件已保存，但未能记住文件夹。请按上方路径查找。".into());
    }
    Ok(receipt)
}

pub fn archive_directory(root: &Path) -> Result<PathBuf, String> {
    match fs::read(root.join(LOCATION)) {
        Ok(bytes) => {
            let folder: PathBuf = serde_json::from_slice(&bytes)
                .map_err(|_| "无法读取上次存档位置。请在导出时重新选择保存位置。")?;
            if !folder.is_absolute() || !folder.is_dir() {
                return Err("上次存档文件夹已移动或无法访问。请连接原来的磁盘，或在导出时重新选择保存位置。".into());
            }
            Ok(folder)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let folder = root.join("存档");
            fs::create_dir_all(&folder)
                .map_err(|_| "无法创建默认存档文件夹，请在导出时另选位置。")?;
            Ok(folder)
        }
        Err(_) => Err("无法读取上次存档位置，请检查本机资料库权限。".into()),
    }
}

fn show_directory(path: &Path) -> Result<(), String> {
    let path = fs::canonicalize(path).map_err(|_| "找不到这个文件夹，请检查存储设备。")?;
    if !path.is_dir() {
        return Err("该位置不是文件夹。".into());
    }
    #[cfg(target_os = "macos")]
    let opened = Command::new("/usr/bin/open")
        .args(["-b", "com.apple.finder"])
        .arg(&path)
        .status()
        .is_ok_and(|s| s.success());
    #[cfg(windows)]
    let opened = {
        let system = std::env::var_os("SystemRoot").ok_or("无法定位 Windows 资源管理器。")?;
        // Explorer expects normal drive or UNC paths, without Rust's verbatim prefix.
        let text = path.to_string_lossy();
        let shell_path = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
        };
        Command::new(PathBuf::from(system).join("explorer.exe"))
            .arg(shell_path)
            .spawn()
            .is_ok()
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let opened = Command::new("xdg-open")
        .arg(&path)
        .status()
        .is_ok_and(|s| s.success());
    if opened {
        Ok(())
    } else {
        Err(format!("系统无法打开文件夹，请手动前往 {}", path.display()))
    }
}

#[tauri::command]
pub async fn open_storage_folder(
    store: tauri::State<'_, Store>,
    library: bool,
) -> Result<(), String> {
    let root = store.data_dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let folder = if library {
            root
        } else {
            archive_directory(&root)?
        };
        show_directory(&folder)
    })
    .await
    .map_err(|_| "无法打开文件夹，请重试。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_only_successful_exports_and_handles_a_missing_drive() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("library");
        let store = Store::open(&root).unwrap();
        super::super::installation::sample(&store).unwrap();
        let default = archive_directory(&root).unwrap();
        assert_eq!(default, root.join("存档"));
        assert!(default.is_dir());
        let folder = temp.path().join("异地 备份");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("全库.thoughtpack");
        let receipt = export(&store, &file, None, None).unwrap();
        assert_eq!(receipt["verified"], true);
        assert_eq!(receipt["counts"]["assets"], 1);
        assert_eq!(
            receipt["sha256"],
            store.preview_pack(&file).unwrap()["sha256"]
        );
        assert!(export(&store, &default.join("wrong.txt"), None, None).is_err());
        drop(store);
        let reopened = Store::open(&root).unwrap();
        assert_eq!(archive_directory(reopened.data_dir()).unwrap(), folder);
        fs::rename(&folder, temp.path().join("moved")).unwrap();
        assert!(archive_directory(&root).is_err());
        assert!(!folder.exists());
        export(&reopened, &default.join("新位置.thoughtpack"), None, None).unwrap();
        assert_eq!(archive_directory(&root).unwrap(), default);
    }

    #[test]
    fn malformed_location_or_a_file_is_never_launched() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join(LOCATION);
        for bytes in [
            b"bad".to_vec(),
            serde_json::to_vec(".").unwrap(),
            serde_json::to_vec(&file).unwrap(),
        ] {
            fs::write(&file, bytes).unwrap();
            assert!(archive_directory(temp.path()).is_err());
        }
        assert!(show_directory(&file).is_err());
    }

    #[test]
    fn unwritable_location_keeps_the_export_receipt() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(temp.path()).unwrap();
        super::super::installation::sample(&store).unwrap();
        fs::create_dir(temp.path().join(LOCATION)).unwrap();
        let file = temp.path().join("备份.thoughtpack");
        let receipt = export(&store, &file, None, None).unwrap();
        assert!(receipt["folder_warning"].is_string());
        assert_eq!(
            receipt["sha256"],
            store.preview_pack(&file).unwrap()["sha256"]
        );
    }
}
