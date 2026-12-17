use crate::{Asset, Error, Result, Store};
use image::{ImageFormat, ImageReader, Limits};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
pub(crate) fn describe(bytes: &[u8]) -> Result<Asset> {
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
        return Err(Error::Validation("图片限制为 10 MiB".into()));
    }
    let format =
        image::guess_format(bytes).map_err(|_| Error::Validation("无法识别图片".into()))?;
    let (extension, mime) = match format {
        ImageFormat::Png => ("png", "image/png"),
        ImageFormat::Jpeg => ("jpg", "image/jpeg"),
        _ => return Err(Error::Validation("M0 支持 PNG / JPEG 图片".into())),
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|_| Error::Validation("图片损坏或像素尺寸超过限制".into()))?;
    let sha256 = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let asset = Asset {
        id: sha256.clone(),
        sha256: sha256.clone(),
        mime: mime.into(),
        relative_path: format!("assets/{sha256}.{extension}"),
        byte_length: bytes.len(),
        width: image.width(),
        height: image.height(),
    };
    Ok(asset)
}

/// Create a verified immutable file while holding the database writer lock.
/// A failed transaction removes only files newly published by that writer.
#[derive(Default)]
pub(crate) struct InstalledFiles(Vec<PathBuf>);
impl InstalledFiles {
    pub(crate) fn put(
        &mut self,
        db: &rusqlite::Connection,
        root: &Path,
        asset: &Asset,
        bytes: &[u8],
    ) -> Result<()> {
        let dest = root.join(&asset.relative_path);
        if dest.try_exists()? {
            if dest.symlink_metadata()?.file_type().is_symlink() || std::fs::read(&dest)? != bytes {
                return Err(Error::Validation("资料库里已有同名但内容不同的图片".into()));
            }
        } else {
            let mut temp = tempfile::NamedTempFile::new_in(root.join("assets"))?;
            temp.write_all(bytes)?;
            temp.as_file().sync_all()?;
            temp.persist_noclobber(&dest).map_err(|e| e.error)?;
            self.0.push(dest);
        }
        let fields = params![
            asset.id,
            asset.sha256,
            asset.mime,
            asset.relative_path,
            asset.byte_length as i64,
            asset.width,
            asset.height
        ];
        let inserted=db.execute("INSERT INTO assets(id,sha256,mime,relative_path,byte_length,width,height) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",fields)?;
        if inserted==0 && !db.query_row("SELECT EXISTS(SELECT 1 FROM assets WHERE id=? AND sha256=? AND mime=? AND relative_path=? AND byte_length=? AND width=? AND height=?)",fields,|r|r.get::<_,bool>(0))? {
            return Err(Error::Validation("已有图片的素材记录与文件不一致".into()));
        }
        Ok(())
    }
    pub(crate) fn commit(mut self, tx: rusqlite::Transaction<'_>) -> Result<()> {
        // sqlite may leave a failed COMMIT transaction active. Remove new files
        // before releasing its writer lock so another import cannot adopt them.
        if let Err(e) = tx.execute_batch("COMMIT") {
            drop(self);
            return Err(e.into());
        }
        self.0.clear();
        Ok(())
    }
}
impl Drop for InstalledFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}
impl Store {
    pub fn import_asset(&self, bytes: &[u8]) -> Result<Asset> {
        let asset = describe(bytes)?;
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut files = InstalledFiles::default();
        files.put(&tx, &self.root, &asset, bytes)?;
        files.commit(tx)?;
        Ok(asset)
    }
    pub fn asset_bytes(&self, id: &str) -> Result<Vec<u8>> {
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::Validation("无效 asset id".into()));
        }
        let record: Option<(String, String)> = self
            .connect()?
            .query_row(
                "SELECT relative_path,sha256 FROM assets WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (path, hash) = record.ok_or_else(|| Error::NotFound(id.into()))?;
        if ![format!("assets/{hash}.png"), format!("assets/{hash}.jpg")].contains(&path) {
            return Err(Error::Validation("素材路径无效".into()));
        }
        let resolved = self.root.join(path).canonicalize()?;
        if !resolved.starts_with(self.root.join("assets").canonicalize()?) {
            return Err(Error::Validation("素材路径超出数据目录".into()));
        }
        let bytes = std::fs::read(resolved)?;
        if Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
            != hash
        {
            return Err(Error::Validation("素材校验不通过".into()));
        }
        Ok(bytes)
    }
}
