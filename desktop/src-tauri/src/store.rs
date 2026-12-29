use rusqlite::{backup::Backup, params, Connection, OpenFlags};
use serde_json::{json, Map, Value as V};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn key() -> String {
    Uuid::new_v4().simple().to_string()
}
fn scope(x: &V) -> &str {
    x["scope"].as_str().unwrap_or("ismism")
}
fn active(x: &V) -> bool {
    x["deleted"] != true
}
pub fn readonly(p: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(conn)
}
pub fn open_rw(p: &Path) -> Result<Connection> {
    let conn = Connection::open(p)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(conn)
}
pub fn backup_dir(profile: &Path) -> PathBuf {
    let cfg = profile.join("data/backup-path.txt");
    if let Ok(raw) = fs::read_to_string(&cfg) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                return p;
            }
        }
    }
    profile.join("data").join("backups")
}
pub fn write_atomic(path: &Path, contents: &str) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", key()));
    let result = fs::write(&tmp, contents).and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    Ok(result?)
}

pub fn check_backup_dir(profile: &Path, backups: &Path) -> Result<()> {
    fs::create_dir_all(backups)?;
    let vault = profile.join("vault");
    if vault.is_dir() && backups.canonicalize()?.starts_with(vault.canonicalize()?) {
        return Err("请将备份目录放在知识库目录之外，避免恢复时丢失备份".into());
    }
    Ok(())
}

