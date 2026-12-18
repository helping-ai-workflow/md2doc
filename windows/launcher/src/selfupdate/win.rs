//! The Windows side of an update: WinHTTP (the system's proxy settings, PAC
//! and WPAD included, and the person's own Windows sign-in for a proxy that
//! asks for one), the node.exe processes started from this folder, the free
//! space, the exclusive lock, and the new version's `--version`.

use super::flow::{Head, Net};
use super::release::Url;
use crate::registry::apply::wide;
use std::ffi::c_void;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Networking::WinHttp::*;
use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, CREATE_NO_WINDOW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

struct Handle(*mut c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: a WinHTTP handle this module opened and closes once.
            unsafe { WinHttpCloseHandle(self.0) };
        }
    }
}

fn last_error(what: &str) -> String {
    format!("{what}: {}", std::io::Error::last_os_error())
}

pub struct WinNet {
    session: Handle,
    agent: String,
}

impl WinNet {
    pub fn new() -> Result<WinNet, String> {
        let agent = format!("md2doc-updater/{}", crate::VERSION);
        let a = wide(&agent);
        // SAFETY: a NUL-terminated agent string; null proxy names with AUTOMATIC_PROXY.
        let s = unsafe { WinHttpOpen(a.as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, std::ptr::null(), std::ptr::null(), 0) };
        let s = if s.is_null() {
            // Before Windows 8.1: the proxy from netsh / the registry.
            // SAFETY: as above.
            unsafe { WinHttpOpen(a.as_ptr(), WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, std::ptr::null(), std::ptr::null(), 0) }
        } else {
            s
        };
        if s.is_null() {
            return Err(last_error("WinHttpOpen"));
        }
        // SAFETY: a live session handle.
        unsafe { WinHttpSetTimeouts(s, 15_000, 15_000, 30_000, 60_000) };
        Ok(WinNet { session: Handle(s), agent })
    }
}

fn set_u32(h: *mut c_void, option: u32, value: u32) {
    // SAFETY: the option takes a DWORD; the buffer outlives the call.
    unsafe { WinHttpSetOption(h, option, &value as *const u32 as *const c_void, 4) };
}

fn query_u32(req: *mut c_void, what: u32) -> Option<u32> {
    let mut v: u32 = 0;
    let mut len: u32 = 4;
    // SAFETY: a DWORD buffer of the size given.
    let ok = unsafe {
        WinHttpQueryHeaders(req, what | WINHTTP_QUERY_FLAG_NUMBER, std::ptr::null(), &mut v as *mut u32 as *mut c_void, &mut len, std::ptr::null_mut())
    };
    (ok != 0).then_some(v)
}

fn query_str(req: *mut c_void, what: u32) -> Option<String> {
    let mut buf = vec![0u16; 2048];
    let mut len: u32 = (buf.len() * 2) as u32;
    // SAFETY: a buffer of `len` bytes.
    let ok = unsafe {
        WinHttpQueryHeaders(req, what, std::ptr::null(), buf.as_mut_ptr() as *mut c_void, &mut len, std::ptr::null_mut())
    };
    if ok == 0 {
        return None;
    }
    buf.truncate(len as usize / 2);
    Some(String::from_utf16_lossy(&buf))
}

impl Net for WinNet {
    fn get(&mut self, url: &Url, from: u64, body: &mut dyn FnMut(u16, &[u8]) -> bool) -> Result<Head, String> {
        let host = wide(&url.host);
        // SAFETY: live session, NUL-terminated host.
        let conn = Handle(unsafe { WinHttpConnect(self.session.0, host.as_ptr(), url.port, 0) });
        if conn.0.is_null() {
            return Err(last_error("WinHttpConnect"));
        }
        let (verb, path) = (wide("GET"), wide(&url.path));
        let flags = if url.secure { WINHTTP_FLAG_SECURE } else { 0 };
        // SAFETY: live connection; null version / referrer / accept types are the defaults.
        let req = Handle(unsafe {
            WinHttpOpenRequest(conn.0, verb.as_ptr(), path.as_ptr(), std::ptr::null(), std::ptr::null(), std::ptr::null(), flags)
        });
        if req.0.is_null() {
            return Err(last_error("WinHttpOpenRequest"));
        }
        // Every redirect is followed by flow::fetch, which checks the host first.
        set_u32(req.0, WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_REDIRECTS);
        set_u32(req.0, WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_AUTOLOGON_SECURITY_LEVEL_LOW);
        let mut headers = format!("User-Agent: {}\r\nAccept: application/vnd.github+json, application/octet-stream\r\n", self.agent);
        if from > 0 {
            headers.push_str(&format!("Range: bytes={from}-\r\n"));
        }
        let h = wide(&headers);
        let send = |r: *mut c_void| -> Result<(), String> {
            // SAFETY: NUL-terminated headers (length -1 = up to the NUL), no body.
            let ok = unsafe { WinHttpSendRequest(r, h.as_ptr(), u32::MAX, std::ptr::null(), 0, 0, 0) };
            if ok == 0 {
                return Err(last_error("WinHttpSendRequest"));
            }
            // SAFETY: the request just sent.
            if unsafe { WinHttpReceiveResponse(r, std::ptr::null_mut()) } == 0 {
                return Err(last_error("WinHttpReceiveResponse"));
            }
            Ok(())
        };
        send(req.0)?;
        let mut status = query_u32(req.0, WINHTTP_QUERY_STATUS_CODE).unwrap_or(0);
        if status == 407 {
            // A proxy that asks: answer once with the person's own Windows sign-in.
            let (mut supported, mut first, mut target) = (0u32, 0u32, 0u32);
            // SAFETY: three DWORD out-pointers.
            if unsafe { WinHttpQueryAuthSchemes(req.0, &mut supported, &mut first, &mut target) } != 0 {
                let scheme = [WINHTTP_AUTH_SCHEME_NEGOTIATE, WINHTTP_AUTH_SCHEME_NTLM].into_iter().find(|s| supported & s != 0);
                if let Some(scheme) = scheme {
                    // SAFETY: null user and password mean the logged-on user's credentials.
                    unsafe {
                        WinHttpSetCredentials(req.0, WINHTTP_AUTH_TARGET_PROXY, scheme, std::ptr::null(), std::ptr::null(), std::ptr::null_mut())
                    };
                    send(req.0)?;
                    status = query_u32(req.0, WINHTTP_QUERY_STATUS_CODE).unwrap_or(0);
                }
            }
        }
        let status16 = status as u16;
        let location = query_str(req.0, WINHTTP_QUERY_LOCATION);
        let length = query_u32(req.0, WINHTTP_QUERY_CONTENT_LENGTH).map(u64::from);
        if status16 == 200 || status16 == 206 {
            let mut buf = vec![0u8; 64 * 1024];
            let mut got: u64 = 0;
            let mut stopped = false;
            loop {
                let mut n: u32 = 0;
                // SAFETY: a buffer of the size given.
                let ok = unsafe { WinHttpReadData(req.0, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut n) };
                if ok == 0 {
                    return Err(last_error("WinHttpReadData"));
                }
                if n == 0 {
                    break;
                }
                got += u64::from(n);
                if !body(status16, &buf[..n as usize]) {
                    stopped = true;
                    break;
                }
            }
            // A connection that closed early reads as a clean end of data
            // (measured on windows-latest): shorter than its Content-Length is
            // a transport failure, so the part is kept and the next try resumes.
            if let Some(len) = length {
                if !stopped && got < len {
                    return Err(format!("connection closed after {got} of {len} bytes"));
                }
            }
        }
        Ok(Head { status: status16, location, length })
    }
}

