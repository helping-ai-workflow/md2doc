// GUI subsystem: no console window on a double-click. Test builds stay
// console programs so the harness's output reaches the CI log.
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

// Off Windows only the pure parts are built, for the unit tests.
#[cfg_attr(not(windows), allow(dead_code))]
mod assoc;
#[cfg_attr(not(windows), allow(dead_code))]
mod dialog;
#[cfg_attr(not(windows), allow(dead_code))]
mod edge;
mod icon;
#[cfg_attr(not(windows), allow(dead_code))]
mod launch;
#[cfg_attr(not(windows), allow(dead_code))]
mod logs;
#[cfg_attr(not(windows), allow(dead_code))]
mod paths;
#[cfg_attr(not(windows), allow(dead_code))]
mod registry;
#[cfg_attr(not(windows), allow(dead_code))]
mod selfupdate;
#[cfg_attr(not(windows), allow(dead_code))]
mod update;
mod update_dialog;

use std::ffi::OsString;
use std::path::PathBuf;

pub const VERSION: &str = env!("MD2DOC_VERSION");

/// What one launch does, decided from its arguments alone.
#[derive(Debug, PartialEq, Eq)]
enum Command {
    /// No arguments (the user double-clicked md2doc.exe): the status dialog.
    Dialog,
    /// Explorer's `"%1"`: open each file in md2doc's editor.
    Files(Vec<OsString>),
    /// The right-click 「用 md2doc 轉成 PDF」 (`--pdf "%1"`): a PDF beside each file.
    Pdf(Vec<OsString>),
    /// Hidden flags for CI and scripts; they never show a dialog.
    /// `--register` also writes the class default and never opens Settings (the
    /// user's choice there is the dialog's step); `--unregister` clears the default
    /// where it is md2doc.
    Register,
    Unregister,
    StatusJson(PathBuf),
    /// v3.36.0: download, check and stage the newest release (the edit page's
    /// 「更新到 X.Y.Z」 through POST /api/update/start).
    UpdateDownload,
    /// v3.36.0: swap the staged release in, then open these files again.
    UpdateApply(Vec<OsString>),
    /// v3.36.0 batch 2: swap, then start every session of the round again
    /// (each on its old port, from its resume note).
    UpdateApplyPlan(PathBuf),
    /// v3.36.0 batch 2: start one session from its resume note.
    ResumeSession(PathBuf),
    /// An unknown flag, or `--status-json` without its path.
    Usage,
}

