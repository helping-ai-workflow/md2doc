//! v3.36.0: md2doc updates itself in the folder it was unzipped to (approved
//! preview Q7zivfCKm1TPshW3ZxDbzX, option A; this batch the download, the
//! checks, the swap and its rollback). The pure parts (release.rs, unzip.rs,
//! state.rs, swap.rs, flow.rs) are unit-tested on Linux; win.rs is WinHTTP,
//! the process list and the disk, run by windows.yml.
pub mod flow;
pub mod release;
#[cfg(windows)]
pub mod run;
pub mod state;
pub mod swap;
pub mod text;
pub mod unzip;
#[cfg(windows)]
pub mod win;
