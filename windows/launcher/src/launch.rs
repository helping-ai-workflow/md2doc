//! Opening a file: `runtime\node.exe app\bin\md2doc.js --edit <file>`, or
//! (v3.25.0, the right-click 「用 md2doc 轉成 PDF」) `--pdf <file> --out <same
//! folder>\<name>.pdf`, with the child's output going straight into the
//! launch's log file. Dialog text is zh-TW; log lines stay English.
use crate::paths::AppLayout;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::time::{Duration, Instant};

/// How long the launcher waits for md2doc's first `/edit/` URL. md2doc prints
/// it as soon as the editor server listens (before any rendering), which takes
/// well under a second warm; 20 s leaves room for a cold first launch right
/// after unzipping, when antivirus scans node.exe and every module it loads,
/// while still turning a hung child into an error dialog instead of nothing.
pub const URL_TIMEOUT: Duration = Duration::from_secs(20);
/// The same wait for a file inside WSL (v3.22.0): md2doc checks the file
/// before it listens, and when the distro is not running that first access
/// starts it, which adds seconds (more on a cold WSL 2 VM) on top of the cold
/// node start above.
pub const URL_TIMEOUT_WSL: Duration = Duration::from_secs(60);
/// How often the log file and the child are polled while waiting.
pub const URL_TICK: Duration = Duration::from_millis(100);

/// The wait for the editor URL, by where the file lives.
pub fn url_timeout(wsl: bool) -> Duration {
    if wsl { URL_TIMEOUT_WSL } else { URL_TIMEOUT }
}

/// The log line for a file inside WSL (v1 refused these with a dialog).
pub const WSL_NOTE: &str = "file is inside WSL: opened through its \\\\wsl path; the first access may start the distro";

/// The file's name, split on both separators by hand so the rule is the same on every host.
fn file_name(full: &str) -> &str {
    full.rsplit(['\\', '/']).next().unwrap_or(full)
}

pub fn failure_message(file: &OsStr, log: &Path) -> String {
    let full = file.to_string_lossy();
    format!("md2doc 無法開啟 {}。詳細資訊在 {}。", file_name(&full), log.display())
}

pub fn pdf_failure_message(file: &OsStr, log: &Path) -> String {
    let full = file.to_string_lossy();
    format!("md2doc 無法把 {} 轉成 PDF。詳細資訊在 {}。", file_name(&full), log.display())
}

pub fn no_location_message(e: &dyn std::fmt::Display) -> String {
    format!("md2doc 找不到自己的位置：{e}")
}

pub fn no_log_message(e: &dyn std::fmt::Display) -> String {
    format!("md2doc 無法建立記錄檔：{e}")
}

/// What one launch does with its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Double-click / 「用 md2doc 開啟」: the editor.
    Edit,
    /// 「用 md2doc 轉成 PDF」: a PDF beside the file, then exit.
    Pdf,
}

/// The PDF written beside `file`: its extension (the part after the last dot
/// of the name, if any) replaced by `.pdf`. Split by hand on both separators,
/// so a dot in a folder name is never taken for the extension on any host.
pub fn pdf_path(file: &OsStr) -> OsString {
    let full = file.to_string_lossy();
    let name = file_name(&full);
    let dir = &full[..full.len() - name.len()];
    let stem = match name.rfind('.') {
        Some(i) if i > 0 => &name[..i],
        _ => name,
    };
    OsString::from(format!("{dir}{stem}.pdf"))
}

/// Edit: `[script, "--edit", file]`, plus `"--no-open"` when asked.
/// Pdf: `[script, "--pdf", file, "--out", pdf_path(file)]` (an explicit file,
/// so md2doc never opens a viewer). The file is passed through untouched as
/// one argument; std quotes it for the child.
pub fn child_args(layout: &AppLayout, file: &OsStr, mode: Mode, no_open: bool) -> Vec<OsString> {
    let script = layout.script.clone().into_os_string();
    match mode {
        Mode::Edit => {
            let mut v = vec![script, OsString::from("--edit"), file.to_os_string()];
            if no_open {
                v.push(OsString::from("--no-open"));
            }
            v
        }
        Mode::Pdf => vec![script, OsString::from("--pdf"), file.to_os_string(), OsString::from("--out"), pdf_path(file)],
    }
}

