//! 批量文件夹遍历（F14）：递归扫描辐射图 + 逐张解析 + 进度上报。
//!
//! 文档风险 #5：解析放 spawn_blocking 线程执行，避免卡死 Webview。

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;

use crate::diagnosis;
use crate::error::AppResult;
use crate::settings::Thresholds;
use crate::thermal::{load_rad_image_from_bytes, position_from_meta, read_position_from_bytes};

/// 批量结果条目
#[derive(Debug, Serialize, Clone)]
pub struct BatchItem {
    pub path: String,
    pub file_name: String,
    pub max: f64,
    pub min: f64,
    pub delta_t: f64,
    /// 缺陷等级 0~3
    pub level: u8,
    pub error: Option<String>,
    /// 拍摄位置（离线地图打点用；无 GPS 或坐标无效时为 null）
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub datetime: Option<String>,
}

/// 同文件夹照片条目（供分析页上一张/下一张切换）
#[derive(Debug, Serialize, Clone)]
pub struct FolderImage {
    pub path: String,
    pub file_name: String,
}

/// 批量汇总
#[derive(Debug, Serialize)]
pub struct BatchSummary {
    /// 扫描到的候选 JPG 总数（含被忽略项）
    pub total: usize,
    /// 成功解析的红外原图数量
    pub ok: usize,
    /// 因无法解析出辐射数据而被忽略的非红外照片数量
    pub skipped: usize,
    pub items: Vec<BatchItem>,
}

/// 扫描文件夹下的辐射图（jpg/jpeg），recursive 时递归子目录
pub fn scan_folder(dir: &Path, recursive: bool) -> AppResult<Vec<PathBuf>> {
    if !dir.is_dir() {
        return Err(format!("不是有效文件夹：{}", dir.display()));
    }
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = std::fs::read_dir(&current).map_err(|e| format!("读取目录失败：{e}"))?;
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if recursive {
                    stack.push(p);
                }
            } else if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                let ext = ext.to_lowercase();
                if ext == "jpg" || ext == "jpeg" {
                    out.push(p);
                }
            }
        }
    }
    out.sort();
    Ok(out)
}

/// 列出指定照片所在文件夹内的全部 JPG/JPEG（不递归子文件夹）。
/// sort: "name" 按文件名升序（默认）；"mtime" 按修改时间从旧到新，时间相同按文件名升序。
pub fn list_folder_images(file_path: &str, sort: &str) -> AppResult<Vec<FolderImage>> {
    let p = Path::new(file_path);
    let dir = p
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let files = scan_folder(dir, false)?;
    let mut images: Vec<FolderImage> = files
        .into_iter()
        .map(|path| FolderImage {
            file_name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: path.to_string_lossy().into_owned(),
        })
        .collect();
    if sort == "mtime" {
        // 先一次性读取修改时间再排序，避免比较器内重复访问磁盘；
        // 读取失败（文件并发被删等）按 UNIX_EPOCH 处理，不中断整个列表。
        let mut keyed: Vec<(SystemTime, FolderImage)> = images
            .into_iter()
            .map(|img| {
                let modified = std::fs::metadata(&img.path)
                    .and_then(|m| m.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                (modified, img)
            })
            .collect();
        keyed.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.file_name.cmp(&b.1.file_name)));
        images = keyed.into_iter().map(|(_, img)| img).collect();
    }
    Ok(images)
}

/// 进度事件步长：约 1% 一次（最多约 200 次），小目录至少每张一次
pub fn progress_stride(total: usize) -> usize {
    (total / 200).max(1)
}

