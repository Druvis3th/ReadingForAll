//! `studyreader://` custom protocol registration and single-instance wake-up.
//!
//! The registry is only touched when the app really runs as a primary instance.
//! Tests and isolated fixtures set `STUDY_NO_SINGLE_INSTANCE=1`, which skips all
//! `HKCU` access and loopback listening entirely and simulates registration
//! state in memory.
use crate::store::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

pub const PROTOCOL_KEY: &str = r"HKCU\Software\Classes\studyreader";
pub const PROTOCOL_DESC: &str = "URL:Study Reader Protocol";
pub const EVENT_NAVIGATE: &str = "study://navigate";
pub const ISOLATE_ENV: &str = "STUDY_NO_SINGLE_INSTANCE";
/// Optional finer-grained test switch: keep real single-instance wake-up but
/// simulate the registry in memory (so hot-instance E2E never edits HKCU).
pub const NO_REGISTRY_ENV: &str = "STUDY_NO_PROTOCOL_REGISTRY";
const WINDOW_LABEL: &str = "main";
const MAX_LINE: u64 = 8192;

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .map(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false)
}

pub fn isolated() -> bool {
    env_flag(ISOLATE_ENV)
}

pub fn registry_simulated_env() -> bool {
    isolated() || env_flag(NO_REGISTRY_ENV)
}

/// `<key>` whitelist shared by URI parsing and the frontend navigation contract.
pub fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 120
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Parse `studyreader://open/<key>` (or `studyreader://note/<id>` -> `n-<id>`).
/// Returns the navigation key (chapter id or `n-<docId>`), or `None` for any
/// malformed / unknown URI. Query strings, fragments and extra path segments
/// are rejected so the URI grammar stays closed.
pub fn parse_uri(arg: &str) -> Option<String> {
    let s = arg.trim().trim_matches('"');
    let (scheme, rest) = s.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("studyreader") {
        return None;
    }
    let (host, key) = rest.split_once('/')?;
    if key.is_empty() || key.contains(['/', '?', '#', '%', '\\']) {
        return None;
    }
    match host.to_ascii_lowercase().as_str() {
        "open" => valid_key(key).then(|| key.to_string()),
        "note" => {
            if !valid_key(key) {
                return None;
            }
            let mapped = format!("n-{key}");
            valid_key(&mapped).then_some(mapped)
        }
        _ => None,
    }
}

/// Find the first studyreader URI among process arguments (argv[0] excluded).
pub fn find_uri(args: impl IntoIterator<Item = String>) -> Option<String> {
    args.into_iter().skip(1).find_map(|a| parse_uri(&a))
}

pub fn uri_for_key(key: &str) -> String {
    format!("studyreader://open/{key}")
}

/// Locate `profile/` next to the exe, mirroring `App::open`'s layout search.
pub fn profile_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let root = exe.ancestors().find(|d| {
        d.join("profile/data/ismism.db").is_file() || d.join("study-root").is_file()
    })?;
    Some(root.join("profile"))
}

// ---------------------------------------------------------------------------
// Runtime state + IPC action handling
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ProtocolState {
    /// Cold-start URI key waiting for the frontend to `consume` it.
    pub pending: String,
    /// Registry state is simulated in memory (isolation or
    /// `STUDY_NO_PROTOCOL_REGISTRY=1`) so tests never touch real HKCU.
    pub registry_simulated: bool,
    pub simulated_registered: bool,
    pub last_error: String,
}

impl ProtocolState {
    pub fn new(pending: String) -> Self {
        Self {
            pending,
            registry_simulated: registry_simulated_env(),
            simulated_registered: false,
            last_error: String::new(),
        }
    }
}

pub trait Registry: Send + Sync {
    fn is_registered(&self) -> bool;
    fn register(&self, exe: &Path) -> Result<()>;
    fn unregister(&self) -> Result<()>;
}

pub struct RealRegistry;

