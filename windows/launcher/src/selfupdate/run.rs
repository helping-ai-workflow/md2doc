//! The launcher's update entry points (Windows only):
//!
//! - `md2doc.exe --update-download`: the edit page's 「更新到 X.Y.Z」 (through
//!   POST /api/update/start) and the status dialog's. Downloads, checks and
//!   stages the newest release; progress in `_update\progress.json`.
//! - `md2doc.exe --update-apply [--wait-pid N] [--] <file>…`: the edit page's
//!   「儲存並更新」. Waits for md2doc to stop running from this folder, swaps,
//!   asks the new version for `--version`, then opens the files again (with
//!   the new version, or the old one when it was put back).
//! - `at_launch`: every double-click first puts back a swap cut short, and
//!   swaps a staged update when nothing runs from the folder (option B's
//!   「下次打開時換」).
//!
//! A `test-update` build (windows.yml only, windows/update-smoke.js) reads
//! MD2DOC_UPDATE_API, MD2DOC_UPDATE_TEST_PUBKEY, MD2DOC_UPDATE_TEST_CURRENT,
//! MD2DOC_UPDATE_TEST_FREE, MD2DOC_UPDATE_TEST_BUSY_MS and the forced failures
//! (flow::Hooks); a release build has none of them.

use super::flow::{self, Applied, Downloaded, Env, Hooks};
use super::release::{self, Policy};
use super::state::{self, Paths};
use super::swap;
use super::win;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long an apply waits for md2doc to stop running from the folder.
pub const BUSY_WAIT: Duration = Duration::from_secs(60);

fn busy_wait() -> Duration {
    #[cfg(feature = "test-update")]
    if let Some(ms) = test_var("MD2DOC_UPDATE_TEST_BUSY_MS").and_then(|v| v.parse().ok()) {
        return Duration::from_millis(ms);
    }
    BUSY_WAIT
}

#[cfg(feature = "test-update")]
fn test_var(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.is_empty())
}

pub fn current_version() -> String {
    #[cfg(feature = "test-update")]
    if let Some(v) = test_var("MD2DOC_UPDATE_TEST_CURRENT") {
        return v;
    }
    crate::VERSION.to_string()
}

fn api_base() -> String {
    #[cfg(feature = "test-update")]
    if let Some(v) = test_var("MD2DOC_UPDATE_API") {
        return v;
    }
    release::API_BASE.to_string()
}

fn policy() -> Policy {
    Policy { allow_loopback_http: cfg!(feature = "test-update") }
}

fn public_key() -> Option<[u8; 32]> {
    #[cfg(feature = "test-update")]
    if let Some(v) = test_var("MD2DOC_UPDATE_TEST_PUBKEY") {
        return release::unhex(&v)?.try_into().ok();
    }
    release::release_key()
}

fn hooks() -> Hooks {
    #[cfg(feature = "test-update")]
    {
        Hooks {
            crash_after: test_var("MD2DOC_UPDATE_TEST_CRASH_AFTER").and_then(|v| v.parse().ok()),
            drop_file: test_var("MD2DOC_UPDATE_TEST_DROP"),
            new_fails: test_var("MD2DOC_UPDATE_TEST_NEW_FAILS").as_deref() == Some("1"),
        }
    }
    #[cfg(not(feature = "test-update"))]
    Hooks::default()
}

fn free(dir: &Path) -> Option<u64> {
    #[cfg(feature = "test-update")]
    if let Some(v) = test_var("MD2DOC_UPDATE_TEST_FREE") {
        return v.parse().ok();
    }
    win::free_bytes(dir)
}

pub fn env_for(root: &Path) -> Env<'static> {
    let var = |k: &str| std::env::var(k).ok();
    Env {
        paths: Paths::new(root),
        current: current_version(),
        api_base: api_base(),
        policy: policy(),
        public_key: public_key(),
        config_dir: crate::update::config_dir(var),
        free_bytes: &free,
        hooks: hooks(),
    }
}

/// Whether 「更新到 X.Y.Z」 may install here: not switched off, and the folder takes writes.
pub fn can_install(root: &Path) -> bool {
    let var = |k: &str| std::env::var(k).ok();
    !crate::update::auto_install_off(var, root) && state::writable(root)
}

/// `_update\update.log`: one English line per step, beside the progress.
/// Started afresh past 1 MB, so years of updates never grow it without end.
pub fn log(p: &Paths, line: &str) {
    let _ = std::fs::create_dir_all(&p.dir);
    let file = p.dir.join("update.log");
    if std::fs::metadata(&file).map(|m| m.len() > 1 << 20).unwrap_or(false) {
        let _ = std::fs::remove_file(&file);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{} [{}] {line}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), std::process::id());
    }
}

fn root_of(exe: &Path) -> PathBuf {
    exe.parent().map(Path::to_path_buf).unwrap_or_default()
}

/// After a failed apply, what progress.json says (the OS error, the file).
fn log_detail(p: &Paths, out: &Applied) {
    if matches!(out, Applied::Failed(_)) {
        log(p, &format!("detail: {}", std::fs::read_to_string(p.progress()).unwrap_or_default()));
    }
}

