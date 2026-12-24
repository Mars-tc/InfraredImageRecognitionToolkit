//! Tauri 命令层（IPC）。
//!
//! 约定：
//! - 元数据 / 小结果走 JSON（serde）；
//! - 温度矩阵走 base64 字符串（Tauri 1 无二进制 Response，base64 比 JSON 数组更小更快）；
//! - 所有命令返回 Result<T, String>，错误信息面向用户可读。

use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{Manager, State};

use crate::batch::{self, BatchSummary};
use crate::db::{self, LedgerInput, LedgerRecord};
use crate::diagnosis::{self, Verdict};
use crate::error::AppResult;
use crate::export::{self, RoiOverlay};
use crate::roi::{self, RoiShape};
use crate::settings::Thresholds;
use crate::thermal::{self, ImageMeta, LoadedImage};
use crate::usage::{self, UsagePage, UsageSummary};

/// 应用全局状态：当前加载的辐射图片会话 + 缺陷阈值 + 台账数据库
pub struct AppState {
    pub image: Mutex<Option<LoadedImage>>,
    pub thresholds: Mutex<Thresholds>,
    /// thresholds.json 落盘路径（setup 时注入）
    pub thresholds_path: Mutex<Option<std::path::PathBuf>>,
    /// SQLite 连接（懒加载初始化）
    pub db: Mutex<Option<Connection>>,
    /// ledger.db 落盘路径（setup 时注入）
    pub db_path: Mutex<Option<std::path::PathBuf>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            image: Mutex::new(None),
            thresholds: Mutex::new(Thresholds::default()),
            thresholds_path: Mutex::new(None),
            db: Mutex::new(None),
            db_path: Mutex::new(None),
        }
    }
}

impl AppState {
    /// 获取（或初始化）台账数据库连接
    pub fn with_db<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.db.lock().unwrap();
        if guard.is_none() {
            let path = self
                .db_path
                .lock()
                .unwrap()
                .clone()
                .ok_or_else(|| "数据库路径未初始化".to_string())?;
            *guard = Some(db::open(&path)?);
        }
        f(guard.as_ref().unwrap())
    }
}

/// 业务成功后的使用记录一律尽力写入：日志失败不能反向影响主业务。
pub fn record_usage(state: &AppState, event_type: &str, detail: &str, quantity: i64) {
    let _ = state.with_db(|conn| usage::record(conn, event_type, detail, quantity).map(|_| ()));
}

