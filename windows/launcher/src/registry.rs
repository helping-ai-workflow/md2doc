//! HKCU registration for `.md` / `.markdown` (issues #93 and #97).
//!
//! Two halves, both planned as pure [`Op`] lists (tested on Linux) and written
//! by `apply` on Windows:
//! - `register_app`: the Open-with app (ProgID, Applications, Capabilities).
//!   Self-heal after the folder moved runs this half only.
//! - `claim_default`: the class default `Software\Classes\<ext>` = our ProgID.
//!   Only the dialog's button and `--register` run it. It is enough where no
//!   other program handles the extension; elsewhere Windows wants the user's
//!   own choice, made in Settings (assoc.rs). Since v3.42.1 the user's present
//!   choice (`UserChoice` / `UserChoiceLatest`) is left alone: deleting it did
//!   not make Windows use the class default, and lost the choice.
//!
//! Unregister removes the app, and the class default and `UserChoice` /
//! `UserChoiceLatest` only where they point at md2doc (v3.42.1; before, whatever
//! they pointed at): another program the user chose stays the default.
//!
//! v3.25.0: `register_app` also writes two Explorer right-click verbs, 「用 md2doc
//! 開啟」 and 「用 md2doc 轉成 PDF」, under `SystemFileAssociations\<ext>\shell`.
//! That key applies whatever app is the default, md2doc included, so one copy
//! serves both cases (a second copy on the ProgID would list each verb twice
//! while md2doc is the default). Self-heal rewrites them like `DefaultIcon`;
//! Unregister deletes them. On Windows 11 they sit under 「顯示其他選項」.
//! Nothing here ever WRITES `UserChoice` (Windows hashes it); it only deletes.
use crate::assoc::{classify, is_md2doc, Handler};
use std::path::Path;

pub const PROGID: &str = "md2doc.markdown";
pub const APP_NAME: &str = "md2doc";
pub const APP_EXE_KEY: &str = "md2doc.exe";
const FRIENDLY_TYPE: &str = "Markdown document (md2doc)";
const DESCRIPTION: &str = "Open Markdown files in md2doc's editor in your browser.";
pub const EXTENSIONS: [&str; 2] = [".md", ".markdown"];

/// The HKCU-relative roots the plan writes under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegRoot {
    pub classes: String,
    pub software: String,
    pub registered_apps: String,
    /// Explorer's per-user choices (`<ext>\UserChoice`); under the test root in CI too.
    pub file_exts: String,
}

const FILE_EXTS: &str = r"Microsoft\Windows\CurrentVersion\Explorer\FileExts";

const TEST_BASE: &str = r"Software\md2doc-test";

