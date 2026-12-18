//! Native dialogs. Copy is Traditional Chinese (zh-TW), matching md2doc's UI
//! since v3.25.0; the log files stay English (diagnostic).
//!
//! The status dialog is a TaskDialog whose four custom buttons are command
//! links (`TDF_USE_COMMAND_LINKS`): stacked vertically, full width, in the
//! order of `BUTTONS`, Close the last of them (v3.25.0, owner decision; until
//! then one horizontal row). Custom buttons, not the common Close button, so
//! every label is exactly this copy whatever the Windows display language.
//! The text is drawn in the system UI font, which Windows links to a CJK face.
//! It needs Common Controls v6, which build.rs embeds through md2doc.exe.manifest.

use crate::registry::DefaultState;

pub const SETTINGS_URI: &str = "ms-settings:defaultapps";

const ID_REGISTER: i32 = 100;
const ID_UNREGISTER: i32 = 101;
const ID_SETTINGS: i32 = 102;
const ID_CLOSE: i32 = 103;
/// v3.33.0: 下載新版, first, only when settings.json offers a newer version.
const ID_DOWNLOAD: i32 = 104;

pub const BUTTONS: [(i32, &str); 4] = [
    (ID_REGISTER, "設為 .md 的預設程式"),
    (ID_UNREGISTER, "取消登記"),
    (ID_SETTINGS, "開啟 Windows 預設應用程式設定"),
    (ID_CLOSE, "關閉"),
];

/// `TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS`: Esc and the title
/// bar's ✕ still close the dialog, and the buttons stack as command links.
/// Spelled as numbers so the Linux tests can pin it; the Windows build checks
/// it against windows-sys's constants.
pub const DIALOG_FLAGS: i32 = 0x0008 | 0x0010;

/// The error MessageBox's title and the dialog's window title.
pub const TITLE: &str = "md2doc";

pub fn register_failed(e: &dyn std::fmt::Display) -> String {
    format!("登記失敗：{e}")
}

pub fn unregister_failed(e: &dyn std::fmt::Display) -> String {
    format!("取消登記失敗：{e}")
}

/// The exe path inside a registered open command (`"<exe>" "%1"`).
fn exe_of_command(cmd: &str) -> &str {
    let cmd = cmd.trim();
    match cmd.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(rest),
        None => cmd.split(" \"%1\"").next().unwrap_or(cmd).split(" %1").next().unwrap_or(cmd),
    }
}

/// Shown under the buttons (the dialog's footer).
pub const UNREGISTER_NOTE: &str =
    "取消登記也會清除 .md 與 .markdown 的預設程式，之後 Windows 會再問你要用哪個程式開啟。";

/// Whether a double-click on a `.md` opens md2doc (issue #97).
pub fn default_line(state: DefaultState) -> &'static str {
    match state {
        DefaultState::Md2doc => "按兩下 .md 檔會用 md2doc 開啟。",
        DefaultState::Other => "按兩下 .md 檔會用其他程式開啟。",
        DefaultState::NoDefault => ".md 檔目前沒有預設程式。",
    }
}

/// The dialog's status: registration, then what a double-click runs.
pub fn full_status(version: &str, command: Option<&str>, state: DefaultState) -> String {
    format!("{}\n{}", status_text(version, command), default_line(state))
}

pub fn status_text(version: &str, command: Option<&str>) -> String {
    match command {
        None => format!("md2doc {version}\n尚未登記為 .md 的開啟程式。"),
        Some(c) => format!("md2doc {version}\n已登記為 .md 與 .markdown 的開啟程式：\n{}", exe_of_command(c)),
    }
}

/// The command links top to bottom: 下載新版 first when there is an offer,
/// then the four of `BUTTONS`.
pub fn dialog_buttons(download: Option<String>) -> Vec<(i32, String)> {
    let mut out: Vec<(i32, String)> = download.into_iter().map(|l| (ID_DOWNLOAD, l)).collect();
    out.extend(BUTTONS.iter().map(|(id, l)| (*id, l.to_string())));
    out
}

