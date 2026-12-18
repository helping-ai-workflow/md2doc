// 1. Embeds md2doc's version (package.json at the repo root) as MD2DOC_VERSION,
//    and the release key's public half (windows/update-key.pub) as MD2DOC_UPDATE_PUBKEY.
// 2. On Windows targets, embeds md2doc.exe.manifest (Common Controls v6 for the
//    TaskDialog, asInvoker). MSVC: the linker embeds it itself. GNU (the local
//    cross build): windres compiles a one-line .rc into an object that is linked in.
// 3. On every target, rasterizes windows/icon/*.svg into OUT_DIR/app.ico and
//    OUT_DIR/file.ico (the unit tests read them); on Windows targets embeds them
//    as icon resources 1 (the app, index 0) and 2 (the .md file icon, index 1,
//    which the ProgID's DefaultIcon names). No .ico or .png is ever committed.
//    GNU: in the same windres .rc as the manifest. MSVC: embed-resource (rc.exe).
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

    // v3.36.0: the release key's public half (windows/update-key.pub, 64 hex
    // digits on the first line that is not a # comment). Until the owner has
    // generated the key it holds no such line: the launcher then embeds an
    // empty key and installs nothing (the edit page offers the browser
    // download instead), and publish.yml refuses to release.
    let key_file = manifest_dir.join("../update-key.pub");
    println!("cargo:rerun-if-changed={}", key_file.display());
    let key_text = std::fs::read_to_string(&key_file)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", key_file.display()));
    let key = key_text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .filter(|l| l.len() == 64 && l.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|l| l.to_ascii_lowercase())
        .unwrap_or_default();
    println!("cargo:rustc-env=MD2DOC_UPDATE_PUBKEY={key}");

    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let icon_dir = manifest_dir.join("../icon");
    let icons = [
        build_ico(&icon_dir, "app", &out.join("app.ico")),
        build_ico(&icon_dir, "file", &out.join("file.ico")),
    ];
    // In resource-ID order, which is the order a "<exe>",N icon location counts in.
    let icon_rc: String = icons
        .iter()
        .enumerate()
        .map(|(i, p)| format!("{} ICON \"{}\"\n", i + 1, rc_path(p)))
        .collect();

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_resources(&manifest_dir.join("md2doc.exe.manifest"), &icon_rc, &out);
    }
}

/// Every size the .ico carries. Windows asks for 16, 24, 32, 48 and 256 at the
/// least; 20, 40 and 64 serve the 125 % / 250 % display scales.
const ICON_SIZES: [u32; 8] = [16, 20, 24, 32, 40, 48, 64, 256];
/// At or below this size the simplified `<name>-small.svg` is drawn.
const SMALL_MAX: u32 = 24;

fn build_ico(dir: &Path, name: &str, dst: &Path) -> PathBuf {
    let mut ico = ico::IconDir::new(ico::ResourceType::Icon);
    for size in ICON_SIZES {
        let svg = dir.join(if size <= SMALL_MAX { format!("{name}-small.svg") } else { format!("{name}.svg") });
        let rgba = rasterize(&svg, size);
        let img = ico::IconImage::from_rgba_data(size, size, rgba);
        // BMP below 256 px for older readers, PNG at 256 (what Windows' own icons do).
        let entry = if size < 256 { ico::IconDirEntry::encode_as_bmp(&img) } else { ico::IconDirEntry::encode_as_png(&img) };
        ico.add_entry(entry.unwrap_or_else(|e| panic!("cannot encode {} at {size}px: {e}", svg.display())));
    }
    let file = std::fs::File::create(dst).unwrap_or_else(|e| panic!("cannot write {}: {e}", dst.display()));
    ico.write(std::io::BufWriter::new(file)).unwrap_or_else(|e| panic!("cannot write {}: {e}", dst.display()));
    dst.to_path_buf()
}

/// Straight (not premultiplied) RGBA, `size` x `size`, the SVG's viewBox scaled to fit.
fn rasterize(svg: &Path, size: u32) -> Vec<u8> {
    use resvg::{tiny_skia, usvg};
    println!("cargo:rerun-if-changed={}", svg.display());
    let data = std::fs::read(svg).unwrap_or_else(|e| panic!("cannot read {}: {e}", svg.display()));
    let tree = usvg::Tree::from_data(&data, &usvg::Options::default(), &usvg::Resolvers::default())
        .unwrap_or_else(|e| panic!("{} is not a usable SVG: {e}", svg.display()));
    let mut pixmap = tiny_skia::Pixmap::new(size, size).unwrap();
    let view = tree.size();
    let scale = tiny_skia::Transform::from_scale(size as f32 / view.width(), size as f32 / view.height());
    resvg::render(&tree, scale, &mut pixmap.as_mut());
    pixmap.pixels().iter().flat_map(|p| {
        let c = p.demultiply();
        [c.red(), c.green(), c.blue(), c.alpha()]
    }).collect()
}

/// A path as an .rc string literal wants it (forward slashes, no escapes).
fn rc_path(p: &Path) -> String {
    p.display().to_string().replace('\\', "/")
}

fn embed_resources(manifest: &Path, icon_rc: &str, out: &Path) {
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rerun-if-env-changed=WINDRES");
    // rustc-link-arg (not -bins): the test executables import TaskDialogIndirect too.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        // The manifest carries its own asInvoker trustInfo; without this the
        // linker adds a second UAC fragment to merge with it.
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        embed_icons_msvc(icon_rc, out);
        return;
    }
    let rc = out.join("manifest.rc");
    let obj = out.join("manifest.o");
    // 1 = CREATEPROCESS_MANIFEST_RESOURCE_ID, 24 = RT_MANIFEST; then the icons.
    std::fs::write(&rc, format!("1 24 \"{}\"\n{icon_rc}", rc_path(manifest))).unwrap();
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

/// rc.exe through embed-resource, which finds the Windows SDK and links the .res
/// into the binary. The manifest stays with the linker (above): one resource each.
#[cfg(windows)]
fn embed_icons_msvc(icon_rc: &str, out: &Path) {
    let rc = out.join("icons.rc");
    std::fs::write(&rc, icon_rc).unwrap();
    embed_resource::compile(&rc, embed_resource::NONE)
        .manifest_required()
        .unwrap_or_else(|e| panic!("cannot compile {}: {e}", rc.display()));
}

#[cfg(not(windows))]
fn embed_icons_msvc(_icon_rc: &str, _out: &Path) {
    panic!("an MSVC target is built on a Windows host only (rc.exe)");
}