/// 只提取文件名作为日志摘要，避免把完整内网路径写入使用记录。
fn path_file_name(path: &str) -> String {
    std::path::Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// F1：加载辐射原图（FLIR / 大疆 R-JPEG）
#[tauri::command]
pub fn load_image(
    path: String,
    distance: Option<f64>,
    state: State<'_, AppState>,
) -> AppResult<ImageMeta> {
    let img = thermal::load_rad_image(&path, distance)?;
    let meta = img.meta.clone();
    *state.image.lock().unwrap() = Some(img);
    record_usage(&state, "image_import", &path_file_name(&path), 1);
    Ok(meta)
}

/// 列出指定照片所在文件夹内的全部 JPG/JPEG（不递归；sort: name / mtime）
#[tauri::command]
pub fn list_folder_images(
    path: String,
    sort: Option<String>,
) -> AppResult<Vec<batch::FolderImage>> {
    batch::list_folder_images(&path, sort.as_deref().unwrap_or("name"))
}

/// F2：获取温度矩阵（base64 编码的 f32 小端字节流，长度 w×h×4）
#[tauri::command]
pub fn get_temps(state: State<'_, AppState>) -> AppResult<String> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    let mut bytes = Vec::with_capacity(img.temps.len() * 4);
    for t in &img.temps {
        bytes.extend_from_slice(&t.to_le_bytes());
    }
    Ok(crate::utils::to_base64(&bytes))
}

/// 当前图片尺寸（前端分配 Float32Array 用）
#[tauri::command]
pub fn get_dimensions(state: State<'_, AppState>) -> AppResult<(usize, usize)> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    Ok((img.width, img.height))
}

/// F7：修改发射率，重算温度矩阵，返回新元数据
#[tauri::command]
pub fn set_emissivity(value: f64, state: State<'_, AppState>) -> AppResult<ImageMeta> {
    let mut guard = state.image.lock().unwrap();
    let img = guard.as_mut().ok_or_else(|| "尚未加载图片".to_string())?;
    img.recompute_with_emissivity(value)?;
    Ok(img.meta.clone())
}

/// 修改测量距离，重算温度矩阵，返回新元数据
#[tauri::command]
pub fn set_distance(value: f64, state: State<'_, AppState>) -> AppResult<ImageMeta> {
    if !(0.1..=10000.0).contains(&value) {
        return Err("距离应在 0.1 ~ 10000 米之间".to_string());
    }
    let mut guard = state.image.lock().unwrap();
    let img = guard.as_mut().ok_or_else(|| "尚未加载图片".to_string())?;
    img.recompute_with_distance(value)?;
    Ok(img.meta.clone())
}

/// F5/F10：ROI 统计 + 极值坐标 + F12 阈值定级
#[derive(Serialize)]
pub struct RoiStatsReply {
    #[serde(flatten)]
    pub stats: roi::RoiStats,
    pub verdict: Verdict,
    /// 最高温 / 最低温所在像素，供画布标注
    pub extrema: roi::Extrema,
    /// ROI 内温度分布（16 桶）
    pub histogram: roi::Histogram,
}

/// ROI 直方图分桶数（固定值，避免前端再传参）
const HISTOGRAM_BINS: usize = 16;

#[tauri::command]
pub fn roi_stats(shape: RoiShape, state: State<'_, AppState>) -> AppResult<RoiStatsReply> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    let result = roi::scan(&img.temps, img.width, img.height, Some(&shape))?;
    let verdict = {
        let t = state.thresholds.lock().unwrap();
        diagnosis::verdict(&result.stats, &t)
    };
    let histogram = roi::histogram(
        &img.temps,
        img.width,
        img.height,
        Some(&shape),
        HISTOGRAM_BINS,
    )?;
    Ok(RoiStatsReply {
        stats: result.stats,
        verdict,
        extrema: result.extrema,
        histogram,
    })
}

/// 线段 ROI 沿路径的温度剖面
#[tauri::command]
pub fn line_profile(shape: RoiShape, state: State<'_, AppState>) -> AppResult<Vec<f32>> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    roi::line_profile(&img.temps, img.width, img.height, &shape)
}

/// 整张图的最高温 / 最低温及其像素坐标（画布全图标注用）
#[tauri::command]
pub fn image_extrema(state: State<'_, AppState>) -> AppResult<roi::Extrema> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    roi::image_extrema(&img.temps, img.width, img.height)
}

/// F12：读取缺陷阈值
#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Thresholds {
    state.thresholds.lock().unwrap().clone()
}

/// F12：修改缺陷阈值（内存 + 落盘）
#[tauri::command]
pub fn set_settings(
    joint_temp: f64,
    delta_t: f64,
    phase_delta_t: f64,
    state: State<'_, AppState>,
) -> AppResult<Thresholds> {
    if !(0.0..=500.0).contains(&joint_temp) {
        return Err("接头温度阈值应在 0 ~ 500 ℃ 之间".to_string());
    }
    if !(0.0..=200.0).contains(&delta_t) || !(0.0..=200.0).contains(&phase_delta_t) {
        return Err("温差阈值应在 0 ~ 200 ℃ 之间".to_string());
    }
    let t = Thresholds {
        joint_temp,
        delta_t,
        phase_delta_t,
    };
    let path = state.thresholds_path.lock().unwrap().clone();
    if let Some(p) = path {
        crate::settings::save(&p, &t)?;
    }
    *state.thresholds.lock().unwrap() = t.clone();
    record_usage(&state, "settings_save", "缺陷阈值", 1);
    Ok(t)
}

/// F11：三相同部位 ΔT 比对（entries: [相别, 最高温]）
#[tauri::command]
pub fn phase_compare(
    entries: Vec<(String, f64)>,
    state: State<'_, AppState>,
) -> AppResult<Option<Verdict>> {
    let t = state.thresholds.lock().unwrap().clone();
    Ok(diagnosis::phase_compare(&entries, &t))
}

