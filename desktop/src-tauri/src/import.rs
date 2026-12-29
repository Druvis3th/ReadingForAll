use crate::{
    store::{self, Result},
    sync::{field, hash},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{collections::HashMap, io::Read, time::Duration};

pub fn download(r: &V) -> Result<V> {
    let mut path = field(r, "url")
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .strip_prefix("https://github.com/")
        .ok_or("需要公开的 GitHub 仓库地址")?
        .split('/');
    let owner = path.next().unwrap_or("");
    let repo = path.next().unwrap_or("");
    if path.next().is_some()
        || [owner, repo].iter().any(|s| {
            s.is_empty()
                || s.starts_with('.')
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err("仓库地址不正确".into());
    }
    let url = format!("https://codeload.github.com/{owner}/{repo}/zip/HEAD");
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(80))
        .build()?;
    let mut req = client.get(url).header("User-Agent", "StudyReader");
    if let Some(tag) = r["etag"].as_str().filter(|s| !s.is_empty()) {
        req = req.header("If-None-Match", tag)
    }
    let res = req.send()?;
    if res.status().as_u16() == 304 {
        return Ok(json!({"unchanged":true}));
    }
    if !res.status().is_success() {
        return Err(format!("下载失败 {}", res.status()).into());
    }
    let tag = res
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mut data = Vec::new();
    res.take(67108865).read_to_end(&mut data)?;
    if data.len() > 67108864 {
        return Err("仓库压缩包超出 64 MB".into());
    }
    Ok(json!({"zip":STANDARD.encode(data),"etag":tag}))
}

pub fn upgrade_source(db: &Connection, r: &V) -> Result<V> {
    let revision: i64 = db.query_row("select coalesce(max(seq),0) from versions", [], |row| {
        row.get(0)
    })?;
    let mut st =
        db.prepare("select id,title,source,plain from chapters where book=? order by ord")?;
    let old=st.query_map([field(r,"id")],|row|Ok(json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,"source":row.get::<_,String>(2)?,"text":row.get::<_,String>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"revision":revision,"old":old}))
}

fn apply_upgrade(db: &Connection, r: &V, parts: &[V]) -> Result<()> {
    let snapshot = upgrade_source(db, r)?;
    if snapshot["revision"] != r["revision"] {
        return Err("书库已变更，请重新预览".into());
    }
    let chapters = snapshot["old"].as_array().ok_or("缺少章节")?;
    let mut docs = store::latest(db)?;
    for change in r["plan"]["changes"].as_array().ok_or("缺少批注匹配结果")? {
        let mut note = docs.get(field(change, "id")).ok_or("批注已变更")?.clone();
        let index = change["index"].as_u64().ok_or("章节无效")? as usize;
        let chapter = chapters.get(index).ok_or("章节无效")?;
        if note["rev"] != change["rev"] {
            return Err("批注已变更".into());
        }
        note["chapter"] = chapter["id"].clone();
        note["chapterTitle"] = parts[index]["title"].clone();
        let start = change["start"].as_i64().ok_or("位置无效")?;
        note["pending"] = json!(start < 0);
        note["start"] = json!(start.max(0));
        if note["original"].is_null() {
            note["original"] = note["quote"].clone();
        }
        store::add(db, &mut docs, note)?;
    }
    let mut state = store::read_state(db)?;
    for (old, index) in r["plan"]["redirects"].as_object().ok_or("缺少章节映射")? {
        if chapters.iter().any(|c| c["id"] == *old) {
            continue;
        }
        let chapter = chapters
            .get(index.as_u64().ok_or("章节无效")? as usize)
            .ok_or("章节无效")?;
        let new = field(chapter, "id");
        if let Some(progress) = state["progress"].as_object_mut() {
            if let Some(p) = progress.remove(old) {
                if p.as_f64() > progress.get(new).and_then(V::as_f64) {
                    progress.insert(new.to_string(), p);
                }
            }
        }
        if let Some(fav) = state["favorites"].as_array_mut() {
            if fav.contains(&json!(old)) {
                fav.retain(|v| v != old);
                if !fav.contains(&json!(new)) {
                    fav.push(json!(new));
                }
            }
        }
        if state["last_read"]["global"] == *old {
            state["last_read"]["global"] = json!(new);
        }
        if let Some(by) = state["last_read"]["byBook"].as_object_mut() {
            for v in by.values_mut() {
                if *v == *old {
                    *v = json!(new);
                }
            }
        }
    }
    for key in ["progress", "favorites", "last_read"] {
        db.execute(
            "update app_state set val=?,updated_at=? where key=?",
            params![state[key].to_string(), store::now(), key],
        )?;
    }
    Ok(())
}

