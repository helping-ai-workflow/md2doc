//! Native dialogs. Copy is English, matching md2doc's UI.
//!
//! The status dialog is a TaskDialog with four custom buttons: the native look
//! on Windows 10/11 for a few lines of code, and custom buttons (not the common
//! Close button) so every label is exactly the English copy whatever the
//! Windows display language. It needs Common Controls v6, which build.rs
//! embeds through md2doc.exe.manifest.

use crate::registry::DefaultState;

pub const SETTINGS_URI: &str = "ms-settings:defaultapps";

const ID_REGISTER: i32 = 100;
const ID_UNREGISTER: i32 = 101;
const ID_SETTINGS: i32 = 102;
const ID_CLOSE: i32 = 103;

pub const BUTTONS: [(i32, &str); 4] = [
    (ID_REGISTER, "Make md2doc the .md app"),
    (ID_UNREGISTER, "Unregister"),
    (ID_SETTINGS, "Open Windows default apps settings"),
    (ID_CLOSE, "Close"),
];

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
    "Unregistering also clears the default app for .md and .markdown; Windows will ask which app to use.";

/// Whether a double-click on a `.md` opens md2doc (issue #97).
pub fn default_line(state: DefaultState) -> &'static str {
    match state {
        DefaultState::Md2doc => "Double-click opens .md files in md2doc.",
        DefaultState::Other => "Double-click opens .md files in another app.",
        DefaultState::NoDefault => ".md files have no default app.",
    }
}

/// The dialog's status: registration, then what a double-click runs.
pub fn full_status(version: &str, command: Option<&str>, state: DefaultState) -> String {
    format!("{}\n{}", status_text(version, command), default_line(state))
}

pub fn status_text(version: &str, command: Option<&str>) -> String {
    match command {
        None => format!("md2doc {version}\nNot registered as a .md app."),
        Some(c) => format!("md2doc {version}\nRegistered for .md and .markdown:\n{}", exe_of_command(c)),
    }
}

/// A modal error box titled "md2doc".
#[cfg(windows)]
pub fn error(text: &str) {
    use crate::registry::apply::wide;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let (text, title) = (wide(text), wide("md2doc"));
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

#[cfg(windows)]
pub use self::win::show_main;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::registry::{self, apply::wide, RegRoot};
    use std::path::{Path, PathBuf};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM};
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TDE_CONTENT,
        TDF_ALLOW_DIALOG_CANCELLATION, TDM_ENABLE_BUTTON, TDM_SET_ELEMENT_TEXT, TDN_BUTTON_CLICKED,
        TDN_CREATED,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageW, SW_SHOWNORMAL};
    use windows_sys::core::HRESULT;

    struct State {
        root: RegRoot,
        exe: PathBuf,
        /// Kept alive while the dialog may still be reading it.
        content: Vec<u16>,
    }

    impl State {
        fn status(&self, note: Option<String>) -> (String, bool) {
            let cmd = registry::read_command(&self.root);
            let state = registry::read_default_state(&self.root);
            let mut text = full_status(crate::VERSION, cmd.as_deref(), state);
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
    fn set_window_icon(hwnd: HWND) {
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
                    let note = registry::register(&state.root, &state.exe).err().map(|e| format!("Registration failed: {e}"));
                    state.refresh(hwnd, note);
                    S_FALSE // keep the dialog open
                }
                ID_UNREGISTER => {
                    let note = registry::unregister(&state.root).err().map(|e| format!("Unregister failed: {e}"));
                    state.refresh(hwnd, note);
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

    /// The no-argument dialog: status plus Make default / Unregister / settings / Close,
    /// with what Unregister does to the default app in the footer.
    pub fn show_main(root: &RegRoot, exe: &Path) {
        let mut state = State { root: root.clone(), exe: exe.to_path_buf(), content: Vec::new() };
        let (text, _) = state.status(None);
        state.content = wide(&text);
        let title = wide("md2doc");
        let footer = wide(UNREGISTER_NOTE);
        let labels: Vec<Vec<u16>> = BUTTONS.iter().map(|(_, l)| wide(l)).collect();
        let buttons: Vec<TASKDIALOG_BUTTON> = BUTTONS
            .iter()
            .zip(&labels)
            .map(|((id, _), l)| TASKDIALOG_BUTTON { nButtonID: *id, pszButtonText: l.as_ptr() })
            .collect();
        // SAFETY: a zeroed TASKDIALOGCONFIG is the documented "all defaults" value.
        let mut cfg: TASKDIALOGCONFIG = unsafe { std::mem::zeroed() };
        cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
        cfg.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION;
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_unregistered() {
        assert_eq!(status_text("3.19.0", None), "md2doc 3.19.0\nNot registered as a .md app.");
    }

    #[test]
    fn status_registered() {
        assert_eq!(
            status_text("3.19.0", Some(r#""C:\t\md2doc.exe" "%1""#)),
            "md2doc 3.19.0\nRegistered for .md and .markdown:\nC:\\t\\md2doc.exe"
        );
    }

    #[test]
    fn status_registered_with_spaces_and_unquoted() {
        assert_eq!(
            status_text("1.0.0", Some(r#""C:\My Apps\md2doc\md2doc.exe" "%1""#)),
            "md2doc 1.0.0\nRegistered for .md and .markdown:\nC:\\My Apps\\md2doc\\md2doc.exe"
        );
        assert_eq!(
            status_text("1.0.0", Some(r"C:\t\md2doc.exe %1")),
            "md2doc 1.0.0\nRegistered for .md and .markdown:\nC:\\t\\md2doc.exe"
        );
    }

    #[test]
    fn status_default_line() {
        use crate::registry::DefaultState::*;
        assert_eq!(default_line(Md2doc), "Double-click opens .md files in md2doc.");
        assert_eq!(default_line(Other), "Double-click opens .md files in another app.");
        assert_eq!(default_line(NoDefault), ".md files have no default app.");
        assert_eq!(
            full_status("3.20.1", Some(r#""C:\t\md2doc.exe" "%1""#), Md2doc),
            "md2doc 3.20.1\nRegistered for .md and .markdown:\nC:\\t\\md2doc.exe\nDouble-click opens .md files in md2doc."
        );
        assert_eq!(
            full_status("3.20.1", None, NoDefault),
            "md2doc 3.20.1\nNot registered as a .md app.\n.md files have no default app."
        );
        assert_eq!(
            UNREGISTER_NOTE,
            "Unregistering also clears the default app for .md and .markdown; Windows will ask which app to use."
        );
    }

    #[test]
    fn button_labels_exact() {
        assert_eq!(BUTTONS.map(|(_, l)| l), [
            "Make md2doc the .md app",
            "Unregister",
            "Open Windows default apps settings",
            "Close",
        ]);
        assert_eq!(SETTINGS_URI, "ms-settings:defaultapps");
    }
}