/// Exact registry commands used on Windows. Split out so tests can assert the
/// values without ever touching the host's real `HKCU` hive.
pub fn registry_plan(exe: &Path) -> Vec<Vec<String>> {
    let exe_s = exe.to_string_lossy().into_owned();
    let command = format!("\"{exe_s}\" \"%1\"");
    vec![
        vec![
            "add".into(),
            PROTOCOL_KEY.into(),
            "/ve".into(),
            "/d".into(),
            PROTOCOL_DESC.into(),
            "/f".into(),
        ],
        vec![
            "add".into(),
            PROTOCOL_KEY.into(),
            "/v".into(),
            "URL Protocol".into(),
            "/t".into(),
            "REG_SZ".into(),
            "/d".into(),
            String::new(),
            "/f".into(),
        ],
        vec![
            "add".into(),
            format!(r"{PROTOCOL_KEY}\shell\open\command"),
            "/ve".into(),
            "/d".into(),
            command,
            "/f".into(),
        ],
    ]
}

fn run_reg(args: &[String]) -> Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: never flash a console window from the GUI process.
    let out = std::process::Command::new("reg.exe")
        .args(args)
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("无法调用注册表工具：{e}"))?;
    Ok(out)
}

fn reg_failure(prefix: &str, out: &std::process::Output) -> String {
    let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if detail.is_empty() {
        format!("{prefix}（退出码 {}）", out.status.code().unwrap_or(-1))
    } else {
        format!("{prefix}：{detail}")
    }
}

impl Registry for RealRegistry {
    fn is_registered(&self) -> bool {
        run_reg(&["query".into(), PROTOCOL_KEY.into(), "/ve".into()])
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn register(&self, exe: &Path) -> Result<()> {
        if exe.as_os_str().is_empty() {
            return Err("无法获取程序路径".into());
        }
        for args in registry_plan(exe) {
            let out = run_reg(&args)?;
            if !out.status.success() {
                return Err(reg_failure("注册协议失败", &out).into());
            }
        }
        if !self.is_registered() {
            return Err("协议注册未生效".into());
        }
        Ok(())
    }

    fn unregister(&self) -> Result<()> {
        if !self.is_registered() {
            return Ok(());
        }
        let out = run_reg(&[
            "delete".into(),
            PROTOCOL_KEY.into(),
            "/f".into(),
        ])?;
        if !out.status.success() {
            return Err(reg_failure("清除协议注册失败", &out).into());
        }
        Ok(())
    }
}

fn view(
    state: &ProtocolState,
    enabled: bool,
    exe: &Path,
    reg: &dyn Registry,
    pending: Option<String>,
) -> V {
    let registered = if state.registry_simulated {
        state.simulated_registered
    } else {
        reg.is_registered()
    };
    let mut out = json!({
        "enabled": enabled,
        "registered": registered,
        "exe": exe.to_string_lossy(),
        "pending": pending.unwrap_or_else(|| state.pending.clone()),
    });
    if !state.last_error.is_empty() {
        out["error"] = json!(state.last_error);
    }
    out
}

/// Idempotently reconcile the registry with `protocolEnabled` at startup.
/// In isolation mode no registry process is started at all.
pub fn startup_sync(state: &mut ProtocolState, enabled: bool, exe: &Path, reg: &dyn Registry) {
    if state.registry_simulated {
        state.simulated_registered = enabled;
        state.last_error.clear();
        return;
    }
    let result = if enabled {
        reg.register(exe)
    } else {
        reg.unregister()
    };
    match result {
        Ok(()) => state.last_error.clear(),
        Err(e) => state.last_error = e.to_string(),
    }
}

/// Execute one `op:"protocol"` action. Returns `{enabled, registered, exe,
/// pending, error?}` for every action. `consume` returns the cold-start key in
/// `pending` and clears it; it never changes `schedule.json`.
pub fn action(
    state: &mut ProtocolState,
    enabled: &mut bool,
    exe: &Path,
    action: &str,
    reg: &dyn Registry,
    persist: &mut dyn FnMut(bool) -> Result<()>,
) -> Result<V> {
    match action {
        "status" => Ok(view(state, *enabled, exe, reg, None)),
        "consume" => {
            let key = std::mem::take(&mut state.pending);
            Ok(view(state, *enabled, exe, reg, Some(key)))
        }
        "enable" | "disable" | "cleanup" => {
            let on = action == "enable";
            *enabled = on;
            persist(on)?;
            state.last_error.clear();
            if state.registry_simulated {
                // Never touch the real registry during tests: simulate it.
                state.simulated_registered = on;
            } else {
                let result = if on {
                    reg.register(exe)
                } else {
                    reg.unregister()
                };
                if let Err(e) = result {
                    state.last_error = e.to_string();
                }
            }
            Ok(view(state, *enabled, exe, reg, None))
        }
        _ => Err("未知协议操作".into()),
    }
}

// ---------------------------------------------------------------------------
// Single-instance wake-up over loopback TCP with a random per-run token
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct InstanceFile {
    port: u16,
    token: String,
}

fn read_instance(path: &Path) -> Option<InstanceFile> {
    let data = fs::read(path).ok()?;
    let inst: InstanceFile = serde_json::from_slice(&data).ok()?;
    if inst.port == 0 || inst.token.is_empty() || inst.token.len() > 128 {
        return None;
    }
    Some(inst)
}

pub(crate) fn debug_log(msg: &str) {
    if std::env::var_os("STUDY_PROTOCOL_DEBUG").is_some() {
        if let Ok(mut f) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::temp_dir().join("rfa-protocol-debug.log"))
        {
            let _ = writeln!(f, "pid={} {msg}", std::process::id());
        }
    }
}

