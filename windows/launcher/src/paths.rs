//! Where the portable folder keeps things, and which paths it refuses.
use std::path::{Path, PathBuf};

/// The portable folder: `md2doc.exe`, `runtime\node.exe`, `app\bin\md2doc.js`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppLayout {
    pub root: PathBuf,
    pub node: PathBuf,
    pub script: PathBuf,
}

impl AppLayout {
    pub fn from_exe(exe: &Path) -> AppLayout {
        let root = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        AppLayout {
            node: root.join("runtime").join("node.exe"),
            script: root.join("app").join("bin").join("md2doc.js"),
            root,
        }
    }
}

/// True for a path inside WSL (`\\wsl.localhost\…`, `\\wsl$\…`, or their
/// `\\?\UNC\` forms), case-insensitive. v1 (v3.20.0) refused these; since
/// v3.22.0 they open like any other file, and this only decides the longer
/// wait for the editor URL (the first access can start the distro) and the
/// log line that says so.
pub fn is_wsl_path(p: &str) -> bool {
    let s = p.replace('/', "\\").to_lowercase();
    let s = match s.strip_prefix(r"\\?\unc\") {
        Some(rest) => format!(r"\\{rest}"),
        None => s,
    };
    s.starts_with(r"\\wsl.localhost\") || s.starts_with(r"\\wsl$\")
}

/// The file argument as node gets it: a `\\?\UNC\server\…` path becomes
/// `\\server\…` and a `\\?\C:\…` path becomes `C:\…`, so md2doc's own path
/// handling (the image folder, the containment checks) sees the plain form
/// (node adds the long-path prefix itself where it needs one). Anything else,
/// a path that is not valid Unicode included, is passed through untouched.
pub fn normalize_file_arg(p: &std::ffi::OsStr) -> std::ffi::OsString {
    let Some(s) = p.to_str() else { return p.to_os_string() };
    let lower = s.to_ascii_lowercase();
    if lower.starts_with(r"\\?\unc\") && s.len() > 8 {
        return format!(r"\\{}", &s[8..]).into();
    }
    let b = s.as_bytes();
    if lower.starts_with(r"\\?\") && b.len() >= 7 && b[4].is_ascii_alphabetic() && b[5] == b':' && b[6] == b'\\' {
        return s[4..].into();
    }
    p.to_os_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn layout_from_exe() {
        let l = AppLayout::from_exe(Path::new("D:/x/md2doc/md2doc.exe"));
        assert_eq!(l.root, Path::new("D:/x/md2doc"));
        assert_eq!(l.node, Path::new("D:/x/md2doc/runtime/node.exe"));
        assert_eq!(l.script, Path::new("D:/x/md2doc/app/bin/md2doc.js"));
    }

    #[test]
    fn wsl_paths_detected() {
        for p in [
            r"\\wsl.localhost\Ubuntu\home\a.md",
            r"\\WSL$\Ubuntu\a.md",
            r"\\?\UNC\wsl.localhost\Ubuntu\a.md",
            r"\\?\unc\WSL$\Ubuntu\a.md",
            "//wsl.localhost/Ubuntu/a.md",
        ] {
            assert!(is_wsl_path(p), "{p}");
        }
        for p in [
            r"C:\a.md",
            r"\\fileserver\share\a.md",
            r"D:\wsl.localhost\a.md",
            r"\\?\C:\a.md",
            r"\\wsl.localhostX\a.md",
        ] {
            assert!(!is_wsl_path(p), "{p}");
        }
    }

    #[test]
    fn file_arg_normalized() {
        use std::ffi::OsStr;
        for (from, to) in [
            (r"\\?\UNC\wsl.localhost\Ubuntu\home\a.md", r"\\wsl.localhost\Ubuntu\home\a.md"),
            (r"\\?\unc\wsl$\Ubuntu\文件 1\a.md", r"\\wsl$\Ubuntu\文件 1\a.md"),
            (r"\\?\UNC\fileserver\share\a.md", r"\\fileserver\share\a.md"),
            (r"\\?\C:\docs\a.md", r"C:\docs\a.md"),
            (r"\\wsl.localhost\Ubuntu\a.md", r"\\wsl.localhost\Ubuntu\a.md"),
            (r"C:\docs\a.md", r"C:\docs\a.md"),
            (r"\\?\Volume{0}\a.md", r"\\?\Volume{0}\a.md"),
            (r"\\?\UNC\", r"\\?\UNC\"),
        ] {
            assert_eq!(normalize_file_arg(OsStr::new(from)), OsStr::new(to), "{from}");
        }
    }
}
