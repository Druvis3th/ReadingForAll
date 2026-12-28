//! Prepare everything in staging. The SQLite online backup is the final commit.
//! A receipt in that same commit tells us which vault to use after an interruption.
use crate::{
    schedule::Maintenance,
    store::{self, Result},
};
use rusqlite::{backup::Backup, Connection};
use serde_json::{json, Value as V};
use std::{fs, path::Path, time::Duration};

const PENDING: &str = "data/vault-restore.pending";

pub fn format_error_with_dir(
    action: &str,
    err: impl std::fmt::Display,
    backups: Option<&Path>,
) -> Box<dyn std::error::Error + Send + Sync> {
    let raw = err.to_string();
    let msg = raw.trim();
    let msg = if msg.is_empty() { "操作失败" } else { msg };
    if msg.contains("原书库未受影响") || msg.contains("原目录在") {
        return msg.into();
    }
    let guidance = match action {
        "path" => "原书库未受影响，请点击「更改目录」检查磁盘空间并选择知识库外可写的本地目录后重试。",
        "backup" => "原书库未受影响（数据库快照仅替换数据库并保留当前知识库文件），请检查磁盘空间，或在「设置与备份」点击「更改目录」选择可写目录后重试。",
        "portable" => "原书库未受影响（整库迁移包包含数据库和知识库），请检查磁盘空间，或在「设置与备份」点击「更改目录」选择可写目录后重试。",
        "verify" | "restore" => "原书库未受影响（数据库快照仅替换数据库并保留当前知识库文件），请改选其他已校验的数据库备份，或确认备份目录后重试。",
        "import_portable" => "原书库未受影响（整库迁移包会替换数据库和知识库，导入前自动备份二者），请确认迁移包完整有效、重新导出后再试，或使用数据库快照恢复。",
        "delete_book" => "删除未执行，原书库未受影响（删除前需在备份目录生成整库快照，恢复备份会回滚整个书库），请检查磁盘空间或在「设置与备份」更改备份目录后重试。",
        _ => "原书库未受影响，请检查备份目录与磁盘空间后重试。",
    };
    let loc = backups
        .map(|p| p.display().to_string())
        .filter(|s| !s.is_empty() && !msg.contains(s.as_str()));
    let sep = if msg.ends_with(['。', '！', '!', '.', '；', ';']) {
        ""
    } else {
        "。"
    };
    match loc {
        Some(dir) => format!("{msg}{sep}{guidance}当前备份目录：{dir}。").into(),
        None => format!("{msg}{sep}{guidance}").into(),
    }
}

