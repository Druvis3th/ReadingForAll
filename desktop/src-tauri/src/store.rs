use rusqlite::{backup::Backup, params, Connection, OpenFlags};
use serde_json::{json, Value as V};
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
    Ok(Connection::open_with_flags(
        p,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}
pub fn verify(c: &Connection) -> Result<()> {
    if c.query_row("pragma quick_check", [], |r| r.get::<_, String>(0))? != "ok"
        || c.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))? != 1
    {
        return Err("数据库校验失败或版本不兼容".into());
    }
    let mut st = c.prepare("select doc from versions")?;
    for s in st.query_map([], |r| r.get::<_, String>(0))? {
        let _: V = serde_json::from_str(&s?)?;
    }
    c.prepare("select id,meta from books")?;
    c.prepare("select id,body from chapters")?;
    Ok(())
}
pub fn snapshot(source: &Path, dest: &Path) -> Result<()> {
    if dest.exists() {
        return Err("目标快照已存在".into());
    }
    let src = readonly(source)?;
    let temp = dest.with_extension(format!("{}.part", key()));
    {
        let mut dst = Connection::open(&temp)?;
        Backup::new(&src, &mut dst)?.run_to_completion(256, Duration::from_millis(10), None)?;
        verify(&dst)?;
    }
    fs::rename(temp, dest)?;
    Ok(())
}
fn copy_vault(from: &Path, to: &Path) -> Result<()> {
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
pub fn initialize(root: &Path, profile: &Path) -> Result<PathBuf> {
    let target = profile.join("data/ismism.db");
    if !target.exists() {
        let source = root.join("data/ismism.db");
        let tmp = profile.with_extension(format!("{}.staging", key()));
        fs::create_dir_all(tmp.join("data/backups"))?;
        if source.is_file(){
            snapshot(&source, &tmp.join("data/ismism.db"))?;
        }else{
            let mut db=Connection::open(tmp.join("data/ismism.db"))?;
            db.execute_batch("PRAGMA user_version=1;
            CREATE TABLE versions(seq integer primary key,id text,doc text);
            CREATE INDEX byid ON versions(id,seq);
            CREATE TABLE files(id text primary key,path text,hash text,rev integer);
            CREATE TABLE generated(path text primary key,hash text);
            CREATE TABLE books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);
            CREATE TABLE chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);
            CREATE INDEX book_chapters ON chapters(book,ord);")?;
            save(&mut db,&[json!({"kind":"layer","title":"第一遍阅读","visible":true,"opacity":80,"id":"first"})])?;
        }
        snapshot(
            &tmp.join("data/ismism.db"),
            &tmp.join("data/backups/baseline.db"),
        )?;
        copy_vault(&root.join("vault"), &tmp.join("vault"))?;
        if profile.exists() {
            return Err("桌面资料目录已存在但缺少数据库，请先检查该目录。".into());
        }
        fs::rename(tmp, profile)?;
    }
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
}