/// 解析单张并按阈值定级（失败时返回带 error 的条目）
///
/// 文件只读取一次：同一份字节用于热数据解析与定位信息兜底，避免批量场景重复磁盘 IO。
pub fn parse_one(path: &Path, thresholds: &Thresholds) -> BatchItem {
    let mut item = BatchItem {
        path: path.to_string_lossy().to_string(),
        file_name: path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        max: 0.0,
        min: 0.0,
        delta_t: 0.0,
        level: 0,
        error: None,
        lat: None,
        lon: None,
        datetime: None,
    };
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) => {
            item.error = Some(format!("读取文件失败：{e}"));
            return item;
        }
    };
    match load_rad_image_from_bytes(&item.path, &bytes, None) {
        Ok(img) => {
            // 定位信息优先复用已解析的 meta（不再重复扫描 EXIF / XMP）；
            // meta 坐标无效时回退字节解析，保留「EXIF 占位坐标 + XMP 有效坐标」场景
            let pos = position_from_meta(&img.meta)
                .or_else(|| read_position_from_bytes(&bytes));
            if let Some(pos) = pos {
                item.lat = Some(pos.lat);
                item.lon = Some(pos.lon);
                item.datetime = pos.datetime;
            }
            // 极值复用 load 阶段已算好的范围，避免再遍历一遍温度矩阵
            let max = img.meta.temp_max;
            let min = img.meta.temp_min;
            const PLAUSIBLE_MIN_TEMP: f64 = -80.0;
            const PLAUSIBLE_MAX_TEMP: f64 = 650.0;
            if !max.is_finite() || !min.is_finite() {
                item.error = Some("图像内无有效温度数据".to_string());
                return item;
            }
            // 合理量程校验：避免异常/非热数据（如误含大段 APP3 的普通照片）被当作辐射图
            if min < PLAUSIBLE_MIN_TEMP || max > PLAUSIBLE_MAX_TEMP {
                item.error = Some("温度超出合理量程，可能不是红外辐射原图".to_string());
                return item;
            }
            let stats = crate::roi::RoiStats {
                max,
                min,
                avg: (max + min) / 2.0,
                delta_t: max - min,
                count: img.temps.len(),
            };
            let verdict = diagnosis::verdict(&stats, thresholds);
            item.max = max;
            item.min = min;
            item.delta_t = max - min;
            item.level = verdict.level;
            item
        }
        Err(e) => {
            // 定位信息独立于温度解析：普通预览图 / 损坏文件解析失败时仍可打点
            if let Some(pos) = read_position_from_bytes(&bytes) {
                item.lat = Some(pos.lat);
                item.lon = Some(pos.lon);
                item.datetime = pos.datetime;
            }
            item.error = Some(e);
            item
        }
    }
}

