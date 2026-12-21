//! 本机使用记录与统计：仅记录关键操作，不区分用户、不上传任何数据。
//!
//! 事件类型由后端白名单约束，分类由事件类型派生；详情只允许保存文件名等
//! 简短摘要，调用方不得写入完整图片路径或报告输出路径。

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::AppResult;

/// 单条使用事件
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UsageEvent {
    pub id: i64,
    pub event_type: String,
    pub category: String,
    pub detail: String,
    pub quantity: i64,
    pub created_at: String,
}

/// 分页查询结果
#[derive(Debug, Clone, Serialize)]
pub struct UsagePage {
    pub items: Vec<UsageEvent>,
    pub total: i64,
}

/// 每日操作量（同一自然日内所有事件数量之和）
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UsageDay {
    pub date: String,
    pub count: i64,
}

/// 使用概览：次数类指标按事件累加，图片/条数类指标按 quantity 累加
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UsageSummary {
    pub total_events: i64,
    pub app_starts: i64,
    pub images_imported: i64,
    pub batch_runs: i64,
    pub batch_images: i64,
    pub analysis_actions: i64,
    pub ledger_writes: i64,
    pub ledger_records: i64,
    pub exports: i64,
    pub reports: i64,
    pub guide_completed: i64,
    pub active_days: i64,
    pub last_used_at: Option<String>,
    pub daily: Vec<UsageDay>,
}

/// 允许通过通用记录接口写入的界面事件；后端业务事件也统一走同一白名单。
const EVENT_TYPES: &[(&str, &str)] = &[
    ("app_started", "system"),
    ("image_import", "analysis"),
    ("batch_parse", "batch"),
    ("roi_create", "analysis"),
    ("spot_add", "analysis"),
    ("ledger_add", "ledger"),
    ("ledger_add_many", "ledger"),
    ("ledger_import", "ledger"),
    ("ledger_update", "ledger"),
    ("ledger_delete", "ledger"),
    ("export_csv", "export"),
    ("export_annotated", "export"),
    ("export_batch_csv", "export"),
    ("export_ledger_csv", "export"),
    ("report_export", "report"),
    ("settings_save", "settings"),
    ("help_open", "help"),
    ("guide_complete", "help"),
];

/// 建表与索引，由 db::open 在同一个连接上执行
pub fn init(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS usage_events (
             id         INTEGER PRIMARY KEY AUTOINCREMENT,
             event_type TEXT NOT NULL,
             category   TEXT NOT NULL DEFAULT '',
             detail     TEXT NOT NULL DEFAULT '',
             quantity   INTEGER NOT NULL DEFAULT 1,
             created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
         );
         CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_events(created_at);
         CREATE INDEX IF NOT EXISTS idx_usage_category ON usage_events(category);",
    )
    .map_err(|e| format!("初始化使用记录表失败：{e}"))
}

/// 事件类型 → 分类；未知类型拒绝写入，避免日志被任意字符串污染
pub fn category_of(event_type: &str) -> AppResult<&'static str> {
    EVENT_TYPES
        .iter()
        .find(|(name, _)| *name == event_type)
        .map(|(_, category)| *category)
        .ok_or_else(|| format!("未知使用事件类型：{event_type}"))
}

/// 写入一条事件。quantity 为业务数量（如批量入库条数），普通操作传 1。
pub fn record(conn: &Connection, event_type: &str, detail: &str, quantity: i64) -> AppResult<i64> {
    let category = category_of(event_type)?;
    if !(0..=1_000_000).contains(&quantity) {
        return Err("使用事件数量应在 0 ~ 1000000 之间".to_string());
    }
    let detail = sanitize_detail(detail);
    conn.execute(
        "INSERT INTO usage_events (event_type, category, detail, quantity)
         VALUES (?1, ?2, ?3, ?4)",
        params![event_type, category, detail, quantity],
    )
    .map_err(|e| format!("写入使用记录失败：{e}"))?;
    Ok(conn.last_insert_rowid())
}

/// 截断并清理摘要：移除换行，避免日志表格出现多行；不尝试识别或裁剪路径，
/// 调用方必须主动只传文件名等安全摘要。
pub fn sanitize_detail(detail: &str) -> String {
    let one_line: String = detail
        .chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .collect();
    let trimmed = one_line.trim();
    trimmed.chars().take(500).collect()
}