impl RegRoot {
    pub fn real() -> RegRoot {
        RegRoot {
            classes: r"Software\Classes".into(),
            software: "Software".into(),
            registered_apps: r"Software\RegisteredApplications".into(),
            file_exts: format!(r"Software\{FILE_EXTS}"),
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
                    file_exts: format!(r"{base}\Software\{FILE_EXTS}"),
                }
            }
            _ => RegRoot::real(),
        }
    }

    /// The isolated test root's own key (`Software\md2doc-test\<value>`); None for the real root.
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
    /// `Software\Classes\SystemFileAssociations\<ext>\shell\<verb>`.
    pub fn verb_key(&self, ext: &str, verb: &str) -> String {
        format!(r"{}\SystemFileAssociations\{ext}\shell\{verb}", self.classes)
    }
    pub fn command_key(&self) -> String {
        format!(r"{}\shell\open\command", self.progid_key())
    }
    /// `Software\Classes\<ext>`, whose default value is the class default.
    pub fn ext_key(&self, ext: &str) -> String {
        format!(r"{}\{ext}", self.classes)
    }
    pub fn user_choice_keys(&self, ext: &str) -> [String; 2] {
        let base = format!(r"{}\{ext}", self.file_exts);
        [format!(r"{base}\UserChoice"), format!(r"{base}\UserChoiceLatest")]
    }
    /// True for the isolated CI root (never asks the real Windows then).
    pub fn is_test(&self) -> bool {
        self.base().is_some()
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

/// `"<exe>" --pdf "%1"`: the right-click 「用 md2doc 轉成 PDF」.
pub fn pdf_command(exe: &Path) -> String {
    format!(r#""{}" --pdf "%1""#, exe.display())
}

/// The right-click verbs: (key name, menu text, command). The key names sort
/// open before pdf, which is the order Explorer lists them in.
pub fn verbs(exe: &Path) -> [(&'static str, &'static str, String); 2] {
    [
        (VERB_OPEN, "用 md2doc 開啟", open_command(exe)),
        (VERB_PDF, "用 md2doc 轉成 PDF", pdf_command(exe)),
    ]
}

pub const VERB_OPEN: &str = "md2doc.open";
pub const VERB_PDF: &str = "md2doc.pdf";

/// The menu icon of both verbs: `"<exe>",0`, the app icon.
pub fn verb_icon(exe: &Path) -> String {
    format!(r#""{}",{APP_ICON_INDEX}"#, exe.display())
}

/// The exe's icon resources in order (build.rs embeds them): the app icon,
/// then the `.md` file icon. A `"<exe>",N` icon location counts from 0.
pub const APP_ICON_INDEX: u32 = 0;
pub const FILE_ICON_INDEX: u32 = 1;

/// The ProgID's `DefaultIcon`: `"<exe>",1`, the file icon Explorer draws for `.md`.
pub fn default_icon(exe: &Path) -> String {
    format!(r#""{}",{FILE_ICON_INDEX}"#, exe.display())
}

/// Every value registration writes (spec §Registration).
pub fn plan(root: &RegRoot, exe: &Path) -> Vec<Entry> {
    let cmd = open_command(exe);
    let progid = root.progid_key();
    let app = root.app_key();
    let caps = root.capabilities_key();
    let mut e = vec![
        entry(&progid, None, FRIENDLY_TYPE),
        entry(format!(r"{progid}\DefaultIcon"), None, default_icon(exe)),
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
    for ext in EXTENSIONS {
        for (verb, text, command) in verbs(exe) {
            let key = root.verb_key(ext, verb);
            e.push(entry(&key, None, text));
            e.push(entry(&key, Some("MUIVerb"), text));
            e.push(entry(&key, Some("Icon"), verb_icon(exe)));
            e.push(entry(format!(r"{key}\command"), None, command));
        }
    }
    e
}

/// One registry operation under HKCU.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Op {
    Set(Entry),
    /// A key md2doc owns, with everything under it.
    DeleteTree(String),
    /// A `UserChoice` / `UserChoiceLatest` key: deleted key by key (no value
    /// writes, which Windows denies there); missing is fine.
    DeleteKey(String),
    /// One value (`None` = the key's default value); missing is fine.
    DeleteValue(String, Option<String>),
}

impl Op {
    #[allow(dead_code)] // used by the tests
    pub fn key(&self) -> &str {
        match self {
            Op::Set(e) => &e.key,
            Op::DeleteTree(k) | Op::DeleteKey(k) | Op::DeleteValue(k, _) => k,
        }
    }
}

/// The Open-with app: everything v3.20.0 registered.
pub fn app_ops(root: &RegRoot, exe: &Path) -> Vec<Op> {
    plan(root, exe).into_iter().map(Op::Set).collect()
}

/// The class default only; the user's own choice stays. No backup of what was there.
pub fn claim_ops(root: &RegRoot) -> Vec<Op> {
    EXTENSIONS.iter().map(|ext| Op::Set(entry(root.ext_key(ext), None, PROGID))).collect()
}

/// Unregister: md2doc's keys and values, then the class default and the
/// per-user choices that point at md2doc, read through `get(key, value name)`.
/// Other apps' `OpenWithProgids`, defaults and choices stay.
pub fn unregister_ops(root: &RegRoot, get: impl Fn(&str, Option<&str>) -> Option<String>) -> Vec<Op> {
    let ours = |key: &str, name: Option<&str>| get(key, name).is_some_and(|p| is_md2doc(&p));
    let mut v: Vec<Op> = owned_keys(root).into_iter().map(Op::DeleteTree).collect();
    v.extend(owned_values(root).into_iter().map(|(k, n)| Op::DeleteValue(k, Some(n))));
    for ext in EXTENSIONS {
        let class = root.ext_key(ext);
        if ours(&class, None) {
            v.push(Op::DeleteValue(class, None));
        }
        for k in root.user_choice_keys(ext) {
            // `UserChoiceLatest` keeps its ProgId in a subkey of that name.
            if ours(&k, Some("ProgId")) || ours(&format!(r"{k}\ProgId"), Some("ProgId")) {
                v.push(Op::DeleteKey(k));
            }
        }
    }
    v
}

/// The registry test root's stand-in for Windows' answer (`assoc::read_defaults`):
/// `UserChoiceLatest`, then `UserChoice`, then the class default. The real
/// Windows does not follow the class default this simply, so nothing but the
/// test root may use it.
pub fn test_handler(class_default: Option<&str>, user_choice: Option<&str>, user_choice_latest: Option<&str>) -> Handler {
    let set = |v: Option<&str>| v.is_some_and(|s| !s.trim().is_empty());
    let progid = [user_choice_latest, user_choice, class_default].into_iter().find(|v| set(*v)).flatten();
    classify(progid, None)
}

/// Keys Unregister deletes whole.
pub fn owned_keys(root: &RegRoot) -> Vec<String> {
    let mut v = vec![root.progid_key(), root.app_key(), format!(r"{}\{APP_NAME}", root.software)];
    for ext in EXTENSIONS {
        v.extend([VERB_OPEN, VERB_PDF].map(|verb| root.verb_key(ext, verb)));
    }
    v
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
/// other than this exe's (the folder was moved or the exe renamed), or without
/// this exe's PDF verb (`pdf_verb`: registered by a release before v3.25.0, or
/// moved). Paths on Windows are case-insensitive, so the comparison is too. An
/// unregistered machine is never registered by self-heal.
pub fn needs_heal(current_command: Option<&str>, pdf_verb: Option<&str>, exe: &Path) -> bool {
    let differs = |have: Option<&str>, want: String| have.is_none_or(|h| h.to_lowercase() != want.to_lowercase());
    match current_command {
        None => false,
        Some(cmd) => differs(Some(cmd), open_command(exe)) || differs(pdf_verb, pdf_command(exe)),
    }
}

#[cfg(windows)]
fn run_ops(ops: Vec<Op>) -> std::io::Result<()> {
    for op in ops {
        match op {
            Op::Set(e) => apply::set(&e)?,
            Op::DeleteTree(k) => apply::delete_tree(&k)?,
            Op::DeleteKey(k) => apply::delete_key(&k)?,
            Op::DeleteValue(k, n) => apply::delete_value(&k, n.as_deref())?,
        }
    }
    Ok(())
}

/// The Open-with app only (what self-heal rewrites).
#[cfg(windows)]
pub fn register_app(root: &RegRoot, exe: &Path) -> std::io::Result<()> {
    run_ops(app_ops(root, exe))
}

/// The class default (the button / `--register` only).
#[cfg(windows)]
pub fn claim_default(root: &RegRoot) -> std::io::Result<()> {
    run_ops(claim_ops(root))
}

/// The dialog's 「啟用 md2doc」 and `--register`: `register_app`, then `claim_default`.
#[cfg(windows)]
pub fn register(root: &RegRoot, exe: &Path) -> std::io::Result<()> {
    let r = register_app(root, exe).and_then(|_| claim_default(root));
    apply::notify_assoc_changed();
    r
}

/// Self-heal: rewrites the registered paths, never claims the default.
#[cfg(windows)]
pub fn heal(root: &RegRoot, exe: &Path) -> std::io::Result<()> {
    let r = register_app(root, exe);
    apply::notify_assoc_changed();
    r
}

#[cfg(windows)]
pub fn unregister(root: &RegRoot) -> std::io::Result<()> {
    let r = run_ops(unregister_ops(root, apply::get));
    apply::notify_assoc_changed();
    r
}

/// `test_handler` over the test root's keys.
#[cfg(windows)]
pub fn read_test_handler(root: &RegRoot, ext: &str) -> Handler {
    let [uc, ucl] = root.user_choice_keys(ext);
    let progid = |k: &str| apply::get(k, Some("ProgId"));
    let latest = progid(&ucl).or_else(|| progid(&format!(r"{ucl}\ProgId")));
    test_handler(apply::get(&root.ext_key(ext), None).as_deref(), progid(&uc).as_deref(), latest.as_deref())
}

/// The registered open command, or None when md2doc is not registered.
#[cfg(windows)]
pub fn read_command(root: &RegRoot) -> Option<String> {
    apply::get(&root.command_key(), None)
}

/// The `.md` right-click PDF verb's command, or None when it is not there.
#[cfg(windows)]
pub fn read_pdf_verb(root: &RegRoot) -> Option<String> {
    apply::get(&format!(r"{}\command", root.verb_key(EXTENSIONS[0], VERB_PDF)), None)
}

#[cfg(windows)]
pub(crate) mod apply {
    use super::Entry;
    use std::io;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, WIN32_ERROR};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegDeleteKeyW, RegDeleteTreeW, RegEnumKeyExW,
        RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_ENUMERATE_SUB_KEYS, KEY_READ,
        KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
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

    /// A REG_DWORD value under any root key.
    pub fn get_dword_in(root: HKEY, key: &str, name: &str) -> Option<u32> {
        let (key, name) = (wide(key), wide(name));
        let (mut value, mut bytes) = (0u32, 4u32);
        // SAFETY: NUL-terminated names and a 4-byte buffer for a REG_DWORD.
        let r = unsafe {
            RegGetValueW(root, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(),
                (&mut value as *mut u32).cast(), &mut bytes)
        };
        (r == ERROR_SUCCESS).then_some(value)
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

    /// Deletes one value (`None` = the default value); a missing key or value is not an error.
    pub fn delete_value(key: &str, name: Option<&str>) -> io::Result<()> {
        let key = wide(key);
        let name = name.map(wide);
        let name_ptr = name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr());
        // SAFETY: as in `set`; a null value name is the key's default value.
        unsafe { ok_or_missing(RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name_ptr)) }
    }

    /// Deletes `key` and its subkeys one key at a time with `RegDeleteKeyW`,
    /// which needs only DELETE on each key. `RegDeleteTreeW` deletes values
    /// first, which needs KEY_SET_VALUE, and Windows denies that on
    /// `UserChoice`. A missing key is not an error.
    pub fn delete_key(key: &str) -> io::Result<()> {
        for sub in subkeys(key)? {
            delete_key(&format!(r"{key}\{sub}"))?;
        }
        let k = wide(key);
        // SAFETY: as in `set`.
        unsafe { ok_or_missing(RegDeleteKeyW(HKEY_CURRENT_USER, k.as_ptr())) }
    }

    fn subkeys(key: &str) -> io::Result<Vec<String>> {
        let k = wide(key);
        let mut h: HKEY = std::ptr::null_mut();
        // SAFETY: as in `set`; the name buffer holds the 255-character maximum plus NUL.
        unsafe {
            let r = RegOpenKeyExW(HKEY_CURRENT_USER, k.as_ptr(), 0, KEY_ENUMERATE_SUB_KEYS, &mut h);
            if r == ERROR_FILE_NOT_FOUND {
                return Ok(Vec::new());
            }
            check(r)?;
            let mut out = Vec::new();
            let mut i = 0;
            loop {
                let mut buf = [0u16; 256];
                let mut len = buf.len() as u32;
                let r = RegEnumKeyExW(h, i, buf.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(),
                    std::ptr::null_mut(), std::ptr::null_mut());
                if r == ERROR_NO_MORE_ITEMS {
                    break;
                }
                if r != ERROR_SUCCESS {
                    RegCloseKey(h);
                    return Err(io::Error::from_raw_os_error(r as i32));
                }
                out.push(String::from_utf16_lossy(&buf[..len as usize]));
                i += 1;
            }
            RegCloseKey(h);
            Ok(out)
        }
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
        // The .md file icon is the exe's second icon resource (index 1); index 0 is the app icon.
        assert!(has(&e, r"Software\Classes\md2doc.markdown\DefaultIcon", None, r#""C:\t\md2doc.exe",1"#));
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
        let exe = Path::new(r"C:\t\md2doc.exe");
        let all = app_ops(&root, exe).into_iter().chain(claim_ops(&root)).chain(unregister_ops(&root, |_, _| Some(PROGID.into())));
        for o in all {
            assert!(o.key().starts_with(prefix), "{o:?}");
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
            r"Software\Classes\SystemFileAssociations\.md\shell\md2doc.open".to_string(),
            r"Software\Classes\SystemFileAssociations\.md\shell\md2doc.pdf".to_string(),
            r"Software\Classes\SystemFileAssociations\.markdown\shell\md2doc.open".to_string(),
            r"Software\Classes\SystemFileAssociations\.markdown\shell\md2doc.pdf".to_string(),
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

    const PDF_T: Option<&str> = Some(r#""C:\t\md2doc.exe" --pdf "%1""#);

    #[test]
    fn needs_heal_when_moved() {
        assert!(needs_heal(Some(r#""C:\old\md2doc.exe" "%1""#), Some(r#""C:\old\md2doc.exe" --pdf "%1""#),
            Path::new(r"D:\new\md2doc.exe")));
    }

    #[test]
    fn needs_heal_when_renamed() {
        assert!(needs_heal(Some(r#""C:\t\md2doc.exe" "%1""#), PDF_T, Path::new(r"C:\t\md2doc (1).exe")));
    }

    #[test]
    fn needs_heal_case_insensitive_same_path() {
        assert!(!needs_heal(Some(r#""c:\T\MD2DOC.exe" "%1""#), Some(r#""c:\t\md2doc.EXE" --pdf "%1""#),
            Path::new(r"C:\t\md2doc.exe")));
    }

    #[test]
    fn needs_heal_never_when_unregistered() {
        assert!(!needs_heal(None, None, Path::new(r"C:\t\md2doc.exe")));
        assert!(!needs_heal(None, PDF_T, Path::new(r"C:\t\md2doc.exe")));
    }

    #[test]
    fn needs_heal_adds_verbs_to_an_older_registration() {
        // Registered by v3.24 or earlier at this very path: no right-click verbs yet.
        assert!(needs_heal(Some(r#""C:\t\md2doc.exe" "%1""#), None, Path::new(r"C:\t\md2doc.exe")));
        assert!(!needs_heal(Some(r#""C:\t\md2doc.exe" "%1""#), PDF_T, Path::new(r"C:\t\md2doc.exe")));
    }

    #[test]
    fn right_click_verbs() {
        let (r, exe) = (RegRoot::real(), Path::new(r"C:\md2doc test 測試\md2doc.exe"));
        let e = plan(&r, exe);
        for ext in [".md", ".markdown"] {
            let open = format!(r"Software\Classes\SystemFileAssociations\{ext}\shell\md2doc.open");
            let pdf = format!(r"Software\Classes\SystemFileAssociations\{ext}\shell\md2doc.pdf");
            assert!(has(&e, &open, None, "用 md2doc 開啟"), "{open}");
            assert!(has(&e, &open, Some("MUIVerb"), "用 md2doc 開啟"), "{open}");
            assert!(has(&e, &open, Some("Icon"), r#""C:\md2doc test 測試\md2doc.exe",0"#), "{open}");
            assert!(has(&e, &format!(r"{open}\command"), None, r#""C:\md2doc test 測試\md2doc.exe" "%1""#));
            assert!(has(&e, &pdf, None, "用 md2doc 轉成 PDF"), "{pdf}");
            assert!(has(&e, &pdf, Some("MUIVerb"), "用 md2doc 轉成 PDF"), "{pdf}");
            assert!(has(&e, &pdf, Some("Icon"), r#""C:\md2doc test 測試\md2doc.exe",0"#), "{pdf}");
            assert!(has(&e, &format!(r"{pdf}\command"), None, r#""C:\md2doc test 測試\md2doc.exe" --pdf "%1""#));
            // Unregister deletes each verb whole; claiming the default never touches them.
            assert!(unregister_ops(&r, |_, _| None).contains(&Op::DeleteTree(open.clone())), "{open}");
            assert!(unregister_ops(&r, |_, _| None).contains(&Op::DeleteTree(pdf.clone())), "{pdf}");
            assert!(claim_ops(&r).iter().all(|o| !o.key().contains("SystemFileAssociations")));
        }
        // Self-heal (app_ops) rewrites them with the new path, like DefaultIcon.
        let healed = sets(&app_ops(&r, Path::new(r"D:\new\md2doc.exe")));
        assert!(has(&healed, r"Software\Classes\SystemFileAssociations\.md\shell\md2doc.pdf\command", None,
            r#""D:\new\md2doc.exe" --pdf "%1""#));
        // Nothing on the ProgID's own shell but open: a second copy would list each verb twice.
        assert!(e.iter().all(|x| !x.key.starts_with(r"Software\Classes\md2doc.markdown\shell\md2doc.")));
        assert_eq!(pdf_command(Path::new(r"C:\t\md2doc.exe")), r#""C:\t\md2doc.exe" --pdf "%1""#);
    }

    fn sets(ops: &[Op]) -> Vec<Entry> {
        ops.iter().filter_map(|o| match o { Op::Set(e) => Some(e.clone()), _ => None }).collect()
    }

    const UC_KEYS: [&str; 4] = [
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice",
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoiceLatest",
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.markdown\UserChoice",
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.markdown\UserChoiceLatest",
    ];

    #[test]
    fn claim_default_sets_class_defaults_and_keeps_user_choice() {
        let ops = claim_ops(&RegRoot::real());
        assert_eq!(ops, vec![
            Op::Set(entry(r"Software\Classes\.md", None, PROGID)),
            Op::Set(entry(r"Software\Classes\.markdown", None, PROGID)),
        ]);
    }

    #[test]
    fn app_ops_are_the_v3_20_0_plan() {
        let (r, exe) = (RegRoot::real(), Path::new(r"C:\t\md2doc.exe"));
        assert_eq!(sets(&app_ops(&r, exe)), plan(&r, exe));
        assert_eq!(app_ops(&r, exe).len(), plan(&r, exe).len());
    }

    #[test]
    fn unregister_clears_only_md2docs_defaults() {
        let r = RegRoot::real();
        let choice = |o: &Op| matches!(o, Op::DeleteKey(_)) || matches!(o, Op::DeleteValue(_, None));
        // Everything points at md2doc: all of it goes.
        let ops = unregister_ops(&r, |_, _| Some(PROGID.into()));
        assert!(ops.contains(&Op::DeleteValue(r"Software\Classes\.md".into(), None)));
        assert!(ops.contains(&Op::DeleteValue(r"Software\Classes\.markdown".into(), None)));
        for k in UC_KEYS {
            assert!(ops.contains(&Op::DeleteKey(k.into())), "{k}");
        }
        assert_eq!(ops.len(), 7 + 3 + 2 + 4);
        // Another program's, or none: left alone. md2doc's own keys still go.
        for other in [Some("VSCode.md".to_string()), None] {
            let ops = unregister_ops(&r, |_, _| other.clone());
            assert!(!ops.iter().any(choice), "{ops:?}");
            assert_eq!(ops.len(), 7 + 3);
        }
        // One of each: .md chosen as md2doc (picked by exe), .markdown as VS Code.
        let ops = unregister_ops(&r, |k, n| match (k, n) {
            (k, Some("ProgId")) if k == UC_KEYS[0] => Some(r"Applications\md2doc.exe".into()),
            (k, Some("ProgId")) if k == format!(r"{}\ProgId", UC_KEYS[1]) => Some(PROGID.into()),
            (k, Some("ProgId")) if k == UC_KEYS[2] => Some("VSCode.markdown".into()),
            _ => None,
        });
        assert_eq!(ops.into_iter().filter(choice).collect::<Vec<_>>(),
            vec![Op::DeleteKey(UC_KEYS[0].into()), Op::DeleteKey(UC_KEYS[1].into())]);
        // Never the extension keys whole: other apps' OpenWithProgids live there.
        let ops = unregister_ops(&r, |_, _| Some(PROGID.into()));
        assert!(!ops.contains(&Op::DeleteTree(r"Software\Classes\.md".into())));
        assert!(!ops.contains(&Op::DeleteTree(r"Software\Classes\.markdown".into())));
        for k in owned_keys(&r) {
            assert!(ops.contains(&Op::DeleteTree(k.clone())), "{k}");
        }
        for (k, n) in owned_values(&r) {
            assert!(ops.contains(&Op::DeleteValue(k.clone(), Some(n.clone()))), "{k} {n}");
        }
        assert!(ops.iter().all(|o| !matches!(o, Op::Set(_))));
    }

    #[test]
    fn heal_never_claims_default() {
        // Self-heal runs `register_app`, i.e. `app_ops` only.
        let (r, exe) = (RegRoot::real(), Path::new(r"D:\new\md2doc.exe"));
        let ops = app_ops(&r, exe);
        for o in &ops {
            match o {
                Op::Set(e) => {
                    assert!(!(e.name.is_none() && (e.key == r"Software\Classes\.md" || e.key == r"Software\Classes\.markdown")), "{e:?}");
                    assert!(!e.key.contains("FileExts") && !e.key.contains("UserChoice"), "{e:?}");
                }
                other => panic!("self-heal only writes: {other:?}"),
            }
        }
        for c in claim_ops(&r) {
            assert!(!ops.contains(&c), "{c:?}");
        }
    }

    #[test]
    fn default_icon_is_the_file_icon_and_follows_the_exe() {
        let r = RegRoot::real();
        let key = r"Software\Classes\md2doc.markdown\DefaultIcon";
        let icon = |exe: &str| -> Vec<String> {
            sets(&app_ops(&r, Path::new(exe))).into_iter().filter(|e| e.key == key).map(|e| {
                assert_eq!(e.name, None, "{e:?}");
                e.value
            }).collect()
        };
        assert_eq!(icon(r"C:\md2doc test 測試\md2doc.exe"), vec![r#""C:\md2doc test 測試\md2doc.exe",1"#.to_string()]);
        // Self-heal runs app_ops with the new path, so the icon moves with the exe.
        assert_eq!(icon(r"D:\new place\md2doc.exe"), vec![r#""D:\new place\md2doc.exe",1"#.to_string()]);
        assert_eq!(default_icon(Path::new(r"C:\t\md2doc.exe")), r#""C:\t\md2doc.exe",1"#);
        // Unregister removes it: it sits under the ProgID key, deleted whole.
        assert!(unregister_ops(&r, |_, _| None).contains(&Op::DeleteTree(r"Software\Classes\md2doc.markdown".into())));
        assert!(key.starts_with(&format!(r"{}\", owned_keys(&r)[0])));
        assert!(claim_ops(&r).iter().all(|o| !o.key().ends_with("DefaultIcon")));
    }

    #[test]
    fn test_handler_order() {
        use Handler::*;
        let other = |s: &str| Other(s.to_string());
        // (class default, UserChoice ProgId, UserChoiceLatest ProgId)
        assert_eq!(test_handler(Some(PROGID), None, None), Md2doc);
        assert_eq!(test_handler(Some("Markdown Document"), None, None), other("Markdown Document"));
        assert_eq!(test_handler(None, None, None), NoDefault);
        assert_eq!(test_handler(Some(""), None, None), NoDefault);
        assert_eq!(test_handler(Some(PROGID), Some("Notion.md"), None), other("Notion.md"));
        assert_eq!(test_handler(Some("Other"), Some(PROGID), None), Md2doc);
        assert_eq!(test_handler(Some(PROGID), Some(PROGID), Some("Notion.md")), other("Notion.md"));
        assert_eq!(test_handler(None, Some("Notion.md"), Some(PROGID)), Md2doc);
    }

    #[test]
    fn file_exts_root() {
        assert_eq!(RegRoot::real().file_exts, r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts");
        assert_eq!(RegRoot::from_env_value(Some("ci1")).file_exts,
            r"Software\md2doc-test\ci1\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts");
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

    #[cfg(windows)]
    fn ci_root(suffix: &str) -> Option<RegRoot> {
        if std::env::var("MD2DOC_CI_REGISTRY").as_deref() != Ok("1") {
            return None; // Never touch a developer's real HKCU: CI runners only.
        }
        let id = std::env::var("MD2DOC_REG_ROOT").unwrap_or_else(|_| "ci-local".into());
        let root = RegRoot::from_env_value(Some(&format!("{id}-{suffix}")));
        assert!(root.is_test());
        apply::delete_tree(&root.base().unwrap()).unwrap();
        Some(root)
    }

    /// A fake "Always" choice for every extension, as Explorer would leave it.
    #[cfg(windows)]
    fn plant_user_choice(root: &RegRoot, progid: &str) {
        for ext in EXTENSIONS {
            let [uc, ucl] = root.user_choice_keys(ext);
            apply::set(&entry(&uc, Some("ProgId"), progid)).unwrap();
            apply::set(&entry(&uc, Some("Hash"), "fake")).unwrap();
            apply::set(&entry(format!(r"{ucl}\ProgId"), Some("ProgId"), progid)).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn ci_register_claims_and_unregister_clears_default() {
        let Some(root) = ci_root("default") else { return };
        let exe = Path::new(r"C:\md2doc test 測試\md2doc.exe");
        for ext in EXTENSIONS {
            apply::set(&entry(root.ext_key(ext), None, "Notion-like")).unwrap();
            apply::set(&entry(format!(r"{}\OpenWithProgids", root.ext_key(ext)), Some("Markdown Document"), "")).unwrap();
        }
        plant_user_choice(&root, "Notion-like");
        let answers = || crate::assoc::read_defaults(&root).0;
        let notion = Handler::Other("Notion-like".into());
        assert_eq!(answers(), [notion.clone(), notion.clone()]);

        // The class default is claimed; the user's own choice stays, and still decides.
        register(&root, exe).unwrap();
        for ext in EXTENSIONS {
            assert_eq!(apply::get(&root.ext_key(ext), None).as_deref(), Some(PROGID), "{ext}");
            for k in root.user_choice_keys(ext) {
                assert!(apply::key_exists(&k), "{k} is gone");
            }
        }
        assert_eq!(answers(), [notion.clone(), notion]);
        // No choice made yet: the class default decides.
        for ext in EXTENSIONS {
            for k in root.user_choice_keys(ext) {
                apply::delete_key(&k).unwrap();
            }
        }
        assert_eq!(answers(), [Handler::Md2doc, Handler::Md2doc]);

        // Another program's default and choice survive Unregister.
        plant_user_choice(&root, "Other");
        for ext in EXTENSIONS {
            apply::set(&entry(root.ext_key(ext), None, "Other")).unwrap();
        }
        unregister(&root).unwrap();
        for ext in EXTENSIONS {
            assert_eq!(apply::get(&root.ext_key(ext), None).as_deref(), Some("Other"), "{ext}");
            for k in root.user_choice_keys(ext) {
                assert!(apply::key_exists(&k), "{k} is gone");
            }
        }
        // md2doc's own do not.
        register(&root, exe).unwrap();
        plant_user_choice(&root, PROGID);
        unregister(&root).unwrap();
        for ext in EXTENSIONS {
            assert_eq!(apply::get(&root.ext_key(ext), None), None, "{ext} class default still set");
            for k in root.user_choice_keys(ext) {
                assert!(!apply::key_exists(&k), "{k} still exists");
            }
            let owp = format!(r"{}\OpenWithProgids", root.ext_key(ext));
            assert_eq!(apply::get(&owp, Some("Markdown Document")).as_deref(), Some(""), "{owp}");
            assert_eq!(apply::get(&owp, Some(PROGID)), None, "{owp}");
        }
        assert_eq!(answers(), [Handler::NoDefault, Handler::NoDefault]);
        apply::delete_tree(&root.base().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn ci_heal_rewrites_paths_only() {
        let Some(root) = ci_root("heal") else { return };
        let (old, new) = (Path::new(r"C:\old place\md2doc.exe"), Path::new(r"D:\new place\md2doc.exe"));
        register(&root, old).unwrap();
        for ext in EXTENSIONS {
            apply::set(&entry(root.ext_key(ext), None, "Other")).unwrap();
        }
        assert!(needs_heal(read_command(&root).as_deref(), read_pdf_verb(&root).as_deref(), new));
        let icon_key = format!(r"{}\DefaultIcon", root.progid_key());
        assert_eq!(apply::get(&icon_key, None).as_deref(), Some(default_icon(old).as_str()));
        heal(&root, new).unwrap();
        assert_eq!(read_command(&root).as_deref(), Some(open_command(new).as_str()));
        // The .md file icon and the right-click verbs move with the exe too.
        assert_eq!(apply::get(&icon_key, None).as_deref(), Some(default_icon(new).as_str()));
        assert_eq!(read_pdf_verb(&root).as_deref(), Some(pdf_command(new).as_str()));
        assert!(!needs_heal(read_command(&root).as_deref(), read_pdf_verb(&root).as_deref(), new));
        for ext in EXTENSIONS {
            assert_eq!(apply::get(&root.ext_key(ext), None).as_deref(), Some("Other"), "{ext}");
            for k in root.user_choice_keys(ext) {
                assert!(!apply::key_exists(&k), "{k}");
            }
        }
        apply::delete_tree(&root.base().unwrap()).unwrap();
    }
}
