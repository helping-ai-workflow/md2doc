//! A small zip reader for the release zip only: stored and deflate entries,
//! zip64 sizes, data descriptors (the sizes come from the central directory).
//! Every name is checked before anything is written: one top folder
//! `md2doc/`, no `..`, no absolute path, no drive, no `:` (an NTFS stream),
//! no backslash, and a bound on the entry count and the unpacked total. The
//! zip is signed, so its central directory (sizes, CRC-32) is the list the
//! unpacked folder is checked against, right after unpacking and again just
//! before the swap (antivirus may quarantine a file in between).

use std::io;
use std::path::{Path, PathBuf};

pub const TOP: &str = "md2doc/";
/// Entries (files and folders): ZIP_LIMITS allows 130 files; folders add a few dozen.
pub const MAX_ENTRIES: usize = 1000;
/// The unpacked total; the zip of v3.35.0 unpacks to well under this.
pub const MAX_UNPACKED: u64 = 1 << 30;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// The name without the `md2doc/` prefix, `/`-separated; a folder ends with `/`.
    pub rel: String,
    pub method: u16,
    pub crc32: u32,
    pub compressed: u64,
    pub size: u64,
    pub local_offset: u64,
}

impl Entry {
    pub fn is_dir(&self) -> bool {
        self.rel.ends_with('/')
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ZipError {
    /// Not a zip, or a structure this reader does not take (encryption, spanning, other methods).
    Malformed(&'static str),
    /// A name that could write outside the folder, or outside `md2doc/`.
    BadName(String),
    TooBig,
    /// A file whose unpacked bytes do not match the directory's size or CRC.
    Corrupt(String),
}

impl std::fmt::Display for ZipError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ZipError::Malformed(w) => write!(f, "malformed zip: {w}"),
            ZipError::BadName(n) => write!(f, "refused entry name: {n}"),
            ZipError::TooBig => write!(f, "zip too large"),
            ZipError::Corrupt(n) => write!(f, "entry does not match its checksum: {n}"),
        }
    }
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
fn u64_at(b: &[u8], i: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(i..i + 8)?.try_into().ok()?))
}

/// A name is kept only when every part is an ordinary file or folder name.
pub fn check_name(name: &str) -> Result<String, ZipError> {
    let bad = || ZipError::BadName(name.to_string());
    let rel = name.strip_prefix(TOP).ok_or_else(bad)?;
    if name.contains('\\') || name.contains(':') || name.contains('\0') {
        return Err(bad());
    }
    if rel.is_empty() {
        return Ok(String::new());
    }
    let body = rel.strip_suffix('/').unwrap_or(rel);
    for part in body.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' ']) {
            return Err(bad());
        }
    }
    Ok(rel.to_string())
}

