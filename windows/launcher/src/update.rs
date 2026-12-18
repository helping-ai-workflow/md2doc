//! v3.33.0: 「有新版本」 in the status dialog (approved preview
//! KkuZwMgiDxKuceVPsEWrh4, option B-lite). The launcher makes NO request of
//! its own: the edit page checks GitHub (lib/editor/update-notice.js) and keeps
//! the result in settings.json's `update` object, under MD2DOC_CONFIG_DIR or
//! %USERPROFILE%\.md2doc (lib/editor/settings.js); the dialog only reads it.
//! The same off switches as the page: MD2DOC_NO_UPDATE_CHECK=1, an empty
//! `no-update-check` file beside md2doc.exe, or the page's 不再檢查更新
//! (`enabled: false`); and 這一版不再提醒 (`skip`) hides that version here too.

use std::path::{Path, PathBuf};

pub const RELEASE_URL: &str = "https://github.com/helping-ai-workflow/md2doc/releases/latest";

#[derive(Debug, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub url: String,
}

fn parse_version(v: &str) -> Option<[u64; 3]> {
    let v = v.trim();
    let v = v.strip_prefix('v').unwrap_or(v);
    let mut parts = v.split('.');
    let mut out = [0u64; 3];
    for slot in out.iter_mut() {
        let p = parts.next()?;
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *slot = p.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(out)
}

/// true when `a` is a newer x.y.z than `b`.
pub fn is_newer(a: &str, b: &str) -> bool {
    matches!((parse_version(a), parse_version(b)), (Some(x), Some(y)) if x > y)
}

/// The settings folder: MD2DOC_CONFIG_DIR, else %USERPROFILE%\.md2doc.
pub fn config_dir(var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if let Some(d) = var("MD2DOC_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(d));
    }
    var("USERPROFILE").filter(|d| !d.is_empty()).map(|h| PathBuf::from(h).join(".md2doc"))
}

/// IT's switch for everyone: the variable, or the file beside md2doc.exe.
pub fn switched_off(var: impl Fn(&str) -> Option<String>, app_root: &Path) -> bool {
    var("MD2DOC_NO_UPDATE_CHECK").as_deref() == Some("1") || app_root.join("no-update-check").exists()
}

/// v3.36.0: whether 「更新到 X.Y.Z」 may install by itself. Off with the
/// check (above), with MD2DOC_NO_AUTO_INSTALL=1, or with an empty
/// `no-auto-install` file beside md2doc.exe: the notice stays and only offers
/// the browser download (a company that deploys versions itself).
pub fn auto_install_off(var: impl Fn(&str) -> Option<String>, app_root: &Path) -> bool {
    switched_off(&var, app_root)
        || var("MD2DOC_NO_AUTO_INSTALL").as_deref() == Some("1")
        || app_root.join("no-auto-install").exists()
}

/// What settings.json offers this version, or None.
pub fn offer_from_settings(json: &str, current: &str) -> Option<Offer> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let u = v.get("update")?;
    if u.get("enabled").and_then(|e| e.as_bool()) == Some(false) {
        return None;
    }
    let latest = u.get("latest")?.as_str()?;
    if !is_newer(latest, current) {
        return None;
    }
    if let Some(skip) = u.get("skip").and_then(|s| s.as_str()) {
        if !is_newer(latest, skip) {
            return None;
        }
    }
    let url = u
        .get("asset")
        .and_then(|a| a.as_str())
        .filter(|a| a.starts_with("https://github.com/"))
        .unwrap_or(RELEASE_URL);
    let version = parse_version(latest)?.map(|n| n.to_string()).join(".");
    Some(Offer { version, url: url.to_string() })
}

/// The dialog's offer, read from disk (None when off, absent or unreadable).
pub fn current_offer(app_root: &Path, current: &str) -> Option<Offer> {
    let var = |k: &str| std::env::var(k).ok();
    if switched_off(var, app_root) {
        return None;
    }
    let file = config_dir(var)?.join("settings.json");
    offer_from_settings(&std::fs::read_to_string(file).ok()?, current)
}

/// The status line under the registration lines.
pub fn offer_line(o: &Offer) -> String {
    format!("有新版本：md2doc {}", o.version)
}

