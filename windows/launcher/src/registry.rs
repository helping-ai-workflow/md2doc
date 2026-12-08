//! HKCU registration as an Open-with app for `.md` / `.markdown`.
//!
//! The plan is pure (tested on Linux); `apply` writes it on Windows. Nothing
//! here ever writes `UserChoice`: becoming the default app is the user's click.
use std::path::Path;

pub const PROGID: &str = "md2doc.markdown";
pub const APP_NAME: &str = "md2doc";
const APP_EXE_KEY: &str = "md2doc.exe";
const FRIENDLY_TYPE: &str = "Markdown document (md2doc)";
const DESCRIPTION: &str = "Open Markdown files in md2doc's editor in your browser.";
const EXTENSIONS: [&str; 2] = [".md", ".markdown"];

/// The three HKCU-relative roots the plan writes under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegRoot {
    pub classes: String,
    pub software: String,
    pub registered_apps: String,
}

const TEST_BASE: &str = r"Software\md2doc-test";

impl RegRoot {
    pub fn real() -> RegRoot {
        RegRoot {
            classes: r"Software\Classes".into(),
            software: "Software".into(),
            registered_apps: r"Software\RegisteredApplications".into(),
        }
    }

    /// `MD2DOC_REG_ROOT=<value>` moves every key under `Software\md2doc-test\<value>\`
    /// (CI only); unset or empty means the real locations.
    pub fn from_env() -> RegRoot {
        RegRoot::from_env_value(std::env::var("MD2DOC_REG_ROOT").ok().as_deref())
    }

    pub fn from_env_value(value: Option<&str>) -> RegRoot {
        match value {
            Some(v) if !v.is_empty() => {
                let base = format!(r"{TEST_BASE}\{v}");
                RegRoot {
                    classes: format!(r"{base}\Software\Classes"),
                    software: format!(r"{base}\Software"),
                    registered_apps: format!(r"{base}\Software\RegisteredApplications"),
                }
            }
            _ => RegRoot::real(),
        }
    }

    /// The isolated test root's own key (`Software\md2doc-test\<value>`); None for the real root.
    #[allow(dead_code)] // used by the CI registry test
    pub fn base(&self) -> Option<String> {
        self.software
            .strip_suffix(r"\Software")
            .filter(|b| b.starts_with(TEST_BASE))
            .map(str::to_string)
    }

    fn progid_key(&self) -> String {
        format!(r"{}\{PROGID}", self.classes)
    }
    fn app_key(&self) -> String {
        format!(r"{}\Applications\{APP_EXE_KEY}", self.classes)
    }
    fn capabilities_key(&self) -> String {
        format!(r"{}\{APP_NAME}\Capabilities", self.software)
    }
    pub fn command_key(&self) -> String {
        format!(r"{}\shell\open\command", self.progid_key())
    }
}

/// One REG_SZ value under HKCU; `name: None` is the key's default value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub key: String,
    pub name: Option<String>,
    pub value: String,
}

fn entry(key: impl Into<String>, name: Option<&str>, value: impl Into<String>) -> Entry {
    Entry { key: key.into(), name: name.map(str::to_string), value: value.into() }
}

