//! v3.36.0: the status dialog's 「更新到 X.Y.Z」. A progress dialog (the
//! system's own TaskDialog progress bar, 取消) while a worker thread
//! downloads, checks and, when nothing runs from the folder, swaps; then one
//! result dialog: installed (看更新內容 / 關閉), staged but md2doc is still
//! open, or what failed (重試 / 改用瀏覽器下載 / 關閉). The worker writes
//! `_update\progress.json` exactly as `--update-download` does for the edit
//! page; the dialog reads it on its timer.
#![cfg(windows)]

use crate::registry::apply::wide;
use crate::selfupdate::flow::{self, Applied, Downloaded};
use crate::selfupdate::state::{Fail, Paths};
use crate::selfupdate::{run, text, win};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use windows_sys::Win32::Foundation::{HWND, LPARAM, S_OK, WPARAM};
use windows_sys::Win32::UI::Controls::{
    TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TDE_CONTENT, TDE_MAIN_INSTRUCTION,
    TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_SHOW_PROGRESS_BAR, TDF_USE_COMMAND_LINKS, TDM_SET_ELEMENT_TEXT,
    TDM_SET_PROGRESS_BAR_POS, TDN_CREATED, TDN_TIMER,
};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SendMessageW, SW_SHOWNORMAL, WM_CLOSE};
use windows_sys::core::HRESULT;

const ID_RETRY: i32 = 300;
const ID_BROWSER: i32 = 301;
const ID_CHANGES: i32 = 302;
const ID_CLOSE: i32 = 303;
const ID_CANCEL: i32 = 304;

#[derive(Debug)]
enum Outcome {
    Installed(String),
    StagedBusy(String),
    UpToDate,
    Canceled,
    Failed(Fail),
}

fn open_uri(uri: &str) {
    let (verb, u) = (wide("open"), wide(uri));
    // SAFETY: NUL-terminated buffers that outlive the call.
    unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), u.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
}

/// md2doc's own icon in the title bar (the status dialog's), not the generic one.
unsafe extern "system" fn icon_cb(hwnd: HWND, msg: TASKDIALOG_NOTIFICATIONS, _w: WPARAM, _l: LPARAM, _d: isize) -> HRESULT {
    if msg == TDN_CREATED {
        crate::dialog::set_window_icon(hwnd);
    }
    S_OK
}

/// A dialog with these buttons (command links when `links`); the pressed id,
/// or ID_CLOSE for Esc / the title bar's ✕.
pub fn choose(main: &str, content: &str, buttons: &[(i32, &str)], links: bool) -> i32 {
    let (title, main, content) = (wide(crate::dialog::TITLE), wide(main), wide(content));
    let labels: Vec<Vec<u16>> = buttons.iter().map(|(_, l)| wide(l)).collect();
    let b: Vec<TASKDIALOG_BUTTON> =
        buttons.iter().zip(&labels).map(|((id, _), l)| TASKDIALOG_BUTTON { nButtonID: *id, pszButtonText: l.as_ptr() }).collect();
    // SAFETY: a zeroed TASKDIALOGCONFIG is the documented "all defaults" value.
    let mut cfg: TASKDIALOGCONFIG = unsafe { std::mem::zeroed() };
    cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    cfg.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | if links { TDF_USE_COMMAND_LINKS } else { 0 };
    cfg.pszWindowTitle = title.as_ptr();
    cfg.pszMainInstruction = main.as_ptr();
    cfg.pszContent = content.as_ptr();
    cfg.cButtons = b.len() as u32;
    cfg.pButtons = b.as_ptr();
    cfg.nDefaultButton = buttons.first().map(|(id, _)| *id).unwrap_or(0);
    cfg.pfCallback = Some(icon_cb);
    let mut pressed = 0;
    // SAFETY: every pointer refers to locals that outlive the call.
    unsafe { TaskDialogIndirect(&cfg, &mut pressed, std::ptr::null_mut(), std::ptr::null_mut()) };
    if buttons.iter().any(|(id, _)| *id == pressed) { pressed } else { ID_CLOSE }
}