/// The command link: label, then its note (a command link draws the text
/// after the first newline as its smaller second line). With `install` (the
/// folder takes writes and nobody switched it off) it installs in place.
pub fn offer_button(o: &Offer, install: bool) -> String {
    if install {
        format!("更新到 {}\n下載、驗證後換進這個資料夾，你的文件和設定不受影響", o.version)
    } else {
        format!("下載新版 {}\n用瀏覽器下載 zip，解壓到新資料夾後打開裡面的 md2doc.exe", o.version)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(is_newer("3.31.0", "3.30.9"));
        assert!(is_newer("v4.0.0", "3.99.99"));
        assert!(!is_newer("3.30.0", "3.30.0"));
        assert!(!is_newer("3.29.0", "3.30.0"));
        assert!(!is_newer("3.31", "3.30.0"));
        assert!(!is_newer("3.31.0-rc1", "3.30.0"));
    }

    #[test]
    fn offers() {
        let zip = "https://github.com/helping-ai-workflow/md2doc/releases/download/v3.32.0/md2doc-win-x64-v3.32.0.zip";
        let s = format!(r#"{{"theme":"dark","update":{{"latest":"3.32.0","asset":"{zip}","lastCheck":1}}}}"#);
        assert_eq!(offer_from_settings(&s, "3.31.0"), Some(Offer { version: "3.32.0".into(), url: zip.into() }));
        assert_eq!(offer_from_settings(&s, "3.32.0"), None, "not newer");
        let no_asset = r#"{"update":{"latest":"3.32.0"}}"#;
        assert_eq!(offer_from_settings(no_asset, "3.31.0").unwrap().url, RELEASE_URL);
        let elsewhere = r#"{"update":{"latest":"3.32.0","asset":"https://example.com/x.zip"}}"#;
        assert_eq!(offer_from_settings(elsewhere, "3.31.0").unwrap().url, RELEASE_URL, "only a github.com address");
        assert_eq!(offer_from_settings(r#"{"update":{"latest":"3.32.0","enabled":false}}"#, "3.31.0"), None);
        assert_eq!(offer_from_settings(r#"{"update":{"latest":"3.32.0","skip":"3.32.0"}}"#, "3.31.0"), None);
        assert!(offer_from_settings(r#"{"update":{"latest":"3.33.0","skip":"3.32.0"}}"#, "3.31.0").is_some());
        assert_eq!(offer_from_settings(r#"{"theme":"light"}"#, "3.31.0"), None);
        assert_eq!(offer_from_settings("not json", "3.31.0"), None);
    }

    #[test]
    fn folders_and_switches() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string())
        };
        assert_eq!(config_dir(env(&[("MD2DOC_CONFIG_DIR", r"D:\cfg"), ("USERPROFILE", r"C:\Users\a")])), Some(PathBuf::from(r"D:\cfg")));
        assert_eq!(config_dir(env(&[("USERPROFILE", "/home/a")])), Some(PathBuf::from("/home/a").join(".md2doc")));
        assert_eq!(config_dir(env(&[])), None);
        let dir = std::env::temp_dir().join(format!("md2doc-upd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!switched_off(env(&[]), &dir));
        assert!(switched_off(env(&[("MD2DOC_NO_UPDATE_CHECK", "1")]), &dir));
        assert!(!auto_install_off(env(&[]), &dir));
        assert!(auto_install_off(env(&[("MD2DOC_NO_AUTO_INSTALL", "1")]), &dir));
        assert!(!switched_off(env(&[("MD2DOC_NO_AUTO_INSTALL", "1")]), &dir), "the notice stays");
        assert!(auto_install_off(env(&[("MD2DOC_NO_UPDATE_CHECK", "1")]), &dir), "no check, no install");
        std::fs::write(dir.join("no-auto-install"), "").unwrap();
        assert!(auto_install_off(env(&[]), &dir) && !switched_off(env(&[]), &dir));
        std::fs::remove_file(dir.join("no-auto-install")).unwrap();
        std::fs::write(dir.join("no-update-check"), "").unwrap();
        assert!(switched_off(env(&[]), &dir));
        assert!(auto_install_off(env(&[]), &dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn texts() {
        let o = Offer { version: "3.32.0".into(), url: RELEASE_URL.into() };
        assert_eq!(offer_line(&o), "有新版本：md2doc 3.32.0");
        assert_eq!(offer_button(&o, false), "下載新版 3.32.0\n用瀏覽器下載 zip，解壓到新資料夾後打開裡面的 md2doc.exe");
        assert_eq!(offer_button(&o, true), "更新到 3.32.0\n下載、驗證後換進這個資料夾，你的文件和設定不受影響");
    }
}
