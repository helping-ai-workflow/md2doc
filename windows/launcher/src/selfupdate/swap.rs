//! The swap: md2doc's own top-level items (`md2doc.exe`, `app`, `runtime`,
//! and whatever else the new zip holds at its top) move into `_old\`, the
//! staged ones move in. Every move is a rename on the same volume, and each
//! is written to `_update\journal.json` before the next one, so a swap cut
//! short (power, a kill) is put back on the next launch. Windows lets a
//! running .exe be renamed (not deleted), so the launcher moves itself
//! aside; it cannot rename a folder whose program is running, which is why
//! every node.exe from this folder must have exited first. Nothing else in
//! the folder (`logs\`, `no-update-check`, `no-auto-install`, the person's
//! own files) is touched. `_old\` stays until the new version has started.

use super::state::{write_atomic, Paths};


/// The items an update owns: the new zip's top level plus the three every
/// version has (so one the new zip dropped still moves out).
pub fn owned_items(new_top: &[String]) -> Vec<String> {
    let mut v: Vec<String> = ["app", "md2doc.exe", "runtime"].iter().map(|s| s.to_string()).collect();
    v.extend(new_top.iter().cloned());
    v.retain(|s| !s.is_empty() && s != super::state::DIR && s != super::state::OLD && s != "logs");
    v.sort();
    v.dedup();
    v
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Journal {
    pub from: String,
    pub to: String,
    pub items: Vec<String>,
    /// Items moved from the root into `_old\`, in order.
    pub out: Vec<String>,
    /// Items moved from the stage into the root, in order.
    pub moved_in: Vec<String>,
    /// "swapping" until every move is done, "verify" until the new version
    /// answered, "done" after.
    pub phase: String,
}

impl Journal {
    pub fn to_json(&self) -> String {
        serde_json::json!({
            "from": self.from, "to": self.to, "items": self.items,
            "out": self.out, "in": self.moved_in, "phase": self.phase,
        })
        .to_string()
    }

    pub fn from_json(s: &str) -> Option<Journal> {
        let v: serde_json::Value = serde_json::from_str(s).ok()?;
        let list = |k: &str| -> Option<Vec<String>> {
            v.get(k)?.as_array()?.iter().map(|x| x.as_str().map(str::to_string)).collect()
        };
        Some(Journal {
            from: v.get("from")?.as_str()?.to_string(),
            to: v.get("to")?.as_str()?.to_string(),
            items: list("items")?,
            out: list("out")?,
            moved_in: list("in")?,
            phase: v.get("phase")?.as_str()?.to_string(),
        })
    }
}

pub fn read_journal(p: &Paths) -> Option<Journal> {
    Journal::from_json(&std::fs::read_to_string(p.journal()).ok()?)
}

fn save(p: &Paths, j: &Journal) -> std::io::Result<()> {
    write_atomic(&p.journal(), &j.to_json())
}

/// A test seam: `Some(k)` stops the swap (as a kill would) after k moves.
pub type CrashAfter = Option<usize>;

#[derive(Debug)]
pub struct Crashed;

/// Moves the old items out and the staged ones in. On an error every move
/// made so far is undone before it returns; `Crashed` (tests) leaves the
/// journal for `recover` exactly as a kill would.
pub fn swap(p: &Paths, from: &str, to: &str, new_top: &[String], crash: CrashAfter) -> Result<Result<Journal, std::io::Error>, Crashed> {
    let items = owned_items(new_top);
    let mut j = Journal { from: from.into(), to: to.into(), items: items.clone(), phase: "swapping".into(), ..Default::default() };
    let old = p.old();
    if old.exists() {
        // What a previous update left (its old exe was still running then).
        if std::fs::remove_dir_all(&old).is_err() {
            let aside = p.dir.join(format!("old-{}", super::state::now_ms()));
            if let Err(e) = std::fs::rename(&old, aside) {
                return Ok(Err(e));
            }
        }
    }
    if let Err(e) = std::fs::create_dir_all(&old).and_then(|_| save(p, &j)) {
        return Ok(Err(e));
    }
    let mut moves = 0usize;
    let mut step = || -> Result<(), Crashed> {
        moves += 1;
        if crash == Some(moves) {
            return Err(Crashed);
        }
        Ok(())
    };
    // md2doc.exe goes out last and comes in first: whenever a swap is cut
    // short there is an md2doc.exe in the folder (old or new) for the next
    // double-click, which puts the swap back — except for the one instant
    // between those two renames.
    let exe = "md2doc.exe".to_string();
    let out_order: Vec<&String> = items.iter().filter(|i| **i != exe).chain(items.iter().filter(|i| **i == exe)).collect();
    let in_order: Vec<&String> = new_top.iter().filter(|i| **i == exe).chain(new_top.iter().filter(|i| **i != exe)).collect();
    for it in out_order {
        let src = p.root.join(it);
        if !src.exists() {
            continue;
        }
        if let Err(e) = std::fs::rename(&src, old.join(it)) {
            undo(p, &j);
            return Ok(Err(e));
        }
        j.out.push(it.clone());
        if let Err(e) = save(p, &j) {
            undo(p, &j);
            return Ok(Err(e));
        }
        step()?;
    }
    for it in in_order {
        if let Err(e) = std::fs::rename(p.staged_root().join(it), p.root.join(it)) {
            undo(p, &j);
            return Ok(Err(e));
        }
        j.moved_in.push(it.clone());
        if let Err(e) = save(p, &j) {
            undo(p, &j);
            return Ok(Err(e));
        }
        step()?;
    }
    j.phase = "verify".into();
    if let Err(e) = save(p, &j) {
        undo(p, &j);
        return Ok(Err(e));
    }
    Ok(Ok(j))
}

/// Puts every move back, newest first, and removes the journal. Best effort
/// on each item, so one stuck item never strands the others.
pub fn undo(p: &Paths, j: &Journal) -> bool {
    let mut ok = true;
    for it in j.moved_in.iter().rev() {
        let at = p.root.join(it);
        if at.exists() {
            let _ = std::fs::create_dir_all(p.staged_root());
            ok &= std::fs::rename(&at, p.staged_root().join(it)).is_ok();
        }
    }
    for it in j.out.iter().rev() {
        let from = p.old().join(it);
        if from.exists() {
            ok &= std::fs::rename(&from, p.root.join(it)).is_ok();
        }
    }
    if ok {
        let _ = std::fs::remove_file(p.journal());
        let _ = std::fs::remove_dir(p.old());
    }
    ok
}

/// After the new version answered: the journal and the stage go; `_old\` is
/// removed when it can be (the old md2doc.exe may still be running — the
/// next launch removes it then).
pub fn commit(p: &Paths) {
    let _ = std::fs::remove_file(p.journal());
    for f in [p.ready(), p.zip(), p.part()] {
        let _ = std::fs::remove_file(f);
    }
    let _ = std::fs::remove_dir_all(p.stage());
    remove_old(p);
}

/// `_old\` item by item: on Windows a whole-folder delete stops at the first
/// file it cannot remove (the old md2doc.exe while it runs), which left the
/// rest behind (measured on windows-latest).
fn remove_old(p: &Paths) {
    if let Ok(list) = std::fs::read_dir(p.old()) {
        for e in list.flatten() {
            let path = e.path();
            if path.is_dir() {
                let _ = std::fs::remove_dir_all(&path);
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    let _ = std::fs::remove_dir(p.old());
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recovered {
    /// No journal: nothing to do (a leftover `_old\` was cleaned).
    Nothing,
    /// A swap was cut short and has been undone: the old version is back.
    RolledBack(Journal),
    /// The undo itself could not finish (a file held open); tried again next launch.
    Stuck(Journal),
}

/// Run at every launch, before anything starts node.
pub fn recover(p: &Paths) -> Recovered {
    match read_journal(p) {
        None => {
            if p.old().exists() && !p.journal().exists() {
                remove_old(p);
            }
            Recovered::Nothing
        }
        Some(j) if j.phase == "done" => {
            commit(p);
            Recovered::Nothing
        }
        Some(j) => {
            if undo(p, &j) {
                Recovered::RolledBack(j)
            } else {
                Recovered::Stuck(j)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

/// True when `dir` holds what a swap needs to move in.
fn stage_complete(dir: &std::path::Path, new_top: &[String]) -> bool {
    new_top.iter().all(|t| dir.join(t).exists())
}

    fn tree(tag: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("md2doc-swap-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let p = Paths::new(&root);
        for (dir, v) in [(&root, "old"), (&p.staged_root(), "new")] {
            std::fs::create_dir_all(dir.join("app").join("bin")).unwrap();
            std::fs::create_dir_all(dir.join("runtime")).unwrap();
            std::fs::write(dir.join("md2doc.exe"), v).unwrap();
            std::fs::write(dir.join("app").join("bin").join("md2doc.js"), v).unwrap();
            std::fs::write(dir.join("runtime").join("node.exe"), v).unwrap();
        }
        std::fs::create_dir_all(root.join("logs")).unwrap();
        std::fs::write(root.join("logs").join("a.log"), "keep").unwrap();
        std::fs::write(root.join("no-update-check"), "").unwrap();
        std::fs::write(root.join("my notes.md"), "mine").unwrap();
        p
    }

    fn top() -> Vec<String> {
        vec!["app".into(), "md2doc.exe".into(), "runtime".into()]
    }

    fn version_at(p: &Paths) -> String {
        let a = std::fs::read_to_string(p.root.join("md2doc.exe")).unwrap();
        for f in [p.root.join("app").join("bin").join("md2doc.js"), p.root.join("runtime").join("node.exe")] {
            assert_eq!(std::fs::read_to_string(f).unwrap(), a, "all items from one version");
        }
        a
    }

    fn untouched(p: &Paths) {
        assert_eq!(std::fs::read_to_string(p.root.join("logs").join("a.log")).unwrap(), "keep");
        assert!(p.root.join("no-update-check").exists());
        assert_eq!(std::fs::read_to_string(p.root.join("my notes.md")).unwrap(), "mine");
    }

    #[test]
    fn owned() {
        assert_eq!(owned_items(&["md2doc.exe".into(), "README.txt".into(), "logs".into(), "_update".into()]),
            vec!["README.txt", "app", "md2doc.exe", "runtime"]);
    }

    #[test]
    fn swap_commit() {
        let p = tree("ok");
        let j = swap(&p, "3.35.0", "3.36.0", &top(), None).unwrap().unwrap();
        assert_eq!(j.phase, "verify");
        assert_eq!(version_at(&p), "new");
        assert_eq!(std::fs::read_to_string(p.old().join("md2doc.exe")).unwrap(), "old");
        untouched(&p);
        commit(&p);
        assert!(!p.old().exists() && !p.journal().exists() && !p.stage().exists());
        assert_eq!(version_at(&p), "new");
        assert_eq!(recover(&p), Recovered::Nothing);
        std::fs::remove_dir_all(&p.root).unwrap();
    }

    #[test]
    fn swap_then_new_version_fails() {
        let p = tree("undo");
        let j = swap(&p, "3.35.0", "3.36.0", &top(), None).unwrap().unwrap();
        assert!(undo(&p, &j));
        assert_eq!(version_at(&p), "old");
        assert!(!p.journal().exists());
        assert!(stage_complete(&p.staged_root(), &top()), "the new files go back to the stage");
        untouched(&p);
        std::fs::remove_dir_all(&p.root).unwrap();
    }

    #[test]
    fn a_kill_at_every_step_is_put_back() {
        for k in 1..=6 {
            let p = tree(&format!("crash{k}"));
            assert!(swap(&p, "3.35.0", "3.36.0", &top(), Some(k)).is_err(), "crashed after {k}");
            assert!(p.journal().exists());
            match recover(&p) {
                Recovered::RolledBack(j) => assert_eq!(j.to, "3.36.0"),
                other => panic!("step {k}: {other:?}"),
            }
            assert_eq!(version_at(&p), "old", "step {k}");
            assert!(!p.journal().exists());
            untouched(&p);
            // The stage is whole again: the next try needs no new download.
            assert!(stage_complete(&p.staged_root(), &top()), "step {k}");
            std::fs::remove_dir_all(&p.root).unwrap();
        }
    }

    #[test]
    fn an_exe_is_there_after_every_step_but_one() {
        // 3 moves out, 3 in: after move 3 (the old exe out) and before move 4
        // (the new one in) is the only point without one.
        for k in 1..=6 {
            let p = tree(&format!("exe{k}"));
            let _ = swap(&p, "3.35.0", "3.36.0", &top(), Some(k));
            assert_eq!(p.root.join("md2doc.exe").exists(), k != 3, "after move {k}");
            let _ = recover(&p);
            std::fs::remove_dir_all(&p.root).unwrap();
        }
    }

    #[test]
    fn verify_phase_cut_short_is_rolled_back() {
        let p = tree("verify");
        swap(&p, "3.35.0", "3.36.0", &top(), None).unwrap().unwrap();
        // Killed while the new version was being asked for its --version.
        assert!(matches!(recover(&p), Recovered::RolledBack(_)));
        assert_eq!(version_at(&p), "old");
        std::fs::remove_dir_all(&p.root).unwrap();
    }

    #[test]
    fn journal_round_trip() {
        let j = Journal { from: "a".into(), to: "b".into(), items: vec!["x".into()], out: vec!["x".into()], moved_in: vec![], phase: "swapping".into() };
        assert_eq!(Journal::from_json(&j.to_json()), Some(j));
        assert_eq!(Journal::from_json("{}"), None);
    }
}