pub fn set_backup_dir(profile: &Path, db: &Path, raw: &str) -> Result<PathBuf> {
    let run = (|| -> Result<PathBuf> {
        let trimmed = raw.trim();
        let p = PathBuf::from(trimmed);
        if trimmed.is_empty() || !p.is_absolute() {
            return Err("请使用绝对路径".into());
        }
        check_backup_dir(profile, &p)?;
        snapshot(db, &p.join(format!("manual-{}.db", now())))?;
        write_atomic(&profile.join("data/backup-path.txt"), trimmed)?;
        Ok(p)
    })();
    let current = backup_dir(profile);
    run.map_err(|e| crate::recovery::format_error_with_dir("path", e, Some(&current)))
}
pub const STATE_KEYS: [&str; 6] = [
    "progress",
    "reading_log",
    "favorites",
    "layer_orders",
    "last_read",
    "graph_layouts",
];
pub fn empty_state() -> V {
    json!({
        "progress":{},
        "reading_log":{},
        "favorites":[],
        "layer_orders":{},
        "last_read":{"global":"","byBook":{}},
        "graph_layouts":{}
    })
}
pub fn read_state(c: &Connection) -> Result<V> {
    let mut out = empty_state().as_object().cloned().unwrap_or_default();
    let mut st = c.prepare("select key,val from app_state order by key")?;
    for row in st.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (key, val) = row?;
        if STATE_KEYS.contains(&key.as_str()) {
            out.insert(key, serde_json::from_str(&val)?);
        }
    }
    Ok(V::Object(out))
}
fn state_value(key: &str, value: &V, mode: &str) -> Result<V> {
    let err = |msg: &str| -> Box<dyn std::error::Error + Send + Sync> {
        format!("状态 {} 无效：{}", key, msg).into()
    };
    match key {
        "progress" | "reading_log" | "layer_orders" => {
            let obj = value.as_object().ok_or_else(|| err("必须是 JSON 对象"))?;
            for item in obj.values() {
                if key == "progress" {
                    if item.as_f64().is_none() {
                        return Err(err("进度必须是有限数值"));
                    }
                } else if key == "reading_log" {
                    let inner = item
                        .as_object()
                        .ok_or_else(|| err("每个日期必须是 JSON 对象"))?;
                    if inner.values().any(|v| v.as_f64().is_none()) {
                        return Err(err("时长必须是有限数值"));
                    }
                } else {
                    let arr = item
                        .as_array()
                        .ok_or_else(|| err("每个作用域必须是字符串数组"))?;
                    if arr.iter().any(|v| !v.is_string()) {
                        return Err(err("每个作用域必须是字符串数组"));
                    }
                }
            }
            Ok(value.clone())
        }
        "favorites" => {
            let arr = value.as_array().ok_or_else(|| err("必须是字符串数组"))?;
            if arr.iter().any(|v| !v.is_string()) {
                return Err(err("必须是字符串数组"));
            }
            Ok(value.clone())
        }
        "last_read" => {
            let obj = value.as_object().ok_or_else(|| err("必须是 JSON 对象"))?;
            if obj.keys().any(|k| k != "global" && k != "byBook") {
                return Err(err("只能包含 global 和 byBook"));
            }
            let global = match obj.get("global") {
                Some(V::String(s)) => s.clone(),
                Some(_) => return Err(err("global 必须是字符串")),
                None => String::new(),
            };
            let books = match obj.get("byBook") {
                Some(V::Object(m)) => {
                    if m.values().any(|v| !v.is_string()) {
                        return Err(err("byBook 必须是字符串映射"));
                    }
                    m.clone()
                }
                Some(_) => return Err(err("byBook 必须是字符串映射")),
                None => Map::new(),
            };
            Ok(json!({"global":global,"byBook":V::Object(books)}))
        }
        "graph_layouts" => {
            let layouts = value.as_object().ok_or_else(|| err("必须是 JSON 对象"))?;
            let mut out = Map::new();
            for (layout, nodes) in layouts {
                let Some(nodes) = nodes.as_object() else {
                    if mode == "merge" {
                        continue;
                    }
                    return Err(err("每个布局必须是节点对象"));
                };
                let mut good = Map::new();
                for (node, pos) in nodes {
                    let valid = pos.as_object().is_some_and(|p| {
                        p.get("x").and_then(V::as_f64).is_some()
                            && p.get("y").and_then(V::as_f64).is_some()
                    });
                    if valid {
                        good.insert(node.clone(), pos.clone());
                    } else if mode != "merge" {
                        return Err(err("节点坐标必须含有限数值 x 和 y"));
                    }
                }
                out.insert(layout.clone(), V::Object(good));
            }
            Ok(V::Object(out))
        }
        _ => Err(format!("不支持的状态键 {}", key).into()),
    }
}
fn merge_state(key: &str, old: &V, incoming: &V) -> Result<V> {
    let copy_obj = |v: &V| v.as_object().cloned().unwrap_or_default();
    match key {
        "progress" => {
            let mut out = copy_obj(old);
            if let Some(inc) = incoming.as_object() {
                for (chapter, val) in inc {
                    let replace = match out.get(chapter).and_then(V::as_f64) {
                        Some(n) => val.as_f64().unwrap_or(f64::NEG_INFINITY) > n,
                        None => true,
                    };
                    if replace {
                        out.insert(chapter.clone(), val.clone());
                    }
                }
            }
            Ok(V::Object(out))
        }
        "favorites" => {
            let mut out = old.as_array().cloned().unwrap_or_default();
            if let Some(inc) = incoming.as_array() {
                for item in inc {
                    if !out.contains(item) {
                        out.push(item.clone());
                    }
                }
            }
            Ok(V::Array(out))
        }
        "reading_log" => {
            let mut out = copy_obj(old);
            if let Some(inc) = incoming.as_object() {
                for (day, items) in inc {
                    let mut inner = out
                        .get(day)
                        .and_then(V::as_object)
                        .cloned()
                        .unwrap_or_default();
                    if let Some(items) = items.as_object() {
                        for (chapter, val) in items {
                            let replace = match inner.get(chapter).and_then(V::as_f64) {
                                Some(n) => val.as_f64().unwrap_or(f64::NEG_INFINITY) > n,
                                None => true,
                            };
                            if replace {
                                inner.insert(chapter.clone(), val.clone());
                            }
                        }
                    }
                    out.insert(day.clone(), V::Object(inner));
                }
            }
            Ok(V::Object(out))
        }
        "graph_layouts" => {
            let mut out = Map::new();
            for (layout, nodes) in copy_obj(old) {
                let Some(nodes) = nodes.as_object() else {
                    continue;
                };
                let mut good = Map::new();
                for (node, pos) in nodes {
                    let valid = pos.as_object().is_some_and(|p| {
                        p.get("x").and_then(V::as_f64).is_some()
                            && p.get("y").and_then(V::as_f64).is_some()
                    });
                    if valid {
                        good.insert(node.clone(), pos.clone());
                    }
                }
                out.insert(layout.clone(), V::Object(good));
            }
            if let Some(inc) = incoming.as_object() {
                for (layout, nodes) in inc {
                    let entry = out
                        .entry(layout.clone())
                        .or_insert_with(|| V::Object(Map::new()));
                    if let (Some(target), Some(nodes)) =
                        (entry.as_object_mut(), nodes.as_object())
                    {
                        for (node, pos) in nodes {
                            if !target.contains_key(node) {
                                target.insert(node.clone(), pos.clone());
                            }
                        }
                    }
                }
            }
            Ok(V::Object(out))
        }
        "layer_orders" => {
            let mut out = copy_obj(old);
            if let Some(inc) = incoming.as_object() {
                for (scope, order) in inc {
                    if !out.contains_key(scope) {
                        out.insert(scope.clone(), order.clone());
                    }
                }
            }
            Ok(V::Object(out))
        }
        "last_read" => {
            let mut out = copy_obj(old);
            let mut global = out
                .get("global")
                .and_then(V::as_str)
                .unwrap_or("")
                .to_string();
            if global.is_empty() {
                if let Some(s) = incoming
                    .get("global")
                    .and_then(V::as_str)
                    .filter(|s| !s.is_empty())
                {
                    global = s.to_string();
                }
            }
            let mut by_book = out
                .get("byBook")
                .and_then(V::as_object)
                .cloned()
                .unwrap_or_default();
            if let Some(inc) = incoming.get("byBook").and_then(V::as_object) {
                for (slug, chapter) in inc {
                    let missing = match by_book.get(slug) {
                        None | Some(V::Null) => true,
                        Some(V::String(s)) => s.is_empty(),
                        _ => false,
                    };
                    if missing {
                        by_book.insert(slug.clone(), chapter.clone());
                    }
                }
            }
            out.insert("global".into(), V::String(global));
            out.insert("byBook".into(), V::Object(by_book));
            Ok(V::Object(out))
        }
        _ => Err(format!("不支持的状态键 {}", key).into()),
    }
}
pub fn state_set(db: &mut Connection, patch: &V, mode: &str) -> Result<V> {
    if mode != "replace" && mode != "merge" {
        return Err("mode 只能是 replace 或 merge".into());
    }
    let patch = patch.as_object().ok_or("patch 必须是 JSON 对象")?;
    for key in patch.keys() {
        if !STATE_KEYS.contains(&key.as_str()) {
            return Err(format!("不支持的状态键 {}", key).into());
        }
    }
    let mut prepared = Map::new();
    for (key, value) in patch {
        prepared.insert(key.clone(), state_value(key, value, mode)?);
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut state = read_state(&tx)?
        .as_object()
        .cloned()
        .unwrap_or_default();
    let last: i64 = tx.query_row(
        "select coalesce(max(updated_at),0) from app_state",
        [],
        |r| r.get(0),
    )?;
    let at = (now() as i64).max(last + 1);
    for (key, incoming) in prepared {
        let next = if mode == "replace" {
            incoming
        } else {
            let old = state.get(&key).cloned().unwrap_or(V::Null);
            merge_state(&key, &old, &incoming)?
        };
        tx.execute(
            "insert into app_state(key,val,updated_at) values(?1,?2,?3) \
             on conflict(key) do update set val=excluded.val,updated_at=excluded.updated_at",
            params![key, next.to_string(), at],
        )?;
        state.insert(key, next);
    }
    tx.commit()?;
    Ok(json!({"ok":true,"state":V::Object(state)}))
}
pub fn poll(c: &Connection, req: &V, epoch: &str) -> Result<V> {
    let cursor: i64 = c.query_row("select coalesce(max(seq),0) from versions", [], |r| {
        r.get(0)
    })?;
    let state_updated_at: i64 = c.query_row(
        "select coalesce(max(updated_at),0) from app_state",
        [],
        |r| r.get(0),
    )?;
    let since = req["since"].as_i64();
    let normal = req["epoch"].as_str() == Some(epoch)
        && since.is_some_and(|s| s >= 0 && s <= cursor);
    if normal && since == Some(cursor) {
        return Ok(json!({
            "cursor":cursor, "epoch":epoch, "changed":false, "reset":false,
            "state_updated_at":state_updated_at
        }));
    }
    let reset = !normal || since == Some(0);
    let start = if reset { 0 } else { since.unwrap_or(0) };
    let mut st = c.prepare("select doc from versions where seq>?1 order by seq")?;
    let mut rows = vec![];
    for s in st.query_map([start], |r| r.get::<_, String>(0))? {
        rows.push(serde_json::from_str::<V>(&s?)?)
    }
    let mut out = json!({
        "cursor":cursor, "epoch":epoch, "changed":true, "reset":reset,
        "history":rows, "state_updated_at":state_updated_at
    });
    if reset {
        out["state"] = read_state(c)?;
    }
    Ok(out)
}
const SCHEMA_V3_TABLES: &str = "
CREATE TABLE IF NOT EXISTS translation_cache (
  chapter_id   TEXT NOT NULL,
  para_hash    TEXT NOT NULL,
  target_lang  TEXT NOT NULL,
  provider_id  TEXT NOT NULL,
  model        TEXT NOT NULL,
  translated   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, para_hash, target_lang, provider_id, model)
);
CREATE INDEX IF NOT EXISTS idx_tr_cache_chapter ON translation_cache(chapter_id);
CREATE TABLE IF NOT EXISTS plugin_storage (
  plugin_id   TEXT NOT NULL,
  ns          TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, ns, key)
);
";

