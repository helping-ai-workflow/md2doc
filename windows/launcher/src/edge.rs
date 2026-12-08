//! Finding Microsoft Edge for puppeteer (draw.io bakes, PDF), instead of a
//! bundled Chromium. Not finding it is fine: md2doc still opens and draw.io
//! boxes show md2doc's own failure placeholder.
use std::path::{Path, PathBuf};

/// The App Paths value if it exists on disk, else the first existing candidate.
pub fn find_edge(app_paths: Option<PathBuf>, candidates: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    app_paths.into_iter().chain(candidates.iter().cloned()).find(|p| exists(p))
}

/// An App Paths default value, which may be quoted, as a path.
pub fn clean_app_path(value: &str) -> Option<PathBuf> {
    let v = value.trim().trim_matches('"').trim();
    (!v.is_empty()).then(|| PathBuf::from(v))
}

/// `msedge.exe`'s App Paths value (HKCU, then HKLM).
#[cfg(windows)]
pub fn app_paths_value() -> Option<PathBuf> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    const KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe";
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .find_map(|h| crate::registry::apply::get_in(h, KEY, None))
        .and_then(|v| clean_app_path(&v))
}

/// The standard install locations, in the order they are tried.
#[cfg(windows)]
pub fn candidates() -> Vec<PathBuf> {
    ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(|base| PathBuf::from(base).join(r"Microsoft\Edge\Application\msedge.exe"))
        .collect()
}

#[cfg(windows)]
pub fn locate() -> Option<PathBuf> {
    find_edge(app_paths_value(), &candidates(), |p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn pb(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn find_edge_first_existing() {
        let found = find_edge(Some(pb("apppaths")), &[pb("a"), pb("b"), pb("c")], |p| p == Path::new("b") || p == Path::new("c"));
        assert_eq!(found, Some(pb("b")));
    }

    #[test]
    fn find_edge_prefers_app_paths() {
        assert_eq!(find_edge(Some(pb("apppaths")), &[pb("a")], |_| true), Some(pb("apppaths")));
    }

    #[test]
    fn find_edge_none() {
        assert_eq!(find_edge(None, &[pb("a"), pb("b")], |_| false), None);
    }

    #[test]
    fn app_paths_value_unquoted() {
        assert_eq!(clean_app_path(r#""C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe""#),
            Some(pb(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")));
        assert_eq!(clean_app_path("  "), None);
    }
}