/// A plain notice with one 確定.
pub fn notice(main: &str, content: &str) {
    choose(main, content, &[(ID_CLOSE, text::OK)], false);
}

struct Progress {
    paths: Paths,
    done: Arc<AtomicBool>,
    main: Vec<u16>,
    content: Vec<u16>,
    last: String,
}

unsafe extern "system" fn progress_cb(hwnd: HWND, msg: TASKDIALOG_NOTIFICATIONS, _w: WPARAM, _l: LPARAM, data: isize) -> HRESULT {
    // SAFETY: `data` is the &mut Progress passed by run_progress, alive for the whole dialog.
    let st = unsafe { &mut *(data as *mut Progress) };
    if msg == TDN_CREATED {
        crate::dialog::set_window_icon(hwnd);
    }
    if msg == TDN_TIMER {
        if st.done.load(Ordering::SeqCst) {
            // SAFETY: the live dialog; WM_CLOSE ends it like Esc.
            unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) };
            return S_OK;
        }
        let raw = std::fs::read_to_string(st.paths.progress()).unwrap_or_default();
        if raw != st.last {
            st.last = raw.clone();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                let ver = v["version"].as_str().unwrap_or("");
                let (rec, tot) = (v["received"].as_u64().unwrap_or(0), v["total"].as_u64().unwrap_or(0));
                let (main, content, pct) = match v["phase"].as_str() {
                    Some("verifying") => (text::VERIFYING.to_string(), String::new(), 100),
                    Some("applying") | Some("ready") => (text::applying(ver), text::APPLYING_NOTE.to_string(), 100),
                    _ => (text::downloading(ver), text::downloaded(rec, tot), (rec * 100).checked_div(tot).unwrap_or(0) as usize),
                };
                st.main = wide(&main);
                st.content = wide(&content);
                // SAFETY: the live dialog; the buffers live in `st` until the next update.
                unsafe {
                    SendMessageW(hwnd, TDM_SET_ELEMENT_TEXT as u32, TDE_MAIN_INSTRUCTION as WPARAM, st.main.as_ptr() as LPARAM);
                    SendMessageW(hwnd, TDM_SET_ELEMENT_TEXT as u32, TDE_CONTENT as WPARAM, st.content.as_ptr() as LPARAM);
                    SendMessageW(hwnd, TDM_SET_PROGRESS_BAR_POS as u32, pct.min(100), 0);
                }
            }
        }
    }
    S_OK
}

