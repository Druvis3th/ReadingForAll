use crate::store::Result;
use rusqlite::Connection;
use serde_json::{json, Value as V};
use std::{collections::HashMap, sync::OnceLock};

type Catalog = (Vec<V>, HashMap<String, String>, HashMap<String, String>);
fn embedded() -> &'static Catalog {
    static DATA: OnceLock<Catalog> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../assets/catalog.json")).expect("catalog build")
    })
}
/// Lightweight identity records for the embedded five-volume library (no
/// chapter lists cloned). Used by Obsidian sync routing / link fallbacks.
pub fn base_books() -> Vec<V> {
    embedded()
        .0
        .iter()
        .map(|b| {
            json!({
                "slug": b["slug"],
                "name": b["name"],
                "series": b["series"],
                "archived": b["archived"],
            })
        })
        .collect()
}
pub fn books(db: &Connection) -> Result<Vec<V>> {
    let mut result = embedded().0.clone();
    let mut list =
        db.prepare("select id,meta,source,stamp,cover,etag,selection from books order by rowid")?;
    let mut rows = list.query([])?;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        let mut book: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let mut st = db.prepare("select id,title from chapters where book=?1 order by ord")?;
        let cs = st
            .query_map([&key], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        book["slug"] = json!(key);
        book["scope"] = json!(key);
        book["label"] = json!(book["series"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or(book["format"].as_str())
            .unwrap_or("图书"));
        book["chapters"] = json!(cs);
        book["repo"] = json!(row.get::<_, Option<String>>(2)?);
        book["stamp"] = json!(row.get::<_, Option<String>>(3)?);
        book["cover"] = json!(row.get::<_, Option<String>>(4)?);
        book["etag"] = json!(row.get::<_, Option<String>>(5)?);
        book["paths"] = serde_json::from_str(&row.get::<_, Option<String>>(6)?.unwrap_or_default())
            .unwrap_or(json!([]));
        result.push(book)
    }
    Ok(result)
}
pub fn chapters(db: &Connection, ids: &[V]) -> Result<V> {
    let mut output = json!({});
    let mut st = db.prepare("select body from chapters where id=?1")?;
    for id in ids.iter().filter_map(V::as_str) {
        if let Some(body) = embedded().1.get(id) {
            output[id] = json!(body)
        } else if let Some(row) = st.query([id])?.next()? {
            output[id] = json!(row.get::<_, String>(0)?)
        }
    }
    Ok(output)
}
pub fn search(db: &Connection, req: &V) -> Result<V> {
    let q = req["q"].as_str().unwrap_or("").trim().to_lowercase();
    let offset = req["offset"].as_u64().unwrap_or(0) as usize;
    let mut total = 0;
    let mut hits = vec![];
    let mut counts = json!({});
    let mut st = db.prepare("select plain from chapters where id=?1")?;
    if !q.is_empty() {
        for (idx, b) in books(db)?.iter().enumerate() {
            if b["archived"] == true
                || req["volume"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s != idx.to_string())
                || req["books"]
                    .as_array()
                    .is_some_and(|ids| !ids.contains(&b["slug"]))
            {
                continue;
            }
            let before = total;
            for c in b["chapters"].as_array().ok_or("章节目录缺失")? {
                if req["ids"]
                    .as_array()
                    .is_some_and(|ids| !ids.contains(&c["id"]))
                {
                    continue;
                }
                let id = c["id"].as_str().ok_or("章节缺少 ID")?;
                let external;
                let text = if let Some(t) = embedded().2.get(id) {
                    t
                } else {
                    external = st.query_row([id], |r| r.get::<_, String>(0))?;
                    &external
                };
                let lower = text.to_lowercase();
                for (n, (pos, _)) in lower.match_indices(&q).enumerate() {
                    if total >= offset && hits.len() < 60 {
                        let start = lower[..pos].chars().count().saturating_sub(32);
                        let snippet: String = text
                            .chars()
                            .skip(start)
                            .take(84 + q.chars().count())
                            .collect();
                        hits.push(json!({"id":id,"n":n,"snippet":snippet}));
                    }
                    total += 1;
                }
            }
            if total > before {
                counts[idx.to_string()] = json!(total - before)
            }
        }
    }
    Ok(json!({"total":total,"hits":hits,"counts":counts}))
}