/// The central directory, checked.
pub fn entries(zip: &[u8]) -> Result<Vec<Entry>, ZipError> {
    use ZipError::Malformed as M;
    let min = zip.len().saturating_sub(22 + 65535);
    let eocd = (min..=zip.len().saturating_sub(22))
        .rev()
        .find(|&i| u32_at(zip, i) == Some(0x0605_4b50))
        .ok_or(M("no end of central directory"))?;
    if u16_at(zip, eocd + 4) != Some(0) || u16_at(zip, eocd + 6) != Some(0) {
        return Err(M("spanned archive"));
    }
    let mut count = u16_at(zip, eocd + 10).ok_or(M("short"))? as u64;
    let mut cd_size = u32_at(zip, eocd + 12).ok_or(M("short"))? as u64;
    let mut cd_off = u32_at(zip, eocd + 16).ok_or(M("short"))? as u64;
    if count == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_off == 0xFFFF_FFFF {
        let loc = eocd.checked_sub(20).ok_or(M("no zip64 locator"))?;
        if u32_at(zip, loc) != Some(0x0706_4b50) {
            return Err(M("no zip64 locator"));
        }
        let z = u64_at(zip, loc + 8).ok_or(M("short"))? as usize;
        if u32_at(zip, z) != Some(0x0606_4b50) {
            return Err(M("no zip64 end record"));
        }
        count = u64_at(zip, z + 32).ok_or(M("short"))?;
        cd_size = u64_at(zip, z + 40).ok_or(M("short"))?;
        cd_off = u64_at(zip, z + 48).ok_or(M("short"))?;
    }
    if count as usize > MAX_ENTRIES {
        return Err(ZipError::TooBig);
    }
    let end = cd_off.checked_add(cd_size).ok_or(M("bad directory"))?;
    if end > zip.len() as u64 {
        return Err(M("directory outside the file"));
    }
    let mut out = Vec::with_capacity(count as usize);
    let mut total = 0u64;
    let mut p = cd_off as usize;
    for _ in 0..count {
        if u32_at(zip, p) != Some(0x0201_4b50) {
            return Err(M("bad directory entry"));
        }
        let flags = u16_at(zip, p + 8).ok_or(M("short"))?;
        let method = u16_at(zip, p + 10).ok_or(M("short"))?;
        let crc32 = u32_at(zip, p + 16).ok_or(M("short"))?;
        let mut compressed = u32_at(zip, p + 20).ok_or(M("short"))? as u64;
        let mut size = u32_at(zip, p + 24).ok_or(M("short"))? as u64;
        let n = u16_at(zip, p + 28).ok_or(M("short"))? as usize;
        let e = u16_at(zip, p + 30).ok_or(M("short"))? as usize;
        let c = u16_at(zip, p + 32).ok_or(M("short"))? as usize;
        let mut local_offset = u32_at(zip, p + 42).ok_or(M("short"))? as u64;
        let name = zip.get(p + 46..p + 46 + n).ok_or(M("short"))?;
        let name = std::str::from_utf8(name).map_err(|_| M("name is not UTF-8"))?;
        if flags & 1 != 0 {
            return Err(M("encrypted entry"));
        }
        if method != 0 && method != 8 {
            return Err(M("unsupported compression"));
        }
        // zip64 extra field: the values whose 32-bit field is all ones, in this order.
        let extra = zip.get(p + 46 + n..p + 46 + n + e).ok_or(M("short"))?;
        let mut q = 0;
        while q + 4 <= extra.len() {
            let id = u16_at(extra, q).unwrap_or(0);
            let len = u16_at(extra, q + 2).unwrap_or(0) as usize;
            if id == 0x0001 {
                let mut r = q + 4;
                for field in [&mut size, &mut compressed, &mut local_offset] {
                    if *field == 0xFFFF_FFFF {
                        *field = u64_at(extra, r).ok_or(M("short zip64 field"))?;
                        r += 8;
                    }
                }
            }
            q += 4 + len;
        }
        let rel = check_name(name)?;
        total = total.saturating_add(size);
        if total > MAX_UNPACKED {
            return Err(ZipError::TooBig);
        }
        if !rel.is_empty() {
            out.push(Entry { rel, method, crc32, compressed, size, local_offset });
        }
        p += 46 + n + e + c;
    }
    if out.iter().all(|e| e.rel != "md2doc.exe") {
        return Err(M("no md2doc.exe in the zip"));
    }
    Ok(out)
}

/// The total unpacked size (for the free-space check).
pub fn unpacked_size(list: &[Entry]) -> u64 {
    list.iter().map(|e| e.size).sum()
}

/// The first-level names (`md2doc.exe`, `app`, `runtime`, …).
pub fn top_level(list: &[Entry]) -> Vec<String> {
    let mut v: Vec<String> = list.iter().map(|e| e.rel.split('/').next().unwrap_or("").to_string()).collect();
    v.sort();
    v.dedup();
    v.retain(|s| !s.is_empty());
    v
}

fn data(zip: &[u8], e: &Entry) -> Result<Vec<u8>, ZipError> {
    use ZipError::Malformed as M;
    let p = e.local_offset as usize;
    if u32_at(zip, p) != Some(0x0403_4b50) {
        return Err(M("bad local header"));
    }
    let n = u16_at(zip, p + 26).ok_or(M("short"))? as usize;
    let x = u16_at(zip, p + 28).ok_or(M("short"))? as usize;
    let start = p + 30 + n + x;
    let raw = zip.get(start..start + e.compressed as usize).ok_or(M("entry outside the file"))?;
    let bytes = match e.method {
        0 => raw.to_vec(),
        _ => miniz_oxide::inflate::decompress_to_vec_with_limit(raw, e.size as usize)
            .map_err(|_| ZipError::Corrupt(e.rel.clone()))?,
    };
    if bytes.len() as u64 != e.size || crc32fast::hash(&bytes) != e.crc32 {
        return Err(ZipError::Corrupt(e.rel.clone()));
    }
    Ok(bytes)
}

fn target(dir: &Path, rel: &str) -> PathBuf {
    rel.trim_end_matches('/').split('/').fold(dir.to_path_buf(), |p, s| p.join(s))
}

#[derive(Debug)]
pub enum UnzipError {
    Zip(ZipError),
    Io(io::Error),
}

impl From<io::Error> for UnzipError {
    fn from(e: io::Error) -> Self {
        UnzipError::Io(e)
    }
}
impl From<ZipError> for UnzipError {
    fn from(e: ZipError) -> Self {
        UnzipError::Zip(e)
    }
}

/// Unpacks every entry under `dir` (created; must not exist yet).
pub fn extract(zip: &[u8], list: &[Entry], dir: &Path) -> Result<(), UnzipError> {
    std::fs::create_dir_all(dir)?;
    for e in list {
        let to = target(dir, &e.rel);
        if e.is_dir() {
            std::fs::create_dir_all(&to)?;
            continue;
        }
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let bytes = data(zip, e)?;
        std::fs::write(&to, bytes)?;
    }
    Ok(())
}

