use crate::{Card, Error, Result, UpdateCard, UpdateRegion};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
pub const WORKSPACE_ID: &str = "00000000-0000-4000-8000-000000000001";
pub const BOARD_ID: &str = "00000000-0000-4000-8000-000000000002";
pub const CARD_A: &str = "00000000-0000-4000-8000-000000000011";
pub const CARD_B: &str = "00000000-0000-4000-8000-000000000012";
#[derive(Clone)]
pub struct Store {
    pub(crate) root: PathBuf,
}
pub fn default_data_dir() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("THOUGHTBOARD_DATA_DIR") {
        return Ok(PathBuf::from(path));
    }
    directories::ProjectDirs::from("org", "thoughtboard", "LiteratureThoughtboard")
        .map(|p| p.data_local_dir().to_path_buf())
        .ok_or_else(|| {
            Error::Validation("无法确定应用数据目录，请指定 THOUGHTBOARD_DATA_DIR".into())
        })
}
fn enable_wal(db: &Connection) -> rusqlite::Result<()> {
    // Two first opens can both hold a read lock while switching to WAL.
    // SQLite may return BUSY immediately to break the deadlock, bypassing
    // busy_timeout. Retry only this pragma, before any migration or write.
    let start = Instant::now();
    let mut pause = Duration::from_millis(5);
    while let Err(error) = db.pragma_update(None, "journal_mode", "WAL") {
        if error.sqlite_error_code() != Some(rusqlite::ErrorCode::DatabaseBusy)
            || start.elapsed() + pause > Duration::from_millis(200)
        {
            return Err(error);
        }
        std::thread::sleep(pause);
        pause *= 2;
    }
    Ok(())
}

