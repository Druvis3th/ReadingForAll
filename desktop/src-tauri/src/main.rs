#![windows_subsystem = "windows"]
mod catalog;
mod portable;
mod protocol;
mod recovery;
mod store;
use rusqlite::Connection;
use serde_json::{json, Value as V};
use std::net::TcpListener;
use store::Result;
mod import;
mod pdf;
mod schedule;
mod sync;
mod translate;
use schedule::Maintenance;
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
struct App {
    root: PathBuf,
    profile: PathBuf,
    db: PathBuf,
    epoch: String,
    pdf: pdf::Upload,
    jobs: Maintenance,
    protocol: Arc<Mutex<protocol::ProtocolState>>,
}
impl App {
    fn open(protocol: Arc<Mutex<protocol::ProtocolState>>) -> Result<Self> {
        let exe = std::env::current_exe()?;
        let root = exe
            .ancestors()
            .find(|d| d.join("profile/data/ismism.db").is_file() || d.join("study-root").is_file())
            .ok_or("未找到桌面资料目录")?
            .to_path_buf();
        let profile = root.join("profile");
        let db = store::initialize(root.parent().ok_or("未找到原书房")?, &profile)?;
        let jobs = Maintenance::open(&profile)?;
        {
            let mut state = protocol.lock().map_err(|_| "协议状态异常")?;
            protocol::startup_sync(
                &mut state,
                jobs.protocol_enabled(),
                &exe,
                &protocol::RealRegistry,
            );
        }
        Ok(Self {
            root,
            profile,
            db,
            epoch: store::key(),
            pdf: pdf::Upload::default(),
            jobs,
            protocol,
        })
    }
    fn list_backups(&self, backups: &std::path::Path) -> V {
        recovery::list_backups(&self.profile, backups)
    }
    fn protocol_request(&mut self, req: &V) -> Result<V> {
        let action = req["action"].as_str().unwrap_or("status");
        let exe = std::env::current_exe().unwrap_or_default();
        let proto = self.protocol.clone();
        let mut state = proto.lock().map_err(|_| "协议状态异常")?;
        let mut enabled = self.jobs.protocol_enabled();
        let profile = self.profile.clone();
        let jobs = &mut self.jobs;
        let mut persist = |v: bool| jobs.set_protocol_enabled(&profile, v);
        protocol::action(
            &mut state,
            &mut enabled,
            &exe,
            action,
            &protocol::RealRegistry,
            &mut persist,
        )
    }
    fn request(&mut self, req: V) -> Result<V> {
        let op = req["op"].as_str().ok_or("请求缺少操作类型")?;
        let backups = store::backup_dir(&self.profile);
        let mut answer = json!({});
        if req["epoch"]
            .as_str()
            .is_some_and(|v| !v.is_empty() && v != self.epoch)
            && matches!(op, "save" | "sync" | "state_set" | "delete_book" | "archive" |
                         "metadata" | "upgrade" | "update" | "import" | "pdf_import" | "pdf_position" | "restore" | "import_portable")
        {
            return Err("数据版本已变化，请重新载入".into());
        }

        match op {
            "protocol" => return self.protocol_request(&req),
            "catalog" => {
                return Ok(
                    json!({"books":catalog::books(&store::readonly(&self.db)?)?,"profile":self.profile}),
                )
            }
            "upgrade_source" => return import::upgrade_source(&store::readonly(&self.db)?, &req),
            "epub_image" => {
                let uri:String=store::readonly(&self.db)?.query_row("SELECT uri FROM epub_images WHERE book=? AND digest=?",rusqlite::params![req["book"].as_str(),req["digest"].as_str()],|row|row.get(0))?;
                return Ok(json!({"uri":uri}));
            }
            "chapters" => {
                return catalog::chapters(
                    &store::readonly(&self.db)?,
                    req["ids"].as_array().ok_or("缺少章节")?,
                )
            }
            "search" => return catalog::search(&store::readonly(&self.db)?, &req),
            "poll" => {
                return store::poll(&store::readonly(&self.db)?, &req, &self.epoch)
            }
            "state_set" => {
                let mode = match &req["mode"] {
                    V::Null => "replace",
                    V::String(s) => s.as_str(),
                    _ => return Err("mode 只能是 replace 或 merge".into()),
                };
                let mut db = Connection::open(&self.db)?;
                return store::state_set(&mut db, &req["patch"], mode);
            }
            "load" => {}
            "save" => {
                let mut db = Connection::open(&self.db)?;
                answer["saved"] = json!(store::save(
                    &mut db,
                    req["items"].as_array().ok_or("缺少内容")?
                )?);
            }
            "list" | "backup" | "verify" | "restore" | "path" => {
                let active_backups = if op == "path" {
                    store::set_backup_dir(
                        &self.profile,
                        &self.db,
                        req["path"]
                            .as_str()
                            .ok_or_else(|| recovery::format_error_with_dir("path", "请提供备份目录", Some(&backups)))?,
                    )?
                } else {
                    backups.clone()
                };
                if op == "backup" {
                    fs::create_dir_all(&active_backups)
                        .map_err(|e| recovery::format_error_with_dir("backup", e, Some(&active_backups)))?;
                    store::snapshot(
                        &self.db,
                        &active_backups.join(format!("manual-{}.db", store::now())),
                    )
                    .map_err(|e| recovery::format_error_with_dir("backup", e, Some(&active_backups)))?;
                }
                if op == "restore" || op == "verify" {
                    let name = req["name"]
                        .as_str()
                        .ok_or_else(|| recovery::format_error_with_dir(op, "未指定备份", Some(&active_backups)))?;
                    if !name.to_ascii_lowercase().ends_with(".db") || name.contains(['/', '\\', ':']) {
                        return Err(recovery::format_error_with_dir(op, "无效备份", Some(&active_backups)));
                    }
                    let source = active_backups.join(name);
                    if op == "restore" {
                        recovery::restore(&source, &self.profile, &self.db, &active_backups, &mut self.jobs)?;
                        self.epoch = store::key();
                    } else {
                        recovery::verify_and_record(&self.profile, &source)?;
                    }
                }
                let mut out = self.list_backups(&active_backups);
                if op == "restore" {
                    let db = store::readonly(&self.db)?;
                    let data = store::history(&db, &req, &self.epoch)?;
                    out["state"] = store::read_state(&db)?;
                    out.as_object_mut()
                        .unwrap()
                        .extend(data.as_object().unwrap().clone());
                }
                return Ok(out);
            }
            "portable" => {
                return portable::export_portable(&self.root, &self.profile, &self.db, &backups, req["includeOriginals"] == true);
            }
            "import_portable" => {
                let target = if let Some(raw_path) = req["path"].as_str().filter(|s| !s.is_empty()) {
                    let p = PathBuf::from(raw_path);
                    if !p.is_absolute() || p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()) != Some("zip".to_string()) {
                        return Err(recovery::format_error_with_dir("import_portable", "请选择有效的 .zip 迁移包", Some(&backups)));
                    }
                    p
                } else {
                    let name = req["name"]
                        .as_str()
                        .ok_or_else(|| recovery::format_error_with_dir("import_portable", "未指定迁移包", Some(&backups)))?;
                    if !name.to_ascii_lowercase().ends_with(".zip") || name.contains(['/', '\\', ':']) {
                        return Err(recovery::format_error_with_dir("import_portable", "无效迁移包", Some(&backups)));
                    }
                    backups.join(name)
                };
                let info = portable::import_portable(&target, &self.profile, &self.db, &backups, &mut self.jobs)?;
                self.epoch = store::key();
                let mut out = self.list_backups(&backups);
                let db = store::readonly(&self.db)?;
                let data = store::history(&db, &json!({"since": 0}), &self.epoch)?;
                out["ok"] = json!(true);
                out["restored"] = json!(true);
                out["source"] = info["source"].clone();
                out["schedule"] = self.jobs.status()["schedule"].clone();
                out["state"] = store::read_state(&db)?;
                out.as_object_mut()
                    .unwrap()
                    .extend(data.as_object().unwrap().clone());
                return Ok(out);
            }
            "sync" => {
                self.jobs.sync(&self.profile, &self.db, &req["decision"])?;
                answer = self.jobs.status();
            }
            "status" => answer = self.jobs.status(),
            "schedule" => {
                let out = self.jobs.configure(&self.profile, &req)?;
                {
                    let exe = std::env::current_exe().unwrap_or_default();
                    let proto = self.protocol.clone();
                    let mut state = match proto.lock() {
                        Ok(s) => s,
                        Err(_) => return Ok(out),
                    };
                    protocol::startup_sync(
                        &mut state,
                        self.jobs.protocol_enabled(),
                        &exe,
                        &protocol::RealRegistry,
                    );
                    drop(state);
                }
                return Ok(out);
            }
            "pdf_begin" | "pdf_append" | "pdf_cancel" | "pdf_import" | "pdf_position" | "pdf_resume" => {
                return self.pdf.request(&req, &self.db, &backups);
            }
            "delete_book" => {
                let result = import::delete_book(&mut Connection::open(&self.db)?, &req, &self.db, &backups)?;
                self.epoch = store::key();
                return Ok(result);
            }
            "import" | "metadata" | "archive" | "update" | "upgrade" => {
                if op == "update" || op == "upgrade" {
                    fs::create_dir_all(&backups)?;
                    store::snapshot(
                        &self.db,
                        &backups.join(format!("before-update-{}.db", store::now())),
                    )?;
                }
                return import::change(&mut Connection::open(&self.db)?, &req);
            }
            _ => return Err(format!("桌面版尚未支持 {}", op).into()),
        }
        let db = store::readonly(&self.db)?;
        let data = store::history(&db, &req, &self.epoch)?;
        let reset = data["reset"].as_bool().unwrap_or(false);
        if op == "load" || reset {
            answer["state"] = store::read_state(&db)?;
        }
        answer
            .as_object_mut()
            .unwrap()
            .extend(data.as_object().unwrap().clone());
        Ok(answer)
    }
}
type Shared = Arc<Mutex<Option<App>>>;
type ProtoShared = Arc<Mutex<protocol::ProtocolState>>;
// Return raw bytes so large pages avoid a base64 JSON round trip.
#[tauri::command]
async fn pdf_chunk(
    id: String,
    seq: u32,
    state: tauri::State<'_, Shared>,
) -> std::result::Result<tauri::ipc::Response, String> {
    let access = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = access.lock().map_err(|_| "数据访问异常".to_string())?;
        let app = lock.as_ref().ok_or("请先打开书库")?;
        pdf::chunk(&app.db, &id, seq)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn plugin_call(
    request: V,
    state: tauri::State<'_, Shared>,
    proto: tauri::State<'_, ProtoShared>,
) -> std::result::Result<V, String> {
    let access = state.inner().clone();
    let protocol = proto.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (profile, db) = {
            let mut lock = access.lock().map_err(|_| "数据访问异常".to_string())?;
            if lock.is_none() {
                *lock = Some(App::open(protocol).map_err(|e| e.to_string())?);
            }
            let app = lock.as_ref().unwrap();
            (app.profile.clone(), app.db.clone())
        };
        translate::dispatch(&profile, &db, &request).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn study(
    request: V,
    state: tauri::State<'_, Shared>,
    proto: tauri::State<'_, ProtoShared>,
) -> std::result::Result<V, String> {
    let access = state.inner().clone();
    let protocol = proto.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if request["op"] == "repo" {
            return import::download(&request).map_err(|e| e.to_string());
        }
        if request["op"] == "pick_portable" {
            return portable::pick_zip()
                .map(|p| json!({ "path": p.map(|x| x.to_string_lossy().into_owned()).unwrap_or_default() }))
                .map_err(|e| e.to_string());
        }
        let mut lock = access.lock().map_err(|_| "数据访问异常".to_string())?;
        if lock.is_none() {
            *lock = Some(App::open(protocol).map_err(|e| e.to_string())?)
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
    // Single instance: a second launch forwards its studyreader:// URI (or a
    // plain focus request) to the running primary and exits; if no primary is
    // alive, stale state is cleaned up and this process becomes the primary.
    let uri_key = protocol::find_uri(std::env::args());
    let proto_state = Arc::new(Mutex::new(protocol::ProtocolState::new(
        uri_key.clone().unwrap_or_default(),
    )));
    let mut listener_parts: Option<(TcpListener, String, PathBuf)> = None;
    let mut cleanup_info: Option<(PathBuf, String)> = None;
    if !protocol::isolated() {
        if let Some(profile) = protocol::profile_dir() {
            let data = profile.join("data");
            protocol::debug_log(&format!(
                "main: uri_key={uri_key:?} data={}",
                data.display()
            ));
            if protocol::try_forward(&data, uri_key.as_deref()) {
                protocol::debug_log("main: forwarded -> exit(0)");
                std::process::exit(0);
            }
            match protocol::bind_instance(&data) {
                Ok((listener, token, path)) => {
                    protocol::debug_log(&format!("main: bound {}", path.display()));
                    cleanup_info = Some((path.clone(), token.clone()));
                    listener_parts = Some((listener, token, path));
                }
                Err(e) => protocol::debug_log(&format!("main: bind failed: {e}")),
            }
        }
    }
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
    let app = tauri::Builder::default()
        .manage(state)
        .manage(proto_state)
        .setup(move |app| {
            if let Some((listener, token, _path)) = listener_parts.take() {
                protocol::serve(listener, token, app.handle().clone());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![study, pdf_chunk, plugin_call])
        .build(tauri::generate_context!())
        .expect("桌面版无法启动");
    app.run(move |_app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some((path, token)) = &cleanup_info {
                protocol::cleanup_instance(path, token);
            }
        }
    });
}
