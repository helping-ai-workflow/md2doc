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
/// `\\?\UNC\` forms), case-insensitive. v1 refuses these instead of handing a
/// UNC path to Windows node.
pub fn is_wsl_path(p: &str) -> bool {
    let s = p.replace('/', "\\").to_lowercase();
    let s = match s.strip_prefix(r"\\?\unc\") {
        Some(rest) => format!(r"\\{rest}"),
        None => s,
    };
    s.starts_with(r"\\wsl.localhost\") || s.starts_with(r"\\wsl$\")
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
}