pub fn delete_book(db: &mut Connection, r: &V, source: &std::path::Path, backups: &std::path::Path) -> Result<V> {
    let id = field(r, "id");
    if id.len() != 33 || !id.starts_with('b') || !id[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("仅可删除导入的图书".into());
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let stamp: String = tx.query_row("select stamp from books where id=?", [id], |row| row.get(0))?;
    if stamp.is_empty() || stamp != field(r, "previous") {
        return Err("图书已变更，请刷新后重试".into());
    }
    let mut docs = store::latest(&tx)?;
    let layers: std::collections::HashSet<_> = docs.iter()
        .filter(|(_, d)| d["kind"] == "layer" && d["scope"] == id)
        .map(|(k, _)| k.as_str()).collect();
    if layers.iter().any(|k| docs[*k]["locked"] == true) {
        return Err("请先解锁本书图层再删除".into());
    }
    let mut removed = layers.clone();
    for (k, d) in &docs {
        if d["kind"] == "note" && layers.contains(field(d, "layer")) {
            removed.insert(k.as_str());
        }
    }
    let mut updates = Vec::new();
    for (k, doc) in &docs {
        if removed.contains(k.as_str()) || !matches!(field(doc, "kind"), "note" | "concept") {
            continue;
        }
        let Some(links) = doc["links"].as_array() else { continue };
        if links.iter().any(|l| removed.contains(field(l, "id"))) {
            if docs.get(field(doc, "layer")).is_some_and(|layer| layer["locked"] == true) {
                return Err("其他书籍的锁定图层关联了本书，请先解锁关联图层".into());
            }
            let mut next = doc.clone();
            next["links"].as_array_mut().unwrap().retain(|l| !removed.contains(field(l, "id")));
            updates.push(next);
        }
    }
    std::fs::create_dir_all(backups)
        .map_err(|e| crate::recovery::format_error_with_dir("delete_book", e, Some(backups)))?;
    let name = format!("before-delete-{}.db", store::now());
    store::snapshot(source, &backups.join(&name))
        .map_err(|e| crate::recovery::format_error_with_dir("delete_book", e, Some(backups)))?;
    tx.execute_batch("create table if not exists detached_notes(id text primary key)")?;
    for k in removed.difference(&layers) {
        tx.execute("insert or ignore into detached_notes select id from files where id=?", [k])?;
    }
    let has_table = |table: &str| tx.query_row(
        "select exists(select 1 from sqlite_master where type='table' and name=?)",
        [table], |row| row.get::<_, bool>(0));
    for table in ["files", "sync_context", "versions"] {
        if has_table(table)? {
            let mut stmt = tx.prepare(&format!("delete from {table} where id=?"))?;
            for k in &removed {
                stmt.execute([k])?;
            }
        }
    }
    if has_table("translation_cache")? {
        tx.execute(
            "delete from translation_cache where chapter_id in (select id from chapters where book=?)",
            [id],
        )?;
    }
    for table in ["chapters", "epub_images", "epub_originals", "pdf_chunks", "pdf_positions"] {
        if has_table(table)? {
            tx.execute(&format!("delete from {table} where book=?"), [id])?;
        }
    }
    tx.execute("delete from books where id=?", [id])?;
    let mut state = store::read_state(&tx)?;
    let prefix = format!("{id}_");
    let prune = |v: &mut V| {
        if let Some(map) = v.as_object_mut() {
            map.retain(|k, _| !k.starts_with(&prefix));
        }
    };
    prune(&mut state["progress"]);
    if let Some(log) = state["reading_log"].as_object_mut() {
        for day in log.values_mut() {
            prune(day);
        }
    }
    if let Some(fav) = state["favorites"].as_array_mut() {
        fav.retain(|c| !c.as_str().unwrap_or("").starts_with(&prefix));
    }
    if let Some(map) = state["layer_orders"].as_object_mut() { map.remove(id); }
    let last = &mut state["last_read"];
    if let Some(map) = last["byBook"].as_object_mut() { map.remove(id); }
    if field(last, "global").starts_with(&prefix) { last["global"] = json!(""); }
    if let Some(layouts) = state["graph_layouts"].as_object_mut() {
        for nodes in layouts.values_mut().filter_map(V::as_object_mut) {
            nodes.retain(|k, _| !removed.contains(k.as_str()));
        }
    }
    for (key, val) in state.as_object().ok_or("阅读状态无效")? {
        tx.execute("update app_state set val=?1,updated_at=?2 where key=?3 and val<>?1",
                   params![val.to_string(), store::now(), key])?;
    }
    for doc in updates {
        store::add(&tx, &mut docs, doc)?;
    }
    tx.commit()?;
    Ok(json!({"backup":name}))
}

pub fn change(db: &mut Connection, r: &V) -> Result<V> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let op = field(r, "op");
    let new = op == "import";
    let id = if new {
        format!("b{}", store::key())
    } else {
        field(r, "id").to_string()
    };
    let mut meta: V = if new {
        json!({})
    } else {
        serde_json::from_str(
            &tx.query_row("select meta from books where id=?1", [&id], |r| {
                r.get::<_, String>(0)
            })?,
        )?
    };
    if meta.get("pdf").is_some() && !matches!(op, "archive" | "metadata") {
        return Err("PDF 不支持替换原件，请另行导入".into());
    }
    if op == "archive" {
        meta["archived"] = json!(r["archive"] == true)
    }
    for k in [
        "name",
        "author",
        "series",
        "order",
        "category",
        "publisher",
        "tags",
        "status",
        "format",
    ] {
        if let Some(s) = r["meta"][k].as_str() {
            meta[k] = json!(s.trim().chars().take(180).collect::<String>())
        }
    }
    if let Some(epub) = r.get("epub").filter(|v| !v.is_null()) {
        let chapters = r["parts"].as_array().ok_or("没有 EPUB 正文")?.len();
        let toc = epub["toc"].as_array().ok_or("EPUB 目录格式无效")?;
        let warnings = epub["warnings"].as_array().ok_or("EPUB 提示格式无效")?;
        if epub["version"] != 1
            || toc.len() > 16000
            || warnings.len() > 60
            || !epub["primary"]
                .as_u64()
                .is_some_and(|n| (1..=chapters as u64).contains(&n))
            || toc.iter().any(|entry| {
                !entry["chapter"]
                    .as_u64()
                    .is_some_and(|n| n < chapters as u64)
                    || !entry["depth"].as_u64().is_some_and(|n| n <= 12)
                    || !entry["title"].is_string()
                    || !entry["anchor"].is_string()
            })
            || warnings.iter().any(|item| !item.is_string())
        {
            return Err("EPUB 目录格式无效".into());
        }
        if !warnings.is_empty() && r["confirmEpubWarnings"] != true {
            return Err("此 EPUB 有导入提示，请预览并确认后再导入".into());
        }
        meta["epub"] = epub.clone();
    }
    if field(&meta, "name").is_empty() {
        return Err("书名不可为空".into());
    }
    if op == "metadata" || op == "archive" {
        tx.execute(
            "update books set meta=?1 where id=?2",
            params![meta.to_string(), id],
        )?;
        if let Some(data) = r["cover"].as_str() {
            tx.execute("update books set cover=?1 where id=?2", params![data, id])?;
        }
        tx.commit()?;
        return Ok(json!({"id":id}));
    }
    let stamp = field(r, "stamp");
    if stamp.is_empty() {
        return Err("文件签名缺失".into());
    }
    let existing: i64 =
        tx.query_row("select count(*) from books where stamp=?1", [stamp], |r| {
            r.get(0)
        })?;
    if new {
        if existing > 0 {
            return Err("该书已导入，请检查已归档图书".into());
        }
        tx.execute(
            "insert into books(id,meta,cover,source,etag,selection,stamp) values(?,?,?,?,?,?,?)",
            params![
                id,
                meta.to_string(),
                field(r, "cover"),
                field(r, "url"),
                field(r, "etag"),
                r["paths"].to_string(),
                stamp
            ],
        )?;
        let mut docs = store::latest(&tx)?;
        store::add(
            &tx,
            &mut docs,
            json!({"kind":"layer","scope":id,"title":"第一遍阅读","order":0,"visible":true,"opacity":80}),
        )?;
    } else {
        let old: String =
            tx.query_row("select stamp from books where id=?1", [&id], |r| r.get(0))?;
        if old != field(r, "previous") {
            return Err("图书已变更，请刷新后重试".into());
        }
        if old == stamp && op != "upgrade" {
            tx.execute(
                "update books set etag=?1 where id=?2",
                params![field(r, "etag"), id],
            )?;
            tx.commit()?;
            return Ok(json!({"id":id,"unchanged":true}));
        }
        tx.execute(
            "update books set stamp=?1,etag=?2,meta=?3 where id=?4",
            params![stamp, field(r, "etag"), meta.to_string(), id],
        )?;
    }
    let parts = r["parts"].as_array().ok_or("没有章节")?;
    if parts.is_empty() || parts.len() > 4000 {
        return Err("章节数量需为 1 到 4000".into());
    }
    if r["epub"].is_object() {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS epub_images(book TEXT,digest TEXT,uri TEXT,PRIMARY KEY(book,digest))")?;
        tx.execute("DELETE FROM epub_images WHERE book=?", [&id])?;
        if let Some(images) = r["images"].as_object() {
            for (digest, value) in images {
                let uri = value.as_str().ok_or("插图格式错误")?;
                if !uri.starts_with("data:image/") || hash(uri) != *digest {
                    return Err("插图校验失败".into());
                }
                tx.execute(
                    "INSERT INTO epub_images VALUES(?,?,?)",
                    params![id, digest, uri],
                )?;
            }
        }
        if let Some(raw) = r["original"].as_str() {
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS epub_originals(book TEXT PRIMARY KEY,content BLOB)",
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO epub_originals VALUES(?,?)",
                params![id, STANDARD.decode(raw)?],
            )?;
        }
    }
    let mut old = tx
        .prepare("select id,checksum,source,title from chapters where book=?1")?
        .query_map([&id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                [
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ],
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let mut matched = HashMap::new();
    let info = parts
        .iter()
        .map(|c| {
            [
                hash(field(c, "body")),
                field(c, "source").to_string(),
                field(c, "title").to_string(),
            ]
        })
        .collect::<Vec<_>>();
    if op == "upgrade" {
        let ids = r["plan"]["ids"].as_array().ok_or("缺少升级预览")?;
        if ids.len() != parts.len() || !r["epub"].is_object() {
            return Err("升级内容已变更".into());
        }
        for (index, id) in ids.iter().enumerate() {
            if let Some(key) = id.as_str() {
                matched.insert(
                    index,
                    (key.to_string(), old.remove(key).ok_or("原章节已变更")?),
                );
            }
        }
    }
    for level in 0..if op == "upgrade" { 0 } else { 3 } {
        let key = |a: &[String; 3]| match level {
            0 => a[0].clone(),
            1 => format!("{}\0{}", a[1], a[2]),
            _ => a[2].clone(),
        };
        let mut buckets = HashMap::<String, Vec<String>>::new();
        for (k, v) in &old {
            buckets.entry(key(v)).or_default().push(k.clone())
        }
        let mut counts = HashMap::<String, usize>::new();
        for (i, v) in info.iter().enumerate() {
            if !matched.contains_key(&i) {
                *counts.entry(key(v)).or_default() += 1
            }
        }
        for (i, v) in info.iter().enumerate() {
            if matched.contains_key(&i) {
                continue;
            }
            let sig = key(v);
            if let Some(keys) = buckets.get(&sig) {
                if keys.len() == 1 && counts[&sig] == 1 {
                    let k = keys[0].clone();
                    matched.insert(i, (k.clone(), old.remove(&k).unwrap()));
                }
            }
        }
    }
    let has_tr_cache: bool = tx.query_row(
        "select exists(select 1 from sqlite_master where type='table' and name='translation_cache')",
        [],
        |row| row.get(0),
    )?;
    for k in old.keys() {
        if has_tr_cache {
            tx.execute("delete from translation_cache where chapter_id=?1", [k])?;
        }
        tx.execute("delete from chapters where id=?1", [k])?;
    }
    let mut added = 0;
    let mut modified = 0;
    for (i, c) in parts.iter().enumerate() {
        let v = &info[i];
        let cid = if let Some((key, prev)) = matched.get(&i) {
            if prev[0] == v[0] {
                tx.execute(
                    "update chapters set ord=?1,source=?2 where id=?3 and (ord!=?1 or source!=?2)",
                    params![i, v[1], key],
                )?;
                continue;
            }
            modified += 1;
            if has_tr_cache {
                tx.execute("delete from translation_cache where chapter_id=?1", [key])?;
            }
            key.clone()
        } else {
            added += 1;
            format!("{}_{}", id, store::key())
        };
        tx.execute("insert or replace into chapters(id,book,ord,title,source,checksum,body,plain) values(?,?,?,?,?,?,?,?)",params![cid,id,i,v[2],v[1],v[0],field(c,"body"),field(c,"text")])?;
    }
    if op == "upgrade" {
        apply_upgrade(&tx, r, parts)?;
    }
    tx.commit()?;
    Ok(
        json!({"id":id,"added":added,"modified":modified,"removed":old.len(),"preserved":parts.len()-added-modified}),
    )
}
