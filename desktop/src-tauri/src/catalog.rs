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
    let q: String = req["q"]
        .as_str()
        .unwrap_or("")
        .trim()
        .chars()
        .take(160)
        .collect();
    let offset = req["offset"].as_u64().unwrap_or(0) as usize;
    let (mut total, mut hits, mut counts) = (0usize, vec![], json!({}));
    if q.is_empty() {
        return Ok(json!({"total":total,"hits":hits,"counts":counts}));
    }
    // Search the original text so case folding cannot move snippet boundaries.
    let pattern = regex::RegexBuilder::new(&regex::escape(&q))
        .case_insensitive(true)
        .build()?;
    let filter = |key: &str| {
        req[key].as_array().map(|ids| {
            ids.iter()
                .filter_map(V::as_str)
                .collect::<std::collections::HashSet<_>>()
        })
    };
    let allowed_books = filter("books");
    let allowed_chapters = filter("ids");
    let selected = |index: usize, slug: &str| {
        !req["bookId"]
            .as_str()
            .is_some_and(|id| !id.is_empty() && id != slug)
            && !req["volume"]
                .as_str()
                .is_some_and(|v| !v.is_empty() && v != index.to_string())
            && allowed_books.as_ref().is_none_or(|ids| ids.contains(slug))
    };
    let mut scan = |id: &str, text: &str| -> usize {
        if allowed_chapters
            .as_ref()
            .is_some_and(|ids| !ids.contains(id))
        {
            return 0;
        }
        let mut count = 0;
        for m in pattern.find_iter(text) {
            if total >= offset && hits.len() < 60 {
                let start = text[..m.start()]
                    .char_indices()
                    .rev()
                    .nth(31)
                    .map_or(0, |(i, _)| i);
                let end = text[m.end()..]
                    .char_indices()
                    .nth(52)
                    .map_or(text.len(), |(i, _)| m.end() + i);
                hits.push(json!({"id":id,"n":count,"snippet":&text[start..end]}));
            }
            total += 1;
            count += 1;
        }
        count
    };
    let (builtins, _, texts) = embedded();
    for (index, book) in builtins.iter().enumerate() {
        if book["archived"] == true || !selected(index, book["slug"].as_str().unwrap_or_default()) {
            continue;
        }
        let mut count = 0;
        for chapter in book["chapters"].as_array().ok_or("章节目录缺失")? {
            let id = chapter["id"].as_str().ok_or("章节缺少 ID")?;
            if let Some(text) = texts.get(id) {
                count += scan(id, text);
            }
        }
        if count > 0 {
            counts[index.to_string()] = json!(count);
        }
    }
    // Don't load covers, PDF metadata and chapter menus to answer a search.
    // Retain the original volume numbers, including positions of archived books.
    let mut books = db.prepare(
        "select id, coalesce(json_extract(meta, '$.archived'),0)=1 from books order by rowid",
    )?;
    let mut sections = db.prepare("select id,plain from chapters where book=? order by ord")?;
    let mut volumes = books.query([])?;
    let mut index = builtins.len();
    while let Some(book) = volumes.next()? {
        let slug = book.get_ref(0)?.as_str()?;
        if !book.get::<_, bool>(1)? && selected(index, slug) {
            let mut rows = sections.query([slug])?;
            let mut count = 0;
            while let Some(row) = rows.next()? {
                count += scan(row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?);
            }
            if count > 0 {
                counts[index.to_string()] = json!(count);
            }
        }
        index += 1;
    }
    Ok(json!({"total":total,"hits":hits,"counts":counts}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_search_keeps_positions_offsets_and_book_filters() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("create table books(id text,meta text);
          create table chapters(id text, book text, ord integer,plain text);
          insert into books values ('a','{}'),('hidden','{\"archived\":true}'),('c','{}');
          insert into chapters values ('a2','a',1,'标+记 市集 标+记'),('hidden1','hidden',0,'标+记'),
            ('c1','c',0,'标+记'),('c2','c',1,'全文匹配应忽略大小写。MIXED-case 结尾');")?;
        let text = format!("序🙂标+记{}", "中文".repeat(40));
        db.execute("insert into chapters values ('a1','a',0,?)", [&text])?;
        let out = search(&db, &json!({"q":"标+记","books":["a","hidden","c"]}))?;
        assert_eq!(out["total"], 4);
        assert_eq!(out["counts"], json!({"5":3,"7":1}));
        assert_eq!(
            out["hits"][0],
            json!({"id":"a1","n":0,"snippet":text.chars().take(57).collect::<String>()})
        );
        let second = search(&db, &json!({"q":"标+记","offset":2,"bookId":"a"}))?;
        assert_eq!(second["total"], 3);
        assert_eq!(
            second["hits"],
            json!([{"id":"a2","n":1,"snippet":"标+记 市集 标+记"}])
        );
        let mixed = search(&db, &json!({"q":"mixed-CASE","volume":"7","ids":["c2"]}))?;
        assert_eq!(mixed["total"], 1);
        assert_eq!(mixed["hits"][0]["id"], "c2");
        Ok(())
    }
}
