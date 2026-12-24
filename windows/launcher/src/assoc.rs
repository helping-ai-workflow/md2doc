//! Which program Windows really runs for `.md` / `.markdown`, and the Settings
//! page where the user changes it (v3.42.1).
//!
//! Registering writes the class default, but Windows does not have to use it:
//! once another program is also registered for the extension, it keeps the
//! program used last, or asks (measured on Windows 11 25H2: VS Code stayed the
//! `.md` app after every write had succeeded). So the dialog and
//! `--status-json` ask Windows (`AssocQueryStringW`) instead of reading back
//! what md2doc wrote, and the last step is the user's, in Settings.
//!
//! The decisions are pure and tested on Linux. Under the registry test root
//! nothing here asks the real Windows or opens a window: the answer comes from
//! the test root's keys (`registry::read_test_handler`).
use crate::registry::{APP_EXE_KEY, EXTENSIONS, PROGID};

/// What a double-click on one extension runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Handler {
    Md2doc,
    /// Another program, by the name Windows shows for it.
    Other(String),
    /// None chosen: Windows asks.
    NoDefault,
}

/// One answer per entry of `EXTENSIONS`, in that order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Defaults(pub [Handler; 2]);

impl Defaults {
    pub fn iter(&self) -> impl Iterator<Item = (&'static str, &Handler)> {
        EXTENSIONS.into_iter().zip(&self.0)
    }
    /// `.md` opens in md2doc (`--status-json`'s `isDefault`).
    pub fn md_is_default(&self) -> bool {
        self.0[0] == Handler::Md2doc
    }
    /// The extensions that do not open in md2doc yet.
    pub fn pending(&self) -> Vec<&'static str> {
        self.iter().filter(|(_, h)| **h != Handler::Md2doc).map(|(ext, _)| ext).collect()
    }
}

fn non_empty(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

/// The two ProgIDs that mean md2doc: its own, and the one Explorer uses for an
/// exe picked by hand.
pub fn is_md2doc(progid: &str) -> bool {
    let p = progid.trim();
    p.eq_ignore_ascii_case(PROGID) || p.eq_ignore_ascii_case(&format!(r"Applications\{APP_EXE_KEY}"))
}

/// From the ProgID in effect and the program's display name (either may be missing).
pub fn classify(progid: Option<&str>, app_name: Option<&str>) -> Handler {
    match non_empty(progid) {
        None => Handler::NoDefault,
        // What AssocQueryString answers when there is no association at all.
        Some(p) if p.eq_ignore_ascii_case("Unknown") => Handler::NoDefault,
        Some(p) if is_md2doc(p) => Handler::Md2doc,
        Some(p) => Handler::Other(non_empty(app_name).unwrap_or(p).to_string()),
    }
}

/// Where the user was sent to choose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsPage {
    /// Settings' own page for md2doc, listing `.md` and `.markdown`.
    Md2doc,
    /// The general "Default apps" page.
    General,
}

pub const SETTINGS_URI: &str = "ms-settings:defaultapps";
/// `registeredAppUser` is the value name under HKCU\Software\RegisteredApplications.
pub const SETTINGS_URI_MD2DOC: &str = "ms-settings:defaultapps?registeredAppUser=md2doc";

/// The page exists only while md2doc is registered, and the link to it only on
/// Windows 11 21H2 / 22H2 with the 2023-04 update, and 23H2 or later
/// (learn.microsoft.com, "Launch the Default Apps settings page").
pub fn settings_page(build: u32, ubr: u32, registered: bool) -> SettingsPage {
    let linkable = match build {
        22000 => ubr >= 1817,
        22621 => ubr >= 1555,
        b => b >= 22631,
    };
    if registered && linkable { SettingsPage::Md2doc } else { SettingsPage::General }
}

pub fn settings_uri(page: SettingsPage) -> &'static str {
    match page {
        SettingsPage::Md2doc => SETTINGS_URI_MD2DOC,
        SettingsPage::General => SETTINGS_URI,
    }
}

#[cfg(windows)]
pub use self::win::{open_settings, read_defaults};