/// A modal error box titled "md2doc".
#[cfg(windows)]
pub fn error(text: &str) {
    use crate::registry::apply::wide;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let (text, title) = (wide(text), wide(TITLE));
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

#[cfg(windows)]
pub use self::win::show_main;
#[cfg(windows)]
pub use crate::update_dialog::notice;
#[cfg(windows)]
pub(crate) use self::win::set_window_icon;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::registry::{self, apply::wide, RegRoot};
    use std::path::{Path, PathBuf};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM};
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TDE_CONTENT,
        TDF_ALLOW_DIALOG_CANCELLATION, TDF_USE_COMMAND_LINKS, TDM_ENABLE_BUTTON, TDM_SET_ELEMENT_TEXT,
        TDN_BUTTON_CLICKED, TDN_CREATED,
    };

    const _: () = assert!(DIALOG_FLAGS == (TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS));
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageW, SW_SHOWNORMAL};
    use windows_sys::core::HRESULT;

    struct State {
        root: RegRoot,
        exe: PathBuf,
        /// v3.33.0: the newer version the edit page found, if any (update.rs).
        offer: Option<crate::update::Offer>,
        /// v3.36.0: the offer installs in place (not switched off, folder writable).
        install: bool,
        /// Set when 「更新到 X.Y.Z」 was pressed: the dialog closes, then the update runs.
        chosen_install: bool,
        /// Kept alive while the dialog may still be reading it.
        content: Vec<u16>,
    }

    impl State {
        fn status(&self, note: Option<String>) -> (String, bool) {
            let cmd = registry::read_command(&self.root);
            let state = registry::read_default_state(&self.root);
            let mut text = full_status(crate::VERSION, cmd.as_deref(), state);
            if let Some(o) = &self.offer {
                text.push('\n');
                text.push_str(&crate::update::offer_line(o));
            }
            if let Some(n) = note {
                text.push_str("\n\n");
                text.push_str(&n);
            }
            (text, cmd.is_some())
        }

        /// Shows the current status, and enables Unregister only when registered.
        fn refresh(&mut self, hwnd: HWND, note: Option<String>) {
            let (text, registered) = self.status(note);
            self.content = wide(&text);
            // SAFETY: hwnd is the live dialog; `content` outlives the message.
            unsafe {
                SendMessageW(hwnd, TDM_SET_ELEMENT_TEXT as u32, TDE_CONTENT as WPARAM, self.content.as_ptr() as LPARAM);
                SendMessageW(hwnd, TDM_ENABLE_BUTTON as u32, ID_UNREGISTER as WPARAM, registered as LPARAM);
            }
        }
    }

    /// The title bar and Alt+Tab show md2doc's app icon (resource 1, index 0),
    /// not the generic one a TaskDialog gets. A missing resource leaves the default.
    pub(crate) fn set_window_icon(hwnd: HWND) {
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, LoadImageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON,
            WM_SETICON,
        };
        // MAKEINTRESOURCEW: build.rs gives the app icon resource ID index + 1.
        let id = (crate::registry::APP_ICON_INDEX + 1) as usize as *const u16;
        // SAFETY: GetModuleHandleW(null) is this exe; LoadImageW reads its resources and
        // returns null when the icon is missing; the window keeps the icons it is sent.
        unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            for (which, metric) in [(ICON_BIG, SM_CXICON), (ICON_SMALL, SM_CXSMICON)] {
                let px = GetSystemMetrics(metric);
                let icon = LoadImageW(module, id, IMAGE_ICON, px, px, LR_DEFAULTCOLOR);
                if !icon.is_null() {
                    SendMessageW(hwnd, WM_SETICON, which as WPARAM, icon as LPARAM);
                }
            }
        }
    }

    unsafe extern "system" fn callback(
        hwnd: HWND,
        msg: TASKDIALOG_NOTIFICATIONS,
        wparam: WPARAM,
        _lparam: LPARAM,
        data: isize,
    ) -> HRESULT {
        // SAFETY: `data` is the &mut State passed by show_main, alive for the whole dialog.
        let state = unsafe { &mut *(data as *mut State) };
        match msg {
            TDN_CREATED => {
                set_window_icon(hwnd);
                state.refresh(hwnd, None);
                S_OK
            }
            TDN_BUTTON_CLICKED => match wparam as i32 {
                ID_REGISTER => {
                    let note = registry::register(&state.root, &state.exe).err().map(|e| register_failed(&e));
                    state.refresh(hwnd, note);
                    S_FALSE // keep the dialog open
                }
                ID_UNREGISTER => {
                    let note = registry::unregister(&state.root).err().map(|e| unregister_failed(&e));
                    state.refresh(hwnd, note);
                    S_FALSE
                }
                ID_DOWNLOAD if state.install => {
                    state.chosen_install = true;
                    S_OK // close; show_main runs the update after
                }
                ID_DOWNLOAD => {
                    if let Some(o) = &state.offer {
                        let (verb, uri) = (wide("open"), wide(&o.url));
                        // SAFETY: NUL-terminated buffers that outlive the call.
                        unsafe {
                            ShellExecuteW(hwnd, verb.as_ptr(), uri.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL);
                        }
                    }
                    S_FALSE
                }
                ID_SETTINGS => {
                    let (verb, uri) = (wide("open"), wide(SETTINGS_URI));
                    // SAFETY: NUL-terminated buffers that outlive the call.
                    unsafe {
                        ShellExecuteW(hwnd, verb.as_ptr(), uri.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL);
                    }
                    S_FALSE
                }
                _ => S_OK, // Close, or Esc / the title bar's X (IDCANCEL)
            },
            _ => S_OK,
        }
    }

    /// The no-argument dialog: status, then four stacked command links (make default /
    /// unregister / settings / close), with what Unregister does to the default app
    /// in the footer.
    pub fn show_main(root: &RegRoot, exe: &Path) {
        let app_root = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        // The version updates compare against (a test-update build may pretend to be older).
        let offer = crate::update::current_offer(&app_root, &crate::selfupdate::run::current_version());
        let install = offer.is_some() && crate::selfupdate::run::can_install(&app_root);
        let mut state = State { root: root.clone(), exe: exe.to_path_buf(), offer, install, chosen_install: false, content: Vec::new() };
        let (text, _) = state.status(None);
        state.content = wide(&text);
        let title = wide(TITLE);
        let footer = wide(UNREGISTER_NOTE);
        let ids = dialog_buttons(state.offer.as_ref().map(|o| crate::update::offer_button(o, state.install)));
        let labels: Vec<Vec<u16>> = ids.iter().map(|(_, l)| wide(l)).collect();
        let buttons: Vec<TASKDIALOG_BUTTON> = ids
            .iter()
            .zip(&labels)
            .map(|((id, _), l)| TASKDIALOG_BUTTON { nButtonID: *id, pszButtonText: l.as_ptr() })
            .collect();
        // SAFETY: a zeroed TASKDIALOGCONFIG is the documented "all defaults" value.
        let mut cfg: TASKDIALOGCONFIG = unsafe { std::mem::zeroed() };
        cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
        cfg.dwFlags = DIALOG_FLAGS;
        cfg.pszWindowTitle = title.as_ptr();
        cfg.pszContent = state.content.as_ptr();
        cfg.pszFooter = footer.as_ptr();
        cfg.cButtons = buttons.len() as u32;
        cfg.pButtons = buttons.as_ptr();
        cfg.nDefaultButton = ID_CLOSE;
        cfg.pfCallback = Some(callback);
        cfg.lpCallbackData = &mut state as *mut State as isize;
        // SAFETY: every pointer in cfg refers to locals that outlive this call.
        unsafe {
            TaskDialogIndirect(&cfg, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
        }
        if state.chosen_install {
            if let Some(o) = &state.offer {
                crate::update_dialog::install(exe, &o.version, &o.url);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_unregistered() {
        assert_eq!(status_text("3.19.0", None), "md2doc 3.19.0\n尚未登記為 .md 的開啟程式。");
    }

    #[test]
    fn status_registered() {
        assert_eq!(
            status_text("3.19.0", Some(r#""C:\t\md2doc.exe" "%1""#)),
            "md2doc 3.19.0\n已登記為 .md 與 .markdown 的開啟程式：\nC:\\t\\md2doc.exe"
        );
    }

    #[test]
    fn status_registered_with_spaces_and_unquoted() {
        assert_eq!(
            status_text("1.0.0", Some(r#""C:\My Apps\md2doc\md2doc.exe" "%1""#)),
            "md2doc 1.0.0\n已登記為 .md 與 .markdown 的開啟程式：\nC:\\My Apps\\md2doc\\md2doc.exe"
        );
        assert_eq!(
            status_text("1.0.0", Some(r"C:\t\md2doc.exe %1")),
            "md2doc 1.0.0\n已登記為 .md 與 .markdown 的開啟程式：\nC:\\t\\md2doc.exe"
        );
    }

    #[test]
    fn status_default_line() {
        use crate::registry::DefaultState::*;
        assert_eq!(default_line(Md2doc), "按兩下 .md 檔會用 md2doc 開啟。");
        assert_eq!(default_line(Other), "按兩下 .md 檔會用其他程式開啟。");
        assert_eq!(default_line(NoDefault), ".md 檔目前沒有預設程式。");
        assert_eq!(
            full_status("3.20.1", Some(r#""C:\t\md2doc.exe" "%1""#), Md2doc),
            "md2doc 3.20.1\n已登記為 .md 與 .markdown 的開啟程式：\nC:\\t\\md2doc.exe\n按兩下 .md 檔會用 md2doc 開啟。"
        );
        assert_eq!(
            full_status("3.20.1", None, NoDefault),
            "md2doc 3.20.1\n尚未登記為 .md 的開啟程式。\n.md 檔目前沒有預設程式。"
        );
        assert_eq!(
            UNREGISTER_NOTE,
            "取消登記也會清除 .md 與 .markdown 的預設程式，之後 Windows 會再問你要用哪個程式開啟。"
        );
    }

    #[test]
    fn download_link_only_with_an_offer() {
        assert_eq!(dialog_buttons(None).iter().map(|(id, _)| *id).collect::<Vec<_>>(),
            vec![ID_REGISTER, ID_UNREGISTER, ID_SETTINGS, ID_CLOSE]);
        let with = dialog_buttons(Some("下載新版 3.32.0\nx".into()));
        assert_eq!(with.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
            vec![ID_DOWNLOAD, ID_REGISTER, ID_UNREGISTER, ID_SETTINGS, ID_CLOSE]);
        assert_eq!(with[0].1, "下載新版 3.32.0\nx");
    }

    #[test]
    fn button_labels_exact() {
        // Top to bottom: the dialog stacks them as command links in this order.
        assert_eq!(BUTTONS.map(|(_, l)| l), [
            "設為 .md 的預設程式",
            "取消登記",
            "開啟 Windows 預設應用程式設定",
            "關閉",
        ]);
        assert_eq!(BUTTONS.map(|(id, _)| id), [ID_REGISTER, ID_UNREGISTER, ID_SETTINGS, ID_CLOSE]);
        assert_eq!(SETTINGS_URI, "ms-settings:defaultapps");
    }

    #[test]
    fn command_links_and_cancellation() {
        // TDF_ALLOW_DIALOG_CANCELLATION (0x08): Esc and ✕ close; TDF_USE_COMMAND_LINKS (0x10): vertical.
        assert_eq!(DIALOG_FLAGS, 0x18);
        assert_eq!(TITLE, "md2doc");
    }

    #[test]
    fn error_texts() {
        let e = std::io::Error::other("拒絕存取。");
        assert_eq!(register_failed(&e), "登記失敗：拒絕存取。");
        assert_eq!(unregister_failed(&e), "取消登記失敗：拒絕存取。");
    }
}
