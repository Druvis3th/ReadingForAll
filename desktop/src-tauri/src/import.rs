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
    if field(&meta, "name").is_empty() {
        return Err("书名不可为空".into());
    }
    if !new {
        tx.execute(
            "update books set meta=?1 where id=?2",
            params![meta.to_string(), id],
        )?;
    }
    if op == "metadata" || op == "archive" {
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
        tx.execute(
            "update books set stamp=?1,etag=?2 where id=?3",
            params![stamp, field(r, "etag"), id],
        )?;
        if old == stamp {
            tx.commit()?;
            return Ok(json!({"id":id,"unchanged":true}));
        }
    }
    let parts = r["parts"].as_array().ok_or("没有章节")?;
    if parts.is_empty() || parts.len() > 4000 {
        return Err("章节数量需为 1 到 4000".into());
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
    for level in 0..3 {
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
    for k in old.keys() {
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
            key.clone()
        } else {
            added += 1;
            format!("{}_{}", id, store::key())
        };
        tx.execute("insert or replace into chapters(id,book,ord,title,source,checksum,body,plain) values(?,?,?,?,?,?,?,?)",params![cid,id,i,v[2],v[1],v[0],field(c,"body"),field(c,"text")])?;
    }
    tx.commit()?;
    Ok(
        json!({"id":id,"added":added,"modified":modified,"removed":old.len(),"preserved":parts.len()-added-modified}),
    )
}