/// What differs between the folder and the zip's directory: a missing file
/// (antivirus), or one whose size / CRC changed. Empty means the folder is the zip.
pub fn check_tree(list: &[Entry], dir: &Path) -> Vec<String> {
    let mut bad = Vec::new();
    for e in list.iter().filter(|e| !e.is_dir()) {
        match std::fs::read(target(dir, &e.rel)) {
            Ok(b) if b.len() as u64 == e.size && crc32fast::hash(&b) == e.crc32 => {}
            _ => bad.push(e.rel.clone()),
        }
    }
    bad
}

#[cfg(test)]
pub mod testzip {
    //! Writes small zips (stored or deflated) for the tests.
    pub fn build(files: &[(&str, &[u8])], deflate: bool) -> Vec<u8> {
        let mut out = Vec::new();
        let mut cd = Vec::new();
        for (name, body) in files {
            let crc = crc32fast::hash(body);
            let (method, data) =
                if deflate && !name.ends_with('/') { (8u16, miniz_oxide::deflate::compress_to_vec(body, 6)) } else { (0u16, body.to_vec()) };
            let off = out.len() as u32;
            out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            out.extend_from_slice(&[20, 0, 0, 0]);
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&[0, 0, 0, 0]);
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&data);
            cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            cd.extend_from_slice(&[20, 0, 20, 0, 0, 0]);
            cd.extend_from_slice(&method.to_le_bytes());
            cd.extend_from_slice(&[0, 0, 0, 0]);
            cd.extend_from_slice(&crc.to_le_bytes());
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(body.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
            cd.extend_from_slice(&[0; 12]);
            cd.extend_from_slice(&off.to_le_bytes());
            cd.extend_from_slice(name.as_bytes());
        }
        let cd_off = out.len() as u32;
        out.extend_from_slice(&cd);
        out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("md2doc-unzip-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn names() {
        assert_eq!(check_name("md2doc/app/bin/md2doc.js").unwrap(), "app/bin/md2doc.js");
        assert_eq!(check_name("md2doc/runtime/").unwrap(), "runtime/");
        assert_eq!(check_name("md2doc/").unwrap(), "");
        for bad in [
            "other/x", "md2doc/../x", "md2doc/a/../../x", "/md2doc/x", "md2doc/a\\b", "md2doc/C:x", "md2doc/x:stream",
            "md2doc//x", "md2doc/./x", "md2doc/x.", "md2doc/x ",
        ] {
            assert!(matches!(check_name(bad), Err(ZipError::BadName(_))), "{bad}");
        }
    }

    #[test]
    fn round_trip_and_checks() {
        for deflate in [false, true] {
            let body = b"hello hello hello hello".repeat(50);
            let z = testzip::build(
                &[("md2doc/", b""), ("md2doc/md2doc.exe", b"MZ"), ("md2doc/app/", b""), ("md2doc/app/a.js", &body)],
                deflate,
            );
            let list = entries(&z).unwrap();
            assert_eq!(list.len(), 3);
            assert_eq!(top_level(&list), vec!["app".to_string(), "md2doc.exe".to_string()]);
            assert_eq!(unpacked_size(&list), 2 + body.len() as u64);
            let d = scratch(if deflate { "d" } else { "s" });
            extract(&z, &list, &d).unwrap();
            assert_eq!(std::fs::read(d.join("app").join("a.js")).unwrap(), body);
            assert!(check_tree(&list, &d).is_empty());
            std::fs::remove_file(d.join("app").join("a.js")).unwrap();
            assert_eq!(check_tree(&list, &d), vec!["app/a.js".to_string()], "a quarantined file is found");
            std::fs::write(d.join("md2doc.exe"), b"MX").unwrap();
            assert_eq!(check_tree(&list, &d).len(), 2, "a changed file is found");
            std::fs::remove_dir_all(&d).unwrap();
        }
    }

    #[test]
    fn refusals() {
        assert!(matches!(entries(b"not a zip"), Err(ZipError::Malformed(_))));
        let evil = testzip::build(&[("md2doc/md2doc.exe", b"MZ"), ("md2doc/../evil.txt", b"x")], false);
        assert!(matches!(entries(&evil), Err(ZipError::BadName(_))));
        let no_exe = testzip::build(&[("md2doc/app/a.js", b"x")], false);
        assert!(matches!(entries(&no_exe), Err(ZipError::Malformed(_))));
        // A flipped byte in the data: the CRC check refuses it, nothing half-written is trusted.
        let mut z = testzip::build(&[("md2doc/md2doc.exe", b"MZ-original")], false);
        let i = z.windows(11).position(|w| w == b"MZ-original").unwrap();
        z[i + 3] ^= 0xff;
        let list = entries(&z).unwrap();
        let d = scratch("crc");
        assert!(matches!(extract(&z, &list, &d), Err(UnzipError::Zip(ZipError::Corrupt(_)))));
        let _ = std::fs::remove_dir_all(&d);
    }
}