/// 查询事件：category 为空表示全部分类；days 为 None 表示全部时间。
/// days 只接受 1~3650，防止前端传入无意义的超大范围。
pub fn query(
    conn: &Connection,
    category: &str,
    days: Option<u32>,
    limit: u32,
    offset: u32,
) -> AppResult<UsagePage> {
    if !category.is_empty() && !EVENT_TYPES.iter().any(|(_, c)| *c == category) {
        return Err(format!("未知使用记录分类：{category}"));
    }
    if let Some(days) = days {
        if !(1..=3650).contains(&days) {
            return Err("统计天数应在 1 ~ 3650 之间".to_string());
        }
    }
    let limit = limit.clamp(1, 200);

    let mut where_sql = String::from(" WHERE 1=1");
    let mut args: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    if !category.is_empty() {
        where_sql.push_str(" AND category = ?");
        args.push(Box::new(category.to_string()));
    }
    if let Some(days) = days {
        // “最近 N 天”按自然日计算：今天 + 前 N-1 天的 00:00 起。
        where_sql.push_str(" AND created_at >= datetime('now','localtime', ?, 'start of day')");
        args.push(Box::new(format!("-{} days", days.saturating_sub(1))));
    }

    let total_sql = format!("SELECT COUNT(*) FROM usage_events{where_sql}");
    let total: i64 = {
        let mut stmt = conn.prepare(&total_sql).map_err(db_err)?;
        let refs: Vec<&dyn rusqlite::types::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        stmt.query_row(refs.as_slice(), |r| r.get(0))
            .map_err(db_err)?
    };

    let list_sql = format!(
        "SELECT id, event_type, category, detail, quantity, created_at
         FROM usage_events{where_sql}
         ORDER BY id DESC LIMIT ? OFFSET ?"
    );
    args.push(Box::new(limit as i64));
    args.push(Box::new(offset as i64));
    let mut stmt = conn.prepare(&list_sql).map_err(db_err)?;
    let refs: Vec<&dyn rusqlite::types::ToSql> = args.iter().map(|b| b.as_ref()).collect();
    let rows = stmt.query_map(refs.as_slice(), map_event).map_err(db_err)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(db_err)?);
    }
    Ok(UsagePage { items, total })
}

/// 汇总指标与近 14 天活跃趋势。日期由 SQLite 本地日期生成，缺失日期补 0。
pub fn summary(conn: &Connection) -> AppResult<UsageSummary> {
    let total_events: i64 = conn
        .query_row("SELECT COUNT(*) FROM usage_events", [], |r| r.get(0))
        .map_err(db_err)?;
    let active_days: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT date(created_at)) FROM usage_events",
            [],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    let last_used_at: Option<String> = conn
        .query_row("SELECT MAX(created_at) FROM usage_events", [], |r| r.get(0))
        .map_err(db_err)?;

    let mut daily_map = std::collections::BTreeMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT date(created_at) AS day, COUNT(*)
                 FROM usage_events
                 WHERE created_at >= datetime('now','localtime','-13 days','start of day')
                 GROUP BY day ORDER BY day",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(db_err)?;
        for row in rows {
            let (day, count) = row.map_err(db_err)?;
            daily_map.insert(day, count);
        }
    }

    // 以本机日期为准生成连续 14 个日期键，再回填 SQLite 统计值。
    // 这里不引入 chrono；通过 SQLite 递归 CTE 生成日期，避免系统时区二次转换。
    let mut stmt = conn
        .prepare(
            "WITH RECURSIVE days(day) AS (
                 SELECT date('now','localtime','-13 days')
                 UNION ALL
                 SELECT date(day, '+1 day') FROM days WHERE day < date('now','localtime')
             )
             SELECT day FROM days ORDER BY day",
        )
        .map_err(db_err)?;
    let dates = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?;
    let mut daily = Vec::new();
    for date in dates {
        let date = date.map_err(db_err)?;
        let count = daily_map.get(&date).copied().unwrap_or(0);
        daily.push(UsageDay { date, count });
    }

    Ok(UsageSummary {
        total_events,
        app_starts: scalar_sum(conn, "app_started")?,
        images_imported: scalar_quantity(conn, "image_import")?,
        batch_runs: scalar_count(conn, "batch_parse")?,
        batch_images: scalar_quantity(conn, "batch_parse")?,
        analysis_actions: scalar_count_types(conn, &["roi_create", "spot_add"])?,
        ledger_writes: scalar_count_types(
            conn,
            &[
                "ledger_add",
                "ledger_add_many",
                "ledger_import",
                "ledger_update",
                "ledger_delete",
            ],
        )?,
        ledger_records: scalar_quantity_types(
            conn,
            &["ledger_add", "ledger_add_many", "ledger_import"],
        )?,
        exports: scalar_count_types(
            conn,
            &[
                "export_csv",
                "export_annotated",
                "export_batch_csv",
                "export_ledger_csv",
            ],
        )?,
        reports: scalar_count(conn, "report_export")?,
        guide_completed: scalar_count(conn, "guide_complete")?,
        active_days,
        last_used_at,
        daily,
    })
}