pub fn verify(c: &Connection) -> Result<()> {
    let version = c.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?;
    if c.query_row("pragma quick_check", [], |r| r.get::<_, String>(0))? != "ok"
        || !(1..=3).contains(&version)
    {
        return Err("数据库校验失败或版本不兼容".into());
    }
    let mut st = c.prepare("select doc from versions")?;
    for s in st.query_map([], |r| r.get::<_, String>(0))? {
        let _: V = serde_json::from_str(&s?)?;
    }
    crate::pdf::verify(c)?;
    c.prepare("select id,meta from books")?;
    c.prepare("select id,body from chapters")?;
    if version >= 2 {
        let mut st = c.prepare("select key,val from app_state")?;
        for s in st.query_map([], |r| r.get::<_, String>(1))? {
            let _: V = serde_json::from_str(&s?)?;
        }
    }
    if version >= 3 {
        c.prepare("select chapter_id,para_hash,target_lang,provider_id,model,translated,created_at from translation_cache")?;
        c.prepare("select plugin_id,ns,key,value,updated_at from plugin_storage")?;
    }
    Ok(())
}
pub fn snapshot(source: &Path, dest: &Path) -> Result<()> {
    if dest.exists() {
        return Err("目标快照已存在".into());
    }
    let src = readonly(source)?;
    let temp = dest.with_extension(format!("{}.part", key()));
    let result = (|| -> Result<()> {
        let mut dst = Connection::open(&temp)?;
        Backup::new(&src, &mut dst)?.run_to_completion(4096, Duration::ZERO, None)?;
        verify(&dst)?;
        drop(dst);
        fs::rename(&temp, dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
/// Upgrade an opened/restored v1 or v2 database to v3 after keeping a verified snapshot.
pub fn upgrade(db: &Path, backups: &Path) -> Result<()> {
    let version: i64 = {
        let c = Connection::open(db)?;
        c.query_row("pragma user_version", [], |r| r.get(0))?
    };
    if version > 3 {
        return Err("数据库版本过高".into());
    }
    if version < 3 {
        fs::create_dir_all(backups)?;
        let mut stamp = now();
        let mut dest = backups.join(format!("upgrade-{}.db", stamp));
        while dest.exists() {
            stamp += 1;
            dest = backups.join(format!("upgrade-{}.db", stamp));
        }
        snapshot(db, &dest)?;
        let c = Connection::open(db)?;
        let mut sql = String::from("BEGIN IMMEDIATE;\n");
        if version <= 1 {
            sql.push_str(
                "CREATE TABLE IF NOT EXISTS app_state(
                     key TEXT PRIMARY KEY,
                     val TEXT NOT NULL,
                     updated_at INTEGER NOT NULL
                 );\n",
            );
        }
        sql.push_str(SCHEMA_V3_TABLES);
        sql.push_str("PRAGMA user_version=3;\nCOMMIT;");
        c.execute_batch(&sql)?;
    }
    Ok(())
}
pub fn copy_vault(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    if !from.is_dir() {
        return Ok(());
    }
    for e in fs::read_dir(from)? {
        let e = e?;
        let kind = e.file_type()?;
        let target = to.join(e.file_name());
        if kind.is_dir() {
            copy_vault(&e.path(), &target)?
        } else if kind.is_file() {
            fs::copy(e.path(), target)?;
        }
    }
    Ok(())
}
/// A brand-new launch may already have `profile/data/instance.json` from the
/// single-instance bootstrap (written before the DB is opened). A profile that
/// contains *only* that file is still uninitialized; anything else means an
/// existing profile is damaged and must not be overwritten.
fn profile_is_instance_stub(profile: &Path) -> bool {
    let Ok(mut top) = fs::read_dir(profile) else {
        return false;
    };
    let mut names = vec![];
    for e in &mut top {
        let Ok(e) = e else {
            return false;
        };
        names.push(e.file_name().to_string_lossy().to_string());
    }
    if names != ["data"] {
        return false;
    }
    let Ok(mut data) = fs::read_dir(profile.join("data")) else {
        return false;
    };
    let mut inner = vec![];
    for e in &mut data {
        let Ok(e) = e else {
            return false;
        };
        inner.push(e.file_name().to_string_lossy().to_string());
    }
    inner == ["instance.json"]
}
pub fn initialize(root: &Path, profile: &Path) -> Result<PathBuf> {
    let target = profile.join("data/ismism.db");
    crate::recovery::recover(profile, &target)?;
    if !target.exists() {
        let source = root.join("data/ismism.db");
        let tmp = profile.with_extension(format!("{}.staging", key()));
        fs::create_dir_all(tmp.join("data/backups"))?;
        if source.is_file(){
            snapshot(&source, &tmp.join("data/ismism.db"))?;
        }else{
            let mut db=Connection::open(tmp.join("data/ismism.db"))?;
            db.execute_batch(&format!("PRAGMA user_version=3;
            CREATE TABLE versions(seq integer primary key,id text,doc text);
            CREATE INDEX byid ON versions(id,seq);
            CREATE TABLE files(id text primary key,path text,hash text,rev integer);
            CREATE TABLE generated(path text primary key,hash text);
            CREATE TABLE app_state(key TEXT PRIMARY KEY,val TEXT NOT NULL,updated_at INTEGER NOT NULL);
            CREATE TABLE books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);
            CREATE TABLE chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);
            CREATE INDEX book_chapters ON chapters(book,ord);
            {SCHEMA_V3_TABLES}"))?;
            save(&mut db,&[json!({"kind":"layer","title":"第一遍阅读","visible":true,"opacity":80,"id":"first"})])?;
        }
        snapshot(
            &tmp.join("data/ismism.db"),
            &tmp.join("data/backups/baseline.db"),
        )?;
        copy_vault(&root.join("vault"), &tmp.join("vault"))?;
        if profile.exists() {
            if profile_is_instance_stub(profile) {
                // Preserve the live single-instance registration across the
                // first-run profile rename.
                let instance = fs::read(profile.join("data/instance.json"))?;
                fs::remove_dir_all(profile)?;
                fs::write(tmp.join("data/instance.json"), instance)?;
            } else {
                return Err("桌面资料目录已存在但缺少数据库，请先检查该目录。".into());
            }
        }
        fs::rename(tmp, profile)?;
    }
    upgrade(&target, &profile.join("data/backups"))?;
    verify(&readonly(&target)?)?;
    Ok(target)
}
pub(crate) fn latest(c: &Connection) -> Result<HashMap<String, V>> {
    let mut st = c.prepare("select id,doc,max(seq) from versions group by id")?;
    let mut out = HashMap::new();
    for row in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (id, s) = row?;
        out.insert(id, serde_json::from_str(&s)?);
    }
    Ok(out)
}
pub(crate) fn add(c: &Connection, docs: &mut HashMap<String, V>, mut x: V) -> Result<String> {
    let id = x["id"].as_str().map(String::from).unwrap_or_else(key);
    if id.is_empty()
        || id.len() > 80
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("无效记录编号".into());
    }
    let old = docs.get(&id).unwrap_or(&V::Null);
    let rev = old["rev"].as_u64().unwrap_or(0);
    if x["rev"].as_u64().unwrap_or(0) != rev {
        return Err("记录已变更，请重新打开后再保存".into());
    }
    if rev > 0 && old["kind"] != x["kind"] {
        return Err("记录类型冲突".into());
    }
    if x["kind"] == "layer"
        && rev > 0
        && (scope(old) != scope(&x) || (!active(&x) && old["locked"] == true))
    {
        return Err("图层已锁定或图书不匹配".into());
    }
    if x["kind"] == "note" {
        for layer in [old["layer"].as_str(), x["layer"].as_str()]
            .into_iter()
            .flatten()
        {
            if docs.get(layer).is_some_and(|l| l["locked"] == true) {
                return Err("请先解锁图层".into());
            }
        }
    }
    let at = now().max(old["at"].as_u64().unwrap_or(0) + 1);
    x["id"] = json!(id);
    x["rev"] = json!(rev + 1);
    x["at"] = json!(at);
    x["created"] = json!(old["created"].as_u64().unwrap_or(at));
    c.execute(
        "insert into versions(id,doc) values(?1,?2)",
        params![id, x.to_string()],
    )?;
    docs.insert(id.clone(), x);
    Ok(id)
}
pub fn save(db: &mut Connection, items: &[V]) -> Result<String> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut docs = latest(&tx)?;
    let mut changed = Vec::new();
    let mut names = HashSet::new();
    for x in items {
        if !matches!(
            x["kind"].as_str(),
            Some("note" | "layer" | "concept" | "preference" | "colors")
        ) {
            return Err("暂不支持此记录类型".into());
        }
        changed.push(add(&tx, &mut docs, x.clone())?);
        if active(x) {
            for part in x["text"].as_str().unwrap_or("").split("[[").skip(1) {
                if let Some((raw, _)) = part.split_once("]]") {
                    let n = raw.split('|').next().unwrap_or("");
                    if !n.is_empty() {
                        names.insert(n.to_string());
                    }
                }
            }
        }
    }
    for id in &changed {
        let x = &docs[id];
        if x["kind"] == "layer"
            && !docs
                .values()
                .any(|v| v["kind"] == "layer" && scope(v) == scope(x) && active(v))
        {
            return Err("每本书须保留至少一层".into());
        }
        if x["kind"] == "note" && active(x) {
            let l = docs
                .get(x["layer"].as_str().unwrap_or(""))
                .ok_or("图层不存在")?;
            if l["kind"] != "layer" || !active(l) || l["locked"] == true {
                return Err("图层不可写".into());
            }
            if let Some(ch) = x["chapter"].as_str() {
                let book = ch.split('_').next().unwrap_or("");
                let expected = if book.starts_with('b') && book.len() == 33 {
                    book
                } else {
                    "ismism"
                };
                if expected != scope(l) {
                    return Err("请选择原书的图层".into());
                }
            }
        }
    }
    for name in names {
        if !docs
            .values()
            .any(|v| v["kind"] == "concept" && v["title"] == name)
        {
            add(
                &tx,
                &mut docs,
                json!({"kind":"concept","title":name,"text":""}),
            )?;
        }
    }
    tx.commit()?;
    Ok(changed.pop().unwrap_or_default())
}
pub fn history(c: &Connection, req: &V, epoch: &str) -> Result<V> {
    let cursor: i64 = c.query_row("select coalesce(max(seq),0) from versions", [], |r| {
        r.get(0)
    })?;
    let mut since = req["since"].as_i64().unwrap_or(0);
    if req["epoch"] != epoch || since < 0 || since > cursor {
        since = 0
    }
    let mut st = c.prepare("select doc from versions where seq>?1 order by seq")?;
    let mut rows = vec![];
    for s in st.query_map([since], |r| r.get::<_, String>(0))? {
        rows.push(serde_json::from_str::<V>(&s?)?)
    }
    Ok(json!({"cursor":cursor,"epoch":epoch,"reset":since==0,"history":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temp() -> Result<(PathBuf, Connection)> {
        let root = std::env::temp_dir().join(format!("study-{}", key()));
        fs::create_dir_all(root.join("data"))?;
        let c = Connection::open(root.join("data/ismism.db"))?;
        c.execute_batch("pragma user_version=1;create table versions(seq integer primary key,id text,doc text);create table books(id text,meta text);create table chapters(id text,body text);")?;
        Ok((root, c))
    }
    #[test]
    fn copied_data_is_independent_and_not_replaced() -> Result<()> {
        let (root, mut original) = temp()?;
        save(
            &mut original,
            &[
                json!({"id":"first","kind":"layer","title":"初读"}),
                json!({"kind":"note","text":"早期观点","layer":"first","id":"a"}),
            ],
        )?;
        let profile = root.join("profile");
        let path = initialize(&root, &profile)?;
        let mut desktop = Connection::open(&path)?;
        let mut changed = latest(&desktop)?["a"].clone();
        changed["text"] = json!("新的理解 [[理念]]");
        save(&mut desktop, &[changed])?;
        assert_eq!(latest(&original)?["a"]["text"], "早期观点");
        assert_eq!(
            latest(&readonly(&initialize(&root, &profile)?)?)?["a"]["rev"],
            2
        );
        assert_eq!(latest(&desktop)?.len(), 3);
        assert_eq!(
            latest(&readonly(&profile.join("data/backups/baseline.db"))?)?["a"]["rev"],
            1
        );
        drop(desktop);
        drop(original);
        Ok(())
    }
    #[test]
    fn rejects_invalid_edits_atomically() -> Result<()> {
        let (_, mut db) = temp()?;
        let layer = json!({"id":"one","kind":"layer","locked":true});
        save(&mut db, &[layer.clone()])?;
        assert!(save(&mut db, &[layer]).is_err());
        assert!(save(&mut db, &[json!({"kind":"note","layer":"one"})]).is_err());
        assert!(save(
            &mut db,
            &[
                json!({"kind":"layer","id":"two"}),
                json!({"kind":"note","layer":"missing"})
            ]
        )
        .is_err());
        assert_eq!(latest(&db)?.len(), 1);
        Ok(())
    }
    fn blank_profile() -> Result<(PathBuf, PathBuf)> {
        let root = std::env::temp_dir().join(format!("study-{}", key()));
        fs::create_dir_all(root.join("vault"))?;
        let profile = root.join("profile");
        let db = initialize(&root, &profile)?;
        Ok((root, db))
    }
    #[test]
    fn delete_imported_book() -> Result<()> {
        let (root, path) = blank_profile()?;
        let mut db = Connection::open(&path)?;
        let book = json!({"op":"import","meta":{"name":"sample"},"stamp":"v1",
            "parts":[{"title":"One","body":"hello","text":"hello"}]});
        let id = crate::import::change(&mut db, &book)?["id"].clone();
        let cid: String = db.query_row("select id from chapters", [], |row| row.get(0))?;
        state_set(&mut db, &json!({"favorites":[cid,"keep"]}), "replace")?;
        db.execute(
            "insert into translation_cache(chapter_id,para_hash,target_lang,provider_id,model,translated,created_at) values(?1,'h1','zh-CN','openai-compat','m','译1',1),('keep_ch','h2','zh-CN','openai-compat','m','译2',1)",
            [&cid],
        )?;
        let layer = latest(&db)?.into_values().find(|d| d["scope"] == id).unwrap();
        let note = json!({"id":"mark","kind":"note","layer":layer["id"],"title":"mark","text":"test"});
        let peer = json!({"id":"peer","kind":"note","layer":"first","title":"peer","text":"keep",
                          "links":[{"id":"mark"},{"id":"other"}]});
        save(&mut db, &[note, peer])?;
        let vault = root.join("profile/vault");
        crate::sync::run(&mut db, &vault, &json!({}), false)?;
        let dir = root.join("before");
        let mut req = json!({"id":id,"previous":"stale"});
        assert!(crate::import::delete_book(&mut db, &req, &path, &dir).is_err());
        req["previous"] = json!("v1");
        let mut first = latest(&db)?["first"].clone();
        first["locked"] = json!(true);
        save(&mut db, &[first])?;
        assert!(crate::import::delete_book(&mut db, &req, &path, &dir).is_err());
        let mut first = latest(&db)?["first"].clone();
        first["locked"] = json!(false);
        save(&mut db, &[first])?;
        let out = crate::import::delete_book(&mut db, &req, &path, &dir)?;
        assert_eq!(read_state(&db)?["favorites"], json!(["keep"]));
        let tr_deleted: i64 = db.query_row(
            "select count(*) from translation_cache where chapter_id=?",
            [&cid],
            |r| r.get(0),
        )?;
        let tr_kept: i64 = db.query_row(
            "select count(*) from translation_cache where chapter_id='keep_ch'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(tr_deleted, 0);
        assert_eq!(tr_kept, 1);
        for _ in 0..2 {
            let out = crate::sync::run(&mut db, &vault, &json!({}), false)?;
            assert_eq!(out["issues"], json!([]));
            assert_eq!(out["conflicts"], json!([]));
        }
        let docs = latest(&db)?;
        assert_eq!(docs.len(), 2);
        assert_eq!(docs["peer"]["links"], json!([{"id":"other"}]));
        assert_eq!(docs["peer"]["rev"], 2);
        assert_eq!(db.query_row("select count(*) from chapters", [], |r| r.get::<_,i64>(0))?, 0);
        let saved = readonly(&dir.join(out["backup"].as_str().unwrap()))?;
        assert_eq!(read_state(&saved)?["favorites"], json!([cid,"keep"]));
        crate::import::change(&mut db, &book)?;
        Ok(())
    }
    #[test]
    fn v1_initialization_backs_up_then_upgrades() -> Result<()> {
        let (root, original) = temp()?;
        drop(original);
        fs::create_dir_all(root.join("vault"))?;
        let profile = root.join("profile");
        let db = initialize(&root, &profile)?;
        let c = Connection::open(&db)?;
        let version: i64 = c.query_row("pragma user_version", [], |r| r.get(0))?;
        assert_eq!(version, 3);
        c.prepare("select chapter_id,para_hash,target_lang,provider_id,model,translated,created_at from translation_cache")?;
        c.prepare("select plugin_id,ns,key,value,updated_at from plugin_storage")?;
        assert_eq!(read_state(&c)?, empty_state());
        verify(&c)?;
        let upgrades = fs::read_dir(profile.join("data/backups"))?
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("upgrade-"))
            .collect::<Vec<_>>();
        assert_eq!(upgrades.len(), 1);
        let old = readonly(&upgrades[0].path())?;
        assert_eq!(
            old.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?,
            1
        );
        verify(&old)?;
        let source = readonly(&root.join("data/ismism.db"))?;
        assert_eq!(
            source.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?,
            1
        );
        drop(c);
        let again = initialize(&root, &profile)?;
        assert_eq!(again, db);
        let count = fs::read_dir(profile.join("data/backups"))?
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("upgrade-"))
            .count();
        assert_eq!(count, 1);
        Ok(())
    }
    #[test]
    fn verify_accepts_v1_v2_and_checks_v2_state_json() -> Result<()> {
        let (_, v1) = temp()?;
        verify(&v1)?;
        let (_, db) = blank_profile()?;
        let c = Connection::open(&db)?;
        verify(&c)?;
        c.execute(
            "insert into app_state(key,val,updated_at) values(?1,?2,?3)",
            params!["progress", "{broken", 1],
        )?;
        assert!(verify(&c).is_err());
        Ok(())
    }
    #[test]
    fn v2_database_backs_up_then_upgrades_to_v3() -> Result<()> {
        let root = std::env::temp_dir().join(format!("study-v2-{}", key()));
        let profile = root.join("profile");
        fs::create_dir_all(profile.join("data/backups"))?;
        let db_path = profile.join("data/ismism.db");
        {
            let c = Connection::open(&db_path)?;
            c.execute_batch(
                "PRAGMA user_version=2;
                 CREATE TABLE versions(seq integer primary key,id text,doc text);
                 CREATE TABLE files(id text primary key,path text,hash text,rev integer);
                 CREATE TABLE generated(path text primary key,hash text);
                 CREATE TABLE app_state(key TEXT PRIMARY KEY,val TEXT NOT NULL,updated_at INTEGER NOT NULL);
                 CREATE TABLE books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);
                 CREATE TABLE chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);",
            )?;
        }
        let target = initialize(&root, &profile)?;
        let c = readonly(&target)?;
        assert_eq!(c.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?, 3);
        c.prepare("select chapter_id from translation_cache")?;
        c.prepare("select plugin_id from plugin_storage")?;
        let upgrades: Vec<_> = fs::read_dir(profile.join("data/backups"))?
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("upgrade-"))
            .collect();
        assert_eq!(upgrades.len(), 1);
        assert_eq!(
            readonly(&upgrades[0].path())?.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?,
            2
        );
        Ok(())
    }
    #[test]
    fn update_chapter_clears_modified_translation_cache_only() -> Result<()> {
        let (_, path) = blank_profile()?;
        let mut db = Connection::open(&path)?;
        let book = json!({
            "op":"import","meta":{"name":"bi"},"stamp":"s1",
            "parts":[
                {"title":"Ch1","source":"c1","body":"<p>Alpha</p>","text":"Alpha"},
                {"title":"Ch2","source":"c2","body":"<p>Beta</p>","text":"Beta"}
            ]
        });
        let id = crate::import::change(&mut db, &book)?["id"].as_str().unwrap().to_string();
        let mut stmt = db.prepare("select id from chapters where book=? order by ord")?;
        let cids: Vec<String> = stmt.query_map([&id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        drop(stmt);
        db.execute(
            "insert into translation_cache(chapter_id,para_hash,target_lang,provider_id,model,translated,created_at) values(?1,'h1','zh-CN','openai-compat','m','甲',1),(?2,'h2','zh-CN','openai-compat','m','乙',1)",
            params![&cids[0], &cids[1]],
        )?;
        let update = json!({
            "op":"update","id":id,"previous":"s1","stamp":"s2","meta":{"name":"bi"},
            "parts":[
                {"title":"Ch1","source":"c1","body":"<p>Alpha</p>","text":"Alpha"},
                {"title":"Ch2","source":"c2","body":"<p>Beta updated</p>","text":"Beta updated"}
            ]
        });
        crate::import::change(&mut db, &update)?;
        let c0: i64 = db.query_row("select count(*) from translation_cache where chapter_id=?", [&cids[0]], |r| r.get(0))?;
        let c1: i64 = db.query_row("select count(*) from translation_cache where chapter_id=?", [&cids[1]], |r| r.get(0))?;
        assert_eq!(c0, 1);
        assert_eq!(c1, 0);
        Ok(())
    }
    #[test]
    fn future_database_version_is_rejected() -> Result<()> {
        let (root, db) = blank_profile()?;
        {
            let c = Connection::open(&db)?;
            c.execute_batch("pragma user_version=4;")?;
        }
        let c = Connection::open(&db)?;
        assert!(verify(&c).is_err());
        drop(c);
        assert!(initialize(&root, &root.join("profile")).is_err());
        Ok(())
    }
    #[test]
    fn state_set_replace_persists_without_versions() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut c = Connection::open(&db)?;
        assert_eq!(read_state(&c)?, empty_state());
        let before: i64 = c.query_row("select count(*) from versions", [], |r| r.get(0))?;
        let res = state_set(
            &mut c,
            &json!({
                "progress":{"c1":30,"c2":80},
                "favorites":["a","b"],
                "reading_log":{"2026-01-01":{"c1":15}},
                "layer_orders":{"ismism":["first","x"]},
                "last_read":{"global":"c1","byBook":{"ismism":"c1"}},
                "graph_layouts":{"k1":{"n1":{"x":1,"y":2}}}
            }),
            "replace",
        )?;
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["state"]["progress"], json!({"c1":30,"c2":80}));
        assert_eq!(read_state(&c)?, res["state"]);
        let after: i64 = c.query_row("select count(*) from versions", [], |r| r.get(0))?;
        assert_eq!(before, after);
        drop(c);
        let mut c = Connection::open(&db)?;
        assert_eq!(read_state(&c)?, res["state"]);
        let res2 = state_set(
            &mut c,
            &json!({"progress":{"c1":5}}),
            "replace",
        )?;
        assert_eq!(res2["state"]["progress"], json!({"c1":5}));
        assert_eq!(res2["state"]["favorites"], json!(["a","b"]));
        let stamp: i64 =
            c.query_row("select max(updated_at) from app_state", [], |r| r.get(0))?;
        state_set(&mut c, &json!({"favorites":["z"]}), "replace")?;
        let next: i64 =
            c.query_row("select max(updated_at) from app_state", [], |r| r.get(0))?;
        assert!(next > stamp);
        Ok(())
    }
    #[test]
    fn snapshot_keeps_v2_state_readable() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut c = Connection::open(&db)?;
        state_set(
            &mut c,
            &json!({"progress":{"c1":80},"favorites":["a"]}),
            "replace",
        )?;
        let dest = std::env::temp_dir().join(format!("study-snap-{}.db", key()));
        snapshot(&db, &dest)?;
        let saved = readonly(&dest)?;
        verify(&saved)?;
        assert_eq!(read_state(&saved)?["progress"], json!({"c1":80}));
        assert_eq!(read_state(&saved)?["favorites"], json!(["a"]));
        drop(saved);
        fs::remove_file(dest)?;
        Ok(())
    }
    #[test]
    fn state_set_merge_rules_and_tolerant_graph_nodes() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut c = Connection::open(&db)?;
        state_set(
            &mut c,
            &json!({
                "progress":{"c1":30,"c2":80},
                "favorites":["a","b"],
                "reading_log":{"2026-01-01":{"c1":10,"c2":30}},
                "layer_orders":{"ismism":["first","second"],"b1":["x"]},
                "last_read":{"global":"first","byBook":{"ismism":"old","b1":"x"}},
                "graph_layouts":{"l1":{"n1":{"x":1,"y":2},"n2":{"x":3,"y":4}}}
            }),
            "replace",
        )?;
        let res = state_set(
            &mut c,
            &json!({
                "progress":{"c1":20,"c2":100,"c3":5},
                "favorites":["b","c","a","d"],
                "reading_log":{
                    "2026-01-01":{"c1":25,"c2":5,"c3":7},
                    "2026-01-02":{"c1":15}
                },
                "layer_orders":{"ismism":["other"],"new":["a"]},
                "last_read":{"global":"new","byBook":{"ismism":"new","b1":"x2","b2":"y"}},
                "graph_layouts":{
                    "l1":{
                        "n1":{"x":9,"y":9},
                        "n2":{"x":8,"y":8},
                        "n3":{"x":5,"y":6},
                        "bad":null,
                        "bad2":{"x":1},
                        "bad3":{"x":"x","y":2}
                    },
                    "l2":{"n":{"x":7,"y":8}}
                }
            }),
            "merge",
        )?;
        let state = &res["state"];
        assert_eq!(state["progress"], json!({"c1":30,"c2":100,"c3":5}));
        assert_eq!(state["favorites"], json!(["a","b","c","d"]));
        assert_eq!(
            state["reading_log"],
            json!({
                "2026-01-01":{"c1":25,"c2":30,"c3":7},
                "2026-01-02":{"c1":15}
            })
        );
        assert_eq!(
            state["layer_orders"],
            json!({"ismism":["first","second"],"b1":["x"],"new":["a"]})
        );
        assert_eq!(
            state["last_read"],
            json!({"global":"first","byBook":{"ismism":"old","b1":"x","b2":"y"}})
        );
        assert_eq!(
            state["graph_layouts"],
            json!({
                "l1":{"n1":{"x":1,"y":2},"n2":{"x":3,"y":4},"n3":{"x":5,"y":6}},
                "l2":{"n":{"x":7,"y":8}}
            })
        );
        assert_eq!(read_state(&c)?, *state);
        state_set(
            &mut c,
            &json!({"last_read":{"global":"","byBook":{"ismism":""}}}),
            "replace",
        )?;
        let filled = state_set(
            &mut c,
            &json!({"last_read":{"global":"book1","byBook":{"ismism":"book1"}}}),
            "merge",
        )?;
        assert_eq!(
            filled["state"]["last_read"],
            json!({"global":"book1","byBook":{"ismism":"book1"}})
        );
        Ok(())
    }
    #[test]
    fn state_set_rejects_bad_input_atomically() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut c = Connection::open(&db)?;
        state_set(&mut c, &json!({"progress":{"c1":10}}), "replace")?;
        let before = read_state(&c)?;
        let stamp: i64 =
            c.query_row("select max(updated_at) from app_state", [], |r| r.get(0))?;
        assert!(state_set(
            &mut c,
            &json!({"progress":{"c1":99},"bogus":{}}),
            "replace"
        )
        .is_err());
        assert!(state_set(
            &mut c,
            &json!({"progress":{"c1":99},"favorites":"not-an-array"}),
            "replace"
        )
        .is_err());
        assert!(state_set(&mut c, &json!({"progress":{"c1":99}}), "shallow").is_err());
        assert!(state_set(
            &mut c,
            &json!({"progress":{"c1":99},"graph_layouts":{"k":{"n":{"x":1}}}}),
            "replace"
        )
        .is_err());
        assert_eq!(read_state(&c)?, before);
        let count: i64 = c.query_row("select count(*) from app_state", [], |r| r.get(0))?;
        assert_eq!(count, 1);
        let next: i64 =
            c.query_row("select max(updated_at) from app_state", [], |r| r.get(0))?;
        assert_eq!(next, stamp);
        Ok(())
    }
    #[test]
    fn poll_is_lightweight_and_reports_resets_and_state_time() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut c = Connection::open(&db)?;
        let epoch = "poll-epoch";
        let first = poll(&c, &json!({"epoch":"","since":0}), epoch)?;
        assert_eq!(first["changed"], json!(true));
        assert_eq!(first["reset"], json!(true));
        assert_eq!(first["history"].as_array().map(Vec::len), Some(1));
        assert_eq!(first["state"], empty_state());
        assert_eq!(first["cursor"], json!(1));
        assert_eq!(first["state_updated_at"], json!(0));
        let idle = poll(&c, &json!({"epoch":epoch,"since":1}), epoch)?;
        assert_eq!(idle["changed"], json!(false));
        assert_eq!(idle["reset"], json!(false));
        assert!(idle.get("history").is_none());
        assert!(idle.get("state").is_none());
        state_set(&mut c, &json!({"progress":{"c1":40}}), "replace")?;
        let after_state = poll(&c, &json!({"epoch":epoch,"since":1}), epoch)?;
        assert_eq!(after_state["changed"], json!(false));
        assert!(after_state["state_updated_at"].as_i64().unwrap() > 0);
        save(
            &mut c,
            &[json!({"kind":"note","id":"n1","title":"T","text":"x","layer":"first"})],
        )?;
        let incremental = poll(&c, &json!({"epoch":epoch,"since":1}), epoch)?;
        assert_eq!(incremental["changed"], json!(true));
        assert_eq!(incremental["reset"], json!(false));
        assert_eq!(incremental["cursor"], json!(2));
        assert_eq!(incremental["history"].as_array().map(Vec::len), Some(1));
        assert!(incremental.get("state").is_none());
        let from_zero = poll(&c, &json!({"epoch":epoch,"since":0}), epoch)?;
        assert_eq!(from_zero["reset"], json!(true));
        assert_eq!(from_zero["history"].as_array().map(Vec::len), Some(2));
        assert_eq!(from_zero["state"]["progress"], json!({"c1":40}));
        let bad_since = poll(&c, &json!({"epoch":epoch,"since":999}), epoch)?;
        assert_eq!(bad_since["reset"], json!(true));
        assert_eq!(bad_since["changed"], json!(true));
        Ok(())
    }
    #[test]
    fn first_run_preserves_instance_stub_and_still_rejects_other_profile_data() -> Result<()> {
        let root = std::env::temp_dir().join(format!("study-stub-{}", key()));
        fs::create_dir_all(&root)?;
        fs::write(root.join("study-root"), "StudyReader desktop profile v1")?;
        let profile = root.join("profile");
        let instance = json!({"port": 43210, "token": "abc123"});
        fs::create_dir_all(profile.join("data"))?;
        fs::write(profile.join("data/instance.json"), instance.to_string())?;
        assert!(profile_is_instance_stub(&profile));
        let db = initialize(&root, &profile)?;
        assert_eq!(
            serde_json::from_str::<V>(&fs::read_to_string(profile.join("data/instance.json"))?)?,
            instance
        );
        assert!(db.is_file());
        verify(&readonly(&db)?)?;
        // Any other pre-existing profile content still refuses to be overwritten.
        let root2 = std::env::temp_dir().join(format!("study-stub2-{}", key()));
        fs::create_dir_all(root2.join("profile/data"))?;
        fs::write(root2.join("profile/data/notes.txt"), "keep")?;
        assert!(!profile_is_instance_stub(&root2.join("profile")));
        assert!(initialize(&root2, &root2.join("profile")).is_err());
        assert_eq!(
            fs::read_to_string(root2.join("profile/data/notes.txt"))?,
            "keep"
        );
        Ok(())
    }
    #[test]
    fn readonly_and_open_rw_wait_out_short_write_lock() -> Result<()> {
        let (_, db) = blank_profile()?;
        let mut locker = Connection::open(&db)?;
        let tx = locker.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        tx.execute("insert into plugin_storage(plugin_id,ns,key,value,updated_at) values('t','n','k','v',1)", [])?;
        let db_bg = db.clone();
        let reader = std::thread::spawn(move || -> Result<i64> {
            let rw = open_rw(&db_bg)?;
            rw.execute("insert into plugin_storage(plugin_id,ns,key,value,updated_at) values('t','n','k2','v2',2)", [])?;
            let ro = readonly(&db_bg)?;
            let count: i64 = ro.query_row("select count(*) from plugin_storage", [], |r| r.get(0))?;
            Ok(count)
        });
        std::thread::sleep(Duration::from_millis(200));
        tx.commit()?;
        drop(locker);
        let count = reader.join().map_err(|_| "thread panicked")??;
        assert_eq!(count, 2);
        Ok(())
    }
}