/// `--update-download`: exit 0 when staged (or nothing newer), 1 otherwise.
pub fn download_mode(exe: &Path) -> i32 {
    let root = root_of(exe);
    let env = env_for(&root);
    let p = env.paths.clone();
    if !can_install(&root) {
        log(&p, "download refused: auto-install is off or the folder is read-only");
        let f = if state::writable(&root) { state::Fail::NotSigned } else { state::Fail::Unwritable };
        state::write_progress(&p, &state::Progress::new("", &env.current, state::Phase::Error).failed(f, "auto-install unavailable"));
        return 1;
    }
    let Some(_lock) = win::try_lock(&p.dir) else {
        log(&p, "another update is running");
        return 0;
    };
    log(&p, &format!("download: md2doc {} at {}", env.current, root.display()));
    let mut net = match win::WinNet::new() {
        Ok(n) => n,
        Err(e) => {
            log(&p, &e);
            state::write_progress(&p, &state::Progress::new("", &env.current, state::Phase::Error).failed(state::Fail::Network, e));
            return 1;
        }
    };
    let cancel_file = p.cancel();
    let out = flow::download(&env, &mut net, &|| cancel_file.exists());
    let _ = std::fs::remove_file(p.cancel());
    log(&p, &format!("download: {out:?}"));
    match out {
        Downloaded::Ready(_) | Downloaded::UpToDate | Downloaded::Canceled => 0,
        Downloaded::Failed(_) => {
            log(&p, &format!("detail: {}", std::fs::read_to_string(p.progress()).unwrap_or_default()));
            1
        }
    }
}

/// Starts md2doc.exe in `root` with these files (the new version after an
/// install); with no files only when `dialog` (a double-click on md2doc.exe).
pub fn reopen(root: &Path, files: &[OsString], dialog: bool) {
    if files.is_empty() && !dialog {
        return;
    }
    let mut cmd = std::process::Command::new(win::root_exe(root));
    if !files.is_empty() {
        cmd.arg("--").args(files);
    }
    let _ = cmd.spawn();
}

/// `--update-apply`.
pub fn apply_mode(exe: &Path, files: &[OsString]) -> i32 {
    let root = root_of(exe);
    let env = env_for(&root);
    let p = env.paths.clone();
    let Some(lock) = win::try_lock(&p.dir) else {
        log(&p, "apply: another update is running");
        reopen(&root, files, false);
        return 1;
    };
    log(&p, &format!("apply: from {}", env.current));
    let out = flow::apply(&env, &|| win::running_from(&root), busy_wait(), &win::verify_new);
    log(&p, &format!("apply: {out:?}"));
    log_detail(&p, &out);
    drop(lock);
    reopen(&root, files, false);
    if matches!(out, Applied::Installed(_)) { 0 } else { 1 }
}

/// The resume notes a plan lists (lib/editor/update-install.js writePlan).
pub fn plan_sessions(text: &str) -> Vec<PathBuf> {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| v.get("sessions").and_then(|s| s.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|x| x.as_str().map(PathBuf::from))
        .collect()
}

/// `--update-apply --resume-plan <plan>` (batch 2): the swap, then every
/// session of the round started again by the folder's md2doc.exe (the new
/// version, or the old one when it was put back), each from its note.
pub fn apply_plan_mode(exe: &Path, plan: &Path) -> i32 {
    let root = root_of(exe);
    let env = env_for(&root);
    let p = env.paths.clone();
    let notes = plan_sessions(&std::fs::read_to_string(plan).unwrap_or_default());
    let _ = std::fs::remove_file(plan);
    let out = match win::try_lock(&p.dir) {
        Some(lock) => {
            log(&p, &format!("apply (plan of {} session(s)): from {}", notes.len(), env.current));
            let out = flow::apply(&env, &|| win::running_from(&root), busy_wait(), &win::verify_new);
            log(&p, &format!("apply: {out:?}"));
            drop(lock);
            Some(out)
        }
        None => {
            log(&p, "apply: another update is running");
            None
        }
    };
    for note in &notes {
        let _ = std::process::Command::new(win::root_exe(&root)).arg("--resume-session").arg(note).spawn();
    }
    if matches!(out, Some(Applied::Installed(_))) { 0 } else { 1 }
}

/// What the double-click found before opening anything.
pub enum AtLaunch {
    /// Nothing to do (or an install the new exe now opens: the caller exits).
    Continue,
    /// The new version was installed and started with the same files; this
    /// (old) process just exits.
    Handed,
    /// A swap cut short was put back: say so once, then open as usual.
    RolledBack { from: String },
}

pub fn at_launch(exe: &Path, files: &[OsString]) -> AtLaunch {
    let root = root_of(exe);
    let p = Paths::new(&root);
    if !p.dir.exists() && !p.old().exists() {
        return AtLaunch::Continue;
    }
    let Some(lock) = win::try_lock(&p.dir) else { return AtLaunch::Continue };
    let env = env_for(&root);
    match swap::recover(&p) {
        swap::Recovered::RolledBack(j) => {
            log(&p, &format!("launch: a swap to {} was cut short and has been put back", j.to));
            state::patch_settings(
                env.config_dir.as_deref(),
                &state::settings_patch_failed(&j.to, &j.from, state::Fail::Interrupted, state::now_ms()),
            );
            state::write_progress(&p, &state::Progress::new(&j.to, &j.from, state::Phase::Ready));
            return AtLaunch::RolledBack { from: j.from };
        }
        swap::Recovered::Stuck(j) => {
            log(&p, &format!("launch: could not yet put back the swap to {}", j.to));
            return AtLaunch::Continue;
        }
        swap::Recovered::Nothing => {}
    }
    if state::read_ready(&p).is_none() || !can_install(&root) || win::running_from(&root) > 0 {
        return AtLaunch::Continue;
    }
    log(&p, "launch: swapping the staged update before opening");
    let out = flow::apply(&env, &|| win::running_from(&root), Duration::ZERO, &win::verify_new);
    log(&p, &format!("launch: {out:?}"));
    log_detail(&p, &out);
    drop(lock);
    match out {
        Applied::Installed(_) => {
            reopen(&root, files, files.is_empty());
            AtLaunch::Handed
        }
        _ => AtLaunch::Continue,
    }
}