/// v3.36.0 batch 2: what a resume note (lib/editor/update-install.js
/// writeResume) gives the launcher: the old port and the files. The token and
/// the places stay in the note, which node reads (MD2DOC_RESUME) and removes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumeNote {
    pub port: u16,
    pub files: Vec<OsString>,
}

pub fn read_resume_note(text: &str) -> Option<ResumeNote> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let port = u16::try_from(v.get("port")?.as_u64()?).ok().filter(|p| *p > 0)?;
    let files: Vec<OsString> = v.get("files")?.as_array()?.iter().filter_map(|f| f.as_str().map(OsString::from)).collect();
    (!files.is_empty()).then_some(ResumeNote { port, files })
}

/// `[script, "--edit", files…, "--port", P, "--no-open"]`: node opens a new
/// tab itself only when the old one cannot be reused (lib/editor/cli.js).
pub fn resume_args(layout: &AppLayout, note: &ResumeNote) -> Vec<OsString> {
    let mut v = vec![layout.script.clone().into_os_string(), OsString::from("--edit")];
    v.extend(note.files.iter().cloned());
    v.push(OsString::from("--port"));
    v.push(OsString::from(note.port.to_string()));
    v.push(OsString::from("--no-open"));
    v
}

/// The first line that is md2doc's editor URL.
pub fn find_url(log_text: &str) -> Option<String> {
    log_text
        .lines()
        .map(str::trim_end)
        .find(|l| l.starts_with("http://127.0.0.1:") && l.contains("/edit/"))
        .map(str::to_string)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Url(String),
    Exited(Option<i32>),
    TimedOut,
}

impl Outcome {
    pub fn exit_code(&self) -> i32 {
        match self {
            Outcome::Url(_) => 0,
            Outcome::Exited(_) => 3,
            Outcome::TimedOut => 4,
        }
    }
}

fn read_url(log: &Path) -> Option<String> {
    std::fs::read(log).ok().and_then(|b| find_url(&String::from_utf8_lossy(&b)))
}

/// Polls `log` for the URL. `poll_exit` returns None while the child runs and
/// `Some(code)` once it has exited. A URL written just before an exit still
/// counts: the log is read once more after the exit is seen.
pub fn wait_for_url(
    log: &Path,
    mut poll_exit: impl FnMut() -> Option<Option<i32>>,
    timeout: Duration,
    tick: Duration,
) -> Outcome {
    let start = Instant::now();
    loop {
        if let Some(u) = read_url(log) {
            return Outcome::Url(u);
        }
        if let Some(code) = poll_exit() {
            return match read_url(log) {
                Some(u) => Outcome::Url(u),
                None => Outcome::Exited(code),
            };
        }
        if start.elapsed() >= timeout {
            return Outcome::TimedOut;
        }
        std::thread::sleep(tick);
    }
}

/// An env switch is on only when it is exactly `1`.
pub fn env_flag_value(v: Option<&str>) -> bool {
    v == Some("1")
}

#[cfg(windows)]
pub fn env_flag(name: &str) -> bool {
    env_flag_value(std::env::var(name).ok().as_deref())
}

#[cfg(windows)]
pub use self::win::{run_files, run_resume};