/// Try to hand `uri` (or a plain "focus the window" request when `None`) to an
/// already running primary instance. A stale/unreachable/malformed
/// `instance.json` is removed so the caller can become the primary.
pub fn try_forward(data_dir: &Path, uri: Option<&str>) -> bool {
    let path = data_dir.join("instance.json");
    let Some(inst) = read_instance(&path) else {
        debug_log(&format!("try_forward: no readable instance at {}", path.display()));
        let _ = fs::remove_file(&path);
        return false;
    };
    let addr = SocketAddr::from(([127, 0, 0, 1], inst.port));
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(600)) {
        Ok(s) => s,
        Err(e) => {
            debug_log(&format!("try_forward: connect {} failed: {e}", inst.port));
            let _ = fs::remove_file(&path);
            return false;
        }
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
    // Accept a bare navigation key from callers as well as a full URI; the
    // primary validates the wire value with the same closed URI grammar.
    let wire_uri = uri.map(|u| {
        if u.trim().to_ascii_lowercase().starts_with("studyreader://") {
            u.to_string()
        } else {
            uri_for_key(u)
        }
    });
    let request = json!({"token": inst.token, "uri": wire_uri});
    if let Err(e) = writeln!(stream, "{request}").and_then(|_| stream.flush()) {
        debug_log(&format!("try_forward: send failed: {e}"));
        let _ = fs::remove_file(&path);
        return false;
    }
    let mut line = String::new();
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(e) => {
            debug_log(&format!("try_forward: clone failed: {e}"));
            return false;
        }
    });
    let read = reader.by_ref().take(MAX_LINE).read_line(&mut line);
    let ok = read.is_ok()
        && serde_json::from_str::<V>(&line)
            .ok()
            .and_then(|v| v["ok"].as_bool())
            .unwrap_or(false);
    debug_log(&format!(
        "try_forward: port={} read={:?} line={:?} ok={ok}",
        inst.port, read, line
    ));
    if ok {
        true
    } else {
        // The listener refused our token or request: treat it as stale and let
        // this process start as the primary instead of silently vanishing.
        let _ = fs::remove_file(&path);
        false
    }
}

