//! The two halves of an update, written against small traits so the whole
//! sequence runs in the Linux unit tests with a fake network and fake
//! processes; `win.rs` supplies WinHTTP, the process list and the disk.
//!
//! download: preflight (folder writable, room for it) → GitHub's latest
//! release → the `.sig` → the zip (resumed with Range when a `.part` is left)
//! → size + GitHub's SHA-256 → the ed25519 signature → unpack into
//! `_update\stage\` → compare the folder with the zip → `ready.json`.
//!
//! apply: put back a swap cut short → wait until no node.exe runs from this
//! folder → compare the stage with the zip again → swap → ask the new
//! version for `--version` → keep it, or put the old one back.

use super::release::{self, Policy, Release, ReleaseProblem, Url};
use super::state::{self, Fail, Paths, Phase, Progress};
use super::swap;
use super::unzip;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub status: u16,
    pub location: Option<String>,
    pub length: Option<u64>,
}

pub trait Net {
    /// One GET, redirects NOT followed. `from` > 0 asks for a Range. For a 200
    /// or 206 the body is handed to `body` chunk by chunk with the status (a
    /// 200 to a Range request is the whole file again); `body` returns false
    /// to stop (cancel). Err is a transport failure (no connection, a refused
    /// proxy, a timeout), in English for the log.
    fn get(&mut self, url: &Url, from: u64, body: &mut dyn FnMut(u16, &[u8]) -> bool) -> Result<Head, String>;
}

/// Everything a download or an apply reads from its surroundings.
pub struct Env<'a> {
    pub paths: Paths,
    pub current: String,
    pub api_base: String,
    pub policy: Policy,
    pub public_key: Option<[u8; 32]>,
    pub config_dir: Option<std::path::PathBuf>,
    pub free_bytes: &'a dyn Fn(&Path) -> Option<u64>,
    pub hooks: Hooks,
}

/// windows.yml's forced failures (a `test-update` build only; all off otherwise).
#[derive(Debug, Clone, Default)]
pub struct Hooks {
    /// Stop the swap after k moves, as a kill would.
    pub crash_after: Option<usize>,
    /// Delete this staged file after unpacking, as antivirus would.
    pub drop_file: Option<String>,
    /// Pretend the new version does not start.
    pub new_fails: bool,
}

const MAX_REDIRECTS: usize = 5;
const SMALL_LIMIT: usize = 1 << 20;

pub enum Got {
    Done,
    Canceled,
}

/// A GET that follows redirects itself, so every hop is checked against the
/// allow-list (https to GitHub's hosts only).
pub fn fetch(
    net: &mut dyn Net,
    policy: &Policy,
    url: &str,
    from: u64,
    body: &mut dyn FnMut(u16, &[u8]) -> bool,
) -> Result<(Head, Got), String> {
    let mut u = Url::parse(url).ok_or_else(|| format!("not an address: {url}"))?;
    for _ in 0..=MAX_REDIRECTS {
        if !policy.allows(&u) {
            return Err(format!("refused host: {u}"));
        }
        let mut stopped = false;
        let head = net.get(&u, from, &mut |st, c| {
            let go = body(st, c);
            stopped |= !go;
            go
        })?;
        match head.status {
            301 | 302 | 303 | 307 | 308 => {
                let loc = head.location.clone().ok_or("redirect without a Location")?;
                u = u.join(&loc).ok_or_else(|| format!("bad redirect: {loc}"))?;
            }
            _ => return Ok((head, if stopped { Got::Canceled } else { Got::Done })),
        }
    }
    Err("too many redirects".into())
}

fn small(net: &mut dyn Net, policy: &Policy, url: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let (head, _) = fetch(net, policy, url, 0, &mut |_, c| {
        buf.extend_from_slice(c);
        buf.len() <= SMALL_LIMIT
    })?;
    if head.status != 200 {
        return Err(format!("HTTP {} from {url}", head.status));
    }
    if buf.len() > SMALL_LIMIT {
        return Err(format!("answer too large from {url}"));
    }
    Ok(buf)
}

/// Writes progress at most every 200 ms (and always on a phase change).
pub struct Reporter<'a> {
    pub paths: &'a Paths,
    pub prog: Progress,
    last: Option<Instant>,
    pub cancel: &'a dyn Fn() -> bool,
}

