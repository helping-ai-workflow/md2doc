// 1. Embeds md2doc's version (package.json at the repo root) as MD2DOC_VERSION.
// 2. On Windows targets, embeds md2doc.exe.manifest (Common Controls v6 for the
//    TaskDialog, asInvoker). MSVC: the linker embeds it itself. GNU (the local
//    cross build): windres compiles a one-line .rc into an object that is linked in.
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let pkg = manifest_dir.join("../../package.json");
    println!("cargo:rerun-if-changed={}", pkg.display());
    let text = std::fs::read_to_string(&pkg)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", pkg.display()));
    let json: serde_json::Value = serde_json::from_str(&text).expect("package.json is not JSON");
    let version = json["version"].as_str().expect("package.json has no \"version\" string");
    println!("cargo:rustc-env=MD2DOC_VERSION={version}");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_manifest(&manifest_dir.join("md2doc.exe.manifest"));
    }
}

fn embed_manifest(manifest: &Path) {
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rerun-if-env-changed=WINDRES");
    // rustc-link-arg (not -bins): the test executables import TaskDialogIndirect too.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        // The manifest carries its own asInvoker trustInfo; without this the
        // linker adds a second UAC fragment to merge with it.
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        return;
    }
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let rc = out.join("manifest.rc");
    let obj = out.join("manifest.o");
    let path = manifest.display().to_string().replace('\\', "/");
    // 1 = CREATEPROCESS_MANIFEST_RESOURCE_ID, 24 = RT_MANIFEST.
    std::fs::write(&rc, format!("1 24 \"{path}\"\n")).unwrap();
    let windres = std::env::var("WINDRES").unwrap_or_else(|_| {
        if cfg!(windows) { "windres".into() } else { "x86_64-w64-mingw32-windres".into() }
    });
    let status = Command::new(&windres)
        .args(["-O", "coff", "-i"])
        .arg(&rc)
        .arg("-o")
        .arg(&obj)
        .status()
        .unwrap_or_else(|e| panic!("cannot run {windres} (set WINDRES): {e}"));
    assert!(status.success(), "{windres} failed on {}", rc.display());
    println!("cargo:rustc-link-arg={}", obj.display());
}