/// Bind a loopback listener on an ephemeral port and publish `{port, token}`
/// in `instance.json`. The token prevents other local processes from driving
/// navigation through the port.
pub fn bind_instance(data_dir: &Path) -> Result<(TcpListener, String, PathBuf)> {
    fs::create_dir_all(data_dir)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let token = Uuid::new_v4().simple().to_string();
    let path = data_dir.join("instance.json");
    let tmp = data_dir.join(format!("instance-{}.tmp", Uuid::new_v4().simple()));
    fs::write(&tmp, json!({"port": port, "token": token}).to_string())?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path)?;
    Ok((listener, token, path))
}

/// Remove `instance.json` only when it still belongs to this process.
pub fn cleanup_instance(path: &Path, token: &str) {
    if let Some(inst) = read_instance(path) {
        if inst.token == token {
            let _ = fs::remove_file(path);
        }
    }
}

/// Serve one wake-up connection. `None` = rejected request; otherwise the
/// inner option is the navigation key (`None` = focus-only activation). Unit
/// tests drive the same parser without Tauri.
fn handle_conn(mut stream: TcpStream, token: &str) -> Option<Option<String>> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(2000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(2000)));
    let mut line = String::new();
    {
        let Ok(clone) = stream.try_clone() else {
            return None;
        };
        let mut reader = BufReader::new(clone);
        if reader.by_ref().take(MAX_LINE).read_line(&mut line).is_err() {
            return None;
        }
    }
    let req: V = match serde_json::from_str(&line) {
        Ok(v) => v,
        Err(_) => {
            let _ = writeln!(stream, "{}", json!({"ok":false,"error":"bad request"}));
            return None;
        }
    };
    if req["token"].as_str() != Some(token) {
        let _ = writeln!(stream, "{}", json!({"ok":false,"error":"bad token"}));
        return None;
    }
    let mut key: Option<String> = None;
    match req.get("uri") {
        None | Some(V::Null) => {}
        Some(V::String(s)) if s.is_empty() => {}
        Some(V::String(s)) => match parse_uri(s) {
            Some(k) => key = Some(k),
            None => {
                let _ = writeln!(stream, "{}", json!({"ok":false,"error":"bad uri"}));
                return None;
            }
        },
        _ => {
            let _ = writeln!(stream, "{}", json!({"ok":false,"error":"bad uri"}));
            return None;
        }
    }
    let _ = writeln!(stream, "{}", json!({"ok":true}));
    let _ = stream.flush();
    Some(key)
}

fn focus_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Spawn the accept loop with a navigation callback (the Tauri path focuses
/// the main window and emits `study://navigate`).
pub fn serve_with(
    listener: TcpListener,
    token: String,
    handler: impl Fn(Option<String>) + Send + 'static,
) {
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(stream) = conn else {
                continue;
            };
            let token = token.clone();
            let handler = &handler;
            if let Some(key) = handle_conn(stream, &token) {
                handler(key);
            }
        }
    });
}

