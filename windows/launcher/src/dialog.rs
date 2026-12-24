//! Native dialogs. Copy is Traditional Chinese (zh-TW), matching md2doc's UI
//! since v3.25.0; the log files stay English (diagnostic).
//!
//! The status dialog (v3.42.1, approved preview md2doc-9dbb v4) is a TaskDialog
//! with one heading, one line and two command links, 啟用 / 停用 md2doc, plus the
//! update offer on top when there is one. ✕ and Esc close it. The text is always
//! exactly those two lines and is changed with `TDM_UPDATE_ELEMENT_TEXT`, which
//! does not lay the dialog out again: nothing moves or flickers. Anything longer
//! (a failure) goes to a message box, never into the dialog.
//! The text is drawn in the system UI font, which Windows links to a CJK face.
//! It needs Common Controls v6, which build.rs embeds through md2doc.exe.manifest.

use crate::assoc::{Defaults, Handler};
use std::path::Path;

const ID_ENABLE: i32 = 100;
const ID_DISABLE: i32 = 101;
/// v3.33.0: the newer version, first, only when settings.json offers one.
const ID_DOWNLOAD: i32 = 104;

/// Label, then the note a command link draws under it.
pub const BUTTONS: [(i32, &str); 2] = [
    (ID_ENABLE, "啟用 md2doc\n註冊 md2doc 工具，並開啟 md 預設程式設定畫面"),
    (ID_DISABLE, "停用 md2doc\n註銷 md2doc 工具"),
];

/// `TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS | TDF_CALLBACK_TIMER`:
/// Esc and the title bar's ✕ close the dialog, the buttons stack as command
/// links, and the timer re-reads the default app.
/// Spelled as numbers so the Linux tests can pin it; the Windows build checks
/// it against windows-sys's constants.
pub const DIALOG_FLAGS: i32 = 0x0008 | 0x0010 | 0x0800;

/// The dialog's width in dialog units: fixed, so that the longest line fits on
/// one line whatever is shown first.
pub const DIALOG_WIDTH: u32 = 240;

/// How often the open dialog asks Windows again, so a choice made in Settings shows up.
pub const REFRESH_MS: u32 = 1000;

/// The message boxes' title.
pub const TITLE: &str = "md2doc";

/// The status dialog's title: this copy's version.
pub fn window_title(version: &str) -> String {
    format!("{TITLE} {version}")
}

pub fn register_failed(e: &dyn std::fmt::Display) -> String {
    format!("登記失敗：{e}")
}

pub fn unregister_failed(e: &dyn std::fmt::Display) -> String {
    format!("取消登記失敗：{e}")
}

/// Settings did not open: how to get there by hand.
pub fn settings_failed(d: &Defaults) -> String {
    let pending = d.pending();
    let exts = if pending.is_empty() { crate::registry::EXTENSIONS.to_vec() } else { pending };
    format!("無法打開 Windows 設定。請自行打開「設定」的「預設應用程式」，把 {} 改成 md2doc。", exts.join(" 和 "))
}

/// Everything the dialog shows that can change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct View {
    pub heading: &'static str,
    pub line: String,
    pub can_enable: bool,
    pub can_disable: bool,
}

/// A program's name, cut so the line stays one line. Measured in columns: a
/// CJK character is twice as wide as a Latin one.
fn short(name: &str) -> String {
    const MAX: usize = 28;
    let columns = |c: char| if c.is_ascii() { 1 } else { 2 };
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.chars().map(columns).sum::<usize>() <= MAX {
        return name;
    }
    let mut left = MAX - columns('…');
    let kept = name.chars().take_while(|&c| {
        let fits = columns(c) <= left;
        left = left.saturating_sub(columns(c));
        fits
    });
    kept.chain(['…']).collect()
}