/// 顺序解析候选 JPG，跳过无法解析出辐射数据的非红外照片。
/// `on_progress(done, &item)` 在每个候选处理完后调用（被忽略项也会回调，便于进度条走满）。
/// 返回（成功条目, 被忽略数量）。
pub fn parse_radiometric<F: FnMut(usize, &BatchItem)>(
    files: &[PathBuf],
    thresholds: &Thresholds,
    mut on_progress: F,
) -> (Vec<BatchItem>, usize) {
    let mut items = Vec::new();
    let mut skipped = 0usize;
    for (i, path) in files.iter().enumerate() {
        let item = parse_one(path, thresholds);
        on_progress(i + 1, &item);
        if item.error.is_none() {
            items.push(item);
        } else {
            skipped += 1;
        }
    }
    (items, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每轮独占的临时目录：cargo test 默认并行，并发跑两次或上次残留
    /// 都不能让固定目录名污染断言。
    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ir_test_{}_{}_{}",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("创建测试目录");
        dir
    }

    /// 将文件修改时间设置为 UNIX_EPOCH 之后的指定秒数
    fn set_mtime(path: &Path, secs: u64) {
        let t = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(t)
            .unwrap();
    }

    #[test]
    fn list_folder_images_sorts_by_name_and_mtime() {
        let dir = scratch("folder_sort");
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let a = dir.join("a.jpg");
        let b = dir.join("b.JPG");
        let c = dir.join("c.jpg");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        std::fs::write(&c, b"x").unwrap();
        std::fs::write(dir.join("d.png"), b"x").unwrap();
        std::fs::write(sub.join("e.jpg"), b"x").unwrap();
        set_mtime(&a, 3000);
        set_mtime(&b, 1000);
        set_mtime(&c, 2000);

        let path = a.to_str().unwrap();
        let names = |items: Vec<FolderImage>| -> Vec<String> {
            assert!(items
                .iter()
                .all(|it| Path::new(&it.path).is_file()));
            items.into_iter().map(|it| it.file_name).collect()
        };

        assert_eq!(
            names(list_folder_images(path, "name").unwrap()),
            vec!["a.jpg", "b.JPG", "c.jpg"],
            "名称排序：非递归、大小写扩展名均包含、排除 png"
        );
        assert_eq!(
            names(list_folder_images(path, "mtime").unwrap()),
            vec!["b.JPG", "c.jpg", "a.jpg"],
            "修改时间排序：旧 → 新"
        );
        assert_eq!(
            names(list_folder_images(path, "bogus").unwrap()),
            vec!["a.jpg", "b.JPG", "c.jpg"],
            "未知排序值回退文件名顺序"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_folder_images_errors_for_missing_folder() {
        let dir = scratch("folder_missing");
        let missing = dir.join("not_exist").join("a.jpg");
        assert!(list_folder_images(missing.to_str().unwrap(), "name").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn scan_finds_jpg_only() {
        let dir = scratch("batch_scan");
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(dir.join("a.jpg"), b"x").unwrap();
        std::fs::write(dir.join("b.JPG"), b"x").unwrap();
        std::fs::write(dir.join("c.png"), b"x").unwrap();
        std::fs::write(sub.join("d.jpeg"), b"x").unwrap();
        let flat = scan_folder(&dir, false).unwrap();
        assert_eq!(flat.len(), 2);
        let deep = scan_folder(&dir, true).unwrap();
        assert_eq!(deep.len(), 3);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parse_one_reports_error_for_non_rad() {
        let dir = scratch("batch_parse");
        let p = dir.join("fake.jpg");
        std::fs::write(&p, b"not a jpeg").unwrap();
        let item = parse_one(&p, &Thresholds::default());
        assert!(item.error.is_some());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parse_one_keeps_gps_when_temperature_parse_fails() {
        let dir = scratch("batch_gps");
        let p = dir.join("xmp_only.jpg");
        let mut bytes = b"\xff\xd8not-a-rjpeg".to_vec();
        bytes.extend_from_slice(
            br#"<x:xmpmeta drone-dji:GpsLatitude="+31.25" drone-dji:GpsLongitude="+121.5" xmp:CreateDate="2026-08-04T23:46:34">"#,
        );
        std::fs::write(&p, &bytes).unwrap();

        let item = parse_one(&p, &Thresholds::default());
        assert!(item.error.is_some(), "非辐射图应标记为解析失败");
        assert_eq!(item.lat, Some(31.25));
        assert_eq!(item.lon, Some(121.5));
        assert_eq!(item.datetime.as_deref(), Some("2026-08-04T23:46:34"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parse_radiometric_skips_non_rad() {
        let dir = scratch("batch_filter");
        std::fs::write(dir.join("fake.jpg"), b"not a jpeg").unwrap();
        let files = scan_folder(&dir, false).unwrap();
        let (items, skipped) = parse_radiometric(&files, &Thresholds::default(), |_, _| {});
        assert!(items.is_empty(), "非红外照片不应进入结果");
        assert_eq!(skipped, 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// 构造仅含 APP3 段的伪 JPEG：总 payload 字节数可指定，段内用固定字节填充
    fn fake_app3_jpeg(payload_sizes: &[usize], fill: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0xFF, 0xD8];
        for &size in payload_sizes {
            let len = (size + 2) as u16;
            bytes.extend_from_slice(&[0xFF, 0xE3]);
            bytes.extend_from_slice(&len.to_be_bytes());
            for i in 0..size {
                bytes.push(fill[i % fill.len()]);
            }
        }
        bytes.extend_from_slice(&[0xFF, 0xD9]);
        bytes
    }

    #[test]
    fn parse_radiometric_skips_jpeg_with_large_app3() {
        let dir = scratch("batch_large_app3");
        let bytes = fake_app3_jpeg(&[65532; 11], &[0x55]);
        std::fs::write(dir.join("fake.jpg"), &bytes).unwrap();
        let files = scan_folder(&dir, false).unwrap();
        let (items, skipped) = parse_radiometric(&files, &Thresholds::default(), |_, _| {});
        assert!(items.is_empty(), "带大段 APP3 的非红外 JPG 不应进入结果");
        assert_eq!(skipped, 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parse_one_rejects_implausible_temperature() {
        let dir = scratch("batch_bad_temp");
        let p = dir.join("garbage.jpg");
        // APP3 总长恰好 640*512*2（10*65532 + 40 = 655360），每像素 u16 = 8000（约 -82℃）
        let mut sizes = vec![65532usize; 10];
        sizes.push(40);
        let bytes = fake_app3_jpeg(&sizes, &[0x40, 0x1F]);
        std::fs::write(&p, &bytes).unwrap();
        let item = parse_one(&p, &Thresholds::default());
        assert!(item.error.is_some(), "异常温度应判为非辐射图");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parse_one_without_gps_leaves_null_coords() {
        let dir = scratch("batch_no_gps");
        let p = dir.join("fake.jpg");
        std::fs::write(&p, b"not a jpeg").unwrap();
        let item = parse_one(&p, &Thresholds::default());
        assert!(item.error.is_some());
        assert_eq!(item.lat, None);
        assert_eq!(item.lon, None);
        assert_eq!(item.datetime, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn progress_stride_caps_event_count() {
        assert_eq!(progress_stride(0), 1);
        assert_eq!(progress_stride(10), 1);
        assert_eq!(progress_stride(199), 1);
        assert_eq!(progress_stride(200), 1);
        assert_eq!(progress_stride(5000), 25);
    }
}