impl<'a> Reporter<'a> {
    pub fn new(paths: &'a Paths, prog: Progress, cancel: &'a dyn Fn() -> bool) -> Reporter<'a> {
        Reporter { paths, prog, last: None, cancel }
    }
    pub fn phase(&mut self, ph: Phase) {
        self.prog.phase = ph;
        self.flush();
    }
    pub fn tick(&mut self) {
        if self.last.is_none_or(|t| t.elapsed() >= Duration::from_millis(200)) {
            self.flush();
        }
    }
    pub fn flush(&mut self) {
        state::write_progress(self.paths, &self.prog);
        self.last = Some(Instant::now());
    }
    pub fn fail(&mut self, f: Fail, detail: impl Into<String>) -> Fail {
        self.prog = self.prog.clone().failed(f, detail);
        self.flush();
        f
    }
}

/// What a download ended with.
#[derive(Debug, PartialEq, Eq)]
pub enum Downloaded {
    /// Unpacked, checked, `ready.json` written.
    Ready(String),
    Canceled,
    /// Nothing newer than the running version.
    UpToDate,
    Failed(Fail),
}

fn is_disk_full(e: &std::io::Error) -> bool {
    // ERROR_DISK_FULL (112), ERROR_HANDLE_DISK_FULL (39) on Windows; ENOSPC (28) elsewhere.
    matches!(e.raw_os_error(), Some(112) | Some(39)) || (cfg!(not(windows)) && e.raw_os_error() == Some(28))
}

/// A rename refused because something still holds the file: access denied
/// (5) or a sharing violation (32) on Windows.
fn is_busy(e: &std::io::Error) -> bool {
    matches!(e.raw_os_error(), Some(5) | Some(32)) || e.kind() == std::io::ErrorKind::PermissionDenied
}
const SWAP_TRIES: u32 = 20;
const SWAP_RETRY: Duration = Duration::from_millis(500);

fn io_fail(e: &std::io::Error) -> Fail {
    if is_disk_full(e) { Fail::Disk } else { Fail::Io }
}

