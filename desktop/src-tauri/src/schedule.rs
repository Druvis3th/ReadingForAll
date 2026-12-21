use crate::{
    store::{self, Result},
    sync,
};
use chrono::{DateTime, Local};
use rusqlite::Connection;
use serde_json::{json, Value as V};
use std::{fs, path::Path};

pub struct Maintenance {
    enabled: bool,
    backup: bool,
    interval: u64,
    last_sync: u64,
    last_check: u64,
    report: V,
    backup_error: String,
    backup_at: u64,
    restored: bool,
}
impl Maintenance {
    pub fn open(root: &Path) -> Result<Self> {
        let p = root.join("data/schedule.json");
        let v: V = if p.exists() {
            serde_json::from_reader(fs::File::open(p)?)?
        } else {
            json!({})
        };
        Ok(Self {
            enabled: v["enabled"] != false,
            backup: v["backup"] != false,
            interval: v["interval"].as_u64().unwrap_or(30).clamp(10, 3600),
            last_sync: 0,
            last_check: 0,
            report: json!({"issues":[],"conflicts":[]}),
            backup_error: String::new(),
            backup_at: 0,
            restored: v["restored"] == true,
        })
    }
    fn write(&self, root: &Path) -> Result<()> {
        let tmp = root.join(format!("data/{}.tmp", store::key()));
        fs::write(&tmp,json!({"enabled":self.enabled,"backup":self.backup,"interval":self.interval,"restored":self.restored}).to_string())?;
        fs::rename(tmp, root.join("data/schedule.json"))?;
        Ok(())
    }
    pub fn configure(&mut self, root: &Path, req: &V) -> Result<V> {
        self.enabled = req["enabled"] == true;
        self.backup = req["backup"] == true;
        self.interval = req["interval"].as_u64().unwrap_or(30).clamp(10, 3600);
        self.last_check = 0;
        self.last_sync = 0;
        self.write(root)?;
        Ok(self.status())
    }
    pub fn pause_for_restore(&mut self, root: &Path) -> Result<()> {
        self.restored = true;
        self.report = json!({"issues":[],"conflicts":[]});
        self.write(root)
    }
    pub fn status(&self) -> V {
        let mut data = self.report.clone();
        data["schedule"] = json!({"enabled":self.enabled,"backup":self.backup,"interval":self.interval,"restored":self.restored,"backupAt":self.backup_at,"error":self.backup_error});
        data
    }
    pub fn sync(&mut self, root: &Path, db: &Path, decision: &V) -> Result<()> {
        self.last_sync = store::now();
        self.report = sync::run(&mut Connection::open(db)?, &root.join("vault"), decision)?;
        if self.restored {
            self.restored = false;
            self.write(root)?
        }
        Ok(())
    }
    pub fn tick(&mut self, root: &Path, db: &Path) {
        let now = store::now();
        if self.backup && (self.last_check == 0 || now.abs_diff(self.last_check) >= 60000) {
            self.last_check = now;
            match scheduled(root, db, Local::now()) {
                Ok(()) => {
                    self.backup_at = now;
                    self.backup_error.clear()
                }
                Err(e) => self.backup_error = e.to_string(),
            }
        }
        if self.enabled
            && !self.restored
            && (self.last_sync == 0 || now.abs_diff(self.last_sync) >= 1000 * self.interval)
        {
            if let Err(e) = self.sync(root, db, &V::Null) {
                self.report = json!({"issues":[e.to_string()],"conflicts":[]})
            }
        }
    }
}
fn scheduled(root: &Path, db: &Path, now: DateTime<Local>) -> Result<()> {
    let base = root.join("data/backups");
    fs::create_dir_all(&base)?;
    for fmt in ["day-%Y-%m-%d.db", "week-%G-%V.db", "month-%Y-%m.db"] {
        let dst = base.join(now.format(fmt).to_string());
        if !dst.exists() {
            store::snapshot(db, &dst)?
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    fn fixture() -> Result<(std::path::PathBuf, std::path::PathBuf)> {
        let root = std::env::temp_dir().join(store::key());
        fs::create_dir_all(root.join("data"))?;
        let path = root.join("data/ismism.db");
        let mut db = Connection::open(&path)?;
        db.execute_batch("pragma user_version=1;create table versions(seq integer primary key,id text,doc text);create table books(id text,meta text);create table chapters(id text,body text);create table generated(path text primary key,hash text);create table files(id text primary key,path text,hash text,rev integer);")?;
        store::save(
            &mut db,
            &[
                json!({"id":"first","kind":"layer","visible":true}),
                json!({"id":"abc","kind":"note","layer":"first","text":"original","title":"note"}),
            ],
        )?;
        Ok((root, path))
    }
    #[test]
    fn periods_and_recovery() -> Result<()> {
        let (root, path) = fixture()?;
        let t = Local.with_ymd_and_hms(2026, 12, 31, 12, 0, 0).unwrap();
        scheduled(&root, &path, t)?;
        scheduled(&root, &path, t)?;
        let count = || fs::read_dir(root.join("data/backups")).unwrap().count();
        assert_eq!(count(), 3);
        scheduled(&root, &path, t + chrono::Duration::days(8))?;
        assert_eq!(count(), 6);
        let mut jobs = Maintenance::open(&root)?;
        jobs.pause_for_restore(&root)?;
        let mut reopened = Maintenance::open(&root)?;
        reopened.tick(&root, &path);
        assert!(!root.join("vault/首页.md").exists());
        Ok(())
    }
    #[test]
    fn synchronization() -> Result<()> {
        let (root, path) = fixture()?;
        let mut jobs = Maintenance::open(&root)?;
        jobs.tick(&root, &path);
        let file = root.join("vault/02-阅读笔记/note-abc.md");
        let change = |before: &str, after: &str| {
            fs::write(
                &file,
                fs::read_to_string(&file).unwrap().replace(before, after),
            )
        };
        jobs.sync(&root, &path, &V::Null)?;
        assert_eq!(jobs.status()["changed"], 0);
        change("original", "external")?;
        jobs.last_sync = 0;
        jobs.tick(&root, &path);
        let mut db = Connection::open(&path)?;
        let mut x = store::latest(&db)?["abc"].clone();
        assert_eq!(x["text"], "external");
        x["text"] = json!("local");
        store::save(&mut db, &[x])?;
        change("external", "both")?;
        jobs.sync(&root, &path, &V::Null)?;
        let mut conflict = jobs.report["conflicts"][0].clone();
        assert_eq!(conflict["text"], "both");
        conflict["use"] = json!("merge");
        conflict["text"] = json!("resolved");
        jobs.sync(&root, &path, &conflict)?;
        assert!(fs::read_to_string(&file)?.contains("resolved"));
        assert_eq!(store::latest(&db)?["abc"]["text"], "resolved");
        let renamed = file.with_file_name("changed.md");
        fs::rename(&file, &renamed)?;
        jobs.sync(&root, &path, &V::Null)?;
        assert!(!file.exists());
        fs::remove_file(renamed)?;
        jobs.sync(&root, &path, &V::Null)?;
        assert_eq!(jobs.report["conflicts"][0]["deleted"], true);
        assert_ne!(store::latest(&db)?["abc"]["deleted"], true);
        Ok(())
    }
}