/// The node.exe processes running from `<root>\runtime\node.exe`.
pub fn running_from(root: &Path) -> usize {
    let want = root.join("runtime").join("node.exe").to_string_lossy().to_lowercase();
    let me = std::process::id();
    // SAFETY: a process snapshot, closed below.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE {
        return 0;
    }
    let mut n = 0;
    // SAFETY: a zeroed entry with its size set is what Process32FirstW expects.
    let mut e: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    // SAFETY: snapshot and entry are valid for the loop.
    let mut more = unsafe { Process32FirstW(snap, &mut e) } != 0;
    while more {
        let name_len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
        let name = String::from_utf16_lossy(&e.szExeFile[..name_len]).to_lowercase();
        if name == "node.exe" && e.th32ProcessID != me {
            if let Some(p) = image_path(e.th32ProcessID) {
                if p.to_lowercase() == want {
                    n += 1;
                }
            }
        }
        // SAFETY: as above.
        more = unsafe { Process32NextW(snap, &mut e) } != 0;
    }
    // SAFETY: the snapshot opened above.
    unsafe { CloseHandle(snap) };
    n
}

fn image_path(pid: u32) -> Option<String> {
    // SAFETY: a query-only handle, closed below.
    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if h.is_null() {
        return None;
    }
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    // SAFETY: a buffer of `len` characters.
    let ok = unsafe { QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
    // SAFETY: the handle opened above.
    unsafe { CloseHandle(h) };
    (ok != 0).then(|| std::ffi::OsString::from_wide(&buf[..len as usize]).to_string_lossy().into_owned())
}

pub fn free_bytes(dir: &Path) -> Option<u64> {
    let d = wide(&dir.to_string_lossy());
    let mut free: u64 = 0;
    // SAFETY: NUL-terminated path, one out-pointer, the others null.
    let ok = unsafe { GetDiskFreeSpaceExW(d.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

/// `_update\lock`, held open with no sharing for the life of this process:
/// a second updater (another tab's press, the dialog) sees it busy.
pub fn try_lock(dir: &Path) -> Option<std::fs::File> {
    std::fs::create_dir_all(dir).ok()?;
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(0).open(dir.join("lock")).ok()
}

/// The new version's own `--version`, run the way the launcher runs it.
pub fn verify_new(root: &Path) -> Result<String, String> {
    let node = root.join("runtime").join("node.exe");
    let script = root.join("app").join("bin").join("md2doc.js");
    let mut child = std::process::Command::new(&node)
        .arg(&script)
        .arg("--version")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start the new node.exe: {e}"))?;
    // Antivirus scans a new node.exe on its first start: allow a minute.
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut out = String::new();
                if let Some(mut so) = child.stdout.take() {
                    use std::io::Read;
                    let _ = so.read_to_string(&mut out);
                }
                return if status.success() { Ok(out) } else { Err(format!("the new version exited with {status}")) };
            }
            Ok(None) if start.elapsed() < Duration::from_secs(60) => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                return Err("the new version did not answer within 60 s".into());
            }
        }
    }
}

/// The exe a finished update starts: the folder's (new) md2doc.exe.
pub fn root_exe(root: &Path) -> PathBuf {
    root.join("md2doc.exe")
}