fn run_progress(paths: &Paths, version: &str, done: Arc<AtomicBool>) {
    let title = wide(crate::dialog::TITLE);
    let cancel = wide(text::CANCEL);
    let mut st = Progress { paths: paths.clone(), done, main: wide(&text::downloading(version)), content: wide(""), last: String::new() };
    let buttons = [TASKDIALOG_BUTTON { nButtonID: ID_CANCEL, pszButtonText: cancel.as_ptr() }];
    // SAFETY: a zeroed TASKDIALOGCONFIG is the documented "all defaults" value.
    let mut cfg: TASKDIALOGCONFIG = unsafe { std::mem::zeroed() };
    cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    cfg.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SHOW_PROGRESS_BAR | TDF_CALLBACK_TIMER;
    cfg.pszWindowTitle = title.as_ptr();
    cfg.pszMainInstruction = st.main.as_ptr();
    cfg.pszContent = st.content.as_ptr();
    cfg.cButtons = 1;
    cfg.pButtons = buttons.as_ptr();
    cfg.pfCallback = Some(progress_cb);
    cfg.lpCallbackData = &mut st as *mut Progress as isize;
    // SAFETY: every pointer refers to locals that outlive the call.
    unsafe { TaskDialogIndirect(&cfg, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
}

fn work(root: &Path) -> Outcome {
    let env = run::env_for(root);
    let Some(lock) = win::try_lock(&env.paths.dir) else { return Outcome::Failed(Fail::Busy) };
    let mut net = match win::WinNet::new() {
        Ok(n) => n,
        Err(e) => {
            run::log(&env.paths, &e);
            return Outcome::Failed(Fail::Network);
        }
    };
    let cancel_file = env.paths.cancel();
    let got = flow::download(&env, &mut net, &|| cancel_file.exists());
    run::log(&env.paths, &format!("dialog download: {got:?}"));
    let version = match got {
        Downloaded::Ready(v) => v,
        Downloaded::UpToDate => return Outcome::UpToDate,
        Downloaded::Canceled => return Outcome::Canceled,
        Downloaded::Failed(f) => return Outcome::Failed(f),
    };
    if win::running_from(root) > 0 {
        return Outcome::StagedBusy(version);
    }
    let applied = flow::apply(&env, &|| win::running_from(root), Duration::ZERO, &win::verify_new);
    run::log(&env.paths, &format!("dialog apply: {applied:?}"));
    drop(lock);
    match applied {
        Applied::Installed(v) => Outcome::Installed(v),
        Applied::Failed(Fail::Busy) => Outcome::StagedBusy(version),
        Applied::Failed(f) => Outcome::Failed(f),
        Applied::NothingStaged => Outcome::Failed(Fail::Io),
    }
}

/// From the status dialog's 「更新到 X.Y.Z」.
pub fn install(exe: &Path, offered: &str, browser_url: &str) {
    let root = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let paths = Paths::new(&root);
    loop {
        let _ = std::fs::remove_file(paths.cancel());
        let done = Arc::new(AtomicBool::new(false));
        let result: Arc<Mutex<Option<Outcome>>> = Arc::new(Mutex::new(None));
        let worker = {
            let (root, done, result) = (root.clone(), done.clone(), result.clone());
            std::thread::spawn(move || {
                let out = work(&root);
                *result.lock().unwrap() = Some(out);
                done.store(true, Ordering::SeqCst);
            })
        };
        run_progress(&paths, offered, done.clone());
        if !done.load(Ordering::SeqCst) {
            // 取消, Esc or ✕: the download stops at its next chunk and removes its part.
            let _ = std::fs::write(paths.cancel(), b"");
        }
        let _ = worker.join();
        let _ = std::fs::remove_file(paths.cancel());
        let out = result.lock().unwrap().take().unwrap_or(Outcome::Canceled);
        let progress: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(paths.progress()).unwrap_or_default()).unwrap_or_default();
        match out {
            Outcome::Canceled => return,
            Outcome::UpToDate => {
                notice(&text::installed(&run::current_version()), "");
                return;
            }
            Outcome::Installed(v) => {
                if choose(&text::installed(&v), "", &[(ID_CHANGES, text::CHANGES), (ID_CLOSE, text::CLOSE)], true) == ID_CHANGES {
                    open_uri(text::CHANGELOG_URL);
                }
                return;
            }
            Outcome::StagedBusy(v) => {
                notice(&text::ready_busy(&v), "");
                return;
            }
            Outcome::Failed(f) => {
                let root_s = root.to_string_lossy();
                let drive = text::drive_of(&root_s);
                let info = text::FailInfo {
                    version: progress["version"].as_str().filter(|s| !s.is_empty()).unwrap_or(offered),
                    from: &run::current_version(),
                    detail: progress["detail"].as_str().unwrap_or(""),
                    need: progress["need"].as_u64().unwrap_or(0),
                    free: progress["free"].as_u64().unwrap_or(0),
                    drive: &drive,
                };
                let msg = text::fail_text(f, &info);
                let mut buttons = vec![(ID_RETRY, text::RETRY), (ID_BROWSER, text::BROWSER), (ID_CLOSE, text::CLOSE)];
                if f == Fail::Signature || f == Fail::Unwritable || f == Fail::NotSigned {
                    // Not retried by itself: a retry would only meet the same refusal.
                    buttons.remove(0);
                }
                match choose(&msg, "", &buttons, true) {
                    ID_RETRY => continue,
                    ID_BROWSER => {
                        open_uri(browser_url);
                        return;
                    }
                    _ => return,
                }
            }
        }
    }
}