/// `command` is the registered open command, `exe` this program.
pub fn view(command: Option<&str>, exe: &Path, d: &Defaults) -> View {
    let Some(command) = command else {
        let line = match &d.0[0] {
            Handler::Md2doc => "雙擊 .md 目前會用 md2doc 開啟。".to_string(),
            Handler::Other(name) => format!("雙擊 .md 目前會用 {} 開啟。", short(name)),
            Handler::NoDefault => "雙擊 .md 時，Windows 會先問你用哪個程式。".to_string(),
        };
        return View { heading: "尚未啟用", line, can_enable: true, can_disable: false };
    };
    if command.to_lowercase() != crate::registry::open_command(exe).to_lowercase() {
        let line = "目前啟用的是另一個資料夾裡的 md2doc。".to_string();
        return View { heading: "尚未啟用", line, can_enable: true, can_disable: true };
    }
    let pending = d.pending();
    if pending.is_empty() {
        let line = "雙擊 .md 和 .markdown 會用 md2doc 開啟。".to_string();
        return View { heading: "已啟用", line, can_enable: false, can_disable: true };
    }
    let line = format!("在 Windows 設定把 {} 改成 md2doc。", pending.join(" 和 "));
    View { heading: "還差一步", line, can_enable: true, can_disable: true }
}

/// The command links top to bottom: the update first when there is an offer,
/// then the two of `BUTTONS`.
pub fn dialog_buttons(download: Option<String>) -> Vec<(i32, String)> {
    let mut out: Vec<(i32, String)> = download.into_iter().map(|l| (ID_DOWNLOAD, l)).collect();
    out.extend(BUTTONS.iter().map(|(id, l)| (*id, l.to_string())));
    out
}

/// A modal error box titled "md2doc".
#[cfg(windows)]
pub fn error(text: &str) {
    error_over(std::ptr::null_mut(), text);
}

