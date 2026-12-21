use crate::store::{self, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

pub fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn field<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn safe(s: &str) -> String {
    let t = s
        .chars()
        .map(|c| {
            if c.is_control() || "\\/:*?\"<>|[]#^".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    let out = t
        .trim_matches([' ', '.'])
        .chars()
        .take(56)
        .collect::<String>();
    if out.is_empty() {
        "未命名".into()
    } else {
        out
    }
}
fn read(p: &Path) -> Result<String> {
    Ok(fs::read_to_string(p)?
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n"))
}
fn checked(root: &Path, p: &Path) -> Result<()> {
    let rel = p.strip_prefix(root)?;
    let mut current = root.to_path_buf();
    for part in rel.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return Err("非法文件名".into());
        }
        current.push(part);
        if current.exists() && !current.canonicalize()?.starts_with(root.canonicalize()?) {
            return Err("知识库路径越界".into());
        }
    }
    Ok(())
}
fn write(root: &Path, p: &Path, old: Option<&str>, body: &str) -> Result<()> {
    checked(root, p)?;
    fs::create_dir_all(p.parent().ok_or("缺少目录")?)?;
    let tmp = p.with_extension(format!("{}.tmp", store::key()));
    fs::write(&tmp, body)?;
    if old.map(str::to_owned) != if p.exists() { Some(read(p)?) } else { None } {
        fs::remove_file(tmp)?;
        return Err("同步期间文件发生变化，请重试".into());
    }
    fs::rename(tmp, p)?;
    Ok(())
}
fn collect(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    for item in fs::read_dir(dir)? {
        let e = item?;
        if e.file_name().to_string_lossy().starts_with('.')
            || e.metadata()?.file_attributes() & 0x400 != 0
        {
            continue;
        }
        if e.file_type()?.is_dir() {
            collect(&e.path(), out)?
        } else if e
            .path()
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("md"))
        {
            out.push(e.path())
        }
    }
    Ok(())
}
const DIV: &str = "\n\n<!-- ism-context -->";
fn decode(s: &str) -> Option<(&str, &str, &str)> {
    let (id, rest) = s.strip_prefix("---\nism-id: ")?.split_once("\n---\n# ")?;
    let (name, rest) = rest.split_once("\n\n")?;
    let (text, _) = rest.split_once(DIV)?;
    Some((id, name, text))
}
fn default_path(x: &V) -> PathBuf {
    let title = safe(field(x, "title"));
    if x["kind"] == "concept" {
        PathBuf::from("03-概念词典").join(format!("{title}.md"))
    } else {
        PathBuf::from("02-阅读笔记").join(format!("{}-{:.8}.md", title, field(x, "id")))
    }
}
fn reference(path: &Path, x: &V) -> String {
    format!(
        "[[{}|{}]]",
        path.with_extension("").to_string_lossy().replace('\\', "/"),
        field(x, "title")
    )
}
fn encode(x: &V, docs: &HashMap<String, V>, paths: &HashMap<String, PathBuf>) -> String {
    let mut s = format!(
        "---\nism-id: {}\n---\n# {}\n\n{}{DIV}\n",
        field(x, "id"),
        field(x, "title").replace(['\r', '\n'], " "),
        field(x, "text")
    );
    if let Some(q) = x["quote"].as_str() {
        s += &format!("> {}\n\n", q.replace('\n', "\n> "))
    }
    if let Some(ch) = x["chapter"].as_str() {
        s += &format!(
            "[{}](http://127.0.0.1:8765/#{ch})\n\n",
            field(x, "chapterTitle")
        )
    }
    for l in x["links"].as_array().into_iter().flatten() {
        let k = field(l, "id");
        if let Some(y) = docs.get(k).filter(|v| v["deleted"] != true) {
            s += &format!(
                "{} {}\n\n",
                field(l, "type"),
                reference(paths.get(k).unwrap_or(&default_path(y)), y)
            )
        }
    }
    s
}
fn track(db: &Connection, k: &str, path: &Path, body: &str, x: &V) -> Result<()> {
    db.execute(
        "insert or replace into files(id,path,hash,rev) values(?1,?2,?3,?4)",
        params![k, path.to_string_lossy(), hash(body), x["rev"].as_i64()],
    )?;
    Ok(())
}
pub fn run(db: &mut Connection, root: &Path, decision: &V) -> Result<V> {
    fs::create_dir_all(root)?;
    let mut paths = HashMap::<String, PathBuf>::new();
    let mut files = vec![];
    collect(root, &mut files)?;
    files.sort();
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut docs = store::latest(&tx)?;
    let tracked = tx
        .prepare("select id,path,hash,rev from files")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (
                    PathBuf::from(r.get::<_, String>(1)?),
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ),
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let generated = tx
        .prepare("select path,hash from generated")?
        .query_map([], |r| {
            Ok((
                PathBuf::from(r.get::<_, String>(0)?),
                r.get::<_, String>(1)?,
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let mut issues = vec![];
    let mut conflicts = vec![];
    let mut duplicates = HashSet::new();
    let mut changed = 0;
    let layer = docs
        .values()
        .filter(|v| {
            v["kind"] == "layer"
                && v["deleted"] != true
                && v["locked"] != true
                && v["scope"].as_str().unwrap_or("ismism") == "ismism"
        })
        .min_by_key(|v| {
            (
                v["visible"] == false,
                v["order"].as_i64().unwrap_or(0),
                v["created"].as_u64(),
            )
        })
        .map(|v| v["id"].clone());
    let mut scanned = HashMap::new();
    let mut names = vec![];
    for p in files {
        let rel = p.strip_prefix(root)?.to_path_buf();
        if generated.contains_key(&rel) {
            continue;
        }
        let s = read(&p)?;
        if let Some((id, _, _)) = decode(&s) {
            if !docs.contains_key(id) {
                issues.push(format!("未知笔记，保留 {}", rel.display()));
                continue;
            }
            if paths.insert(id.to_owned(), rel.clone()).is_some() {
                duplicates.insert(id.to_owned());
                issues.push(format!("重复 ID，跳过 {}", rel.display()));
            }
            scanned.insert(id.to_string(), s);
            continue;
        }
        if s.contains("ism-id:") || tracked.values().any(|(path, _, _)| *path == rel) {
            issues.push(format!("格式异常，已保留 {}", rel.display()));
            continue;
        }
        let concept = rel.starts_with("03-概念词典");
        if !concept && !rel.starts_with("02-阅读笔记") && p.parent() != Some(root) {
            continue;
        }
        if !concept && layer.is_none() {
            issues.push("没有可写图层".into());
            continue;
        }
        let mut x = json!({"kind":if concept{"concept"}else{"note"},"title":p.file_stem().unwrap_or_default().to_string_lossy(),"text":s});
        if !concept {
            x["layer"] = json!(layer)
        }
        let id = store::add(&tx, &mut docs, x)?;
        paths.insert(id.clone(), rel.clone());
        let new = encode(&docs[&id], &docs, &paths);
        write(root, &p, Some(&s), &new)?;
        track(&tx, &id, &rel, &new, &docs[&id])?;
        scanned.insert(id.clone(), new);
        names.push(id);
        changed += 1;
    }
    let mut ids: Vec<_> = docs.keys().cloned().collect();
    ids.sort_by_key(|id| (docs[id]["created"].as_u64(), id.clone()));
    let mut groups = BTreeMap::<PathBuf, Vec<String>>::new();
    for p in generated.keys() {
        groups.entry(p.clone()).or_default();
    }
    groups.entry("首页.md".into()).or_default();
    groups.entry("05-待重新关联/待确认.md".into()).or_default();
    for id in ids {
        let mut x = docs[&id].clone();
        if !matches!(field(&x, "kind"), "note" | "concept") || duplicates.contains(&id) {
            continue;
        }
        let layer = docs.get(field(&x, "layer")).cloned().unwrap_or(V::Null);
        if layer["deleted"] == true && x["deleted"] != true {
            continue;
        }
        let prev = tracked.get(&id);
        let mut rel = paths
            .get(&id)
            .cloned()
            .or_else(|| prev.map(|v| v.0.clone()))
            .unwrap_or_else(|| default_path(&x));
        let old = scanned.get(&id).map(String::as_str);
        if old.is_none() && prev.is_none() && x["deleted"] == true {
            continue;
        }
        if old.is_none() && root.join(&rel).exists() {
            if prev.is_some() {
                continue;
            }
            rel = rel.with_file_name(format!("{}-{:.8}.md", safe(field(&x, "title")), id));
            if root.join(&rel).exists() {
                issues.push(format!("重名 {}", rel.display()));
                continue;
            }
        }
        let p = root.join(&rel);
        checked(root, &p)?;
        let moved = prev.is_some_and(|v| v.0 != rel);
        let dirty = prev.is_some_and(|v| Some(v.2) != x["rev"].as_i64());
        let external = match (prev, old) {
            (Some(t), Some(s)) => t.1 != hash(s),
            (Some(_), None) => true,
            (None, Some(_)) => !names.contains(&id),
            _ => false,
        };
        let mut paused = false;
        if external {
            let token = hash(format!(
                "{}:{:?}:{}",
                x["rev"],
                rel,
                old.unwrap_or_default()
            ));
            let (_, title, body) =
                old.and_then(decode)
                    .unwrap_or(("", field(&x, "title"), field(&x, "text")));
            let chosen = decision["id"] == id && decision["token"] == token;
            let context_changed = old.is_some_and(|s| {
                s.split_once(DIV).map(|a| a.1.trim())
                    != encode(&x, &docs, &paths)
                        .split_once(DIV)
                        .map(|a| a.1.trim())
            });
            if layer["locked"] == true {
                issues.push(format!("图层已锁定 {}", rel.display()));
                paused = true
            } else if !chosen
                && (dirty
                    || old.is_none()
                    || x["deleted"] == true
                    || prev.is_none()
                    || context_changed)
            {
                conflicts.push(json!({"id":id,"token":token,"path":rel,"title":title,"text":body,"deleted":old.is_none(),"contextChanged":context_changed}));
                paused = true
            } else if !chosen || decision["use"] != "local" {
                let merge = chosen && decision["use"] == "merge";
                let mut next = x.clone();
                next["title"] = if merge {
                    decision["title"].clone()
                } else {
                    json!(title)
                };
                next["text"] = if merge {
                    decision["text"].clone()
                } else {
                    json!(body)
                };
                next["deleted"] = json!(!merge && old.is_none());
                if next["deleted"] == true
                    || next["title"] != x["title"]
                    || next["text"] != x["text"]
                {
                    store::add(&tx, &mut docs, next)?;
                    x = docs[&id].clone();
                    names.push(id.clone());
                }
            }
        }
        if x["deleted"] == true {
            if paused {
                continue;
            }
            if let Some(old) = old {
                let dest = root.join(".trash").join(format!(
                    "{}-{}",
                    store::key(),
                    p.file_name().unwrap().to_string_lossy()
                ));
                checked(root, &dest)?;
                fs::create_dir_all(dest.parent().unwrap())?;
                if read(&p)? != old {
                    return Err("笔记正被编辑，请重试".into());
                }
                fs::rename(&p, dest)?;
                changed += 1;
            }
            tx.execute("delete from files where id=?1", [&id])?;
            continue;
        }
        if !paused && (dirty || external || moved || prev.is_none()) {
            let new = encode(&x, &docs, &paths);
            if old != Some(&new) {
                write(root, &p, old, &new)?;
                changed += 1
            }
            track(&tx, &id, &rel, &new, &x)?;
        }
        paths.insert(id.clone(), rel.clone());
        let link = reference(&rel, &x);
        groups
            .entry("首页.md".into())
            .or_default()
            .push(link.clone());
        if let Some(ch) = x["chapter"].as_str() {
            let path = format!(
                "01-原文摘录/{}/{}-{}.md",
                safe(field(&x, "book")),
                safe(field(&x, "chapterTitle")),
                safe(ch)
            );
            groups.entry(path.into()).or_default().push(format!(
                "{}\n\n> {}",
                link,
                field(&x, "quote").replace('\n', "\n> ")
            ));
        }
        let tags = field(&x, "text")
            .split_whitespace()
            .filter_map(|v| v.strip_prefix('#'))
            .map(|s| {
                s.chars()
                    .take_while(|c| c.is_alphanumeric() || "_- /".contains(*c))
                    .collect::<String>()
            })
            .collect::<HashSet<_>>();
        for tag in tags.into_iter().filter(|s| !s.is_empty()) {
            groups
                .entry(format!("04-标签索引/{}.md", safe(&tag)).into())
                .or_default()
                .push(link.clone())
        }
        if x["pending"] == true {
            groups
                .entry("05-待重新关联/待确认.md".into())
                .or_default()
                .push(link)
        }
    }
    for id in names {
        let text = field(&docs[&id], "text").to_string();
        for part in text.split("[[").skip(1) {
            if let Some((n, _)) = part.split_once("]]") {
                let n = n.split('|').next().unwrap_or("");
                if !n.is_empty()
                    && !docs
                        .values()
                        .any(|x| x["kind"] == "concept" && x["title"] == n)
                {
                    store::add(
                        &tx,
                        &mut docs,
                        json!({"kind":"concept","title":n,"text":""}),
                    )?;
                }
            }
        }
    }
    for (rel, links) in groups {
        let path = root.join(&rel);
        checked(root, &path)?;
        let body = format!(
            "# {}\n\n{}\n",
            path.file_stem().unwrap().to_string_lossy(),
            links.join("\n\n")
        );
        let old = if path.exists() {
            Some(read(&path)?)
        } else {
            None
        };
        if old.as_ref() == Some(&body) {
            continue;
        }
        if old
            .as_ref()
            .is_some_and(|v| generated.get(&rel) != Some(&hash(v)))
        {
            issues.push(format!("索引已修改，保留 {}", rel.display()));
            continue;
        }
        write(root, &path, old.as_deref(), &body)?;
        tx.execute(
            "insert or replace into generated values(?1,?2)",
            params![rel.to_string_lossy(), hash(body)],
        )?;
        changed += 1
    }
    tx.commit()?;
    Ok(json!({"changed":changed,"conflicts":conflicts,"issues":issues,"at":store::now()}))
}