fn parse_args(args: Vec<OsString>) -> Command {
    let mut it = args.into_iter();
    let Some(first) = it.next() else { return Command::Dialog };
    match first.to_str() {
        Some("--register") if it.len() == 0 => Command::Register,
        Some("--unregister") if it.len() == 0 => Command::Unregister,
        Some("--pdf") => {
            let mut files: Vec<OsString> = it.collect();
            if files.first().is_some_and(|f| f == "--") {
                files.remove(0);
            }
            if files.is_empty() { Command::Usage } else { Command::Pdf(files) }
        }
        Some("--update-download") if it.len() == 0 => Command::UpdateDownload,
        Some("--update-apply") if it.as_slice().first().is_some_and(|a| a == "--resume-plan") => {
            it.next();
            match (it.next(), it.next()) {
                (Some(p), None) => Command::UpdateApplyPlan(p.into()),
                _ => Command::Usage,
            }
        }
        Some("--resume-session") => match (it.next(), it.next()) {
            (Some(p), None) => Command::ResumeSession(p.into()),
            _ => Command::Usage,
        },
        Some("--update-apply") => {
            let mut files: Vec<OsString> = it.collect();
            if files.first().is_some_and(|f| f == "--") {
                files.remove(0);
            }
            Command::UpdateApply(files)
        }
        Some("--status-json") => match (it.next(), it.next()) {
            (Some(p), None) => Command::StatusJson(p.into()),
            _ => Command::Usage,
        },
        Some("--") => {
            let files: Vec<OsString> = it.collect();
            if files.is_empty() { Command::Dialog } else { Command::Files(files) }
        }
        Some(f) if f.starts_with("--") => Command::Usage,
        _ => Command::Files(std::iter::once(first).chain(it).collect()),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg_attr(not(windows), allow(dead_code))]
/// `--status-json`'s file: `{"version","registered","command","exe","isDefault","defaults"}`.
/// `isDefault` is `.md`'s answer; `defaults` names each extension's program (null: none).
fn status_json(version: &str, command: Option<&str>, exe: &str, defaults: &assoc::Defaults) -> String {
    let each: Vec<String> = defaults
        .iter()
        .map(|(ext, h)| {
            let who = match h {
                assoc::Handler::Md2doc => json_str(registry::APP_NAME),
                assoc::Handler::Other(name) => json_str(name),
                assoc::Handler::NoDefault => "null".to_string(),
            };
            format!("{}:{who}", json_str(ext))
        })
        .collect();
    format!(
        r#"{{"version":{},"registered":{},"command":{},"exe":{},"isDefault":{},"defaults":{{{}}}}}"#,
        json_str(version),
        command.is_some(),
        command.map_or("null".to_string(), json_str),
        json_str(exe),
        defaults.md_is_default(),
        each.join(",")
    )
}

fn main() {
    let cmd = parse_args(std::env::args_os().skip(1).collect());
    std::process::exit(run(cmd));
}

#[cfg(windows)]
fn run(cmd: Command) -> i32 {
    let exe = match std::env::current_exe() {
        Ok(e) => e,
        Err(_) => return 1,
    };
    let root = registry::RegRoot::from_env();
    match cmd {
        Command::Register => registry::register(&root, &exe).map_or(1, |_| 0),
        Command::Unregister => registry::unregister(&root).map_or(1, |_| 0),
        Command::StatusJson(path) => {
            let json = status_json(
                VERSION,
                registry::read_command(&root).as_deref(),
                &exe.display().to_string(),
                &assoc::read_defaults(&root),
            );
            std::fs::write(path, json).map_or(1, |_| 0)
        }
        Command::UpdateDownload => selfupdate::run::download_mode(&exe),
        Command::UpdateApply(files) => selfupdate::run::apply_mode(&exe, &files),
        Command::UpdateApplyPlan(plan) => selfupdate::run::apply_plan_mode(&exe, &plan),
        Command::ResumeSession(note) => launch::run_resume(&note),
        Command::Files(files) => {
            if !before_launch(&exe, &files) {
                return 0;
            }
            launch::run_files(&files, launch::Mode::Edit)
        }
        Command::Pdf(files) => launch::run_files(&files, launch::Mode::Pdf),
        Command::Dialog => {
            if !before_launch(&exe, &[]) {
                return 0;
            }
            // Development and CI never open a window (owner rule).
            if !launch::env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
                dialog::show_main(&root, &exe);
            }
            0
        }
        Command::Usage => 1,
    }
}

/// v3.36.0: a swap cut short is put back (and said once), and a staged update
/// is swapped in when nothing runs from the folder. False when the new
/// version took over this launch (it was started with the same files).
#[cfg(windows)]
fn before_launch(exe: &std::path::Path, files: &[OsString]) -> bool {
    match selfupdate::run::at_launch(exe, files) {
        selfupdate::run::AtLaunch::Continue => true,
        selfupdate::run::AtLaunch::Handed => false,
        selfupdate::run::AtLaunch::RolledBack { from } => {
            if !launch::env_flag("MD2DOC_LAUNCHER_NO_DIALOG") {
                dialog::notice(selfupdate::text::INTERRUPTED_TITLE, &selfupdate::text::interrupted_body(&from));
            }
            true
        }
    }
}