impl Store {
    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        std::fs::create_dir_all(root.as_ref().join("assets"))?;
        let store = Self {
            root: root.as_ref().to_path_buf(),
        };
        let mut db = store.connect()?;
        enable_wal(&db)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
        match version {
            0 => {
                tx.execute_batch(include_str!("../../../migrations/0001_initial.sql"))?;
                tx.execute_batch(include_str!("../../../migrations/0002_m1.sql"))?;
                tx.execute_batch(include_str!("../../../migrations/0003_m2.sql"))?;
            }
            1..=4 => {
                // Hold the migration writer lock; the second WAL reader snapshots the old schema,
                // including committed WAL pages. A failed backup aborts the upgrade.
                let backup_dir = store.root.join("backups");
                std::fs::create_dir_all(&backup_dir)?;
                let backup = backup_dir.join(format!("before-v5-{}.sqlite", uuid::Uuid::new_v4()));
                store
                    .connect()?
                    .backup("main", &backup, None::<fn(rusqlite::backup::Progress)>)?;
                if version == 1 {
                    tx.execute_batch(include_str!("../../../migrations/0002_m1.sql"))?;
                }
                if version < 3 {
                    tx.execute_batch(include_str!("../../../migrations/0003_m2.sql"))?;
                }
            }
            5 => {
                let backup_dir = store.root.join("backups");
                std::fs::create_dir_all(&backup_dir)?;
                store.connect()?.backup(
                    "main",
                    backup_dir.join(format!("before-v6-{}.sqlite", uuid::Uuid::new_v4())),
                    None::<fn(rusqlite::backup::Progress)>,
                )?;
            }
            6 => (),
            _ => return Err(Error::Validation(format!("不支持的数据库版本 {version}"))),
        }
        if version < 4 {
            tx.execute_batch(include_str!("../../../migrations/0004_m3.sql"))?;
            crate::history::migrate_v4(&tx)?;
            crate::geometry::repair_legacy(&tx)?;
        }
        if version < 5 {
            tx.execute_batch(include_str!("../../../migrations/0005_m4.sql"))?;
            crate::history::migrate_v5(&tx)?;
            crate::agent::backfill_operation_scopes(&tx)?;
        }
        if version < 6 {
            tx.execute_batch(include_str!("../../../migrations/0006_agent_workflow.sql"))?;
            tx.execute(
                "INSERT OR IGNORE INTO library_metadata(key,value) VALUES('library_id',?)",
                [uuid::Uuid::new_v4().to_string()],
            )?;
            crate::rich_text::repair_projection(&tx)?;
            crate::history::repair_text_projection(&tx)?;
            crate::agent::repair_operation_scopes(&tx)?;
        }
        tx.commit()?;
        Ok(store)
    }
    pub fn data_dir(&self) -> &Path {
        &self.root
    }
    pub(crate) fn connect(&self) -> Result<Connection> {
        let db = Connection::open(self.root.join("data.sqlite"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "foreign_keys", true)?;
        db.pragma_update(None, "synchronous", "FULL")?;
        Ok(db)
    }
    pub fn list_workspaces(&self) -> Result<Value> {
        query_json(
            &self.connect()?,
            "SELECT json_object('id',w.id,'name',w.name,'revision',w.revision,'board_count',COUNT(b.id)) FROM workspaces w LEFT JOIN boards b ON b.workspace_id=w.id GROUP BY w.id ORDER BY w.id",
            [],
        )
    }
    pub fn get_card(&self, id: &str) -> Result<Card> {
        read_card(&self.connect()?, id)
    }
    /// Confirm a single committed card response against its matching history.
    /// A concurrent writer makes the caller fall back to the ordinary full snapshot.
    pub fn card_history(&self, expected_seq: i64) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
            r.get(0)
        })?;
        if seq != expected_seq {
            return Ok(Value::Null);
        }
        crate::history::status(&tx)
    }
    pub fn snapshot(&self) -> Result<Value> {
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq),0) FROM operations", [], |r| {
            r.get(0)
        })?;
        let library_id: String = tx.query_row(
            "SELECT value FROM library_metadata WHERE key='library_id'",
            [],
            |row| row.get(0),
        )?;
        let workspaces = query_json(
            &tx,
            "WITH origins AS (
                SELECT j.value AS workspace_id,o.created_at AS restored_at,json_extract(o.request_json,'$.sha256') AS digest
                FROM operations o JOIN json_each(o.after_json,'$.workspace_ids') j
                WHERE o.entity_id='pack' AND o.kind='restore_pack'
            )
            SELECT json_object('id',w.id,'name',w.name,'revision',w.revision,'restored_at',a.restored_at,'pack_digest',a.digest)
            FROM workspaces w LEFT JOIN origins a ON a.workspace_id=w.id",
            [],
        )?;
        let boards = query_json(
            &tx,
            "SELECT json_object('id',id,'name',name,'workspace_id',workspace_id,'revision',revision) FROM boards",
            [],
        )?;
        let cards = query_json(
            &tx,
            "SELECT json_object('id',id,'board_id',board_id,'title',title,'content_json',json(content_json),'plain_text',plain_text,'x',x,'y',y,'width',width,'height',height,'revision',revision,'title_font_size',title_font_size,'origin_id',origin_id,'title_content_json',json(title_content_json)) FROM cards",
            [],
        )?;
        let references = query_json(&tx, crate::references::REFERENCE_SELECT, [])?;
        let links = query_json(
            &tx,
            "SELECT json_object('card_id',card_id,'reference_id',reference_id,'role',role,'note',note,'source_locator_id',source_locator_id) FROM card_references",
            [],
        )?;
        let regions = query_json(
            &tx,
            "SELECT json_object('id',id,'board_id',board_id,'name',name,'description',description,'path',path,'color',color,'revision',revision,'fill_visible',json(CASE fill_visible WHEN 1 THEN 'true' ELSE 'false' END),'fill_opacity',fill_opacity,'border_visible',json(CASE border_visible WHEN 1 THEN 'true' ELSE 'false' END),'label_visible',json(CASE label_visible WHEN 1 THEN 'true' ELSE 'false' END),'label_font_size',label_font_size,'origin_id',origin_id) FROM regions",
            [],
        )?;
        let memberships = query_json(
            &tx,
            "SELECT json_object('region_id',region_id,'card_id',card_id,'source',source) FROM region_memberships",
            [],
        )?;
        let edges = query_json(
            &tx,
            "SELECT json_object('id',id,'board_id',board_id,'source_id',source_id,'target_id',target_id,'bullets',json(bullets_json),'detail',detail,'directed',directed,'source_arrow',json(CASE source_arrow WHEN 1 THEN 'true' ELSE 'false' END),'source_side',source_side,'target_side',target_side,'origin_id',origin_id,'revision',revision,'label_visible',json(CASE label_visible WHEN 1 THEN 'true' ELSE 'false' END)) FROM edges",
            [],
        )?;
        let selections = query_json(
            &tx,
            "SELECT json_object('board_id',board_id,'reference_id',reference_id) FROM (SELECT b.id AS board_id,s.reference_id FROM workspace_reference_selection s JOIN boards b ON b.workspace_id=s.workspace_id)",
            [],
        )?;
        let workspace_selections = query_json(
            &tx,
            "SELECT json_object('workspace_id',workspace_id,'reference_id',reference_id) FROM workspace_reference_selection",
            [],
        )?;
        let preferences: String = tx.query_row("SELECT json_object('revision',revision,'value',json(value_json)) FROM preferences WHERE id=1", [], |r| r.get(0))?;
        let preferences: Value = serde_json::from_str(&preferences)?;
        let history = crate::history::status(&tx)?;
        tx.commit()?;
        Ok(
            json!({"ok":true,"change_seq":seq,"data":{"library_id":library_id,"workspaces":workspaces,"boards":boards,"cards":cards,"references":references,"links":links,"regions":regions,"memberships":memberships,"edges":edges,"board_references":selections,"workspace_references":workspace_selections,"preferences":preferences,"history":history}}),
        )
    }
    pub fn changes(&self, after: i64) -> Result<Value> {
        let changes = query_json(
            &self.connect()?,
            "SELECT json_object('seq',seq,'actor',actor,'entity_id',entity_id,'kind',kind) FROM operations WHERE seq>? ORDER BY seq LIMIT 100",
            [after],
        )?;
        let seq = changes
            .as_array()
            .and_then(|a| a.last())
            .and_then(|v| v["seq"].as_i64())
            .unwrap_or(after);
        Ok(json!({"ok":true,"data":changes,"change_seq":seq}))
    }
    pub fn update_card(&self, c: UpdateCard, actor: &str) -> Result<Value> {
        self.execute(
            crate::DomainCommand {
                command_id: c.command_id,
                action: crate::Action::UpdateCard {
                    id: c.card_id,
                    expected_revision: c.expected_revision,
                    patch: crate::CardPatch {
                        title: c.title,
                        title_font_size: c.title_font_size,
                        title_content_json: c.title_content_json,
                        content_json: c.content_json,
                        x: c.x,
                        y: c.y,
                        width: c.width,
                        height: c.height,
                    },
                },
            },
            actor,
        )
    }
    pub fn update_region(&self, c: UpdateRegion, actor: &str) -> Result<Value> {
        self.execute(
            crate::DomainCommand {
                command_id: c.command_id,
                action: crate::Action::EditRegionGeometry {
                    id: c.region_id,
                    expected_revision: c.expected_revision,
                    path: c.path,
                },
            },
            actor,
        )
    }
    pub fn diagnostics(&self) -> Result<Value> {
        let db = self.connect()?;
        let integrity: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        let foreign_key_errors = db
            .prepare("PRAGMA foreign_key_check")?
            .query_map([], |_| Ok(()))?
            .count();
        let journal: String = db.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
        Ok(
            json!({"integrity":integrity,"foreign_key_errors":foreign_key_errors,"journal_mode":journal,"schema_version":db.pragma_query_value(None, "user_version", |r| r.get::<_,i64>(0))?}),
        )
    }
    pub fn seed_demo(&self) -> Result<Value> {
        self.seed(false)
    }
    /// Synthetic reading fixture for UI acceptance; only permitted in an empty library.
    pub fn seed_reading_demo(&self) -> Result<Value> {
        self.seed(true)
    }
    fn seed(&self, reading: bool) -> Result<Value> {
        let asset = self.import_asset(include_bytes!(
            "../../../examples/fixtures/thermal-demo.png"
        ))?;
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))?;
        if count > 0 {
            return Err(Error::Validation("仅能向空资料库创建示例".into()));
        }
        tx.execute(
            "INSERT INTO workspaces(id,name) VALUES(?,?)",
            params![WORKSPACE_ID, "微波机制研究 · 虚构示例"],
        )?;
        tx.execute(
            "INSERT INTO boards(id,workspace_id,name) VALUES(?,?,?)",
            params![BOARD_ID, WORKSPACE_ID, "差异吸波与裂纹"],
        )?;
        for (id, title, year) in [
            (
                "00000000-0000-4000-8000-000000000021",
                "非均匀加热与局部温度梯度",
                2025,
            ),
            (
                "00000000-0000-4000-8000-000000000022",
                "相界附近的应力集中",
                2024,
            ),
        ] {
            tx.execute("INSERT INTO bibliography(id,title,authors_json,year,metadata_source) VALUES(?,?,?,?,'synthetic-demo')",params![id,title,"[{\"given\":\"示例\",\"family\":\"研究者\"}]",year])?;
        }
        let mut content = text_content(
            "不同矿物的吸波能力可能不同。局部温差是否先于裂纹出现？\n先记录观察，再区分相关与因果。",
        );
        content["root"]["children"].as_array_mut().unwrap().push(json!({"type":"thought-image","version":1,"assetId":asset.id,"blockId":"demo-image-1","alt":"虚构示意：四组相对温升，不代表实验结果","width":260,"crop":{"x":0.,"y":0.,"w":1.,"h":1.}}));
        for (id, title, x, y, height, body) in [
            (CARD_A, "温度场的差异", 120., 150., 360., content),
            (
                CARD_B,
                "相界会放大这种差异吗？",
                550.,
                300.,
                270.,
                text_content(
                    "热膨胀系数不同，可能使相界附近形成应力集中。\n待验证：需要对照实验与模型参数敏感性分析。",
                ),
            ),
        ] {
            let text = validate_content(&tx, &body)?;
            tx.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height) VALUES(?,?,?,?,?,?,?,320,?)",params![id,BOARD_ID,title,body.to_string(),text,x,y,height])?;
            sync_asset_usages(&tx, &read_card(&tx, id)?)?;
        }
        for (card, reference) in [
            (CARD_A, "00000000-0000-4000-8000-000000000021"),
            (CARD_B, "00000000-0000-4000-8000-000000000021"),
            (CARD_B, "00000000-0000-4000-8000-000000000022"),
        ] {
            tx.execute(
                "INSERT INTO card_references(card_id,reference_id) VALUES(?,?)",
                params![card, reference],
            )?;
            tx.execute("INSERT OR IGNORE INTO board_reference_selection(board_id,reference_id) VALUES(?,?)", params![BOARD_ID,reference])?;
        }
        tx.execute("INSERT INTO regions(id,board_id,name,description,path) VALUES(?,?,?,?,?)",params!["00000000-0000-4000-8000-000000000031",BOARD_ID,"差异吸波机制","观察 → 假设 → 寻找证据","M 80 95 L 450 95 Q 490 95 490 135 L 490 530 Q 490 565 450 565 L 80 565 Q 45 565 45 530 L 45 135 Q 45 95 80 95 Z"])?;
        tx.execute(
            "INSERT INTO region_memberships(region_id,card_id,board_id) VALUES(?,?,?)",
            params!["00000000-0000-4000-8000-000000000031", CARD_A, BOARD_ID],
        )?;
        tx.execute("INSERT INTO edges(id,board_id,source_id,target_id,bullets_json,detail) VALUES(?,?,?,?,?,?)",params!["00000000-0000-4000-8000-000000000041",BOARD_ID,CARD_A,CARD_B,"[\"可能共同作用\",\"仍需验证\"]","目前只是一条工作假设。需要比较均匀与非均匀加热的对照，并控制材料参数。示例不是实际科研结论。"])?;
        if reading {
            tx.execute(
                "UPDATE cards SET x=60,y=110,width=300,height=350 WHERE id=?",
                [CARD_A],
            )?;
            tx.execute(
                "UPDATE cards SET x=400,y=110,width=300,height=250 WHERE id=?",
                [CARD_B],
            )?;
            let reference = "00000000-0000-4000-8000-000000000023";
            tx.execute("INSERT INTO bibliography(id,title,authors_json,year,metadata_source) VALUES(?,'对照设计与测量误差','[{\"family\":\"虚构作者\",\"given\":\"\"}]',2026,'synthetic-demo')",[reference])?;
            for (suffix, title, body, x, y, height) in [
                (
                    13,
                    "先排除测量误差",
                    "测温点的位置可能影响观测。\n要区分仪器响应与材料响应，并记录时间分辨率。",
                    740.,
                    110.,
                    220.,
                ),
                (
                    14,
                    "实验记录",
                    "对照组保持几何尺寸、含水率与测点一致。\n这个清单是实验设计草稿。",
                    60.,
                    510.,
                    200.,
                ),
                (
                    15,
                    "比较两条解释路径",
                    "假设 A：局部温差触发应力。\n假设 B：已有缺陷主导裂纹。\n需要能区分两者的证据，而不是只支持其中之一。",
                    400.,
                    510.,
                    260.,
                ),
                (
                    16,
                    "保留一个开放问题",
                    "如果加热速率降低，差异是否还存在？\n这张卡尚未关联文献，保留为待探索的问题。",
                    740.,
                    510.,
                    220.,
                ),
            ] {
                let id = format!("00000000-0000-4000-8000-0000000000{suffix}");
                let content = text_content(body);
                tx.execute("INSERT INTO cards(id,board_id,title,content_json,plain_text,x,y,width,height) VALUES(?,?,?,?,?,?,?,300,?)",params![id,BOARD_ID,title,content.to_string(),body,x,y,height])?;
                if suffix != 16 {
                    tx.execute(
                        "INSERT INTO card_references(card_id,reference_id) VALUES(?,?)",
                        params![id, reference],
                    )?;
                }
            }
            tx.execute(
                "INSERT INTO board_reference_selection(board_id,reference_id) VALUES(?,?)",
                params![BOARD_ID, reference],
            )?;
            tx.execute("UPDATE regions SET name='观察与机制',path='M30 70H720V810H30Z' WHERE id='00000000-0000-4000-8000-000000000031'",[])?;
            tx.execute("INSERT INTO regions(id,board_id,name,path,color,fill_opacity) VALUES('00000000-0000-4000-8000-000000000032',?,'验证路径','M370 70H1080V810H370Z','#b38b62',0.06)",[BOARD_ID])?;
            for (region_suffix, card_suffix) in [
                (31, 12),
                (31, 14),
                (31, 15),
                (32, 12),
                (32, 13),
                (32, 15),
                (32, 16),
            ] {
                tx.execute(
                    "INSERT INTO region_memberships(region_id,card_id,board_id) VALUES(?,?,?)",
                    params![
                        format!("00000000-0000-4000-8000-0000000000{region_suffix}"),
                        format!("00000000-0000-4000-8000-0000000000{card_suffix}"),
                        BOARD_ID
                    ],
                )?;
            }
            for (suffix, source, target, label) in [
                (42, 12, 13, "先排除误差"),
                (43, 11, 14, "设计对照"),
                (44, 14, 15, "比较结果"),
                (45, 15, 16, "继续追问"),
            ] {
                tx.execute("INSERT INTO edges(id,board_id,source_id,target_id,bullets_json,detail) VALUES(?,?,?,?,?,'虚构验收材料：关系仅用于演示思考结构。')",params![format!("00000000-0000-4000-8000-0000000000{suffix}"),BOARD_ID,format!("00000000-0000-4000-8000-0000000000{source}"),format!("00000000-0000-4000-8000-0000000000{target}"),json!([label]).to_string()])?;
            }
        }
        record(
            &tx,
            &uuid::Uuid::new_v4().to_string(),
            "user",
            WORKSPACE_ID,
            "seed_demo",
            "{}",
            None,
            json!({"synthetic":true}),
            1,
        )?;
        tx.execute("INSERT OR IGNORE INTO workspace_reference_selection SELECT b.workspace_id,s.reference_id FROM board_reference_selection s JOIN boards b ON b.id=s.board_id", [])?;
        tx.commit()?;
        self.snapshot()
    }
}
pub(crate) fn validate_command_id(id: &str) -> Result<()> {
    uuid::Uuid::parse_str(id).map_err(|_| Error::Validation("command_id 必须为 UUID".into()))?;
    Ok(())
}
pub(crate) fn replay(
    db: &Connection,
    id: &str,
    request: &str,
    actor: &str,
) -> Result<Option<Value>> {
    let prior: Option<(String, String, String)> = db
        .query_row(
            "SELECT request_json,result_json,actor FROM operations WHERE command_id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    match prior {
        Some((old, result, old_actor)) if old == request && old_actor == actor => {
            Ok(Some(serde_json::from_str(&result)?))
        }
        Some(_) => Err(Error::Validation("command_id 已用于其他请求".into())),
        None => Ok(None),
    }
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn record(
    db: &Connection,
    id: &str,
    actor: &str,
    entity: &str,
    kind: &str,
    request: &str,
    before: Option<Value>,
    after: Value,
    revision: i64,
) -> Result<Value> {
    let scopes = crate::agent::operation_scopes(db, entity, kind, before.as_ref(), &after)?;
    db.execute("INSERT INTO operations(command_id,actor,entity_id,kind,request_json,before_json,after_json,result_json) VALUES(?,?,?,?,?,?,?,'{}')",params![id,actor,entity,kind,request,before.map(|v|v.to_string()),after.to_string()])?;
    let result = json!({"ok":true,"data":after,"revision":revision,"change_seq":db.last_insert_rowid(),"operation_id":id});
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='operation_workspaces')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        for scope in scopes {
            db.execute(
                "INSERT OR IGNORE INTO operation_workspaces VALUES(?,?)",
                params![result["change_seq"].as_i64(), scope],
            )?;
        }
    }
    db.execute(
        "UPDATE operations SET result_json=? WHERE command_id=?",
        params![result.to_string(), id],
    )?;
    Ok(result)
}
pub(crate) fn read_card(db: &Connection, id: &str) -> Result<Card> {
    let value:Option<String>=db.query_row("SELECT json_object('id',id,'board_id',board_id,'title',title,'content_json',json(content_json),'plain_text',plain_text,'x',x,'y',y,'width',width,'height',height,'revision',revision,'title_font_size',title_font_size,'origin_id',origin_id,'title_content_json',json(title_content_json)) FROM cards WHERE id=?",[id],|r|r.get(0)).optional()?;
    Ok(serde_json::from_str(
        &value.ok_or_else(|| Error::NotFound(id.into()))?,
    )?)
}
pub(crate) fn query_json(
    db: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
) -> Result<Value> {
    let mut statement = db.prepare(sql)?;
    let rows = statement.query_map(params, |r| r.get::<_, String>(0))?;
    let result = rows
        .map(|row| Ok(serde_json::from_str::<Value>(&row?)?))
        .collect::<Result<Vec<_>>>()?;
    Ok(Value::Array(result))
}
pub fn text_content(text: &str) -> Value {
    let children:Vec<Value>=text.split('\n').map(|line|json!({"type":"paragraph","version":1,"children":[{"type":"text","version":1,"text":line,"format":0,"style":"","mode":"normal","detail":0}],"direction":null,"format":"","indent":0,"textFormat":0,"textStyle":""})).collect();
    json!({"root":{"type":"root","version":1,"children":children,"direction":null,"format":"","indent":0}})
}
fn walk<'a>(node: &'a Value, out: &mut Vec<&'a Value>, depth: usize) -> Result<()> {
    if depth > 64 || out.len() > 10_000 {
        return Err(Error::Validation("编辑内容过于复杂".into()));
    }
    out.push(node);
    if let Some(children) = node["children"].as_array() {
        for child in children {
            walk(child, out, depth + 1)?;
        }
    }
    Ok(())
}
pub(crate) fn validate_content(db: &Connection, content: &Value) -> Result<String> {
    if content.to_string().len() > 2_000_000
        || content["root"]["type"] != "root"
        || !content["root"]["children"].is_array()
    {
        return Err(Error::Validation("无效的编辑器内容".into()));
    }
    let mut nodes = Vec::new();
    walk(&content["root"], &mut nodes, 0)?;
    for node in nodes {
        match node["type"].as_str() {
            Some("root" | "paragraph" | "list" | "listitem") => {
                if !node["children"].is_array() {
                    return Err(Error::Validation("内容块缺少 children 数组".into()));
                }
            }
            Some("linebreak") => (),
            Some("text") => {
                node["text"]
                    .as_str()
                    .ok_or_else(|| Error::Validation("无效文本".into()))?;
            }
            Some("thought-image") => {
                let id = node["assetId"]
                    .as_str()
                    .ok_or_else(|| Error::Validation("图片缺少 assetId".into()))?;
                let exists: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?)",
                    [id],
                    |r| r.get(0),
                )?;
                if !exists {
                    return Err(Error::Validation("图片素材不存在".into()));
                }
                if node["blockId"].as_str().is_none_or(str::is_empty) {
                    return Err(Error::Validation("图片缺少 blockId".into()));
                }
                let c = &node["crop"];
                let values = [
                    c["x"].as_f64(),
                    c["y"].as_f64(),
                    c["w"].as_f64(),
                    c["h"].as_f64(),
                ];
                if values
                    .iter()
                    .any(|v| v.is_none_or(|n| !n.is_finite() || !(0. ..=1.).contains(&n)))
                {
                    return Err(Error::Validation("图片裁剪范围无效".into()));
                }
                let [x, y, w, h] = values.map(Option::unwrap);
                if w <= 0.
                    || h <= 0.
                    || x + w > 1.000001
                    || y + h > 1.000001
                    || node["width"]
                        .as_f64()
                        .is_none_or(|w| !w.is_finite() || w <= 0. || w > 10000.)
                {
                    return Err(Error::Validation("图片尺寸无效".into()));
                }
            }
            _ => return Err(Error::Validation("不支持这种富文本节点".into())),
        }
    }
    crate::rich_text::plain_text(content)
}
pub(crate) fn sync_asset_usages(db: &Connection, card: &Card) -> Result<()> {
    db.execute("DELETE FROM asset_usages WHERE card_id=?", [&card.id])?;
    let mut nodes = Vec::new();
    walk(&card.content_json["root"], &mut nodes, 0)?;
    for n in nodes.into_iter().filter(|n| n["type"] == "thought-image") {
        db.execute("INSERT INTO asset_usages(card_id,block_id,asset_id,crop_json,width,alt) VALUES(?,?,?,?,?,?)",params![card.id,n["blockId"].as_str(),n["assetId"].as_str(),n["crop"].to_string(),n["width"].as_f64(),n["alt"].as_str().unwrap_or("")])?;
    }
    Ok(())
}
