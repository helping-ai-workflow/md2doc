//! What GitHub's "latest release" answer offers, and whether a download may be
//! trusted: the zip's address (a host on the allow-list, https only), its
//! size and digest, the signature asset, and the ed25519 check over
//! `md2doc-win-x64\n<version>\n<sha256 hex>\n` (the version is in the signed
//! text, so an older genuine zip cannot be passed off as a newer one).

use crate::update::is_newer;

pub const REPO: &str = "helping-ai-workflow/md2doc";
pub const API_BASE: &str = "https://api.github.com";

/// Hosts a download may touch: the API, the release page, and the two hosts
/// GitHub redirects a release asset to.
pub const ALLOWED_HOSTS: [&str; 4] =
    ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    pub secure: bool,
    pub host: String,
    pub port: u16,
    /// Path and query, starting with `/`.
    pub path: String,
}

impl Url {
    pub fn parse(s: &str) -> Option<Url> {
        let (secure, rest) = match s.strip_prefix("https://") {
            Some(r) => (true, r),
            None => (false, s.strip_prefix("http://")?),
        };
        let (authority, path) = match rest.find(['/', '?']) {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        if authority.is_empty() || authority.contains('@') {
            return None;
        }
        let (host, port) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, p.parse().ok()?),
            None => (authority, if secure { 443 } else { 80 }),
        };
        if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
            return None;
        }
        let path = if path.starts_with('?') { format!("/{path}") } else { path.to_string() };
        Some(Url { secure, host: host.to_ascii_lowercase(), port, path })
    }

    /// A Location header, absolute or relative to this address.
    pub fn join(&self, location: &str) -> Option<Url> {
        if location.starts_with("https://") || location.starts_with("http://") {
            Url::parse(location)
        } else if location.starts_with('/') {
            Some(Url { path: location.to_string(), ..self.clone() })
        } else {
            None
        }
    }
}

impl std::fmt::Display for Url {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let scheme = if self.secure { "https" } else { "http" };
        let default = if self.secure { 443 } else { 80 };
        if self.port == default {
            write!(f, "{scheme}://{}{}", self.host, self.path)
        } else {
            write!(f, "{scheme}://{}:{}{}", self.host, self.port, self.path)
        }
    }
}

/// Where requests may go. The release build allows only https to the four
/// GitHub hosts; a `test-update` build (windows.yml's fake GitHub) also allows
/// plain http to 127.0.0.1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Policy {
    pub allow_loopback_http: bool,
}

impl Policy {
    #[cfg(test)]
    pub const RELEASE: Policy = Policy { allow_loopback_http: false };

    pub fn allows(&self, u: &Url) -> bool {
        if u.secure {
            return u.port == 443 && ALLOWED_HOSTS.contains(&u.host.as_str());
        }
        self.allow_loopback_http && u.host == "127.0.0.1"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// GitHub's `sha256:<hex>`, lower-case hex only; None when the release has none.
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    pub zip: Asset,
    pub sig: Asset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReleaseProblem {
    /// Not JSON, or no `x.y.z` tag.
    Unreadable,
    /// The tag is not newer than the running version.
    NotNewer,
    /// The tag is not the version the caller asked for (a newer one came out).
    Moved(String),
    /// No `md2doc-win-x64-vX.Y.Z.zip` yet (publish.yml attaches it after npm).
    NoZip,
    /// The zip is there but its `.sig` is not: never installed unsigned.
    NoSignature,
}

pub fn zip_name(version: &str) -> String {
    format!("md2doc-win-x64-v{version}.zip")
}

pub fn sig_name(version: &str) -> String {
    format!("{}.sig", zip_name(version))
}

pub fn latest_url(base: &str) -> String {
    format!("{}/repos/{REPO}/releases/latest", base.trim_end_matches('/'))
}

fn plain_version(tag: &str) -> Option<String> {
    let v = tag.trim().strip_prefix('v').unwrap_or(tag.trim());
    let parts: Vec<&str> = v.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    Some(parts.iter().map(|p| p.parse::<u64>().map(|n| n.to_string())).collect::<Result<Vec<_>, _>>().ok()?.join("."))
}

fn asset(v: &serde_json::Value, name: &str) -> Option<Asset> {
    let list = v.get("assets")?.as_array()?;
    let a = list.iter().find(|a| a.get("name").and_then(|n| n.as_str()) == Some(name))?;
    let url = a.get("browser_download_url")?.as_str()?.to_string();
    let size = a.get("size").and_then(|s| s.as_u64()).unwrap_or(0);
    let sha256 = a
        .get("digest")
        .and_then(|d| d.as_str())
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|h| h.to_ascii_lowercase());
    Some(Asset { name: name.to_string(), url, size, sha256 })
}

/// GitHub's answer, checked against the running version and, when given, the
/// version the person pressed 「更新到 X.Y.Z」 for.
pub fn read_release(json: &str, current: &str, wanted: Option<&str>) -> Result<Release, ReleaseProblem> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(|_| ReleaseProblem::Unreadable)?;
    let tag = v.get("tag_name").and_then(|t| t.as_str()).ok_or(ReleaseProblem::Unreadable)?;
    let version = plain_version(tag).ok_or(ReleaseProblem::Unreadable)?;
    if !is_newer(&version, current) {
        return Err(ReleaseProblem::NotNewer);
    }
    if let Some(w) = wanted {
        if plain_version(w).as_deref() != Some(version.as_str()) {
            return Err(ReleaseProblem::Moved(version));
        }
    }
    let zip = asset(&v, &zip_name(&version)).ok_or(ReleaseProblem::NoZip)?;
    let sig = asset(&v, &sig_name(&version)).ok_or(ReleaseProblem::NoSignature)?;
    Ok(Release { version, zip, sig })
}