/// The same over `owner`, which takes no input until the box is closed.
#[cfg(windows)]
fn error_over(owner: windows_sys::Win32::Foundation::HWND, text: &str) {
    use crate::registry::apply::wide;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let (text, title) = (wide(text), wide(TITLE));
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    unsafe {
        MessageBoxW(owner, text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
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
    use crate::assoc;
    use crate::registry::{self, apply::wide, RegRoot};
    use std::cell::RefCell;
    use std::path::PathBuf;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM};
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TASKDIALOG_ELEMENTS, TASKDIALOG_NOTIFICATIONS,
        TDE_CONTENT, TDE_MAIN_INSTRUCTION, TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_USE_COMMAND_LINKS,
        TDM_ENABLE_BUTTON, TDM_UPDATE_ELEMENT_TEXT, TDN_BUTTON_CLICKED, TDN_CREATED, TDN_TIMER,
    };

    const _: () = assert!(DIALOG_FLAGS == (TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS | TDF_CALLBACK_TIMER));
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetActiveWindow, GetFocus, IsWindowEnabled, SetFocus};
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
        /// Milliseconds of the dialog's timer at the last look at the default app.
        checked_ms: u32,
        /// What the dialog shows now.
        shown: View,
    }

    impl State {
        fn look(&self) -> View {
            view(registry::read_command(&self.root).as_deref(), &self.exe, &assoc::read_defaults(&self.root))
        }

        /// Sends only what changed, in place: an unchanged dialog is not
        /// repainted (nor read out again by a screen reader).
        fn refresh(&mut self, hwnd: HWND) {
            let new = self.look();
            let old = std::mem::replace(&mut self.shown, new);
            let text = |element: TASKDIALOG_ELEMENTS, s: &str| {
                let s = wide(s);
                // SAFETY: hwnd is the live dialog, which copies the text before SendMessageW returns.
                unsafe { SendMessageW(hwnd, TDM_UPDATE_ELEMENT_TEXT as u32, element as WPARAM, s.as_ptr() as LPARAM) };
            };
            if old.heading != self.shown.heading {
                text(TDE_MAIN_INSTRUCTION, self.shown.heading);
            }
            if old.line != self.shown.line {
                text(TDE_CONTENT, &self.shown.line);
            }
            if (old.can_enable, old.can_disable) != (self.shown.can_enable, self.shown.can_disable) {
                self.enable_buttons(hwnd);
            }
            free_focus(hwnd);
        }

        fn enable_buttons(&self, hwnd: HWND) {
            for (id, on) in [(ID_ENABLE, self.shown.can_enable), (ID_DISABLE, self.shown.can_disable)] {
                // SAFETY: hwnd is the live dialog.
                unsafe { SendMessageW(hwnd, TDM_ENABLE_BUTTON as u32, id as WPARAM, on as LPARAM) };
            }
        }

        /// 「啟用 md2doc」: register, then Settings, where the user chooses.
        fn enable(&mut self, hwnd: HWND) {
            let done = registry::register(&self.root, &self.exe);
            self.refresh(hwnd);
            match done {
                Err(e) => error_over(hwnd, &register_failed(&e)),
                Ok(()) if !assoc::open_settings(&self.root, hwnd) => {
                    error_over(hwnd, &settings_failed(&assoc::read_defaults(&self.root)));
                }
                Ok(()) => {}
            }
        }

        fn disable(&mut self, hwnd: HWND) {
            let done = registry::unregister(&self.root);
            self.refresh(hwnd);
            if let Err(e) = done {
                error_over(hwnd, &unregister_failed(&e));
            }
        }
    }

    /// Disabling the focused button leaves the window with no focus at all, and
    /// every key is lost, Esc included (measured). Given back to the dialog, the
    /// focus goes to a button that is enabled, as when the dialog opens.
    /// Called on every refresh; a window in the background is left alone.
    fn free_focus(hwnd: HWND) {
        // SAFETY: plain calls on this thread's own windows.
        unsafe {
            let focus = GetFocus();
            if GetActiveWindow() == hwnd && (focus.is_null() || IsWindowEnabled(focus) == 0) {
                SetFocus(hwnd);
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
        // SAFETY: `data` is the RefCell<State> passed by show_main, alive for the whole dialog.
        let cell = unsafe { &*(data as *const RefCell<State>) };
        let id = wparam as i32;
        if msg == TDN_BUTTON_CLICKED && ![ID_ENABLE, ID_DISABLE, ID_DOWNLOAD].contains(&id) {
            return S_OK; // Esc or the title bar's ✕ (IDCANCEL): always, even while busy
        }
        // Opening Settings or the browser can pump messages, so the timer or a
        // second click may arrive inside an action: they are dropped.
        let Ok(mut state) = cell.try_borrow_mut() else {
            return if msg == TDN_BUTTON_CLICKED { S_FALSE } else { S_OK };
        };
        match msg {
            TDN_CREATED => {
                set_window_icon(hwnd);
                state.enable_buttons(hwnd);
                S_OK
            }
            TDN_TIMER => {
                let now = wparam as u32;
                if now.wrapping_sub(state.checked_ms) >= REFRESH_MS {
                    state.checked_ms = now;
                    state.refresh(hwnd);
                }
                S_OK
            }
            TDN_BUTTON_CLICKED => match id {
                ID_ENABLE => {
                    state.enable(hwnd);
                    S_FALSE // keep the dialog open
                }
                ID_DISABLE => {
                    state.disable(hwnd);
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
                _ => S_OK,
            },
            _ => S_OK,
        }
    }

    /// The no-argument dialog: what a double-click does now, 啟用 and 停用, and
    /// the update when there is one.
    pub fn show_main(root: &RegRoot, exe: &Path) {
        let app_root = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        // The version updates compare against (a test-update build may pretend to be older).
        let offer = crate::update::current_offer(&app_root, &crate::selfupdate::run::current_version());
        let install = offer.is_some() && crate::selfupdate::run::can_install(&app_root);
        let shown = view(registry::read_command(root).as_deref(), exe, &assoc::read_defaults(root));
        let (heading, line) = (wide(shown.heading), wide(&shown.line));
        let title = wide(&window_title(crate::VERSION));
        let state = State { root: root.clone(), exe: exe.to_path_buf(), offer, install, chosen_install: false, checked_ms: 0, shown };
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
        cfg.pszMainInstruction = heading.as_ptr();
        cfg.pszContent = line.as_ptr();
        cfg.cxWidth = DIALOG_WIDTH;
        cfg.cButtons = buttons.len() as u32;
        cfg.pButtons = buttons.as_ptr();
        cfg.nDefaultButton = ID_ENABLE; // not the update, which is first when there is one
        cfg.pfCallback = Some(callback);
        let state = RefCell::new(state);
        cfg.lpCallbackData = &state as *const RefCell<State> as isize;
        // SAFETY: every pointer in cfg refers to locals that outlive this call.
        unsafe {
            TaskDialogIndirect(&cfg, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
        }
        let state = state.into_inner();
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

    fn vscode() -> Handler {
        Handler::Other("Visual Studio Code".into())
    }

    fn show(command: Option<&str>, d: [Handler; 2]) -> (&'static str, String, bool, bool) {
        let v = view(command, Path::new(r"C:\t\md2doc.exe"), &Defaults(d));
        (v.heading, v.line, v.can_enable, v.can_disable)
    }

    const HERE: Option<&str> = Some(r#""c:\T\md2doc.exe" "%1""#);

    #[test]
    fn view_every_state() {
        use Handler::{Md2doc, NoDefault};
        assert_eq!(show(None, [vscode(), NoDefault]),
            ("尚未啟用", "雙擊 .md 目前會用 Visual Studio Code 開啟。".into(), true, false));
        assert_eq!(show(None, [NoDefault, NoDefault]),
            ("尚未啟用", "雙擊 .md 時，Windows 會先問你用哪個程式。".into(), true, false));
        // Registered, and Windows still runs something else (the bug of v3.42.0: it said md2doc).
        assert_eq!(show(HERE, [vscode(), NoDefault]),
            ("還差一步", "在 Windows 設定把 .md 和 .markdown 改成 md2doc。".into(), true, true));
        assert_eq!(show(HERE, [Md2doc, NoDefault]),
            ("還差一步", "在 Windows 設定把 .markdown 改成 md2doc。".into(), true, true));
        assert_eq!(show(HERE, [Md2doc, Md2doc]),
            ("已啟用", "雙擊 .md 和 .markdown 會用 md2doc 開啟。".into(), false, true));
        // Another copy is registered, whatever the default is.
        for d in [[Md2doc, Md2doc], [vscode(), NoDefault]] {
            assert_eq!(show(Some(r#""D:\old\md2doc.exe" "%1""#), d),
                ("尚未啟用", "目前啟用的是另一個資料夾裡的 md2doc。".into(), true, true));
        }
    }

    #[test]
    fn the_text_is_always_one_line() {
        let long = Handler::Other(format!("A very\nlong {}", "name ".repeat(40)));
        let (_, line, ..) = show(None, [long, Handler::NoDefault]);
        assert!(!line.contains('\n') && line.contains('…'), "{line}");
        assert!(line.chars().count() < 50, "{line}");
        assert_eq!(short("Visual Studio Code"), "Visual Studio Code");
        assert_eq!(short(&"字".repeat(14)), "字".repeat(14));
        assert_eq!(short(&"字".repeat(15)), format!("{}…", "字".repeat(13)));
        assert_eq!(short(&"a".repeat(29)), format!("{}…", "a".repeat(26)));
    }

    #[test]
    fn settings_failed_names_what_is_left() {
        assert_eq!(settings_failed(&Defaults([vscode(), Handler::NoDefault])),
            "無法打開 Windows 設定。請自行打開「設定」的「預設應用程式」，把 .md 和 .markdown 改成 md2doc。");
        assert_eq!(settings_failed(&Defaults([Handler::Md2doc, Handler::NoDefault])),
            "無法打開 Windows 設定。請自行打開「設定」的「預設應用程式」，把 .markdown 改成 md2doc。");
    }

    #[test]
    fn download_link_only_with_an_offer() {
        assert_eq!(dialog_buttons(None).iter().map(|(id, _)| *id).collect::<Vec<_>>(),
            vec![ID_ENABLE, ID_DISABLE]);
        let with = dialog_buttons(Some("下載新版 3.32.0\nx".into()));
        assert_eq!(with.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
            vec![ID_DOWNLOAD, ID_ENABLE, ID_DISABLE]);
        assert_eq!(with[0].1, "下載新版 3.32.0\nx");
    }

    #[test]
    fn button_labels_exact() {
        // Top to bottom, label then note.
        assert_eq!(BUTTONS, [
            (ID_ENABLE, "啟用 md2doc\n註冊 md2doc 工具，並開啟 md 預設程式設定畫面"),
            (ID_DISABLE, "停用 md2doc\n註銷 md2doc 工具"),
        ]);
    }

    #[test]
    fn command_links_and_cancellation() {
        // TDF_ALLOW_DIALOG_CANCELLATION (0x08): Esc and ✕ close; TDF_USE_COMMAND_LINKS (0x10): vertical;
        // TDF_CALLBACK_TIMER (0x800): the default app is read again while the dialog is open.
        assert_eq!(DIALOG_FLAGS, 0x818);
        assert_eq!(window_title("3.42.1"), "md2doc 3.42.1");
    }

    #[test]
    fn error_texts() {
        let e = std::io::Error::other("拒絕存取。");
        assert_eq!(register_failed(&e), "登記失敗：拒絕存取。");
        assert_eq!(unregister_failed(&e), "取消登記失敗：拒絕存取。");
    }
}
