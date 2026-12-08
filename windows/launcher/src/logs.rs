//! One log file per launch, `md2doc-<YYYYMMDD-HHMMSS>-<pid>.log`, with retention.
use std::path::{Path, PathBuf};

/// Keep at most this many launch logs …
pub const KEEP: usize = 20;
/// … and at most this many bytes of them in total.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;

pub fn log_file_name(now: chrono::NaiveDateTime, pid: u32) -> String {
    format!("md2doc-{}-{pid}.log", now.format("%Y%m%d-%H%M%S"))
}

/// `<exe dir>\logs` when it is writable, else `%LOCALAPPDATA%\md2doc\logs`
/// (an app folder under `Program Files` or on a read-only share). When neither
/// is writable the exe-side path is returned and opening the log fails there.
pub fn choose_log_dir(
    exe_dir: &Path,
    local_appdata: Option<&Path>,
    writable: impl Fn(&Path) -> bool,
) -> PathBuf {
    let beside = exe_dir.join("logs");
    if writable(&beside) {
        return beside;
    }
    if let Some(la) = local_appdata {
        let fallback = la.join("md2doc").join("logs");
        if writable(&fallback) {
            return fallback;
        }
    }
    beside
}

fn is_launch_log(name: &str) -> bool {
    name.starts_with("md2doc-") && name.ends_with(".log")
}

/// Deletes the oldest `md2doc-*.log` files in `dir` until at most `keep`
/// remain and they total at most `max_bytes`. The name's timestamp makes name
/// order chronological. Other files are never touched. A missing `dir` is not
/// an error, and a file that cannot be deleted (another session still writing
/// it) is skipped: pruning is best effort and must never stop a launch.
pub fn prune(dir: &Path, keep: usize, max_bytes: u64) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut logs: Vec<(String, u64)> = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if !is_launch_log(&name) {
            continue;
        }
        let meta = entry.metadata()?;
        if meta.is_file() {
            logs.push((name, meta.len()));
        }
    }
    logs.sort();
    let (mut kept, mut total) = (0usize, 0u64);
    for (name, len) in logs.iter().rev() {
        if kept < keep && total + len <= max_bytes {
            kept += 1;
            total += len;
        } else {
            let _ = std::fs::remove_file(dir.join(name));
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use chrono::NaiveDate;
    use std::path::{Path, PathBuf};

    fn dt(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> chrono::NaiveDateTime {
        NaiveDate::from_ymd_opt(y, mo, d).unwrap().and_hms_opt(h, mi, s).unwrap()
    }
    fn p(s: &str) -> &Path {
        Path::new(s)
    }

    /// A fresh, empty directory under the system temp dir (no tempfile crate).
    pub(crate) fn scratch(tag: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let d = std::env::temp_dir().join(format!(
            "md2doc-launcher-test-{}-{}-{}",
            tag,
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        v.sort();
        v
    }

    fn make(dir: &Path, name: &str, len: u64) {
        std::fs::File::create(dir.join(name)).unwrap().set_len(len).unwrap();
    }

    #[test]
    fn log_name_format() {
        assert_eq!(log_file_name(dt(2026, 12, 8, 9, 5, 3), 4242), "md2doc-20261208-090503-4242.log");
    }

    #[test]
    fn log_dir_prefers_exe_dir() {
        assert_eq!(choose_log_dir(p("/app"), Some(p("/la")), |_| true), p("/app/logs"));
    }

    #[test]
    fn log_dir_falls_back_when_unwritable() {
        assert_eq!(
            choose_log_dir(p("/app"), Some(p("/la")), |d| !d.starts_with("/app")),
            p("/la/md2doc/logs")
        );
    }

    #[test]
    fn log_dir_without_any_writable_dir_stays_beside_exe() {
        assert_eq!(choose_log_dir(p("/app"), None, |_| false), p("/app/logs"));
    }

    #[test]
    fn prune_keeps_newest_20() {
        let d = scratch("keep");
        let all: Vec<String> = (0..25).map(|i| format!("md2doc-20261208-0900{i:02}-1.log")).collect();
        for n in &all {
            make(&d, n, 10);
        }
        prune(&d, KEEP, MAX_BYTES).unwrap();
        assert_eq!(names(&d), all[5..].to_vec());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn prune_caps_total_bytes() {
        let d = scratch("bytes");
        for i in 0..5 {
            make(&d, &format!("md2doc-20261208-09000{i}-1.log"), 2 * 1024 * 1024);
        }
        prune(&d, KEEP, MAX_BYTES).unwrap();
        assert_eq!(
            names(&d),
            vec!["md2doc-20261208-090003-1.log".to_string(), "md2doc-20261208-090004-1.log".to_string()]
        );
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn prune_ignores_foreign_files() {
        let d = scratch("foreign");
        make(&d, "notes.txt", 6 * 1024 * 1024);
        make(&d, "md2doc-notes.txt", 10);
        for i in 0..22 {
            make(&d, &format!("md2doc-20261208-0900{i:02}-1.log"), 10);
        }
        prune(&d, KEEP, MAX_BYTES).unwrap();
        let left = names(&d);
        assert!(left.contains(&"notes.txt".to_string()));
        assert!(left.contains(&"md2doc-notes.txt".to_string()));
        assert_eq!(left.iter().filter(|n| n.ends_with(".log")).count(), 20);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn prune_missing_dir_is_ok() {
        let d = scratch("missing").join("nope");
        prune(&d, KEEP, MAX_BYTES).unwrap();
    }
}
