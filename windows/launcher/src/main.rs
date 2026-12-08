#![cfg_attr(windows, windows_subsystem = "windows")]

// Wired into main by the launch task; until then the items are used by tests only.
#[allow(dead_code)]
mod logs;
#[allow(dead_code)]
mod paths;

fn main() {
    let _args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    std::process::exit(0);
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_matches_package_json() {
        let pkg = concat!(env!("CARGO_MANIFEST_DIR"), "/../../package.json");
        let text = std::fs::read_to_string(pkg).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(env!("MD2DOC_VERSION"), json["version"].as_str().unwrap());
    }
}