#[cfg(windows)]
mod win {
    use super::*;
    use crate::registry::{self, apply, RegRoot};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    use windows_sys::Win32::UI::Shell::{
        AssocQueryStringW, ShellExecuteW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR, ASSOCSTR_FRIENDLYAPPNAME, ASSOCSTR_PROGID,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn query(ext: &str, what: ASSOCSTR) -> Option<String> {
        let ext = apply::wide(ext);
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        // SAFETY: NUL-terminated input; `len` is the buffer's size in characters.
        let hr = unsafe {
            AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN, what, ext.as_ptr(), std::ptr::null(), buf.as_mut_ptr(), &mut len)
        };
        if hr != 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..end]))
    }

    /// Windows' own answer; under the test root, the test root's keys.
    pub fn read_defaults(root: &RegRoot) -> Defaults {
        Defaults(EXTENSIONS.map(|ext| {
            if root.is_test() {
                registry::read_test_handler(root, ext)
            } else {
                classify(query(ext, ASSOCSTR_PROGID).as_deref(), query(ext, ASSOCSTR_FRIENDLYAPPNAME).as_deref())
            }
        }))
    }

    /// Opens the best Settings page this Windows has; false when it did not
    /// open. The test root opens nothing.
    pub fn open_settings(root: &RegRoot, owner: HWND) -> bool {
        if root.is_test() {
            return true;
        }
        let registered = registry::read_command(root).is_some();
        const CV: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let build = apply::get_in(HKEY_LOCAL_MACHINE, CV, Some("CurrentBuildNumber")).and_then(|b| b.parse().ok());
        let ubr = apply::get_dword_in(HKEY_LOCAL_MACHINE, CV, "UBR");
        let page = settings_page(build.unwrap_or(0), ubr.unwrap_or(0), registered);
        let (verb, uri) = (apply::wide("open"), apply::wide(settings_uri(page)));
        // SAFETY: NUL-terminated buffers that outlive the call.
        let r = unsafe {
            ShellExecuteW(owner, verb.as_ptr(), uri.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
        };
        // ShellExecuteW: anything up to 32 is an error code.
        r as isize > 32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_windows_answers() {
        // Measured on Windows 11 25H2 right after --register: VS Code stayed.
        assert_eq!(classify(Some("VSCode.md"), Some("Visual Studio Code")), Handler::Other("Visual Studio Code".into()));
        assert_eq!(classify(Some("md2doc.markdown"), Some("md2doc")), Handler::Md2doc);
        assert_eq!(classify(Some(r"applications\MD2DOC.exe"), None), Handler::Md2doc);
        assert_eq!(classify(None, None), Handler::NoDefault);
        assert_eq!(classify(Some(" "), None), Handler::NoDefault);
        assert_eq!(classify(Some("Unknown"), Some("挑選應用程式")), Handler::NoDefault);
        // No display name: the ProgID is better than nothing.
        assert_eq!(classify(Some("Some.Prog"), None), Handler::Other("Some.Prog".into()));
        assert_eq!(classify(Some("Some.Prog"), Some("")), Handler::Other("Some.Prog".into()));
        // Another program that only calls itself md2doc is not md2doc.
        assert_eq!(classify(Some("Fake"), Some("md2doc")), Handler::Other("md2doc".into()));
    }

    #[test]
    fn pending_lists_each_extension() {
        use Handler::*;
        let vs = || Other("Visual Studio Code".into());
        assert_eq!(Defaults([vs(), NoDefault]).pending(), vec![".md", ".markdown"]);
        assert_eq!(Defaults([Md2doc, NoDefault]).pending(), vec![".markdown"]);
        assert_eq!(Defaults([vs(), Md2doc]).pending(), vec![".md"]);
        assert!(Defaults([Md2doc, Md2doc]).pending().is_empty());
        assert!(Defaults([Md2doc, NoDefault]).md_is_default());
        assert!(!Defaults([vs(), Md2doc]).md_is_default());
        assert!(!Defaults([NoDefault, Md2doc]).md_is_default());
    }

    #[test]
    fn settings_page_by_windows_version() {
        use SettingsPage::*;
        assert_eq!(settings_page(26200, 10251, true), Md2doc);
        assert_eq!(settings_page(22631, 0, true), Md2doc);
        assert_eq!(settings_page(22621, 1555, true), Md2doc);
        assert_eq!(settings_page(22621, 1554, true), General);
        assert_eq!(settings_page(22000, 1817, true), Md2doc);
        assert_eq!(settings_page(22000, 1816, true), General);
        assert_eq!(settings_page(19045, 9999, true), General); // Windows 10
        assert_eq!(settings_page(0, 0, true), General); // version unreadable
        assert_eq!(settings_page(26200, 10251, false), General); // no page before registering
        assert_eq!(settings_uri(Md2doc), "ms-settings:defaultapps?registeredAppUser=md2doc");
        assert_eq!(settings_uri(General), "ms-settings:defaultapps");
        // The query names the RegisteredApplications value registry.rs writes.
        assert!(SETTINGS_URI_MD2DOC.ends_with(&format!("={}", crate::registry::APP_NAME)));
    }
}
