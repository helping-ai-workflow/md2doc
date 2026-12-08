// Embeds md2doc's version (package.json at the repo root) as MD2DOC_VERSION.
use std::path::Path;

fn main() {
    let pkg = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../package.json");
    println!("cargo:rerun-if-changed={}", pkg.display());
    let text = std::fs::read_to_string(&pkg)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", pkg.display()));
    let json: serde_json::Value = serde_json::from_str(&text).expect("package.json is not JSON");
    let version = json["version"].as_str().expect("package.json has no \"version\" string");
    println!("cargo:rustc-env=MD2DOC_VERSION={version}");
}