pub fn list_backups(profile: &Path, backups: &Path) -> V {
    let vault = profile.join("vault");
    let entries_iter = fs::create_dir_all(backups).and_then(|_| fs::read_dir(backups));
    let Ok(dir_entries) = entries_iter else {
        let detail = entries_iter.err().map(|e| e.to_string()).unwrap_or_default();
        return json!({
            "path": backups,
            "files": [],
            "portables": [],
            "sizes": {},
            "lastVerified": V::Null,
            "vault": vault,
            "pathError": format!(
                "当前备份目录不可用（{}：{detail}）。原书库未受影响，请在「设置与备份」点击「更改目录」选择知识库外可写的本地目录。",
                backups.display()
            )
        });
    };
    let mut entries = Vec::new();
    let mut sizes = json!({});
    let mut last = V::Null;
    let proof = fs::read(profile.join("data/last-verified.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<V>(&bytes).ok())
        .unwrap_or_default();
    for entry in dir_entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let lower = name.to_ascii_lowercase();
        if !lower.ends_with(".db") && !lower.ends_with(".zip") {
            continue;
        }
        let Ok(stat) = entry.metadata() else { continue };
        if !stat.is_file() {
            continue;
        }
        let mtime = modified(&stat);
        if proof["path"] == json!(entry.path())
            && proof["modified"] == mtime.to_string()
            && proof["size"] == stat.len()
            && proof["at"].is_u64()
        {
            last = json!({"name": name, "at": proof["at"]});
        }
        sizes[&name] = json!(stat.len());
        entries.push((mtime, name, lower.ends_with(".db")));
    }
    entries.sort_unstable_by(|a, b| b.cmp(a));
    let mut files = Vec::new();
    let mut portables = Vec::new();
    for (_, name, db) in entries {
        if db {
            files.push(name);
        } else {
            portables.push(name);
        }
    }
    json!({
        "path": backups,
        "files": files,
        "portables": portables,
        "sizes": sizes,
        "lastVerified": last,
        "vault": vault,
        "pathError": ""
    })
}

pub fn verify_and_record(profile: &Path, source: &Path) -> Result<()> {
    let run = (|| -> Result<()> {
        if !source.is_file() {
            return Err("无效备份".into());
        }
        store::verify(&store::readonly(source)?)?;
        let stat = source.metadata()?;
        let proof = json!({
            "path": source,
            "size": stat.len(),
            "modified": modified(&stat).to_string(),
            "at": store::now()
        });
        store::write_atomic(&profile.join("data/last-verified.json"), &proof.to_string())?;
        Ok(())
    })();
    let backups = store::backup_dir(profile);
    run.map_err(|e| format_error_with_dir("verify", e, Some(&backups)))
}

pub fn modified(stat: &fs::Metadata) -> u128 {
    stat.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or_default()
}

pub fn recover(profile: &Path, db: &Path) -> Result<()> {
    let marker = profile.join(PENDING);
    if !marker.try_exists()? {
        return Ok(());
    }
    let raw = fs::read(&marker)?;
    let trimmed = std::str::from_utf8(&raw).ok().map(str::trim);
    let Some(token) = trimmed.filter(|t| t.len() == 32 && t.bytes().all(|b| b.is_ascii_hexdigit())) else {
        return Err(format!("知识库恢复标记异常，请检查备份与 {}", marker.display()).into());
    };
    let token = token.to_string();
    let previous = profile.join(format!("vault-previous-{token}"));
    if previous.try_exists()? {
        let current = store::readonly(db)?;
        let has_receipt: bool = current.query_row(
            "select exists(select 1 from sqlite_master where type='table' and name='vault_restore')",
            [], |r|r.get(0))?;
        let committed = has_receipt
            && current.query_row(
                "select exists(select 1 from vault_restore where token=?)",
                [&token],
                |r| r.get::<_, bool>(0),
            )?;
        let vault = profile.join("vault");
        if !committed {
            if vault.try_exists()? {
                fs::rename(&vault, profile.join(format!("vault-interrupted-{token}")))?;
            }
            fs::rename(previous, vault)?;
        }
    }
    // Leave displaced folders intact on recovery, for manual inspection.
    fs::remove_file(marker)?;
    Ok(())
}

pub fn restore(
    source: &Path,
    profile: &Path,
    db: &Path,
    backups: &Path,
    jobs: &mut Maintenance,
) -> Result<()> {
    let run = (|| -> Result<()> {
        if !source.is_file() {
            return Err("无效备份".into());
        }
        let staged = profile.join(format!("data/restore-{}.tmp", store::key()));
        store::snapshot(source, &staged)?;
        let result = install(profile, db, backups, &staged, None, jobs);
        let _ = fs::remove_file(staged);
        result
    })();
    run.map_err(|e| format_error_with_dir("restore", e, Some(backups)))
}

pub fn install(
    profile: &Path,
    db: &Path,
    backups: &Path,
    staged: &Path,
    incoming: Option<&Path>,
    jobs: &mut Maintenance,
) -> Result<()> {
    store::check_backup_dir(profile, backups)?;
    if profile.join(PENDING).try_exists()? {
        return Err("上次迁移未完成，请重启阅读器后重试".into());
    }
    let token = store::key();
    store::verify(&store::readonly(staged)?)?;
    store::upgrade(staged, backups)?;
    {
        let mut copy = Connection::open(staged)?;
        let tx = copy.transaction()?;
        tx.execute("update files set rev=-1", [])?;
        if incoming.is_some() {
            tx.execute_batch(
                "create table if not exists vault_restore(token text not null);
                              delete from vault_restore;",
            )?;
            tx.execute("insert into vault_restore values(?)", [&token])?;
        }
        tx.commit()?;
        store::verify(&copy)?;
    }
    let stamp = store::now();
    let kind = if incoming.is_some() {
        "import"
    } else {
        "restore"
    };
    store::snapshot(db, &backups.join(format!("before-{kind}-{stamp}.db")))?;
    let source = store::readonly(staged)?;
    let commit = || -> Result<()> {
        let mut dest = Connection::open(db)?;
        Backup::new(&source, &mut dest)?.run_to_completion(4096, Duration::ZERO, None)?;
        Ok(())
    };
    if let Some(new_vault) = incoming {
        let vault = profile.join("vault");
        if vault.is_symlink() {
            return Err("知识库为目录链接，请先将知识库移回本机目录".into());
        }
        fs::create_dir_all(&vault)?;
        store::copy_vault(
            &vault,
            &backups.join(format!("vault-before-import-{stamp}")),
        )?;
        jobs.during_restore(profile, || swap_vault(profile, new_vault, &token, commit))
    } else {
        jobs.during_restore(profile, commit)
    }
}

fn swap_vault(
    profile: &Path,
    incoming: &Path,
    token: &str,
    commit: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let marker = profile.join(PENDING);
    let previous = profile.join(format!("vault-previous-{token}"));
    let vault = profile.join("vault");
    store::write_atomic(&marker, token)?;
    if let Err(e) = fs::rename(&vault, &previous) {
        let _ = fs::remove_file(marker);
        return Err(format!("无法切换知识库，请关闭占用目录的应用后重试。{e}").into());
    }
    let result = fs::rename(incoming, &vault)
        .map_err(Into::into)
        .and_then(|_| commit());
    if let Err(error) = result {
        let rollback = || -> Result<()> {
            if !incoming.try_exists()? && vault.try_exists()? {
                fs::rename(&vault, incoming)?;
            }
            fs::rename(&previous, &vault)?;
            fs::remove_file(&marker)?;
            Ok(())
        };
        if let Err(why) = rollback() {
            return Err(format!(
                "请关闭占用知识库的应用并重启阅读器，原目录在 {}。{why}",
                previous.display()
            )
            .into());
        }
        return Err(error);
    }
    // The archived vault and database are already verified or fully copied.
    // A locked redundant file must not turn a committed operation into failure.
    if fs::remove_file(marker).is_ok() {
        let _ = fs::remove_dir_all(previous);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> Result<Fixture> {
        let f = Fixture(std::env::temp_dir().join(format!("rfa-recovery-{}", store::key())));
        fs::create_dir_all(f.0.join("vault"))?;
        fs::create_dir_all(f.0.join("data"))?;
        fs::write(f.0.join("vault/keep.md"), "original")?;
        Ok(f)
    }

    #[test]
    fn database_commit_failure_restores_old_folder_and_schedule() -> Result<()> {
        let f = fixture()?;
        let p = &f.0;
        let incoming = p.join("data/incoming");
        fs::create_dir(&incoming)?;
        fs::write(incoming.join("new.md"), "replacement")?;
        let mut jobs = Maintenance::open(p)?;
        let result = jobs.during_restore(p, || {
            swap_vault(p, &incoming, &store::key(), || {
                assert!(p.join("vault/new.md").exists());
                Err("disk full".into())
            })
        });
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(p.join("vault/keep.md"))?, "original");
        assert!(incoming.join("new.md").is_file());
        assert!(!p.join(PENDING).exists());
        assert_eq!(jobs.status()["schedule"]["restored"], false);
        assert_eq!(
            Maintenance::open(p)?.status()["schedule"]["restored"],
            false
        );
        Ok(())
    }

    #[test]
    fn restart_uses_the_folder_matching_the_committed_database() -> Result<()> {
        for committed in [false, true] {
            let f = fixture()?;
            let p = &f.0;
            let db = p.join("data/ismism.db");
            let token = store::key();
            fs::write(p.join(PENDING), &token)?;
            fs::rename(p.join("vault"), p.join(format!("vault-previous-{token}")))?;
            fs::create_dir(p.join("vault"))?;
            fs::write(p.join("vault/new.md"), "replacement")?;
            let c = Connection::open(&db)?;
            if committed {
                c.execute_batch("create table vault_restore(token text not null);")?;
                c.execute("insert into vault_restore values(?)", [&token])?;
            }
            drop(c);
            recover(p, &db)?;
            assert_eq!(p.join("vault/new.md").exists(), committed);
            assert_eq!(p.join("vault/keep.md").exists(), !committed);
            assert!(!p.join(PENDING).exists());
        }
        Ok(())
    }

    #[test]
    fn invalid_backup_does_not_replace_the_library_or_backup_path() -> Result<()> {
        let f = fixture()?;
        let profile = f.0.join("profile");
        let db = store::initialize(&f.0, &profile)?;
        let mut jobs = Maintenance::open(&profile)?;
        let backups = store::backup_dir(&profile);
        let old = backups.join("old.db");
        store::snapshot(&db, &old)?;
        Connection::open(&old)?.execute("drop table files", [])?;
        store::state_set(
            &mut Connection::open(&db)?,
            &json!({"favorites":["keep"]}),
            "replace",
        )?;
        assert!(restore(&old, &profile, &db, &backups, &mut jobs).is_err());
        assert_eq!(
            store::read_state(&store::readonly(&db)?)?["favorites"],
            json!(["keep"])
        );
        let path = f.0.join("proposed");
        Connection::open(&old)?.execute_batch("pragma user_version=99")?;
        assert!(store::set_backup_dir(&profile, &old, path.to_str().unwrap()).is_err());
        assert_eq!(store::backup_dir(&profile), backups);
        assert_eq!(fs::read_dir(&path)?.count(), 0);
        assert!(
            store::set_backup_dir(&profile, &db, profile.join("vault/sub").to_str().unwrap())
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn unavailable_backup_dir_degrades_list_and_protects_library() -> Result<()> {
        let f = fixture()?;
        let profile = f.0.join("profile");
        let db = store::initialize(&f.0, &profile)?;
        let mut jobs = Maintenance::open(&profile)?;
        store::state_set(
            &mut Connection::open(&db)?,
            &json!({"favorites":["keep"]}),
            "replace",
        )?;
        fs::write(profile.join("vault/keep.md"), "original")?;

        let blocker = f.0.join("not-a-dir");
        fs::write(&blocker, "regular file blocking backup dir")?;
        let listed = list_backups(&profile, &blocker);
        assert_eq!(listed["path"], json!(blocker));
        assert_eq!(listed["vault"], json!(profile.join("vault")));
        assert_eq!(listed["files"], json!([]));
        assert_eq!(listed["portables"], json!([]));
        let path_err = listed["pathError"].as_str().unwrap_or("");
        assert!(path_err.contains("备份目录"), "unexpected pathError: {path_err}");
        assert!(path_err.contains("更改目录"), "unexpected pathError: {path_err}");
        assert!(path_err.contains(&blocker.display().to_string()), "missing path in pathError: {path_err}");

        let current_backups = store::backup_dir(&profile).display().to_string();
        let set_err = store::set_backup_dir(&profile, &db, blocker.to_str().unwrap())
            .unwrap_err()
            .to_string();
        assert!(set_err.contains("原书库未受影响"), "unexpected set_err: {set_err}");
        assert!(set_err.contains(&current_backups), "missing backup dir in set_err: {set_err}");
        let snap_err = restore(&blocker, &profile, &db, &blocker, &mut jobs)
            .unwrap_err()
            .to_string();
        assert!(snap_err.contains("原书库未受影响"), "unexpected snap_err: {snap_err}");
        assert!(snap_err.contains("仅替换数据库"), "missing scope in snap_err: {snap_err}");
        assert!(snap_err.contains(&blocker.display().to_string()), "missing backup dir in snap_err: {snap_err}");

        // Delete-book backup failure must also explain scope & backup path without deleting book.
        let mut conn = Connection::open(&db)?;
        let book = json!({"op":"import","meta":{"name":"protected"},"stamp":"p1",
            "parts":[{"title":"One","body":"body","text":"body"}]});
        let book_id = crate::import::change(&mut conn, &book)?["id"].as_str().unwrap().to_string();
        let del_err = crate::import::delete_book(
            &mut conn,
            &json!({"id": book_id, "previous": "p1"}),
            &db,
            &blocker,
        )
        .unwrap_err()
        .to_string();
        assert!(del_err.contains("删除未执行"), "unexpected del_err: {del_err}");
        assert!(del_err.contains("原书库未受影响"), "unexpected del_err: {del_err}");
        assert!(del_err.contains("回滚整个书库"), "missing scope in del_err: {del_err}");
        assert!(del_err.contains(&blocker.display().to_string()), "missing backup dir in del_err: {del_err}");
        assert_eq!(
            conn.query_row("select count(*) from books where id=?", [&book_id], |r| r.get::<_, i64>(0))?,
            1
        );

        assert_eq!(
            store::read_state(&store::readonly(&db)?)?["favorites"],
            json!(["keep"])
        );
        assert_eq!(fs::read_to_string(profile.join("vault/keep.md"))?, "original");
        Ok(())
    }

    #[test]
    fn corrupted_pending_marker_fails_without_touching_vault() -> Result<()> {
        let f = fixture()?;
        let p = &f.0;
        let db = p.join("data/ismism.db");
        for payload in [b"corrupted-marker".as_slice(), b"\xff\xfe\x80\x81".as_slice()] {
            fs::write(p.join(PENDING), payload)?;
            let err = recover(p, &db).unwrap_err().to_string();
            assert!(err.contains("备份"), "unexpected err: {err}");
            assert!(err.contains("vault-restore.pending"), "unexpected err: {err}");
            assert_eq!(fs::read_to_string(p.join("vault/keep.md"))?, "original");
        }
        Ok(())
    }

    #[test]
    fn failed_verify_preserves_previous_last_verified_proof() -> Result<()> {
        let f = fixture()?;
        let profile = f.0.join("profile");
        let db = store::initialize(&f.0, &profile)?;
        let backups = store::backup_dir(&profile);
        let good = backups.join("good.db");
        store::snapshot(&db, &good)?;
        verify_and_record(&profile, &good)?;
        assert_eq!(list_backups(&profile, &backups)["lastVerified"]["name"], "good.db");

        let bad = backups.join("bad.db");
        fs::write(&bad, b"not a valid sqlite database")?;
        let err = verify_and_record(&profile, &bad).unwrap_err().to_string();
        assert!(err.contains("原书库未受影响"), "unexpected verify err: {err}");
        assert!(err.contains("仅替换数据库"), "missing scope in verify err: {err}");
        assert!(err.contains(&backups.display().to_string()), "missing backup dir in verify err: {err}");
        assert_eq!(list_backups(&profile, &backups)["lastVerified"]["name"], "good.db");
        Ok(())
    }
}