/// Primary-instance accept loop used by `main`: focuses the main window on
/// every valid wake-up and emits `study://navigate` when a URI key is present.
pub fn serve(listener: TcpListener, token: String, app: tauri::AppHandle) {
    serve_with(listener, token, move |key| {
        focus_main(&app);
        if let Some(key) = key {
            use tauri::Emitter;
            let payload = json!({"key": key, "path": uri_for_key(&key)});
            let _ = app.emit(EVENT_NAVIGATE, payload);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct MockRegistry {
        registered: Mutex<bool>,
        calls: Mutex<Vec<String>>,
        fail: bool,
    }
    impl Registry for MockRegistry {
        fn is_registered(&self) -> bool {
            *self.registered.lock().unwrap()
        }
        fn register(&self, exe: &Path) -> Result<()> {
            self.calls.lock().unwrap().push(format!("register:{}", exe.display()));
            if self.fail {
                return Err("模拟注册失败".into());
            }
            *self.registered.lock().unwrap() = true;
            Ok(())
        }
        fn unregister(&self) -> Result<()> {
            self.calls.lock().unwrap().push("unregister".into());
            *self.registered.lock().unwrap() = false;
            Ok(())
        }
    }

    #[test]
    fn uri_parser_enforces_closed_whitelist() {
        assert_eq!(
            parse_uri("studyreader://open/v1_01-sec-1").as_deref(),
            Some("v1_01-sec-1")
        );
        assert_eq!(
            parse_uri("STUDYREADER://Open/abc-DEF_09").as_deref(),
            Some("abc-DEF_09")
        );
        assert_eq!(
            parse_uri("studyreader://note/abc123").as_deref(),
            Some("n-abc123")
        );
        assert_eq!(
            parse_uri("\"studyreader://open/n-abc123\"").as_deref(),
            Some("n-abc123")
        );
        for bad in [
            "studyreader://open/",
            "studyreader://open/a/b",
            "studyreader://open/a b",
            "studyreader://open/a?x=1",
            "studyreader://open/a#frag",
            "studyreader://open/a%2e",
            "studyreader://open/中文",
            "studyreader://open/../../etc",
            "studyreader://note/",
            "studyreader://unknown/abc",
            "https://open/abc",
            "studyreader:open/abc",
            "studyreader://open/abc/",
            &format!("studyreader://open/{}", "a".repeat(121)),
        ] {
            assert!(parse_uri(bad).is_none(), "should reject {bad}");
        }
        assert_eq!(
            parse_uri(&format!("studyreader://open/{}", "a".repeat(120))).map(|s| s.len()),
            Some(120)
        );
    }

    #[test]
    fn finds_uri_only_after_argv0_and_skips_other_flags() {
        let args = vec![
            "C:\\StudyReader.exe".to_string(),
            "--flag".to_string(),
            "studyreader://open/chapter_1".to_string(),
            "studyreader://open/ignored".to_string(),
        ];
        assert_eq!(find_uri(args.clone()).as_deref(), Some("chapter_1"));
        let none = vec![
            "studyreader://open/argv0_is_not_an_uri".to_string(),
            "plain".to_string(),
        ];
        assert_eq!(find_uri(none), None);
    }

    #[test]
    fn registry_plan_matches_hkcu_contract() {
        let exe = Path::new(r"C:\Apps\Study Reader\StudyReader.exe");
        let plan = registry_plan(exe);
        assert_eq!(plan.len(), 3);
        assert_eq!(
            plan[0],
            vec![
                "add",
                PROTOCOL_KEY,
                "/ve",
                "/d",
                "URL:Study Reader Protocol",
                "/f"
            ]
        );
        assert_eq!(
            &plan[1][..7],
            &["add", PROTOCOL_KEY, "/v", "URL Protocol", "/t", "REG_SZ", "/d"]
        );
        assert_eq!(plan[1][7], "");
        assert_eq!(plan[1][8], "/f");
        assert_eq!(plan[2][0], "add");
        assert_eq!(plan[2][1], format!(r"{PROTOCOL_KEY}\shell\open\command"));
        assert_eq!(plan[2][2], "/ve");
        assert_eq!(plan[2][3], "/d");
        assert_eq!(
            plan[2][4],
            "\"C:\\Apps\\Study Reader\\StudyReader.exe\" \"%1\""
        );
        assert_eq!(plan[2][5], "/f");
    }

    #[test]
    fn isolated_actions_never_touch_registry_and_consume_clears_pending() {
        let exe = Path::new(r"C:\Apps\StudyReader.exe");
        let mut state = ProtocolState {
            pending: "v1_01-sec-1".into(),
            registry_simulated: true,
            simulated_registered: true,
            last_error: String::new(),
        };
        let reg = MockRegistry {
            registered: Mutex::new(true),
            ..Default::default()
        };
        let mut enabled = true;
        let persisted = std::rc::Rc::new(std::cell::RefCell::new(Vec::<bool>::new()));
        let sink = persisted.clone();
        let mut persist = move |v: bool| {
            sink.borrow_mut().push(v);
            Ok(())
        };
        let s = action(&mut state, &mut enabled, exe, "status", &reg, &mut persist).unwrap();
        assert_eq!(s["enabled"], true);
        assert_eq!(s["registered"], true);
        assert_eq!(s["pending"], "v1_01-sec-1");
        assert_eq!(s["exe"], "C:\\Apps\\StudyReader.exe");
        assert!(reg.calls.lock().unwrap().is_empty());
        assert!(persisted.borrow().is_empty());

        let c = action(&mut state, &mut enabled, exe, "consume", &reg, &mut persist).unwrap();
        assert_eq!(c["pending"], "v1_01-sec-1");
        assert_eq!(state.pending, "");
        let again = action(&mut state, &mut enabled, exe, "consume", &reg, &mut persist).unwrap();
        assert_eq!(again["pending"], "");
        assert!(reg.calls.lock().unwrap().is_empty());

        let d = action(&mut state, &mut enabled, exe, "disable", &reg, &mut persist).unwrap();
        assert_eq!(d["enabled"], false);
        assert_eq!(d["registered"], false);
        assert_eq!(*persisted.borrow(), vec![false]);
        assert!(reg.calls.lock().unwrap().is_empty());

        let e = action(&mut state, &mut enabled, exe, "enable", &reg, &mut persist).unwrap();
        assert_eq!(e["enabled"], true);
        assert_eq!(e["registered"], true);
        assert_eq!(*persisted.borrow(), vec![false, true]);
        let c2 = action(&mut state, &mut enabled, exe, "cleanup", &reg, &mut persist).unwrap();
        assert_eq!(c2["enabled"], false);
        assert_eq!(c2["registered"], false);
        assert_eq!(*persisted.borrow(), vec![false, true, false]);
        assert!(reg.calls.lock().unwrap().is_empty());
        assert!(action(&mut state, &mut enabled, exe, "bogus", &reg, &mut persist).is_err());
        // status still reflects the schedule flag alone in isolation.
        let e2 = action(&mut state, &mut enabled, exe, "enable", &reg, &mut persist).unwrap();
        assert_eq!(e2["enabled"], true);
        assert_eq!(e2["registered"], true);
    }

    #[test]
    fn real_mode_registry_actions_are_idempotent_and_reported() {
        let exe = Path::new(r"C:\Apps\StudyReader.exe");
        let mut state = ProtocolState {
            pending: String::new(),
            registry_simulated: false,
            simulated_registered: false,
            last_error: String::new(),
        };
        let reg = MockRegistry::default();
        let mut enabled = false;
        let mut persist = |_: bool| Ok(());
        let e = action(&mut state, &mut enabled, exe, "enable", &reg, &mut persist).unwrap();
        assert_eq!(e["enabled"], true);
        assert_eq!(e["registered"], true);
        assert_eq!(
            reg.calls.lock().unwrap().as_slice(),
            &["register:C:\\Apps\\StudyReader.exe"]
        );
        let d = action(&mut state, &mut enabled, exe, "disable", &reg, &mut persist).unwrap();
        assert_eq!(d["registered"], false);
        assert_eq!(
            reg.calls.lock().unwrap().as_slice(),
            &["register:C:\\Apps\\StudyReader.exe", "unregister"]
        );
        // Startup reconcile: enabled=true registers, enabled=false removes.
        startup_sync(&mut state, true, exe, &reg);
        assert_eq!(state.last_error, "");
        assert!(reg.is_registered());
        startup_sync(&mut state, false, exe, &reg);
        assert!(!reg.is_registered());

        let failing = MockRegistry {
            fail: true,
            ..Default::default()
        };
        let mut st2 = ProtocolState {
            pending: String::new(),
            registry_simulated: false,
            simulated_registered: false,
            last_error: String::new(),
        };
        let mut en2 = false;
        let res = action(&mut st2, &mut en2, exe, "enable", &failing, &mut persist).unwrap();
        assert_eq!(res["enabled"], true);
        assert_eq!(res["registered"], false);
        assert!(res["error"].as_str().unwrap().contains("模拟注册失败"));
        assert!(st2.last_error.contains("模拟注册失败"));
        // A later successful enable clears the stale error.
        let ok = action(&mut st2, &mut en2, exe, "enable", &reg, &mut persist).unwrap();
        assert!(ok.get("error").is_none());
    }

    #[test]
    fn loopback_wakeup_forwards_uri_and_rejects_bad_tokens() {
        let dir = std::env::temp_dir().join(format!("study-instance-{}", Uuid::new_v4().simple()));
        let (listener, token, path) = bind_instance(&dir).unwrap();
        let saved: V = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(saved["port"].as_u64().unwrap() > 0);
        assert_eq!(saved["token"].as_str(), Some(token.as_str()));
        assert_eq!(saved.as_object().unwrap().len(), 2);
        let got = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let sink = got.clone();
        serve_with(listener, token.clone(), move |key| {
            sink.lock().unwrap().push(key);
        });
        // URI wake-up.
        assert!(try_forward(&dir, Some("studyreader://open/v1_01-sec-1")));
        // Focus-only wake-up (second launch with no URI).
        assert!(try_forward(&dir, None));
        // Bare navigation keys from argv are wrapped into a canonical URI.
        assert!(try_forward(&dir, Some("n-abc123")));
        for _ in 0..100 {
            if got.lock().unwrap().len() >= 3 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            got.lock().unwrap().as_slice(),
            &[
                Some("v1_01-sec-1".to_string()),
                None,
                Some("n-abc123".to_string())
            ]
        );
        // Cleanup only removes our own file.
        cleanup_instance(&path, "wrong-token");
        assert!(path.exists());
        cleanup_instance(&path, &token);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_or_mismatched_instance_files_fall_back_to_primary() {
        let dir = std::env::temp_dir().join(format!("study-stale-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("instance.json");
        // Malformed JSON.
        fs::write(&path, "{broken").unwrap();
        assert!(!try_forward(&dir, Some("studyreader://open/abc")));
        assert!(!path.exists());
        // Unreachable port.
        let dead = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = dead.local_addr().unwrap().port();
        drop(dead);
        fs::write(&path, json!({"port":port,"token":"tok"}).to_string()).unwrap();
        assert!(!try_forward(&dir, Some("studyreader://open/abc")));
        assert!(!path.exists());
        // Live listener that rejects a wrong token -> treated as stale.
        let (listener, token, real_path) = bind_instance(&dir).unwrap();
        let sink = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let s2 = sink.clone();
        serve_with(listener, token, move |key| s2.lock().unwrap().push(key));
        let wrong = json!({"port": port_from(&real_path), "token":"wrong"}).to_string();
        fs::write(&real_path, &wrong).unwrap();
        assert!(!try_forward(&dir, Some("studyreader://open/abc")));
        assert!(!real_path.exists());
        // Re-bind and check invalid URI is rejected by the listener without callback.
        let (listener, token2, path2) = bind_instance(&dir).unwrap();
        let sink2 = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let s3 = sink2.clone();
        serve_with(listener, token2, move |key| s3.lock().unwrap().push(key));
        let mut stream = TcpStream::connect(("127.0.0.1", port_from(&path2))).unwrap();
        stream
            .write_all(
                format!(
                    "{{\"token\":\"{}\",\"uri\":\"studyreader://evil/../../x\"}}\n",
                    read_instance(&path2).unwrap().token
                )
                .as_bytes(),
            )
            .unwrap();
        let mut resp = String::new();
        BufReader::new(stream.try_clone().unwrap())
            .read_line(&mut resp)
            .unwrap();
        assert_eq!(serde_json::from_str::<V>(&resp).unwrap()["ok"], false);
        std::thread::sleep(Duration::from_millis(50));
        assert!(sink2.lock().unwrap().is_empty());
        assert!(sink.lock().unwrap().is_empty());
        cleanup_instance(&path2, &read_instance(&path2).unwrap().token);
        let _ = fs::remove_dir_all(&dir);
    }

    fn port_from(path: &Path) -> u16 {
        read_instance(path).unwrap().port
    }
}