pub fn download(env: &Env, net: &mut dyn Net, cancel: &dyn Fn() -> bool) -> Downloaded {
    let p = &env.paths;
    let mut rep = Reporter::new(p, Progress::new("", &env.current, Phase::Downloading), cancel);
    let _ = std::fs::create_dir_all(&p.dir);
    if !state::writable(&p.root) || !state::writable(&p.dir) {
        return Downloaded::Failed(rep.fail(Fail::Unwritable, format!("cannot write {}", p.root.display())));
    }
    let _ = std::fs::remove_file(p.cancel());
    rep.flush();

    let latest = match small(net, &env.policy, &release::latest_url(&env.api_base)) {
        Ok(b) => b,
        Err(e) => return Downloaded::Failed(rep.fail(Fail::Network, e)),
    };
    let rel: Release = match release::read_release(&String::from_utf8_lossy(&latest), &env.current, None) {
        Ok(r) => r,
        Err(ReleaseProblem::NotNewer) => {
            let _ = std::fs::remove_file(p.progress());
            return Downloaded::UpToDate;
        }
        Err(ReleaseProblem::NoZip) | Err(ReleaseProblem::NoSignature) => {
            return Downloaded::Failed(rep.fail(Fail::NotSigned, "the release has no signed zip yet"))
        }
        Err(e) => return Downloaded::Failed(rep.fail(Fail::Network, format!("unreadable release answer: {e:?}"))),
    };
    rep.prog.version = rel.version.clone();
    rep.prog.total = rel.zip.size;
    let Some(key) = env.public_key else {
        return Downloaded::Failed(rep.fail(Fail::NotSigned, "this build carries no release key"));
    };
    if let Some(v) = state::read_ready(p) {
        if v == rel.version {
            rep.prog.received = rel.zip.size;
            rep.phase(Phase::Ready);
            return Downloaded::Ready(v);
        }
    }

    // Room for the zip, its unpacked folder (about 3x the zip) and some headroom.
    let need = rel.zip.size.saturating_mul(4).max(64 << 20);
    if let Some(free) = (env.free_bytes)(&p.root) {
        if free < need {
            rep.prog.need = need;
            rep.prog.free = free;
            return Downloaded::Failed(rep.fail(Fail::Disk, format!("{free} bytes free, {need} needed")));
        }
    }

    let sig = match small(net, &env.policy, &rel.sig.url) {
        Ok(b) => b,
        Err(e) => return Downloaded::Failed(rep.fail(Fail::Network, e)),
    };
    let Some(sig) = release::read_signature(&sig) else {
        return Downloaded::Failed(rep.fail(Fail::Signature, "the .sig asset is not a signature"));
    };

    // The zip, resumed from a .part a previous try left.
    let part = p.part();
    let mut have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if rel.zip.size > 0 && have >= rel.zip.size {
        let _ = std::fs::remove_file(&part);
        have = 0;
    }
    let mut hasher = Sha256::new();
    if have > 0 {
        match std::fs::File::open(&part) {
            Ok(mut f) => {
                let mut buf = vec![0u8; 1 << 16];
                loop {
                    match f.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => hasher.update(&buf[..n]),
                        Err(_) => {
                            have = 0;
                            hasher = Sha256::new();
                            break;
                        }
                    }
                }
            }
            Err(_) => have = 0,
        }
    }
    rep.prog.received = have;
    rep.flush();
    let mut file: Option<std::fs::File> = None;
    let mut write_err: Option<std::io::Error> = None;
    let mut received = have;
    let result = {
        let mut sink = |status: u16, c: &[u8]| -> bool {
            if file.is_none() {
                // A 200 to a Range request is the whole file again: start over.
                let fresh = have == 0 || status == 200;
                if fresh && have > 0 {
                    hasher = Sha256::new();
                    received = 0;
                }
                let opened = if fresh {
                    std::fs::File::create(&part)
                } else {
                    std::fs::OpenOptions::new().append(true).open(&part)
                };
                match opened {
                    Ok(f) => file = Some(f),
                    Err(e) => {
                        write_err = Some(e);
                        return false;
                    }
                }
            }
            if let Some(f) = file.as_mut() {
                if let Err(e) = f.write_all(c) {
                    write_err = Some(e);
                    return false;
                }
            }
            hasher.update(c);
            received += c.len() as u64;
            rep.prog.received = received;
            rep.tick();
            !(rep.cancel)()
        };
        fetch(net, &env.policy, &rel.zip.url, have, &mut sink)
    };
    drop(file);
    if let Some(e) = write_err {
        return Downloaded::Failed(rep.fail(io_fail(&e), format!("writing the download: {e}")));
    }
    let head = match result {
        Ok((_, Got::Canceled)) => {
            let _ = std::fs::remove_file(&part);
            rep.prog.received = 0;
            rep.phase(Phase::Canceled);
            return Downloaded::Canceled;
        }
        Ok((h, Got::Done)) => h,
        Err(e) => return Downloaded::Failed(rep.fail(Fail::Network, e)),
    };
    if head.status != 200 && head.status != 206 {
        return Downloaded::Failed(rep.fail(Fail::Network, format!("HTTP {} for the zip", head.status)));
    }

    rep.phase(Phase::Verifying);
    let bytes = match std::fs::read(&part) {
        Ok(b) => b,
        Err(e) => return Downloaded::Failed(rep.fail(io_fail(&e), format!("reading the download: {e}"))),
    };
    let sha = release::hex(&hasher.finalize());
    let size_ok = rel.zip.size == 0 || bytes.len() as u64 == rel.zip.size;
    let digest_ok = rel.zip.sha256.as_deref().is_none_or(|d| d == sha);
    if !size_ok || !digest_ok || release::hex(&Sha256::digest(&bytes)) != sha {
        let _ = std::fs::remove_file(&part);
        return Downloaded::Failed(rep.fail(Fail::Digest, format!("size {} / sha256 {sha} do not match the release", bytes.len())));
    }
    if !release::signature_ok(&key, &rel.version, &sha, &sig) {
        let _ = std::fs::remove_file(&part);
        return Downloaded::Failed(rep.fail(Fail::Signature, format!("signature does not match for sha256 {sha}")));
    }
    let list = match unzip::entries(&bytes) {
        Ok(l) => l,
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            return Downloaded::Failed(rep.fail(Fail::BadZip, e.to_string()));
        }
    };
    let unpacked = unzip::unpacked_size(&list);
    if let Some(free) = (env.free_bytes)(&p.root) {
        let need = unpacked + unpacked / 10;
        if free < need {
            rep.prog.need = need;
            rep.prog.free = free;
            return Downloaded::Failed(rep.fail(Fail::Disk, format!("{free} bytes free, {need} needed to unpack")));
        }
    }
    let _ = std::fs::remove_file(p.ready());
    let _ = std::fs::remove_dir_all(p.stage());
    if let Err(e) = std::fs::rename(&part, p.zip()) {
        return Downloaded::Failed(rep.fail(io_fail(&e), format!("keeping the download: {e}")));
    }
    match unzip::extract(&bytes, &list, &p.staged_root()) {
        Ok(()) => {}
        Err(unzip::UnzipError::Zip(e)) => {
            let _ = std::fs::remove_dir_all(p.stage());
            let _ = std::fs::remove_file(p.zip());
            return Downloaded::Failed(rep.fail(Fail::BadZip, e.to_string()));
        }
        Err(unzip::UnzipError::Io(e)) => {
            let _ = std::fs::remove_dir_all(p.stage());
            return Downloaded::Failed(rep.fail(io_fail(&e), format!("unpacking: {e}")));
        }
    }
    if let Some(f) = &env.hooks.drop_file {
        let _ = std::fs::remove_file(f.split('/').fold(p.staged_root(), |a, s| a.join(s)));
    }
    let missing = unzip::check_tree(&list, &p.staged_root());
    if let Some(first) = missing.first() {
        let _ = std::fs::remove_dir_all(p.stage());
        return Downloaded::Failed(rep.fail(Fail::Quarantine, first.clone()));
    }
    if let Err(e) = state::write_ready(p, &rel.version, &env.current) {
        return Downloaded::Failed(rep.fail(io_fail(&e), format!("ready.json: {e}")));
    }
    rep.prog.received = rel.zip.size;
    rep.phase(Phase::Ready);
    Downloaded::Ready(rel.version)
}