/// The text the release job signs.
pub fn signed_message(version: &str, sha256_hex: &str) -> String {
    format!("md2doc-win-x64\n{version}\n{sha256_hex}\n")
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(s: &str) -> Option<Vec<u8>> {
    let s = s.trim();
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// The `.sig` asset: the 64-byte signature as hex (128 characters, one line).
pub fn read_signature(text: &[u8]) -> Option<[u8; 64]> {
    let s = std::str::from_utf8(text).ok()?;
    unhex(s)?.try_into().ok()
}

/// True when `sig` is the release key's signature of this version and digest.
pub fn signature_ok(public_key: &[u8; 32], version: &str, sha256_hex: &str, sig: &[u8; 64]) -> bool {
    let Ok(pk) = ed25519_compact::PublicKey::from_slice(public_key) else { return false };
    let Ok(sig) = ed25519_compact::Signature::from_slice(sig) else { return false };
    pk.verify(signed_message(version, sha256_hex).as_bytes(), &sig).is_ok()
}

/// The release key: `windows/update-key.pub` as embedded by build.rs, or
/// None while it still holds the placeholder (then nothing is ever installed).
pub fn release_key() -> Option<[u8; 32]> {
    unhex(env!("MD2DOC_UPDATE_PUBKEY"))?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LATEST: &str = r#"{"tag_name":"v3.36.0","assets":[
        {"name":"md2doc-win-x64-v3.36.0.zip","size":31000000,"digest":"sha256:ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
         "browser_download_url":"https://github.com/helping-ai-workflow/md2doc/releases/download/v3.36.0/md2doc-win-x64-v3.36.0.zip"},
        {"name":"md2doc-win-x64-v3.36.0.zip.sig","size":129,
         "browser_download_url":"https://github.com/helping-ai-workflow/md2doc/releases/download/v3.36.0/md2doc-win-x64-v3.36.0.zip.sig"}]}"#;

    #[test]
    fn urls() {
        let u = Url::parse("https://GitHub.com/a/b?x=1").unwrap();
        assert_eq!((u.secure, u.host.as_str(), u.port, u.path.as_str()), (true, "github.com", 443, "/a/b?x=1"));
        assert_eq!(Url::parse("http://127.0.0.1:8123").unwrap().path, "/");
        assert_eq!(Url::parse("http://127.0.0.1:8123").unwrap().to_string(), "http://127.0.0.1:8123/");
        assert!(Url::parse("ftp://github.com/").is_none());
        assert!(Url::parse("https://user@github.com/").is_none());
        assert!(Url::parse("https://git hub.com/").is_none());
        let j = u.join("/z").unwrap();
        assert_eq!(j.to_string(), "https://github.com/z");
        assert_eq!(u.join("https://objects.githubusercontent.com/q").unwrap().host, "objects.githubusercontent.com");
        assert!(u.join("relative").is_none());
    }

    #[test]
    fn host_policy() {
        let ok = |s: &str, p: &Policy| p.allows(&Url::parse(s).unwrap());
        assert!(ok("https://api.github.com/repos", &Policy::RELEASE));
        assert!(ok("https://release-assets.githubusercontent.com/x", &Policy::RELEASE));
        assert!(!ok("http://github.com/x", &Policy::RELEASE), "never plain http");
        assert!(!ok("https://github.com:8443/x", &Policy::RELEASE));
        assert!(!ok("https://example.com/x", &Policy::RELEASE));
        assert!(!ok("https://github.com.evil.example/x", &Policy::RELEASE));
        assert!(!ok("http://127.0.0.1:9/x", &Policy::RELEASE));
        let test = Policy { allow_loopback_http: true };
        assert!(ok("http://127.0.0.1:9/x", &test));
        assert!(!ok("http://localhost:9/x", &test));
    }

    #[test]
    fn release_answer() {
        let r = read_release(LATEST, "3.35.0", Some("3.36.0")).unwrap();
        assert_eq!(r.version, "3.36.0");
        assert_eq!(r.zip.size, 31000000);
        assert_eq!(r.zip.sha256.as_deref(), Some("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"));
        assert_eq!(r.sig.name, "md2doc-win-x64-v3.36.0.zip.sig");
        assert_eq!(read_release(LATEST, "3.35.0", None).unwrap().version, "3.36.0");
        assert_eq!(read_release(LATEST, "3.36.0", None), Err(ReleaseProblem::NotNewer));
        assert_eq!(read_release(LATEST, "3.35.0", Some("3.35.5")), Err(ReleaseProblem::Moved("3.36.0".into())));
        assert_eq!(read_release("nope", "1.0.0", None), Err(ReleaseProblem::Unreadable));
        assert_eq!(read_release(r#"{"tag_name":"v3.36.0-rc1"}"#, "1.0.0", None), Err(ReleaseProblem::Unreadable));
        assert_eq!(read_release(r#"{"tag_name":"v3.36.0","assets":[]}"#, "1.0.0", None), Err(ReleaseProblem::NoZip));
        let unsigned = LATEST.replace(".zip.sig", ".zip.txt");
        assert_eq!(read_release(&unsigned, "1.0.0", None), Err(ReleaseProblem::NoSignature));
        let no_digest = LATEST.replace("\"digest\"", "\"x\"");
        assert_eq!(read_release(&no_digest, "1.0.0", None).unwrap().zip.sha256, None);
    }

    #[test]
    fn signatures() {
        let kp = ed25519_compact::KeyPair::from_seed(ed25519_compact::Seed::new([7u8; 32]));
        let pk: [u8; 32] = kp.pk.as_ref().try_into().unwrap();
        let sha = "a".repeat(64);
        let sig = kp.sk.sign(signed_message("3.36.0", &sha).as_bytes(), None);
        let sig: [u8; 64] = sig.as_ref().try_into().unwrap();
        assert!(signature_ok(&pk, "3.36.0", &sha, &sig));
        assert!(!signature_ok(&pk, "3.37.0", &sha, &sig), "the version is signed");
        assert!(!signature_ok(&pk, "3.36.0", &"b".repeat(64), &sig), "the digest is signed");
        let other = ed25519_compact::KeyPair::from_seed(ed25519_compact::Seed::new([8u8; 32]));
        assert!(!signature_ok(other.pk.as_ref().try_into().unwrap(), "3.36.0", &sha, &sig));
        let text = format!("{}\n", hex(&sig));
        assert_eq!(read_signature(text.as_bytes()), Some(sig));
        assert_eq!(read_signature(b"zz"), None);
        assert_eq!(signed_message("1.2.3", "ff"), "md2doc-win-x64\n1.2.3\nff\n");
    }

    /// What windows/update-key.js (node's crypto) signs for seed [7; 32]:
    /// test/update-key.test.js prints the same two values, so the release
    /// job's signature and this check are the same algorithm on the same text.
    #[test]
    fn node_signature_vector() {
        let pk = unhex("ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c").unwrap();
        let sig = read_signature(b"94a3ae70df38da4b4359e2edfe55c7c99162ddc0f485973a9c043cb6a29ee05263b3c144d3be9ee05232b0c5f4584e6a81e1e18967a5870e104934e519991505\n").unwrap();
        let pk: [u8; 32] = pk.try_into().unwrap();
        assert!(signature_ok(&pk, "3.36.0", &"a".repeat(64), &sig));
        let ours = ed25519_compact::KeyPair::from_seed(ed25519_compact::Seed::new([7u8; 32]));
        assert_eq!(ours.pk.as_ref(), &pk, "the same seed, the same public key");
    }

    #[test]
    fn embedded_key_is_hex_or_placeholder() {
        let k = env!("MD2DOC_UPDATE_PUBKEY");
        assert!(k.is_empty() || (k.len() == 64 && release_key().is_some()), "build.rs embeds 64 hex digits or nothing");
    }
}