#[cfg(windows)]
mod win {
    use super::*;
    use crate::{edge, logs, paths, registry};
    use std::fs::{File, OpenOptions};
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, DETACHED_PROCESS};

    struct Log {
        path: PathBuf,
        file: File,
    }

    impl Log {
        fn line(&mut self, msg: &str) {
            let _ = writeln!(self.file, "[launcher] {msg}");
        }
    }

    fn writable(dir: &Path) -> bool {
        if std::fs::create_dir_all(dir).is_err() {
            return false;
        }
        let probe = dir.join(format!(".write-test-{}", std::process::id()));
        let ok = File::create(&probe).is_ok();
        let _ = std::fs::remove_file(&probe);
        ok
    }

    fn open_log(exe: &Path, index: usize) -> std::io::Result<Log> {
        let exe_dir = exe.parent().unwrap_or(Path::new("."));
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let dir = logs::choose_log_dir(exe_dir, local.as_deref(), writable);
        std::fs::create_dir_all(&dir)?;
        if index == 0 {
            let _ = logs::prune(&dir, logs::KEEP, logs::MAX_BYTES);
        }
        let mut name = logs::log_file_name(chrono::Local::now().naive_local(), std::process::id());
        if index > 0 {
            // Several files in one launch (a hand-typed command line; Explorer
            // starts one process per file): one log per child.
            name = name.replace(".log", &format!("-{}.log", index + 1));
        }
        let path = dir.join(name);
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        Ok(Log { path, file })
    }

    /// The dialog, or with `MD2DOC_LAUNCHER_NO_DIALOG=1` only the log line.
    fn tell(log: &mut Log, msg: &str) {
        log.line(msg);
        if !env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
            crate::dialog::error(msg);
        }
    }

    fn self_heal(log: &mut Log, exe: &Path) {
        let root = registry::RegRoot::from_env();
        let current = registry::read_command(&root);
        let pdf_verb = registry::read_pdf_verb(&root);
        if registry::needs_heal(current.as_deref(), pdf_verb.as_deref(), exe) {
            // Paths and verbs only: a user who unregistered or picked another app keeps that choice (#97).
            match registry::heal(&root, exe) {
                Ok(()) => log.line(&format!("self-heal: registration rewritten for {}", exe.display())),
                Err(e) => log.line(&format!("self-heal failed: {e}")),
            }
        }
    }

    /// Opens (Edit) or converts (Pdf) every file; the exit code is the worst of their outcomes.
    pub fn run_files(files: &[OsString], mode: Mode) -> i32 {
        let exe = match std::env::current_exe() {
            Ok(e) => e,
            Err(e) => {
                if !env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
                    crate::dialog::error(&no_location_message(&e));
                }
                return 1;
            }
        };
        files.iter().enumerate().map(|(i, f)| run_file(&exe, f, i, mode)).max().unwrap_or(0)
    }

    /// The log, self-heal, the child's command line and environment, and the spawn.
    fn start(exe: &Path, file: &OsStr, index: usize, mode: Mode) -> Result<(Log, Child, OsString, bool), i32> {
        let mut log = match open_log(exe, index) {
            Ok(l) => l,
            Err(e) => {
                if !env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
                    crate::dialog::error(&no_log_message(&e));
                }
                return Err(1);
            }
        };
        log.line(&format!("md2doc launcher {}", crate::VERSION));
        log.line(&format!("exe: {}", exe.display()));
        log.line(&format!("file: {}", file.to_string_lossy()));
        log.line(&format!("mode: {}", if mode == Mode::Pdf { "pdf" } else { "edit" }));
        if index == 0 {
            self_heal(&mut log, exe);
        }
        let wsl = paths::is_wsl_path(&file.to_string_lossy());
        if wsl {
            log.line(WSL_NOTE);
        }
        let file_arg = paths::normalize_file_arg(file);
        let file = file_arg.as_os_str();

        let layout = AppLayout::from_exe(exe);
        let args = child_args(&layout, file, mode, env_flag("MD2DOC_LAUNCHER_NO_OPEN"));
        let mut cmd = Command::new(&layout.node);
        cmd.args(&args).creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS).stdin(Stdio::null());
        // v3.33.0: tells the edit server it runs from the zip (its 「有新版本」
        // check, lib/editor/cli.js), and where to look for `no-update-check`.
        cmd.env("MD2DOC_PORTABLE", &layout.root);
        match edge::locate() {
            Some(p) => {
                log.line(&format!("browser for draw.io / PDF: {}", p.display()));
                cmd.env("PUPPETEER_EXECUTABLE_PATH", p);
            }
            None => log.line("browser for draw.io / PDF: Microsoft Edge not found; draw.io diagrams and PDF will not render"),
        }
        let quoted: Vec<String> = args.iter().map(|a| format!("\"{}\"", a.to_string_lossy())).collect();
        log.line(&format!("child: \"{}\" {}", layout.node.display(), quoted.join(" ")));

        let spawned = (|| {
            let out = log.file.try_clone()?;
            let err = log.file.try_clone()?;
            cmd.stdout(out).stderr(err).spawn()
        })();
        match spawned {
            Ok(c) => {
                log.line(&format!("child pid: {}", c.id()));
                Ok((log, c, file.to_os_string(), wsl))
            }
            Err(e) => {
                log.line(&format!("could not start node: {e}"));
                let msg = match mode {
                    Mode::Edit => failure_message(file, &log.path),
                    Mode::Pdf => pdf_failure_message(file, &log.path),
                };
                tell(&mut log, &msg);
                Err(Outcome::Exited(None).exit_code())
            }
        }
    }

    /// `--resume-session <note>` (batch 2): one session of an update round,
    /// started again on its old port; node finds its token and places in the
    /// note. A failure is said like a failed open.
    pub fn run_resume(note_path: &Path) -> i32 {
        let exe = match std::env::current_exe() {
            Ok(e) => e,
            Err(_) => return 1,
        };
        let mut log = match open_log(&exe, 0) {
            Ok(l) => l,
            Err(_) => return 1,
        };
        log.line(&format!("md2doc launcher {} (resume after an update)", crate::VERSION));
        let Some(note) = std::fs::read_to_string(note_path).ok().and_then(|t| read_resume_note(&t)) else {
            log.line(&format!("unreadable resume note: {}", note_path.display()));
            return 1;
        };
        let first = note.files[0].clone();
        let wsl = note.files.iter().any(|f| paths::is_wsl_path(&f.to_string_lossy()));
        let layout = AppLayout::from_exe(&exe);
        let args = resume_args(&layout, &note);
        let mut cmd = Command::new(&layout.node);
        cmd.args(&args).creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS).stdin(Stdio::null());
        cmd.env("MD2DOC_PORTABLE", &layout.root);
        cmd.env("MD2DOC_RESUME", note_path);
        if let Some(p) = edge::locate() {
            cmd.env("PUPPETEER_EXECUTABLE_PATH", p);
        }
        log.line(&format!("resume on port {} with {} file(s)", note.port, note.files.len()));
        let spawned = (|| {
            let out = log.file.try_clone()?;
            let err = log.file.try_clone()?;
            cmd.stdout(out).stderr(err).spawn()
        })();
        let mut child = match spawned {
            Ok(c) => c,
            Err(e) => {
                log.line(&format!("could not start node: {e}"));
                let msg = failure_message(&first, &log.path);
                tell(&mut log, &msg);
                return Outcome::Exited(None).exit_code();
            }
        };
        let outcome = wait_for_url(
            &log.path,
            || match child.try_wait() {
                Ok(Some(status)) => Some(status.code()),
                Ok(None) => None,
                Err(_) => Some(None),
            },
            url_timeout(wsl),
            URL_TICK,
        );
        match &outcome {
            Outcome::Url(u) => log.line(&format!("editor at {u}")),
            _ => {
                log.line("md2doc did not come back after the update");
                let msg = failure_message(&first, &log.path);
                tell(&mut log, &msg);
            }
        }
        outcome.exit_code()
    }

    fn run_file(exe: &Path, file: &OsStr, index: usize, mode: Mode) -> i32 {
        let (mut log, mut child, file, wsl) = match start(exe, file, index, mode) {
            Ok(s) => s,
            Err(code) => return code,
        };
        let file = file.as_os_str();
        if mode == Mode::Pdf {
            // No timeout: a long document with many diagrams takes as long as it takes,
            // and the child always ends (md2doc exits after its one render).
            let code = child.wait().ok().and_then(|s| s.code());
            let out = PathBuf::from(pdf_path(file));
            if code == Some(0) && out.is_file() {
                log.line(&format!("pdf written: {}", out.display()));
                return 0;
            }
            log.line(&format!("md2doc --pdf failed (exit code {code:?}, pdf exists: {})", out.is_file()));
            let msg = pdf_failure_message(file, &log.path);
            tell(&mut log, &msg);
            return Outcome::Exited(code).exit_code();
        }

        let outcome = wait_for_url(
            &log.path,
            || match child.try_wait() {
                Ok(Some(status)) => Some(status.code()),
                Ok(None) => None,
                Err(_) => Some(None),
            },
            url_timeout(wsl),
            URL_TICK,
        );
        match &outcome {
            Outcome::Url(u) => log.line(&format!("editor at {u}")),
            Outcome::Exited(code) => {
                log.line(&format!("md2doc exited before printing its URL (exit code {code:?})"));
                let msg = failure_message(file, &log.path);
                tell(&mut log, &msg);
            }
            Outcome::TimedOut => {
                log.line(&format!("no editor URL within {} s", url_timeout(wsl).as_secs()));
                let msg = failure_message(file, &log.path);
                tell(&mut log, &msg);
            }
        }
        outcome.exit_code()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppLayout;
    use std::ffi::{OsStr, OsString};
    use std::path::Path;
    use std::time::Duration;

    fn layout() -> AppLayout {
        AppLayout::from_exe(Path::new(r"C:/x/md2doc/md2doc.exe"))
    }

    #[test]
    fn child_args_shape() {
        let l = layout();
        let f = OsStr::new(r"C:\docs\a.md");
        assert_eq!(child_args(&l, f, Mode::Edit, false),
            vec![l.script.clone().into_os_string(), OsString::from("--edit"), f.to_os_string()]);
        assert_eq!(child_args(&l, f, Mode::Edit, true),
            vec![l.script.clone().into_os_string(), OsString::from("--edit"), f.to_os_string(), OsString::from("--no-open")]);
        // --no-open means nothing to a PDF: an explicit --out file never opens a viewer.
        for no_open in [false, true] {
            assert_eq!(child_args(&l, f, Mode::Pdf, no_open), vec![
                l.script.clone().into_os_string(), OsString::from("--pdf"), f.to_os_string(),
                OsString::from("--out"), OsString::from(r"C:\docs\a.pdf"),
            ]);
        }
    }

    #[test]
    fn resume_notes() {
        let n = read_resume_note(r#"{"port":53111,"token":"x","files":["C:\\d\\a.md","C:\\d\\b.md"],"resume":{}}"#).unwrap();
        assert_eq!(n, ResumeNote { port: 53111, files: vec![OsString::from(r"C:\d\a.md"), OsString::from(r"C:\d\b.md")] });
        assert_eq!(read_resume_note(r#"{"port":0,"files":["a"]}"#), None);
        assert_eq!(read_resume_note(r#"{"port":70000,"files":["a"]}"#), None);
        assert_eq!(read_resume_note(r#"{"port":1,"files":[]}"#), None);
        assert_eq!(read_resume_note("nope"), None);
        let l = layout();
        assert_eq!(resume_args(&l, &n), vec![
            l.script.clone().into_os_string(), OsString::from("--edit"), OsString::from(r"C:\d\a.md"), OsString::from(r"C:\d\b.md"),
            OsString::from("--port"), OsString::from("53111"), OsString::from("--no-open"),
        ]);
    }

    #[test]
    fn child_args_keep_awkward_path() {
        let l = layout();
        let f = OsStr::new(r"C:\文件 & 100%\a ^b!.md");
        assert_eq!(child_args(&l, f, Mode::Edit, false)[2], f);
        assert_eq!(child_args(&l, f, Mode::Pdf, false)[2], f);
        assert_eq!(child_args(&l, f, Mode::Pdf, false)[4], OsStr::new(r"C:\文件 & 100%\a ^b!.pdf"));
    }

    #[test]
    fn pdf_beside_the_file() {
        let p = |s: &str| pdf_path(OsStr::new(s)).into_string().unwrap();
        assert_eq!(p(r"C:\docs\spec.md"), r"C:\docs\spec.pdf");
        assert_eq!(p(r"C:\docs\spec.markdown"), r"C:\docs\spec.pdf");
        assert_eq!(p(r"C:\docs\v1.2 notes.md"), r"C:\docs\v1.2 notes.pdf");
        // A dot in a folder name is not the extension.
        assert_eq!(p(r"C:\my.docs\README"), r"C:\my.docs\README.pdf");
        assert_eq!(p(r"C:\docs\.md"), r"C:\docs\.md.pdf");
        // WSL, after normalize_file_arg; forward slashes too.
        assert_eq!(p(r"\\wsl.localhost\Ubuntu\home\u\a.md"), r"\\wsl.localhost\Ubuntu\home\u\a.pdf");
        assert_eq!(p("/home/u/a.md"), "/home/u/a.pdf");
        assert_eq!(p("a.md"), "a.pdf");
    }

    #[test]
    fn find_url_picks_edit_url() {
        assert_eq!(find_url("noise\nhttp://127.0.0.1:53111/edit/0\n").as_deref(), Some("http://127.0.0.1:53111/edit/0"));
        assert_eq!(find_url("http://127.0.0.1:53111/edit/0\r\n").as_deref(), Some("http://127.0.0.1:53111/edit/0"));
        assert_eq!(find_url("md2doc: interrupted\n"), None);
        assert_eq!(find_url("see http://127.0.0.1:1/edit/0\n"), None);
        assert_eq!(find_url("http://127.0.0.1:1/api/x\n"), None);
    }

    fn scratch_file(tag: &str) -> std::path::PathBuf {
        let d = crate::logs::tests::scratch(tag);
        let f = d.join("md2doc-20261208-090000-1.log");
        std::fs::write(&f, "launcher: starting\n").unwrap();
        f
    }

    #[test]
    fn wait_returns_url() {
        let f = scratch_file("wait-url");
        let mut ticks = 0;
        let out = wait_for_url(&f, || {
            ticks += 1;
            if ticks == 2 {
                use std::io::Write;
                let mut h = std::fs::OpenOptions::new().append(true).open(&f).unwrap();
                h.write_all(b"http://127.0.0.1:53111/edit/0\n").unwrap();
            }
            None
        }, Duration::from_secs(5), Duration::from_millis(1));
        assert_eq!(out, Outcome::Url("http://127.0.0.1:53111/edit/0".into()));
    }

    #[test]
    fn wait_reports_early_exit() {
        let f = scratch_file("wait-exit");
        let out = wait_for_url(&f, || Some(Some(1)), Duration::from_secs(5), Duration::from_millis(1));
        assert_eq!(out, Outcome::Exited(Some(1)));
    }

    #[test]
    fn wait_prefers_url_written_just_before_exit() {
        let f = scratch_file("wait-exit-url");
        let mut first = true;
        let out = wait_for_url(&f, || {
            if first {
                first = false;
                std::fs::write(&f, "http://127.0.0.1:2/edit/0\n").unwrap();
            }
            Some(Some(0))
        }, Duration::from_secs(5), Duration::from_millis(1));
        assert_eq!(out, Outcome::Url("http://127.0.0.1:2/edit/0".into()));
    }

    #[test]
    fn wait_times_out() {
        let f = scratch_file("wait-timeout");
        let out = wait_for_url(&f, || None, Duration::from_millis(50), Duration::from_millis(5));
        assert_eq!(out, Outcome::TimedOut);
    }

    #[test]
    fn exit_codes() {
        assert_eq!(Outcome::Url("u".into()).exit_code(), 0);
        assert_eq!(Outcome::Exited(Some(1)).exit_code(), 3);
        assert_eq!(Outcome::Exited(None).exit_code(), 3);
        assert_eq!(Outcome::TimedOut.exit_code(), 4);
    }

    #[test]
    fn messages() {
        // A log line: logs stay English.
        assert_eq!(WSL_NOTE,
            r"file is inside WSL: opened through its \\wsl path; the first access may start the distro");
        // Dialogs are zh-TW.
        assert_eq!(failure_message(OsStr::new(r"C:\docs\My notes.md"), Path::new(r"C:\x\md2doc\logs\md2doc-1.log")),
            r"md2doc 無法開啟 My notes.md。詳細資訊在 C:\x\md2doc\logs\md2doc-1.log。");
        assert_eq!(pdf_failure_message(OsStr::new(r"C:\docs\My notes.md"), Path::new(r"C:\x\md2doc\logs\md2doc-1.log")),
            r"md2doc 無法把 My notes.md 轉成 PDF。詳細資訊在 C:\x\md2doc\logs\md2doc-1.log。");
        let e = std::io::Error::other("拒絕存取。");
        assert_eq!(no_location_message(&e), "md2doc 找不到自己的位置：拒絕存取。");
        assert_eq!(no_log_message(&e), "md2doc 無法建立記錄檔：拒絕存取。");
    }

    #[test]
    fn wsl_files_wait_longer() {
        assert_eq!(url_timeout(false), Duration::from_secs(20));
        assert_eq!(url_timeout(true), Duration::from_secs(60));
    }

    #[test]
    fn env_flag_is_exactly_one() {
        assert!(env_flag_value(Some("1")));
        assert!(!env_flag_value(Some("0")));
        assert!(!env_flag_value(Some("")));
        assert!(!env_flag_value(None));
    }
}