/// What an apply ended with.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// The new version runs from the folder now.
    Installed(String),
    /// Nothing staged.
    NothingStaged,
    /// Stopped before touching anything, or put back: the old version is in place.
    Failed(Fail),
}

/// The new version's own answer to `--version`, or why it gave none.
pub type VerifyNew<'a> = &'a dyn Fn(&Path) -> Result<String, String>;

/// `running` counts the node.exe processes started from this folder.
pub fn apply(env: &Env, running: &dyn Fn() -> usize, wait: Duration, verify_new: VerifyNew) -> Applied {
    let p = &env.paths;
    let no_cancel = || false;
    if let swap::Recovered::RolledBack(j) = swap::recover(p) {
        state::patch_settings(env.config_dir.as_deref(), &state::settings_patch_failed(&j.to, &j.from, Fail::Interrupted, state::now_ms()));
    }
    let Some(version) = state::read_ready(p) else { return Applied::NothingStaged };
    let mut rep = Reporter::new(p, Progress::new(&version, &env.current, Phase::Applying), &no_cancel);
    rep.flush();

    let start = Instant::now();
    loop {
        let n = running();
        if n == 0 {
            break;
        }
        if start.elapsed() >= wait {
            // Back to "ready": the stage is kept and the next launch swaps it.
            let f = rep.fail(Fail::Busy, format!("{n} md2doc process(es) still running from this folder"));
            return Applied::Failed(f);
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    let list = match std::fs::read(p.zip()).ok().and_then(|z| unzip::entries(&z).ok()) {
        Some(l) => l,
        None => {
            clear_stage(p);
            return Applied::Failed(rep.fail(Fail::BadZip, "the kept download is missing or unreadable"));
        }
    };
    if let Some(first) = unzip::check_tree(&list, &p.staged_root()).first() {
        clear_stage(p);
        return Applied::Failed(rep.fail(Fail::Quarantine, first.clone()));
    }
    let top = unzip::top_level(&list);
    // A process that has just exited can still hold its files for a moment
    // (its image, an antivirus scan of the new ones): measured on
    // windows-latest right after the edit server ended. A refused rename is
    // undone by swap() itself, so the whole swap is tried again for a while.
    let mut tries = 0;
    let journal = loop {
        match swap::swap(p, &env.current, &version, &top, env.hooks.crash_after) {
            Ok(Ok(j)) => break j,
            Ok(Err(e)) if is_busy(&e) && tries < SWAP_TRIES => {
                tries += 1;
                std::thread::sleep(SWAP_RETRY);
            }
            Ok(Err(e)) => return Applied::Failed(rep.fail(io_fail(&e), format!("swap: {e}"))),
            Err(swap::Crashed) => std::process::exit(9),
        }
    };
    let answer = if env.hooks.new_fails { Err("forced by MD2DOC_UPDATE_TEST_NEW_FAILS".into()) } else { verify_new(&p.root) };
    match answer {
        Ok(v) if v.trim().trim_start_matches('v') == version => {
            swap::commit(p);
            state::patch_settings(env.config_dir.as_deref(), &state::settings_patch_installed(&version, &env.current, state::now_ms()));
            rep.phase(Phase::Done);
            Applied::Installed(version)
        }
        other => {
            let detail = match other {
                Ok(v) => format!("the new version answered {:?}, expected {version}", v.trim()),
                Err(e) => e,
            };
            swap::undo(p, &journal);
            clear_stage(p);
            state::patch_settings(env.config_dir.as_deref(), &state::settings_patch_failed(&version, &env.current, Fail::NewFails, state::now_ms()));
            Applied::Failed(rep.fail(Fail::NewFails, detail))
        }
    }
}

/// Drops the stage (and the kept zip): the next try downloads again.
pub fn clear_stage(p: &Paths) {
    let _ = std::fs::remove_file(p.ready());
    let _ = std::fs::remove_file(p.zip());
    let _ = std::fs::remove_dir_all(p.stage());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selfupdate::unzip::testzip;
    use std::collections::HashMap;
    use std::path::PathBuf;

    struct FakeNet {
        routes: HashMap<String, (u16, Option<String>, Vec<u8>)>,
        honour_range: bool,
        fail_after: Option<usize>,
        log: Vec<String>,
    }

    impl Net for FakeNet {
        fn get(&mut self, url: &Url, from: u64, body: &mut dyn FnMut(u16, &[u8]) -> bool) -> Result<Head, String> {
            let key = url.to_string();
            self.log.push(format!("{key} from={from}"));
            let (status, loc, data) = self.routes.get(&key).cloned().ok_or_else(|| format!("connection refused: {key}"))?;
            if status != 200 {
                return Ok(Head { status, location: loc, length: None });
            }
            let (status, data) = if from > 0 && self.honour_range { (206, data[from as usize..].to_vec()) } else { (200, data) };
            for (i, c) in data.chunks(7).enumerate() {
                if key.ends_with("/blob/zip") && self.fail_after == Some(i) {
                    return Err("connection reset".into());
                }
                if !body(status, c) {
                    break;
                }
            }
            Ok(Head { status, location: None, length: Some(data.len() as u64) })
        }
    }

    struct World {
        root: PathBuf,
        cfg: PathBuf,
        net: FakeNet,
        kp: ed25519_compact::KeyPair,
    }

    const BASE: &str = "http://127.0.0.1:9";

    fn zipfile(v: &str) -> Vec<u8> {
        testzip::build(
            &[
                ("md2doc/md2doc.exe", v.as_bytes()),
                ("md2doc/app/bin/md2doc.js", v.as_bytes()),
                ("md2doc/runtime/node.exe", v.as_bytes()),
            ],
            true,
        )
    }

    fn world(tag: &str) -> World {
        let root = std::env::temp_dir().join(format!("md2doc-flow-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for (rel, v) in [("md2doc.exe", "3.35.0"), ("app/bin/md2doc.js", "3.35.0"), ("runtime/node.exe", "3.35.0")] {
            let f = rel.split('/').fold(root.clone(), |a, s| a.join(s));
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, v).unwrap();
        }
        let cfg = root.join("cfg");
        let kp = ed25519_compact::KeyPair::from_seed(ed25519_compact::Seed::new([3u8; 32]));
        let zip = zipfile("3.36.0");
        let sha = release::hex(&Sha256::digest(&zip));
        let sig = kp.sk.sign(release::signed_message("3.36.0", &sha).as_bytes(), None);
        let rel = serde_json::json!({ "tag_name": "v3.36.0", "assets": [
            { "name": "md2doc-win-x64-v3.36.0.zip", "size": zip.len(), "digest": format!("sha256:{sha}"),
              "browser_download_url": format!("{BASE}/dl/zip") },
            { "name": "md2doc-win-x64-v3.36.0.zip.sig", "size": 129, "browser_download_url": format!("{BASE}/dl/sig") } ] });
        let mut routes = HashMap::new();
        routes.insert(format!("{BASE}/repos/{}/releases/latest", release::REPO), (200, None, rel.to_string().into_bytes()));
        routes.insert(format!("{BASE}/dl/zip"), (302, Some(format!("{BASE}/blob/zip")), vec![]));
        routes.insert(format!("{BASE}/blob/zip"), (200, None, zip));
        routes.insert(format!("{BASE}/dl/sig"), (200, None, format!("{}\n", release::hex(sig.as_ref())).into_bytes()));
        World { root, cfg, net: FakeNet { routes, honour_range: true, fail_after: None, log: vec![] }, kp }
    }

    fn env<'a>(w: &World, free: &'a dyn Fn(&Path) -> Option<u64>, hooks: Hooks) -> Env<'a> {
        Env {
            paths: Paths::new(&w.root),
            current: "3.35.0".into(),
            api_base: BASE.into(),
            policy: Policy { allow_loopback_http: true },
            public_key: Some(w.kp.pk.as_ref().try_into().unwrap()),
            config_dir: Some(w.cfg.clone()),
            free_bytes: free,
            hooks,
        }
    }

    fn at(root: &Path, rel: &str) -> String {
        std::fs::read_to_string(rel.split('/').fold(root.to_path_buf(), |a, s| a.join(s))).unwrap()
    }

    fn progress(root: &Path) -> serde_json::Value {
        serde_json::from_str(&std::fs::read_to_string(root.join("_update").join("progress.json")).unwrap()).unwrap()
    }

    fn settings(w: &World) -> serde_json::Value {
        serde_json::from_str(&std::fs::read_to_string(w.cfg.join("settings.json")).unwrap()).unwrap()
    }

    const PLENTY: fn(&Path) -> Option<u64> = |_| Some(u64::MAX);
    const NOTHING_RUNS: fn() -> usize = || 0;

    #[test]
    fn download_then_apply() {
        let mut w = world("ok");
        let e = env(&w, &PLENTY, Hooks::default());
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Ready("3.36.0".into()));
        assert_eq!(progress(&w.root)["phase"], "ready");
        assert_eq!(at(&w.root, "md2doc.exe"), "3.35.0", "a download never touches the running version");
        let answer = |r: &Path| Ok(at(r, "app/bin/md2doc.js"));
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &answer), Applied::Installed("3.36.0".into()));
        for f in ["md2doc.exe", "app/bin/md2doc.js", "runtime/node.exe"] {
            assert_eq!(at(&w.root, f), "3.36.0");
        }
        assert!(!w.root.join("_old").exists() && !w.root.join("_update").join("stage").exists());
        assert_eq!(progress(&w.root)["phase"], "done");
        assert_eq!(settings(&w)["update"]["installed"]["version"], "3.36.0");
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn resumed_download() {
        let mut w = world("resume");
        w.net.fail_after = Some(3);
        let e = env(&w, &PLENTY, Hooks::default());
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Failed(Fail::Network));
        let part = w.root.join("_update").join("download.part");
        assert_eq!(std::fs::metadata(&part).unwrap().len(), 21, "three chunks kept");
        w.net.fail_after = None;
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Ready("3.36.0".into()));
        assert!(w.net.log.iter().any(|l| l.ends_with("/blob/zip from=21")), "{:?}", w.net.log);
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn canceled_download_leaves_nothing() {
        let mut w = world("cancel");
        let e = env(&w, &PLENTY, Hooks::default());
        assert_eq!(download(&e, &mut w.net, &|| true), Downloaded::Canceled);
        assert!(!w.root.join("_update").join("download.part").exists());
        assert_eq!(progress(&w.root)["phase"], "canceled");
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn refusals_leave_the_old_version() {
        // A zip with a wrong signature, a wrong digest, an unknown host, no room.
        type Case = (&'static str, Box<dyn Fn(&mut World)>, Fail);
        let cases: Vec<Case> = vec![
            ("sig", Box::new(|w: &mut World| {
                let other = ed25519_compact::KeyPair::from_seed(ed25519_compact::Seed::new([4u8; 32]));
                w.kp = other;
            }), Fail::Signature),
            ("digest", Box::new(|w: &mut World| {
                let k = format!("{BASE}/blob/zip");
                w.net.routes.get_mut(&k).unwrap().2.push(0);
            }), Fail::Digest),
            ("host", Box::new(|w: &mut World| {
                let k = format!("{BASE}/dl/zip");
                w.net.routes.get_mut(&k).unwrap().1 = Some("https://example.com/zip".into());
            }), Fail::Network),
            ("offline", Box::new(|w: &mut World| w.net.routes.clear()), Fail::Network),
        ];
        for (tag, change, want) in cases {
            let mut w = world(tag);
            change(&mut w);
            let e = env(&w, &PLENTY, Hooks::default());
            assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Failed(want), "{tag}");
            assert_eq!(progress(&w.root)["error"], want.code(), "{tag}");
            assert_eq!(at(&w.root, "md2doc.exe"), "3.35.0", "{tag}");
            assert!(!w.root.join("_update").join("ready.json").exists(), "{tag}");
            std::fs::remove_dir_all(&w.root).unwrap();
        }
        let mut w = world("disk");
        let tiny = |_: &Path| Some(1000u64);
        let e = env(&w, &tiny, Hooks::default());
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Failed(Fail::Disk));
        let pr = progress(&w.root);
        assert_eq!((pr["free"].as_u64(), pr["need"].as_u64() > Some(1000)), (Some(1000), true));
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn no_key_installs_nothing() {
        let mut w = world("nokey");
        let mut e = env(&w, &PLENTY, Hooks::default());
        e.public_key = None;
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Failed(Fail::NotSigned));
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn quarantine_after_unpack() {
        let mut w = world("av");
        let e = env(&w, &PLENTY, Hooks { drop_file: Some("runtime/node.exe".into()), ..Hooks::default() });
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Failed(Fail::Quarantine));
        assert_eq!(progress(&w.root)["detail"], "runtime/node.exe");
        // And between unpacking and the swap.
        let e = env(&w, &PLENTY, Hooks::default());
        assert_eq!(download(&e, &mut w.net, &|| false), Downloaded::Ready("3.36.0".into()));
        std::fs::remove_file(w.root.join("_update").join("stage").join("md2doc").join("runtime").join("node.exe")).unwrap();
        let ok = |_: &Path| Ok("3.36.0".to_string());
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &ok), Applied::Failed(Fail::Quarantine));
        assert_eq!(at(&w.root, "runtime/node.exe"), "3.35.0", "nothing was swapped");
        assert!(!w.root.join("_update").join("ready.json").exists(), "the next try unpacks afresh");
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn busy_then_later() {
        let mut w = world("busy");
        let e = env(&w, &PLENTY, Hooks::default());
        download(&e, &mut w.net, &|| false);
        let ok = |_: &Path| Ok("3.36.0".to_string());
        assert_eq!(apply(&e, &|| 2, Duration::ZERO, &ok), Applied::Failed(Fail::Busy));
        assert_eq!(at(&w.root, "md2doc.exe"), "3.35.0");
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &ok), Applied::Installed("3.36.0".into()), "the stage was kept");
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn new_version_fails_rolls_back() {
        let mut w = world("newfails");
        let e = env(&w, &PLENTY, Hooks::default());
        download(&e, &mut w.net, &|| false);
        let broken = |_: &Path| Err("exit code 1".to_string());
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &broken), Applied::Failed(Fail::NewFails));
        for f in ["md2doc.exe", "app/bin/md2doc.js", "runtime/node.exe"] {
            assert_eq!(at(&w.root, f), "3.35.0");
        }
        let s = settings(&w);
        assert_eq!((s["update"]["failed"]["code"].as_str(), s["update"]["skip"].as_str()), (Some("new-fails"), Some("3.36.0")));
        let wrong = |_: &Path| Ok("3.35.0".to_string());
        download(&e, &mut w.net, &|| false);
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &wrong), Applied::Failed(Fail::NewFails), "a wrong answer counts too");
        std::fs::remove_dir_all(&w.root).unwrap();
    }

    #[test]
    fn interrupted_swap_reported_once() {
        let mut w = world("interrupted");
        let e = env(&w, &PLENTY, Hooks::default());
        download(&e, &mut w.net, &|| false);
        let p = Paths::new(&w.root);
        let list = unzip::entries(&std::fs::read(p.zip()).unwrap()).unwrap();
        assert!(swap::swap(&p, "3.35.0", "3.36.0", &unzip::top_level(&list), Some(2)).is_err());
        let ok = |_: &Path| Ok("3.36.0".to_string());
        // apply() first puts the cut-short swap back, notes it, then swaps again.
        assert_eq!(apply(&e, &NOTHING_RUNS, Duration::ZERO, &ok), Applied::Installed("3.36.0".into()));
        let s = settings(&w);
        assert_eq!(s["update"]["installed"]["version"], "3.36.0");
        assert!(s["update"].get("failed").is_none(), "an install after it clears the note");
        std::fs::remove_dir_all(&w.root).unwrap();
    }
}
