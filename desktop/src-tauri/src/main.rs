#![windows_subsystem = "windows"]
mod catalog;
mod store;
use rusqlite::Connection;
use serde_json::{json, Value as V};
use store::Result;
mod import;
mod schedule;
mod sync;
use schedule::Maintenance;
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
struct App {
    profile: PathBuf,
    db: PathBuf,
    epoch: String,
    jobs: Maintenance,
}
impl App {
    fn open() -> Result<Self> {
        let exe = std::env::current_exe()?;
        let root = exe
            .ancestors()
            .find(|d| d.join("profile/data/ismism.db").is_file() || d.join("study-root").is_file())
            .ok_or("未找到桌面资料目录")?;
        let profile = root.join("profile");
        let db = store::initialize(root.parent().ok_or("未找到原书房")?, &profile)?;
        let jobs = Maintenance::open(&profile)?;
        Ok(Self {
            profile,
            db,
            epoch: store::key(),
            jobs,
        })
    }
    fn request(&mut self, req: V) -> Result<V> {
        let op = req["op"].as_str().ok_or("请求缺少操作类型")?;
        let backups = self.profile.join("data/backups");
        let mut answer = json!({});
        if req["epoch"]
            .as_str()
            .is_some_and(|v| !v.is_empty() && v != self.epoch)
            && matches!(op, "save" | "sync")
        {
            return Err("数据版本已变化，请重新载入".into());
        }

        match op {
            "catalog" => {
                return Ok(
                    json!({"books":catalog::books(&store::readonly(&self.db)?)?,"profile":self.profile}),
                )
            }
            "chapters" => {
                return catalog::chapters(
                    &store::readonly(&self.db)?,
                    req["ids"].as_array().ok_or("缺少章节")?,
                )
            }
            "search" => return catalog::search(&store::readonly(&self.db)?, &req),
            "load" => {}
            "save" => {
                let mut db = Connection::open(&self.db)?;
                answer["saved"] = json!(store::save(
                    &mut db,
                    req["items"].as_array().ok_or("缺少内容")?
                )?);
            }
            "list" | "backup" | "verify" | "restore" => {
                if op == "backup" {
                    store::snapshot(
                        &self.db,
                        &backups.join(format!("manual-{}.db", store::now())),
                    )?
                }
                if op == "restore" || op == "verify" {
                    let name = req["name"].as_str().ok_or("未指定备份")?;
                    if !name.ends_with(".db") || name.contains(['/', '\\', ':']) {
                        return Err("无效备份".into());
                    }
                    let src = store::readonly(&backups.join(name))?;
                    store::verify(&src)?;
                    if op == "restore" {
                        self.jobs.pause_for_restore(&self.profile)?;
                        store::snapshot(
                            &self.db,
                            &backups.join(format!("before-restore-{}.db", store::now())),
                        )?;
                        let mut dst = Connection::open(&self.db)?;
                        rusqlite::backup::Backup::new(&src, &mut dst)?.run_to_completion(
                            256,
                            std::time::Duration::from_millis(10),
                            None,
                        )?;
                        dst.execute("update files set rev=-1", [])?;
                        self.epoch = store::key();
                    }
                }
                let mut files = fs::read_dir(&backups)?
                    .flatten()
                    .filter_map(|e| e.file_name().into_string().ok())
                    .filter(|n| n.ends_with(".db"))
                    .collect::<Vec<_>>();
                files.sort();
                files.reverse();
                return Ok(
                    json!({"path":backups,"files":files,"vault":self.profile.join("vault")}),
                );
            }
            "sync" => {
                self.jobs.sync(&self.profile, &self.db, &req["decision"])?;
                answer = self.jobs.status();
            }
            "status" => answer = self.jobs.status(),
            "schedule" => return self.jobs.configure(&self.profile, &req),
            "import" | "metadata" | "archive" | "update" => {
                if op == "update" {
                    store::snapshot(
                        &self.db,
                        &backups.join(format!("before-update-{}.db", store::now())),
                    )?;
                }
                return import::change(&mut Connection::open(&self.db)?, &req);
            }
            _ => return Err(format!("桌面版尚未支持 {}", op).into()),
        }
        let data = store::history(&store::readonly(&self.db)?, &req, &self.epoch)?;
        answer
            .as_object_mut()
            .unwrap()
            .extend(data.as_object().unwrap().clone());
        Ok(answer)
    }
}
type Shared = Arc<Mutex<Option<App>>>;
#[tauri::command]
async fn study(request: V, state: tauri::State<'_, Shared>) -> std::result::Result<V, String> {
    let access = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if request["op"] == "repo" {
            return import::download(&request).map_err(|e| e.to_string());
        }
        let mut lock = access.lock().map_err(|_| "数据访问异常".to_string())?;
        if lock.is_none() {
            *lock = Some(App::open().map_err(|e| e.to_string())?)
        }
        lock.as_mut()
            .unwrap()
            .request(request)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    let state = Shared::default();
    let jobs = state.clone();
    std::thread::spawn(move || loop {
        if let Ok(mut lock) = jobs.lock() {
            if let Some(app) = lock.as_mut() {
                app.jobs.tick(&app.profile, &app.db);
            }
        }
        std::thread::sleep(Duration::from_secs(2));
    });
    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![study])
        .run(tauri::generate_context!())
        .expect("桌面版无法启动")
}
