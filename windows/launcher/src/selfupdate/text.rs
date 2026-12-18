//! What the launcher's dialogs say about an update (zh-TW, the approved
//! preview's wording). The edit page says the same things in
//! lib/editor/update-notice.js (`failText(`); test/update-notice.test.js
//! reads this file and checks the two agree.

use super::state::Fail;

pub const CHANGELOG_URL: &str = "https://github.com/helping-ai-workflow/md2doc/blob/main/CHANGELOG.md";

fn mb(bytes: u64) -> u64 {
    bytes.div_ceil(1 << 20)
}

/// The drive a path is on (`C:`), for the disk message.
pub fn drive_of(path: &str) -> String {
    let b = path.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        format!("{}:", (b[0] as char).to_ascii_uppercase())
    } else {
        "這個磁碟".to_string()
    }
}

pub struct FailInfo<'a> {
    pub version: &'a str,
    pub from: &'a str,
    pub detail: &'a str,
    pub need: u64,
    pub free: u64,
    pub drive: &'a str,
}

/// The headline for a failure; the old version keeps working after every one.
pub fn fail_text(f: Fail, i: &FailInfo) -> String {
    match f {
        Fail::Network => format!("連不到 GitHub，沒辦法下載 {}。可能是網路斷了，或公司網路擋住 GitHub。", i.version),
        Fail::Digest | Fail::Signature => "下載的檔案驗證不符，已刪除，沒有安裝。可能是下載不完整，或檔案在傳輸中被改過。".to_string(),
        Fail::NotSigned => format!("md2doc {} 還不能自動更新（發行檔還沒準備好）。可以改用瀏覽器下載。", i.version),
        Fail::Unwritable => "這個資料夾不能寫入（例如在 Program Files 或唯讀的網路磁碟），沒辦法自動更新。".to_string(),
        Fail::Disk => format!("硬碟空間不夠：更新需要約 {} MB，{} 只剩 {} MB。", mb(i.need), i.drive, mb(i.free)),
        Fail::Busy => "還有 md2doc 在執行，還不能換版。".to_string(),
        Fail::Quarantine => format!("有檔案在解壓後不見了（{}），可能被防毒軟體隔離。沒有換版。", i.detail.replace('/', "\\")),
        Fail::NewFails => format!("md2doc {} 開不起來，已自動換回 {}。", i.version, i.from),
        Fail::Interrupted => format!("md2doc 上次沒有更新完，已自動換回 {}。", i.from),
        Fail::BadZip | Fail::Io => "更新沒有完成，舊版照常能用。詳細資訊在 md2doc 資料夾的 _update\\update.log。".to_string(),
    }
}

pub fn downloading(version: &str) -> String {
    format!("正在下載 md2doc {version}")
}

pub fn downloaded(received: u64, total: u64) -> String {
    if total > 0 {
        format!("{:.1} / {:.1} MB。可以繼續編輯文件。", received as f64 / 1048576.0, total as f64 / 1048576.0)
    } else {
        format!("{:.1} MB。可以繼續編輯文件。", received as f64 / 1048576.0)
    }
}

pub const VERIFYING: &str = "正在確認檔案是 md2doc 官方發行的…";

pub fn applying(version: &str) -> String {
    format!("正在換成 md2doc {version}")
}

pub const APPLYING_NOTE: &str = "請稍候，不要關機。";

pub fn installed(version: &str) -> String {
    format!("已更新到 md2doc {version}。")
}

pub fn ready_busy(version: &str) -> String {
    format!("md2doc {version} 已下載並驗證。\n還有 md2doc 編輯頁開著：關掉它們之後，下次打開 .md 檔時會換成新版。")
}

pub const INTERRUPTED_TITLE: &str = "md2doc 上次沒有更新完";

pub fn interrupted_body(from: &str) -> String {
    format!("已自動換回 {from}，你的文件不受影響。\n新版的檔案已保留，下次可以再試一次。")
}

pub const RETRY: &str = "重試";
pub const BROWSER: &str = "改用瀏覽器下載";
pub const CHANGES: &str = "看更新內容";
pub const CLOSE: &str = "關閉";
pub const CANCEL: &str = "取消";
pub const OK: &str = "確定";

#[cfg(test)]
mod tests {
    use super::*;

    fn info<'a>() -> FailInfo<'a> {
        FailInfo { version: "3.36.0", from: "3.35.0", detail: "runtime/node.exe", need: 180 << 20, free: 95 << 20, drive: "C:" }
    }

    #[test]
    fn preview_wording() {
        let i = info();
        assert_eq!(fail_text(Fail::Network, &i), "連不到 GitHub，沒辦法下載 3.36.0。可能是網路斷了，或公司網路擋住 GitHub。");
        assert_eq!(fail_text(Fail::Disk, &i), "硬碟空間不夠：更新需要約 180 MB，C: 只剩 95 MB。");
        assert_eq!(fail_text(Fail::Quarantine, &i), "有檔案在解壓後不見了（runtime\\node.exe），可能被防毒軟體隔離。沒有換版。");
        assert_eq!(fail_text(Fail::NewFails, &i), "md2doc 3.36.0 開不起來，已自動換回 3.35.0。");
        assert_eq!(fail_text(Fail::Signature, &i), fail_text(Fail::Digest, &i));
        assert_eq!(downloaded(13002342, 32505856), "12.4 / 31.0 MB。可以繼續編輯文件。");
        assert_eq!(drive_of(r"d:\tools\md2doc"), "D:");
        assert_eq!(drive_of(r"\\server\share"), "這個磁碟");
    }
}