#[cfg(not(windows))]
fn run(_cmd: Command) -> i32 {
    eprintln!("md2doc's launcher runs on Windows only.");
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    fn os(v: &[&str]) -> Vec<OsString> {
        v.iter().map(OsString::from).collect()
    }

    #[test]
    fn parse_flags() {
        assert_eq!(parse_args(os(&["--register"])), Command::Register);
        assert_eq!(parse_args(os(&["--unregister"])), Command::Unregister);
        assert_eq!(parse_args(os(&["--status-json", r"C:\s.json"])), Command::StatusJson(r"C:\s.json".into()));
        assert_eq!(parse_args(os(&["--status-json"])), Command::Usage);
        assert_eq!(parse_args(os(&["--bogus"])), Command::Usage);
        assert_eq!(parse_args(os(&["--update-download"])), Command::UpdateDownload);
        assert_eq!(parse_args(os(&["--update-download", "x"])), Command::Usage);
        assert_eq!(parse_args(os(&["--update-apply"])), Command::UpdateApply(vec![]));
        assert_eq!(parse_args(os(&["--update-apply", "--", r"C:\a.md"])), Command::UpdateApply(os(&[r"C:\a.md"])));
        assert_eq!(parse_args(os(&["--update-apply", "--resume-plan", r"C:\p.json"])), Command::UpdateApplyPlan(r"C:\p.json".into()));
        assert_eq!(parse_args(os(&["--update-apply", "--resume-plan"])), Command::Usage);
        assert_eq!(parse_args(os(&["--resume-session", r"C:\n.json"])), Command::ResumeSession(r"C:\n.json".into()));
        assert_eq!(parse_args(os(&["--resume-session"])), Command::Usage);
    }

    #[test]
    fn parse_pdf() {
        assert_eq!(parse_args(os(&["--pdf", r"C:\a b.md"])), Command::Pdf(os(&[r"C:\a b.md"])));
        assert_eq!(parse_args(os(&["--pdf", r"C:\a.md", r"C:\b.md"])), Command::Pdf(os(&[r"C:\a.md", r"C:\b.md"])));
        assert_eq!(parse_args(os(&["--pdf", "--", "--x.md"])), Command::Pdf(os(&["--x.md"])));
        assert_eq!(parse_args(os(&["--pdf"])), Command::Usage);
        assert_eq!(parse_args(os(&["--pdf", "--"])), Command::Usage);
        // A file named --pdf is still a file after a "--" separator.
        assert_eq!(parse_args(os(&["--", "--pdf"])), Command::Files(os(&["--pdf"])));
    }

    #[test]
    fn parse_files_and_nothing() {
        assert_eq!(parse_args(os(&[])), Command::Dialog);
        assert_eq!(parse_args(os(&[r"C:\a b.md", r"C:\c.md"])), Command::Files(os(&[r"C:\a b.md", r"C:\c.md"])));
        // A file whose name starts with "--" is still a file after a "--" separator.
        assert_eq!(parse_args(os(&["--", "--register"])), Command::Files(os(&["--register"])));
    }

    #[test]
    fn status_json_shape() {
        use crate::assoc::{Defaults, Handler};
        let other = Defaults([Handler::Other("Visual Studio Code".into()), Handler::Md2doc]);
        assert_eq!(
            status_json("3.19.0", Some(r#""C:\t\md2doc.exe" "%1""#), r"C:\t\md2doc.exe", &Defaults([Handler::Md2doc, Handler::NoDefault])),
            r#"{"version":"3.19.0","registered":true,"command":"\"C:\\t\\md2doc.exe\" \"%1\"","exe":"C:\\t\\md2doc.exe","isDefault":true,"defaults":{".md":"md2doc",".markdown":null}}"#
        );
        assert_eq!(
            status_json("3.19.0", None, "C:\\測試\u{1}.exe", &other),
            "{\"version\":\"3.19.0\",\"registered\":false,\"command\":null,\"exe\":\"C:\\\\測試\\u0001.exe\",\"isDefault\":false,\"defaults\":{\".md\":\"Visual Studio Code\",\".markdown\":\"md2doc\"}}"
        );
        let v: serde_json::Value = serde_json::from_str(&status_json("1", Some("a\"b"), "x", &other)).unwrap();
        assert_eq!(v["command"], "a\"b");
        assert_eq!(v["isDefault"], false);
    }
    #[test]
    fn version_matches_package_json() {
        let pkg = concat!(env!("CARGO_MANIFEST_DIR"), "/../../package.json");
        let text = std::fs::read_to_string(pkg).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(env!("MD2DOC_VERSION"), json["version"].as_str().unwrap());
    }
}