/// 清空全部使用事件，返回删除条数；只操作 usage_events，绝不触碰台账。
pub fn clear(conn: &Connection) -> AppResult<usize> {
    conn.execute("DELETE FROM usage_events", []).map_err(db_err)
}

fn map_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<UsageEvent> {
    Ok(UsageEvent {
        id: row.get(0)?,
        event_type: row.get(1)?,
        category: row.get(2)?,
        detail: row.get(3)?,
        quantity: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn scalar_count(conn: &Connection, event_type: &str) -> AppResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM usage_events WHERE event_type = ?1",
        params![event_type],
        |r| r.get(0),
    )
    .map_err(db_err)
}

fn scalar_quantity(conn: &Connection, event_type: &str) -> AppResult<i64> {
    conn.query_row(
        "SELECT COALESCE(SUM(quantity), 0) FROM usage_events WHERE event_type = ?1",
        params![event_type],
        |r| r.get(0),
    )
    .map_err(db_err)
}

fn scalar_sum(conn: &Connection, event_type: &str) -> AppResult<i64> {
    // 启动次数按事件条数计，避免调用方误传 quantity 后改变次数口径。
    scalar_count(conn, event_type)
}

fn scalar_count_types(conn: &Connection, types: &[&str]) -> AppResult<i64> {
    let placeholders = vec!["?"; types.len()].join(",");
    let sql = format!("SELECT COUNT(*) FROM usage_events WHERE event_type IN ({placeholders})");
    conn.query_row(
        &sql,
        rusqlite::params_from_iter(params_from_types(types)),
        |r| r.get(0),
    )
    .map_err(db_err)
}

fn scalar_quantity_types(conn: &Connection, types: &[&str]) -> AppResult<i64> {
    let placeholders = vec!["?"; types.len()].join(",");
    let sql = format!(
        "SELECT COALESCE(SUM(quantity), 0) FROM usage_events WHERE event_type IN ({placeholders})"
    );
    conn.query_row(
        &sql,
        rusqlite::params_from_iter(params_from_types(types)),
        |r| r.get(0),
    )
    .map_err(db_err)
}

fn params_from_types(types: &[&str]) -> Vec<String> {
    types.iter().map(|s| (*s).to_string()).collect()
}

fn db_err(e: rusqlite::Error) -> String {
    format!("使用记录数据库操作失败：{e}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_db() -> Connection {
        let conn = Connection::open(":memory:").unwrap();
        init(&conn).unwrap();
        conn
    }

    #[test]
    fn record_query_and_filter() {
        let conn = mem_db();
        record(&conn, "app_started", "", 1).unwrap();
        record(&conn, "image_import", "DJI_T.JPG", 1).unwrap();
        record(&conn, "roi_create", "矩形 ROI-1\n第二行", 1).unwrap();
        record(&conn, "ledger_add_many", "批量入库", 12).unwrap();

        let all = query(&conn, "", None, 20, 0).unwrap();
        assert_eq!(all.total, 4);
        assert_eq!(all.items.len(), 4);
        assert_eq!(all.items[0].event_type, "ledger_add_many");
        assert_eq!(all.items[0].category, "ledger");
        assert_eq!(all.items[0].quantity, 12);

        let analysis = query(&conn, "analysis", None, 20, 0).unwrap();
        assert_eq!(analysis.total, 2);
        assert!(analysis.items.iter().all(|e| e.category == "analysis"));
        assert_eq!(analysis.items[0].detail, "矩形 ROI-1 第二行");

        let page = query(&conn, "", None, 2, 1).unwrap();
        assert_eq!(page.total, 4);
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.items[0].event_type, "roi_create");

        let recent = query(&conn, "", Some(7), 20, 0).unwrap();
        assert_eq!(recent.total, 4, "刚写入的事件应属于最近 7 天");

        conn.execute(
            "INSERT INTO usage_events (event_type, category, detail, quantity, created_at)
             VALUES ('app_started', 'system', '', 1, datetime('now','localtime','-1 day'))",
            [],
        )
        .unwrap();
        // 最近 1 天按“今天 00:00 起”计算，昨天同时刻的日志不计入。
        assert_eq!(query(&conn, "", Some(1), 20, 0).unwrap().total, 4);
        assert_eq!(query(&conn, "", Some(2), 20, 0).unwrap().total, 5);
    }

    #[test]
    fn rejects_unknown_event_category_and_bad_values() {
        let conn = mem_db();
        assert!(record(&conn, "arbitrary_event", "", 1).is_err());
        assert!(record(&conn, "image_import", "", -1).is_err());
        assert!(query(&conn, "unknown", None, 20, 0).is_err());
        assert!(query(&conn, "", Some(0), 20, 0).is_err());
        assert!(query(&conn, "", Some(10_000), 20, 0).is_err());
    }

    #[test]
    fn detail_is_single_line_and_limited() {
        let detail = format!("A\nB{}", "长".repeat(600));
        let clean = sanitize_detail(&detail);
        assert!(!clean.contains('\n'));
        assert_eq!(clean.chars().count(), 500);
    }

    #[test]
    fn summary_counts_and_daily_are_complete() {
        let conn = mem_db();
        record(&conn, "app_started", "", 1).unwrap();
        record(&conn, "image_import", "a.JPG", 1).unwrap();
        record(&conn, "image_import", "b.JPG", 1).unwrap();
        record(&conn, "batch_parse", "dir", 8).unwrap();
        record(&conn, "roi_create", "", 1).unwrap();
        record(&conn, "spot_add", "", 1).unwrap();
        record(&conn, "ledger_add", "", 1).unwrap();
        record(&conn, "ledger_add_many", "", 5).unwrap();
        record(&conn, "export_csv", "", 1).unwrap();
        record(&conn, "report_export", "", 1).unwrap();
        record(&conn, "guide_complete", "", 1).unwrap();

        let s = summary(&conn).unwrap();
        assert_eq!(s.total_events, 11);
        assert_eq!(s.app_starts, 1);
        assert_eq!(s.images_imported, 2);
        assert_eq!(s.batch_runs, 1);
        assert_eq!(s.batch_images, 8);
        assert_eq!(s.analysis_actions, 2);
        assert_eq!(s.ledger_writes, 2);
        assert_eq!(s.ledger_records, 6);
        assert_eq!(s.exports, 1);
        assert_eq!(s.reports, 1);
        assert_eq!(s.guide_completed, 1);
        assert_eq!(s.active_days, 1);
        assert!(s.last_used_at.is_some());
        assert_eq!(s.daily.len(), 14);
        assert_eq!(s.daily.iter().map(|d| d.count).sum::<i64>(), 11);
        assert!(s.daily[..13].iter().all(|d| d.count == 0));
        assert!(s.daily[13].count >= 11);
        assert!(s.daily.windows(2).all(|w| w[0].date < w[1].date));
    }

    #[test]
    fn clear_only_removes_usage_events() {
        let conn = mem_db();
        conn.execute(
            "CREATE TABLE ledger (id INTEGER PRIMARY KEY, tower_no TEXT)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO ledger (tower_no) VALUES ('T1')", [])
            .unwrap();
        record(&conn, "app_started", "", 1).unwrap();
        record(&conn, "help_open", "", 1).unwrap();

        assert_eq!(clear(&conn).unwrap(), 2);
        assert_eq!(query(&conn, "", None, 20, 0).unwrap().total, 0);
        let ledger_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM ledger", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ledger_count, 1);
    }

    #[test]
    fn reopens_existing_database_and_keeps_events() {
        let dir = std::env::temp_dir().join(format!(
            "ir_usage_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ledger.db");
        {
            let conn = Connection::open(&path).unwrap();
            init(&conn).unwrap();
            record(&conn, "app_started", "", 1).unwrap();
        }
        {
            let conn = Connection::open(&path).unwrap();
            init(&conn).unwrap();
            assert_eq!(query(&conn, "", None, 20, 0).unwrap().total, 1);
        }
        std::fs::remove_dir_all(&dir).ok();
    }
}