/// F14：批量解析文件夹（整批放阻塞线程 + 进度事件节流）
#[tauri::command]
pub async fn batch_parse(
    dir: String,
    recursive: bool,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<BatchSummary> {
    let thresholds = state.thresholds.lock().unwrap().clone();
    let db_path = state.db_path.lock().unwrap().clone();
    let dir_path = std::path::PathBuf::from(&dir);
    // 扫描 + 逐张解析整体放进阻塞线程，避免长任务占住 async 运行时
    tauri::async_runtime::spawn_blocking(move || -> AppResult<BatchSummary> {
        let files = batch::scan_folder(&dir_path, recursive)?;
        let total = files.len();
        if total == 0 {
            return Err("该文件夹下没有找到 JPG 辐射图".to_string());
        }
        // 非红外照片直接忽略，仅统计数量；进度约 1% 上报一次（最多约 200 次）
        let stride = batch::progress_stride(total);
        let (items, skipped) = batch::parse_radiometric(&files, &thresholds, |done, item| {
            if done != 1 && done != total && done % stride != 0 {
                return;
            }
            let _ = app.emit_all(
                "batch-progress",
                serde_json::json!({
                    "done": done,
                    "total": total,
                    "file": &item.file_name,
                    "error": &item.error,
                }),
            );
        });
        let summary = BatchSummary {
            total,
            ok: items.len(),
            skipped,
            items,
        };
        // 阻塞任务不持有 State；使用独立连接写入，避免跨线程借用 Tauri 状态。
        if let Some(path) = db_path {
            if let Ok(conn) = db::open(&path) {
                let detail = dir_path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "批量文件夹".to_string());
                let _ = usage::record(&conn, "batch_parse", &detail, summary.ok as i64);
            }
        }
        Ok(summary)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// F8：导出当前图片温度矩阵 CSV
#[tauri::command]
pub fn export_csv(path: String, state: State<'_, AppState>) -> AppResult<usize> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    let count = export::export_csv(&img.temps, img.width, img.height, std::path::Path::new(&path))?;
    drop(guard);
    record_usage(&state, "export_csv", &path_file_name(&path), 1);
    Ok(count)
}

/// F14：批量解析结果导出 CSV
#[tauri::command]
pub fn export_batch_csv(
    rows: Vec<export::BatchCsvRow>,
    path: String,
    state: State<'_, AppState>,
) -> AppResult<usize> {
    let count = export::export_batch_csv(&rows, std::path::Path::new(&path))?;
    record_usage(&state, "export_batch_csv", &path_file_name(&path), rows.len() as i64);
    Ok(count)
}

/// 离线地图点位弹窗：按路径生成红外原图缩略图（data URL）
#[tauri::command]
pub fn get_thumbnail(path: String) -> AppResult<String> {
    crate::thumbnail::make_thumbnail(&path, crate::thumbnail::DEFAULT_MAX_EDGE)
}

/// F8：导出当前图片带标注 PNG（伪彩 + ROI 矩形 + 温度标注）
#[tauri::command]
pub fn export_annotated(
    path: String,
    rois: Vec<RoiShape>,
    marks: Vec<export::TempMark>,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let guard = state.image.lock().unwrap();
    let img = guard.as_ref().ok_or_else(|| "尚未加载图片".to_string())?;
    // 只取矩形；多边形/线段以包围盒近似
    let overlays: Vec<RoiOverlay> = rois
        .iter()
        .filter_map(|shape| match shape {
            RoiShape::Rect { x, y, w, h } => Some(RoiOverlay {
                x: *x,
                y: *y,
                w: *w,
                h: *h,
                color: [0, 166, 80],
            }),
            RoiShape::Poly { points } | RoiShape::Line { points } => {
                if points.is_empty() {
                    return None;
                }
                let min_x = points.iter().map(|p| p.0).fold(f64::MAX, f64::min);
                let min_y = points.iter().map(|p| p.1).fold(f64::MAX, f64::min);
                let max_x = points.iter().map(|p| p.0).fold(f64::MIN, f64::max);
                let max_y = points.iter().map(|p| p.1).fold(f64::MIN, f64::max);
                Some(RoiOverlay {
                    x: min_x,
                    y: min_y,
                    w: max_x - min_x,
                    h: max_y - min_y,
                    color: [0, 166, 80],
                })
            }
        })
        .collect();
    export::export_annotated_png_with_marks(
        &img.temps,
        img.width,
        img.height,
        &overlays,
        &marks,
        std::path::Path::new(&path),
    )?;
    drop(guard);
    record_usage(&state, "export_annotated", &path_file_name(&path), 1);
    Ok(())
}

/// F15：新增台账记录
#[tauri::command]
pub fn ledger_add(input: LedgerInput, state: State<'_, AppState>) -> AppResult<i64> {
    let id = state.with_db(|conn| db::insert(conn, &input))?;
    record_usage(&state, "ledger_add", &input.tower_no, 1);
    Ok(id)
}

/// F15：批量新增台账记录（批量入库）
#[tauri::command]
pub fn ledger_add_many(inputs: Vec<LedgerInput>, state: State<'_, AppState>) -> AppResult<usize> {
    let count = state.with_db(|conn| db::insert_many(conn, &inputs))?;
    record_usage(&state, "ledger_add_many", "批量入库", count as i64);
    Ok(count)
}

/// F15：导出台账 CSV
#[tauri::command]
pub fn export_ledger_csv(path: String, state: State<'_, AppState>) -> AppResult<usize> {
    let records = state.with_db(|conn| db::query(conn, "", None, u32::MAX, 0))?;
    let count = crate::ledger_csv::export_ledger_csv(&records, std::path::Path::new(&path))?;
    record_usage(&state, "export_ledger_csv", &path_file_name(&path), count as i64);
    Ok(count)
}

/// F15：导入台账 CSV
#[tauri::command]
pub fn import_ledger_csv(path: String, state: State<'_, AppState>) -> AppResult<usize> {
    let inputs = crate::ledger_csv::import_ledger_csv(std::path::Path::new(&path))?;
    let count = state.with_db(|conn| db::insert_many(conn, &inputs))?;
    record_usage(&state, "ledger_import", &path_file_name(&path), count as i64);
    Ok(count)
}

/// F15：查询台账
#[tauri::command]
pub fn ledger_query(
    keyword: String,
    level: Option<u8>,
    limit: u32,
    offset: u32,
    state: State<'_, AppState>,
) -> AppResult<Vec<LedgerRecord>> {
    state.with_db(|conn| db::query(conn, &keyword, level, limit, offset))
}

/// F15：台账等级统计
#[tauri::command]
pub fn ledger_stats(state: State<'_, AppState>) -> AppResult<[i64; 4]> {
    state.with_db(|conn| db::count_by_level(conn))
}

/// F15：更新台账记录
#[tauri::command]
pub fn ledger_update(id: i64, input: LedgerInput, state: State<'_, AppState>) -> AppResult<usize> {
    let changed = state.with_db(|conn| db::update(conn, id, &input))?;
    if changed > 0 {
        record_usage(&state, "ledger_update", &input.tower_no, 1);
    }
    Ok(changed)
}

/// F15：删除台账记录
#[tauri::command]
pub fn ledger_delete(id: i64, state: State<'_, AppState>) -> AppResult<usize> {
    let changed = state.with_db(|conn| db::delete(conn, id))?;
    if changed > 0 {
        record_usage(&state, "ledger_delete", &format!("记录 #{id}"), 1);
    }
    Ok(changed)
}

/// F16：导出 Word 缺陷报告
#[tauri::command]
pub fn export_report(
    ids: Vec<i64>,
    path: String,
    inspector: String,
    date: String,
    org: String,
    with_images: bool,
    state: State<'_, AppState>,
) -> AppResult<String> {
    let records = state.with_db(|conn| db::get_by_ids(conn, &ids))?;
    crate::report::export_report(
        &records,
        std::path::Path::new(&path),
        &inspector,
        &date,
        &org,
        with_images,
    )?;
    record_usage(&state, "report_export", &path_file_name(&path), ids.len() as i64);
    Ok(path)
}

/// 记录界面上的关键动作（ROI、点测温、帮助等）；事件类型受后端白名单约束。
#[tauri::command]
pub fn usage_record(
    event_type: String,
    detail: Option<String>,
    quantity: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<i64> {
    state.with_db(|conn| {
        usage::record(
            conn,
            &event_type,
            detail.as_deref().unwrap_or(""),
            quantity.unwrap_or(1),
        )
    })
}

/// 读取使用概览与近 14 天趋势
#[tauri::command]
pub fn usage_summary(state: State<'_, AppState>) -> AppResult<UsageSummary> {
    state.with_db(usage::summary)
}

/// 分页查询使用日志；category/days 为空表示不筛选
#[tauri::command]
pub fn usage_query(
    category: String,
    days: Option<u32>,
    limit: u32,
    offset: u32,
    state: State<'_, AppState>,
) -> AppResult<UsagePage> {
    state.with_db(|conn| usage::query(conn, &category, days, limit, offset))
}

/// 清空使用日志（不影响巡检台账）
#[tauri::command]
pub fn usage_clear(state: State<'_, AppState>) -> AppResult<usize> {
    state.with_db(usage::clear)
}