/// `"<exe>" "%1"`.
pub fn open_command(exe: &Path) -> String {
    format!(r#""{}" "%1""#, exe.display())
}

/// Every value registration writes (spec §Registration).
pub fn plan(root: &RegRoot, exe: &Path) -> Vec<Entry> {
    let cmd = open_command(exe);
    let progid = root.progid_key();
    let app = root.app_key();
    let caps = root.capabilities_key();
    let mut e = vec![
        entry(&progid, None, FRIENDLY_TYPE),
        entry(format!(r"{progid}\DefaultIcon"), None, format!(r#""{}",0"#, exe.display())),
        entry(format!(r"{progid}\shell\open\command"), None, &cmd),
    ];
    for ext in EXTENSIONS {
        e.push(entry(format!(r"{}\{ext}\OpenWithProgids", root.classes), Some(PROGID), ""));
    }
    e.push(entry(&app, Some("FriendlyAppName"), APP_NAME));
    for ext in EXTENSIONS {
        e.push(entry(format!(r"{app}\SupportedTypes"), Some(ext), ""));
    }
    e.push(entry(format!(r"{app}\shell\open\command"), None, &cmd));
    e.push(entry(&caps, Some("ApplicationName"), APP_NAME));
    e.push(entry(&caps, Some("ApplicationDescription"), DESCRIPTION));
    for ext in EXTENSIONS {
        e.push(entry(format!(r"{caps}\FileAssociations"), Some(ext), PROGID));
    }
    e.push(entry(&root.registered_apps, Some(APP_NAME), &caps));
    e
}

/// Keys Unregister deletes whole.
pub fn owned_keys(root: &RegRoot) -> Vec<String> {
    vec![root.progid_key(), root.app_key(), format!(r"{}\{APP_NAME}", root.software)]
}

/// `(key, value name)` pairs Unregister deletes without touching sibling values.
pub fn owned_values(root: &RegRoot) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = EXTENSIONS
        .iter()
        .map(|ext| (format!(r"{}\{ext}\OpenWithProgids", root.classes), PROGID.to_string()))
        .collect();
    v.push((root.registered_apps.clone(), APP_NAME.to_string()));
    v
}

/// True when md2doc is registered (`current_command` is Some) with a command
/// other than this exe's (the folder was moved or the exe renamed). Paths on
/// Windows are case-insensitive, so the comparison is too. An unregistered
/// machine is never registered by self-heal.
pub fn needs_heal(current_command: Option<&str>, exe: &Path) -> bool {
    match current_command {
        None => false,
        Some(cmd) => cmd.to_lowercase() != open_command(exe).to_lowercase(),
    }
}

#[cfg(windows)]
pub fn register(root: &RegRoot, exe: &Path) -> std::io::Result<()> {
    for e in plan(root, exe) {
        apply::set(&e)?;
    }
    apply::notify_assoc_changed();
    Ok(())
}

#[cfg(windows)]
pub fn unregister(root: &RegRoot) -> std::io::Result<()> {
    for k in owned_keys(root) {
        apply::delete_tree(&k)?;
    }
    for (k, n) in owned_values(root) {
        apply::delete_value(&k, &n)?;
    }
    apply::notify_assoc_changed();
    Ok(())
}

/// The registered open command, or None when md2doc is not registered.
#[cfg(windows)]
pub fn read_command(root: &RegRoot) -> Option<String> {
    apply::get(&root.command_key(), None)
}

#[cfg(windows)]
pub(crate) mod apply {
    use super::Entry;
    use std::io;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegDeleteTreeW, RegGetValueW, RegOpenKeyExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
        RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    pub(crate) fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn check(code: WIN32_ERROR) -> io::Result<()> {
        if code == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(code as i32))
        }
    }

    fn ok_or_missing(code: WIN32_ERROR) -> io::Result<()> {
        if code == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            check(code)
        }
    }

    pub fn set(e: &Entry) -> io::Result<()> {
        let key = wide(&e.key);
        let mut h: HKEY = std::ptr::null_mut();
        // SAFETY: every pointer is to a live, NUL-terminated buffer or an out-param on the stack.
        unsafe {
            check(RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut h,
                std::ptr::null_mut(),
            ))?;
            let name = e.name.as_deref().map(wide);
            let data = wide(&e.value);
            let r = RegSetValueExW(
                h,
                name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
                0,
                REG_SZ,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            );
            RegCloseKey(h);
            check(r)
        }
    }

    pub fn get(key: &str, name: Option<&str>) -> Option<String> {
        get_in(HKEY_CURRENT_USER, key, name)
    }

    /// A REG_SZ value under any root key (Edge's App Paths lives under HKLM too).
    pub fn get_in(root: HKEY, key: &str, name: Option<&str>) -> Option<String> {
        let key = wide(key);
        let name = name.map(wide);
        let name_ptr = name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr());
        let mut bytes: u32 = 0;
        // SAFETY: size query with a null buffer, then a read into a buffer of that size.
        unsafe {
            if RegGetValueW(root, key.as_ptr(), name_ptr, RRF_RT_REG_SZ, std::ptr::null_mut(),
                std::ptr::null_mut(), &mut bytes) != ERROR_SUCCESS
            {
                return None;
            }
            let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
            if RegGetValueW(root, key.as_ptr(), name_ptr, RRF_RT_REG_SZ, std::ptr::null_mut(),
                buf.as_mut_ptr().cast(), &mut bytes) != ERROR_SUCCESS
            {
                return None;
            }
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..end]))
        }
    }

    #[allow(dead_code)] // used by the CI registry test
    pub fn key_exists(key: &str) -> bool {
        let key = wide(key);
        let mut h: HKEY = std::ptr::null_mut();
        // SAFETY: as in `set`.
        unsafe {
            if RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, KEY_READ, &mut h) == ERROR_SUCCESS {
                RegCloseKey(h);
                true
            } else {
                false
            }
        }
    }

    /// Deletes `key` and everything under it; a missing key is not an error.
    pub fn delete_tree(key: &str) -> io::Result<()> {
        let key = wide(key);
        // SAFETY: as in `set`.
        unsafe { ok_or_missing(RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr())) }
    }

    /// Deletes one value; a missing key or value is not an error.
    pub fn delete_value(key: &str, name: &str) -> io::Result<()> {
        let (key, name) = (wide(key), wide(name));
        // SAFETY: as in `set`.
        unsafe { ok_or_missing(RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr())) }
    }

    pub fn notify_assoc_changed() {
        // SAFETY: SHCNE_ASSOCCHANGED takes no items.
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as _, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn has(e: &[Entry], key: &str, name: Option<&str>, value: &str) -> bool {
        e.iter().any(|x| x.key == key && x.name.as_deref() == name && x.value == value)
    }

    #[test]
    fn plan_has_exact_keys() {
        let e = plan(&RegRoot::real(), Path::new(r"C:\t\md2doc.exe"));
        let cmd = r#""C:\t\md2doc.exe" "%1""#;
        assert!(has(&e, r"Software\Classes\md2doc.markdown\shell\open\command", None, cmd));
        assert!(has(&e, r"Software\Classes\md2doc.markdown\DefaultIcon", None, r#""C:\t\md2doc.exe",0"#));
        assert!(has(&e, r"Software\Classes\.md\OpenWithProgids", Some("md2doc.markdown"), ""));
        assert!(has(&e, r"Software\Classes\.markdown\OpenWithProgids", Some("md2doc.markdown"), ""));
        assert!(has(&e, r"Software\Classes\Applications\md2doc.exe", Some("FriendlyAppName"), "md2doc"));
        assert!(has(&e, r"Software\Classes\Applications\md2doc.exe\SupportedTypes", Some(".md"), ""));
        assert!(has(&e, r"Software\Classes\Applications\md2doc.exe\SupportedTypes", Some(".markdown"), ""));
        assert!(has(&e, r"Software\Classes\Applications\md2doc.exe\shell\open\command", None, cmd));
        assert!(has(&e, r"Software\md2doc\Capabilities", Some("ApplicationName"), "md2doc"));
        assert!(e.iter().any(|x| x.key == r"Software\md2doc\Capabilities"
            && x.name.as_deref() == Some("ApplicationDescription")));
        assert!(has(&e, r"Software\md2doc\Capabilities\FileAssociations", Some(".md"), "md2doc.markdown"));
        assert!(has(&e, r"Software\md2doc\Capabilities\FileAssociations", Some(".markdown"), "md2doc.markdown"));
        assert!(has(&e, r"Software\RegisteredApplications", Some("md2doc"), r"Software\md2doc\Capabilities"));
        assert!(e.iter().all(|x| !x.key.contains("UserChoice")));
    }

    #[test]
    fn test_root_is_isolated() {
        let root = RegRoot::from_env_value(Some("ci1"));
        let e = plan(&root, Path::new(r"C:\t\md2doc.exe"));
        let prefix = r"Software\md2doc-test\ci1\";
        assert!(!e.is_empty());
        for x in &e {
            assert!(x.key.starts_with(prefix), "{}", x.key);
        }
        for k in owned_keys(&root) {
            assert!(k.starts_with(prefix), "{k}");
        }
        for (k, _) in owned_values(&root) {
            assert!(k.starts_with(prefix), "{k}");
        }
        // The RegisteredApplications value points at the test root's Capabilities.
        assert!(has(&e, r"Software\md2doc-test\ci1\Software\RegisteredApplications", Some("md2doc"),
            r"Software\md2doc-test\ci1\Software\md2doc\Capabilities"));
        assert_eq!(RegRoot::from_env_value(None), RegRoot::real());
        assert_eq!(RegRoot::from_env_value(Some("")), RegRoot::real());
    }

    #[test]
    fn owned_keys_and_values() {
        let r = RegRoot::real();
        assert_eq!(owned_keys(&r), vec![
            r"Software\Classes\md2doc.markdown".to_string(),
            r"Software\Classes\Applications\md2doc.exe".to_string(),
            r"Software\md2doc".to_string(),
        ]);
        assert_eq!(owned_values(&r), vec![
            (r"Software\Classes\.md\OpenWithProgids".to_string(), "md2doc.markdown".to_string()),
            (r"Software\Classes\.markdown\OpenWithProgids".to_string(), "md2doc.markdown".to_string()),
            (r"Software\RegisteredApplications".to_string(), "md2doc".to_string()),
        ]);
        // Every planned entry is removed by unregister: under an owned key, or an owned value.
        for x in plan(&r, Path::new(r"C:\t\md2doc.exe")) {
            let under_key = owned_keys(&r).iter().any(|k| x.key == *k || x.key.starts_with(&format!("{k}\\")));
            let is_value = owned_values(&r).iter().any(|(k, n)| x.key == *k && x.name.as_deref() == Some(n));
            assert!(under_key || is_value, "{x:?}");
        }
    }

    #[test]
    fn open_command_quotes_exe_and_arg() {
        assert_eq!(open_command(Path::new(r"C:\Program Files\md2doc\md2doc.exe")),
            r#""C:\Program Files\md2doc\md2doc.exe" "%1""#);
    }

    #[test]
    fn needs_heal_when_moved() {
        assert!(needs_heal(Some(r#""C:\old\md2doc.exe" "%1""#), Path::new(r"D:\new\md2doc.exe")));
    }

    #[test]
    fn needs_heal_when_renamed() {
        assert!(needs_heal(Some(r#""C:\t\md2doc.exe" "%1""#), Path::new(r"C:\t\md2doc (1).exe")));
    }

    #[test]
    fn needs_heal_case_insensitive_same_path() {
        assert!(!needs_heal(Some(r#""c:\T\MD2DOC.exe" "%1""#), Path::new(r"C:\t\md2doc.exe")));
    }

    #[test]
    fn needs_heal_never_when_unregistered() {
        assert!(!needs_heal(None, Path::new(r"C:\t\md2doc.exe")));
    }

    #[cfg(windows)]
    #[test]
    fn ci_register_roundtrip() {
        if std::env::var("MD2DOC_CI_REGISTRY").as_deref() != Ok("1") {
            return; // Never touch a developer's real HKCU: CI runners only.
        }
        let id = std::env::var("MD2DOC_REG_ROOT").unwrap_or_else(|_| "ci-local".into());
        let root = RegRoot::from_env_value(Some(&format!("{id}-roundtrip")));
        let exe = Path::new(r"C:\md2doc test 測試\md2doc.exe");
        apply::delete_tree(&root.base().unwrap()).unwrap();
        // A sibling value under the test RegisteredApplications key must survive unregister.
        apply::set(&Entry { key: root.registered_apps.clone(), name: Some("other-app".into()), value: "x".into() }).unwrap();
        assert_eq!(read_command(&root), None);
        register(&root, exe).unwrap();
        for e in plan(&root, exe) {
            assert_eq!(apply::get(&e.key, e.name.as_deref()).as_deref(), Some(e.value.as_str()), "{e:?}");
        }
        assert_eq!(read_command(&root).as_deref(), Some(open_command(exe).as_str()));
        unregister(&root).unwrap();
        for k in owned_keys(&root) {
            assert!(!apply::key_exists(&k), "{k} still exists");
        }
        for (k, n) in owned_values(&root) {
            assert_eq!(apply::get(&k, Some(&n)), None, "{k} {n} still set");
        }
        assert_eq!(apply::get(&root.registered_apps, Some("other-app")).as_deref(), Some("x"));
        assert_eq!(read_command(&root), None);
        apply::delete_tree(&root.base().unwrap()).unwrap();
    }
}
