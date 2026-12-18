//! The files an update keeps in `<root>\_update\`, and what the edit page
//! reads from them (`progress.json`, through lib/editor/server.js's
//! `/api/update/status`). Every write is a whole-file replace through a
//! temporary name, so a reader never sees half a file.

use std::path::{Path, PathBuf};

pub const DIR: &str = "_update";
/// The old version's files during and right after a swap.
pub const OLD: &str = "_old";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    pub root: PathBuf,
    pub dir: PathBuf,
}

impl Paths {
    pub fn new(root: &Path) -> Paths {
        Paths { root: root.to_path_buf(), dir: root.join(DIR) }
    }
    pub fn part(&self) -> PathBuf {
        self.dir.join("download.part")
    }
    pub fn zip(&self) -> PathBuf {
        self.dir.join("release.zip")
    }
    pub fn stage(&self) -> PathBuf {
        self.dir.join("stage")
    }
    /// The unpacked `md2doc/` folder inside the stage.
    pub fn staged_root(&self) -> PathBuf {
        self.stage().join("md2doc")
    }
    pub fn ready(&self) -> PathBuf {
        self.dir.join("ready.json")
    }
    pub fn progress(&self) -> PathBuf {
        self.dir.join("progress.json")
    }
    pub fn cancel(&self) -> PathBuf {
        self.dir.join("cancel")
    }
    pub fn journal(&self) -> PathBuf {
        self.dir.join("journal.json")
    }
    pub fn old(&self) -> PathBuf {
        self.root.join(OLD)
    }
}

/// Where an update stands, as the edit page and the dialog read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Downloading,
    Verifying,
    Ready,
    Applying,
    Done,
    Error,
    Canceled,
}

impl Phase {
    pub fn as_str(self) -> &'static str {
        match self {
            Phase::Downloading => "downloading",
            Phase::Verifying => "verifying",
            Phase::Ready => "ready",
            Phase::Applying => "applying",
            Phase::Done => "done",
            Phase::Error => "error",
            Phase::Canceled => "canceled",
        }
    }
}

/// Why an update stopped. The page and the dialog each have one message per code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fail {
    /// No connection, a proxy that refused, a timeout, a non-200 answer.
    Network,
    /// The size or SHA-256 does not match what GitHub published.
    Digest,
    /// The signature does not match the release key (never retried by itself).
    Signature,
    /// The release has no signed zip yet, or this build carries no release key.
    NotSigned,
    /// The folder cannot be written (Program Files, a read-only share).
    Unwritable,
    /// Not enough free space.
    Disk,
    /// md2doc is still running from this folder.
    Busy,
    /// A file vanished or changed after unpacking (antivirus).
    Quarantine,
    /// The new version did not start; the old one is back.
    NewFails,
    /// A swap was cut short (power, a kill); the old version is back.
    Interrupted,
    /// The zip itself is broken (names, structure, CRC).
    BadZip,
    /// Something else on disk failed (a rename, a write).
    Io,
}

