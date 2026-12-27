//! Prepare everything in staging. The SQLite online backup is the final commit.
//! A receipt in that same commit tells us which vault to use after an interruption.
use crate::{
    schedule::Maintenance,
    store::{self, Result},
};
use rusqlite::{backup::Backup, Connection};
use std::{fs, path::Path, time::Duration};

const PENDING: &str = "data/vault-restore.pending";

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
    let token = fs::read_to_string(&marker)?;
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("知识库恢复标记异常，请检查备份与 {}", marker.display()).into());
    }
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
    let staged = profile.join(format!("data/restore-{}.tmp", store::key()));
    store::snapshot(source, &staged)?;
    let result = install(profile, db, backups, &staged, None, jobs);
    let _ = fs::remove_file(staged);
    result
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
        Backup::new(&source, &mut dest)?.run_to_completion(256, Duration::from_millis(10), None)?;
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
}
