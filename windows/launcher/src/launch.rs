//! Opening a file: `runtime\node.exe app\bin\md2doc.js --edit <file>`, with
//! the child's output going straight into the launch's log file.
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

pub fn failure_message(file: &OsStr, log: &Path) -> String {
    // Split on both separators by hand so the rule is the same on every host.
    let full = file.to_string_lossy();
    let name = full.rsplit(['\\', '/']).next().unwrap_or(&full);
    format!("md2doc couldn't open {name}. Details are in {}.", log.display())
}

/// `[script, "--edit", file]`, plus `"--no-open"` when asked. The file is
/// passed through untouched as one argument; std quotes it for the child.
pub fn child_args(layout: &AppLayout, file: &OsStr, no_open: bool) -> Vec<OsString> {
    let mut v = vec![layout.script.clone().into_os_string(), OsString::from("--edit"), file.to_os_string()];
    if no_open {
        v.push(OsString::from("--no-open"));
    }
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
pub use self::win::run_files;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::{edge, logs, paths, registry};
    use std::fs::{File, OpenOptions};
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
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
        if registry::needs_heal(current.as_deref(), exe) {
            // Paths only: a user who unregistered or picked another app keeps that choice (#97).
            match registry::heal(&root, exe) {
                Ok(()) => log.line(&format!("self-heal: registration moved to {}", exe.display())),
                Err(e) => log.line(&format!("self-heal failed: {e}")),
            }
        }
    }

    /// Opens every file; the exit code is the worst of their outcomes.
    pub fn run_files(files: &[OsString]) -> i32 {
        let exe = match std::env::current_exe() {
            Ok(e) => e,
            Err(e) => {
                crate::dialog::error(&format!("md2doc couldn't find its own location: {e}"));
                return 1;
            }
        };
        files.iter().enumerate().map(|(i, f)| run_file(&exe, f, i)).max().unwrap_or(0)
    }

    fn run_file(exe: &Path, file: &OsStr, index: usize) -> i32 {
        let mut log = match open_log(exe, index) {
            Ok(l) => l,
            Err(e) => {
                if !env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
                    crate::dialog::error(&format!("md2doc couldn't create its log file: {e}"));
                }
                return 1;
            }
        };
        log.line(&format!("md2doc launcher {}", crate::VERSION));
        log.line(&format!("exe: {}", exe.display()));
        log.line(&format!("file: {}", file.to_string_lossy()));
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
        let args = child_args(&layout, file, env_flag("MD2DOC_LAUNCHER_NO_OPEN"));
        let mut cmd = Command::new(&layout.node);
        cmd.args(&args).creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS).stdin(Stdio::null());
        match edge::locate() {
            Some(p) => {
                log.line(&format!("browser for draw.io / PDF: {}", p.display()));
                cmd.env("PUPPETEER_EXECUTABLE_PATH", p);
            }
            None => log.line("browser for draw.io / PDF: Microsoft Edge not found; draw.io diagrams will not render"),
        }
        let quoted: Vec<String> = args.iter().map(|a| format!("\"{}\"", a.to_string_lossy())).collect();
        log.line(&format!("child: \"{}\" {}", layout.node.display(), quoted.join(" ")));

        let spawned = (|| {
            let out = log.file.try_clone()?;
            let err = log.file.try_clone()?;
            cmd.stdout(out).stderr(err).spawn()
        })();
        let mut child = match spawned {
            Ok(c) => c,
            Err(e) => {
                log.line(&format!("could not start node: {e}"));
                let msg = failure_message(file, &log.path);
                tell(&mut log, &msg);
                return Outcome::Exited(None).exit_code();
            }
        };
        log.line(&format!("child pid: {}", child.id()));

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
        assert_eq!(child_args(&l, f, false),
            vec![l.script.clone().into_os_string(), OsString::from("--edit"), f.to_os_string()]);
        assert_eq!(child_args(&l, f, true),
            vec![l.script.clone().into_os_string(), OsString::from("--edit"), f.to_os_string(), OsString::from("--no-open")]);
    }

    #[test]
    fn child_args_keep_awkward_path() {
        let l = layout();
        let f = OsStr::new(r"C:\文件 & 100%\a ^b!.md");
        assert_eq!(child_args(&l, f, false)[2], f);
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
        assert_eq!(WSL_NOTE,
            r"file is inside WSL: opened through its \\wsl path; the first access may start the distro");
        assert_eq!(failure_message(OsStr::new(r"C:\docs\My notes.md"), Path::new(r"C:\x\md2doc\logs\md2doc-1.log")),
            r"md2doc couldn't open My notes.md. Details are in C:\x\md2doc\logs\md2doc-1.log.");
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