impl Fail {
    pub fn code(self) -> &'static str {
        match self {
            Fail::Network => "network",
            Fail::Digest => "digest",
            Fail::Signature => "signature",
            Fail::NotSigned => "not-signed",
            Fail::Unwritable => "unwritable",
            Fail::Disk => "disk",
            Fail::Busy => "busy",
            Fail::Quarantine => "quarantine",
            Fail::NewFails => "new-fails",
            Fail::Interrupted => "interrupted",
            Fail::BadZip => "bad-zip",
            Fail::Io => "io",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progress {
    pub version: String,
    pub from: String,
    pub phase: Phase,
    pub received: u64,
    pub total: u64,
    pub error: Option<Fail>,
    /// English detail for the log and the page's 「詳細資訊」 (a file name, the
    /// free space, an OS error); never shown as the message itself.
    pub detail: String,
    /// Bytes needed / free, for Fail::Disk's message.
    pub need: u64,
    pub free: u64,
    pub pid: u32,
}

impl Progress {
    pub fn new(version: &str, from: &str, phase: Phase) -> Progress {
        Progress {
            version: version.to_string(),
            from: from.to_string(),
            phase,
            received: 0,
            total: 0,
            error: None,
            detail: String::new(),
            need: 0,
            free: 0,
            pid: std::process::id(),
        }
    }

    pub fn failed(mut self, f: Fail, detail: impl Into<String>) -> Progress {
        self.phase = Phase::Error;
        self.error = Some(f);
        self.detail = detail.into();
        self
    }

    pub fn to_json(&self, now_ms: u64) -> String {
        serde_json::json!({
            "version": self.version,
            "from": self.from,
            "phase": self.phase.as_str(),
            "received": self.received,
            "total": self.total,
            "error": self.error.map(Fail::code),
            "detail": self.detail,
            "need": self.need,
            "free": self.free,
            "pid": self.pid,
            "at": now_ms,
        })
        .to_string()
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Replaces `path` with `text` through a temporary file beside it.
pub fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = path.with_extension(format!("tmp{}", std::process::id()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

pub fn write_progress(p: &Paths, prog: &Progress) {
    let _ = write_atomic(&p.progress(), &prog.to_json(now_ms()));
}

/// `ready.json`: the version unpacked and checked in the stage, waiting for a swap.
pub fn write_ready(p: &Paths, version: &str, from: &str) -> std::io::Result<()> {
    write_atomic(&p.ready(), &serde_json::json!({ "version": version, "from": from }).to_string())
}

pub fn read_ready(p: &Paths) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p.ready()).ok()?).ok()?;
    let ver = v.get("version")?.as_str()?.to_string();
    p.staged_root().join("md2doc.exe").is_file().then_some(ver)
}

/// Whether the folder takes a new file (and so a rename): the same probe the
/// launcher uses for logs\.
pub fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".md2doc-write-test-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// What settings.json's `update` object gets after an install, or after one
/// that was rolled back (the page shows each once).
pub fn settings_patch_installed(version: &str, from: &str, now: u64) -> serde_json::Value {
    serde_json::json!({ "installed": { "version": version, "from": from, "at": now }, "failed": null })
}

pub fn settings_patch_failed(version: &str, from: &str, code: Fail, now: u64) -> serde_json::Value {
    let mut v = serde_json::json!({ "failed": { "version": version, "from": from, "code": code.code(), "at": now } });
    // A version that does not start is not offered again (這一版不再提醒).
    if code == Fail::NewFails {
        v["skip"] = serde_json::Value::String(version.to_string());
    }
    v
}

/// Merges `patch` into settings.json's `update` object, keeping every other key.
pub fn merge_settings(text: Option<&str>, patch: &serde_json::Value) -> String {
    let mut all: serde_json::Value =
        text.and_then(|t| serde_json::from_str(t).ok()).filter(|v: &serde_json::Value| v.is_object()).unwrap_or(serde_json::json!({}));
    if !all.get("update").is_some_and(|u| u.is_object()) {
        all["update"] = serde_json::json!({});
    }
    if let (Some(u), Some(p)) = (all["update"].as_object_mut(), patch.as_object()) {
        for (k, v) in p {
            if v.is_null() {
                u.remove(k);
            } else {
                u.insert(k.clone(), v.clone());
            }
        }
    }
    let mut s = serde_json::to_string_pretty(&all).unwrap_or_else(|_| "{}".into());
    s.push('\n');
    s
}

pub fn patch_settings(config_dir: Option<&Path>, patch: &serde_json::Value) {
    let Some(dir) = config_dir else { return };
    let file = dir.join("settings.json");
    let old = std::fs::read_to_string(&file).ok();
    let _ = write_atomic(&file, &merge_settings(old.as_deref(), patch));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_json() {
        let mut p = Progress::new("3.36.0", "3.35.0", Phase::Downloading);
        p.received = 10;
        p.total = 20;
        let v: serde_json::Value = serde_json::from_str(&p.to_json(5)).unwrap();
        assert_eq!(v["phase"], "downloading");
        assert_eq!(v["error"], serde_json::Value::Null);
        assert_eq!((v["received"].as_u64(), v["total"].as_u64(), v["at"].as_u64()), (Some(10), Some(20), Some(5)));
        let f: serde_json::Value = serde_json::from_str(&p.failed(Fail::Quarantine, "runtime/node.exe").to_json(6)).unwrap();
        assert_eq!((f["phase"].as_str(), f["error"].as_str(), f["detail"].as_str()), (Some("error"), Some("quarantine"), Some("runtime/node.exe")));
    }

    #[test]
    fn settings_merge() {
        let before = r#"{"theme":"dark","update":{"latest":"3.36.0","skip":"3.34.0"}}"#;
        let after = merge_settings(Some(before), &settings_patch_installed("3.36.0", "3.35.0", 9));
        let v: serde_json::Value = serde_json::from_str(&after).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["update"]["latest"], "3.36.0");
        assert_eq!(v["update"]["installed"]["version"], "3.36.0");
        assert_eq!(v["update"]["installed"]["from"], "3.35.0");
        let failed = merge_settings(Some(&after), &settings_patch_failed("3.36.0", "3.35.0", Fail::NewFails, 10));
        let v: serde_json::Value = serde_json::from_str(&failed).unwrap();
        assert_eq!(v["update"]["failed"]["code"], "new-fails");
        assert_eq!(v["update"]["skip"], "3.36.0");
        let quiet = merge_settings(None, &settings_patch_failed("3.36.0", "3.35.0", Fail::Interrupted, 10));
        let v: serde_json::Value = serde_json::from_str(&quiet).unwrap();
        assert!(v["update"].get("skip").is_none(), "an interrupted swap may be tried again");
        assert!(merge_settings(Some("not json"), &serde_json::json!({"a":1})).contains("\"a\": 1"));
    }

    #[test]
    fn ready_needs_the_stage() {
        let root = std::env::temp_dir().join(format!("md2doc-ready-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let p = Paths::new(&root);
        write_ready(&p, "3.36.0", "3.35.0").unwrap();
        assert_eq!(read_ready(&p), None, "no staged md2doc.exe");
        std::fs::create_dir_all(p.staged_root()).unwrap();
        std::fs::write(p.staged_root().join("md2doc.exe"), b"MZ").unwrap();
        assert_eq!(read_ready(&p).as_deref(), Some("3.36.0"));
        assert!(writable(&root));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
