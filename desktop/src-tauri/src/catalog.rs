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
    let mut by_book: HashMap<String, Vec<V>> = HashMap::new();
    let mut chap_stmt = db.prepare("select book,id,title from chapters order by book,ord")?;
    let mut chap_rows = chap_stmt.query([])?;
    while let Some(row) = chap_rows.next()? {
        let book_id: String = row.get(0)?;
        by_book.entry(book_id).or_default().push(json!({
            "id": row.get::<_, String>(1)?,
            "title": row.get::<_, String>(2)?,
        }));
    }
    let mut list =
        db.prepare("select id,meta,source,stamp,cover,etag,selection from books order by rowid")?;
    let mut rows = list.query([])?;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        let mut book: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let cs = by_book.remove(&key).unwrap_or_default();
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

enum Matcher {
    Literal(String),
    AsciiCi {
        lower: Vec<u8>,
        has_fold_alias: bool,
        fallback: Option<regex::Regex>,
    },
    Unicode(regex::Regex),
}

impl Matcher {
    fn build(q: &str) -> Result<Self> {
        if q.chars()
            .all(|c| !c.is_ascii() && c.to_lowercase().eq(c.to_uppercase()))
        {
            return Ok(Self::Literal(q.to_string()));
        }
        if q.is_ascii() {
            let lower: Vec<u8> = q.bytes().map(|b| b.to_ascii_lowercase()).collect();
            let has_fold_alias = lower.iter().any(|&b| b == b'k' || b == b's');
            let fallback = if has_fold_alias {
                Some(
                    regex::RegexBuilder::new(&regex::escape(q))
                        .case_insensitive(true)
                        .build()?,
                )
            } else {
                None
            };
            return Ok(Self::AsciiCi {
                lower,
                has_fold_alias,
                fallback,
            });
        }
        Ok(Self::Unicode(
            regex::RegexBuilder::new(&regex::escape(q))
                .case_insensitive(true)
                .build()?,
        ))
    }

    fn for_each_match(&self, text: &str, mut on_match: impl FnMut(usize, usize)) {
        match self {
            Self::Literal(needle) => {
                for (start, matched) in text.match_indices(needle.as_str()) {
                    on_match(start, start + matched.len());
                }
            }
            Self::AsciiCi {
                lower,
                has_fold_alias,
                fallback,
            } => {
                if *has_fold_alias && (text.contains('\u{017f}') || text.contains('\u{212a}')) {
                    if let Some(re) = fallback {
                        for m in re.find_iter(text) {
                            on_match(m.start(), m.end());
                        }
                    }
                    return;
                }
                let bytes = text.as_bytes();
                let n = lower.len();
                if n == 0 || bytes.len() < n {
                    return;
                }
                let first_lo = lower[0];
                let first_hi = first_lo.to_ascii_uppercase();
                let limit = bytes.len() - n;
                let mut i = 0;
                while i <= limit {
                    let b = bytes[i];
                    if (b == first_lo || b == first_hi)
                        && bytes[i..i + n].eq_ignore_ascii_case(lower)
                    {
                        on_match(i, i + n);
                        i += n;
                    } else {
                        i += 1;
                    }
                }
            }
            Self::Unicode(re) => {
                for m in re.find_iter(text) {
                    on_match(m.start(), m.end());
                }
            }
        }
    }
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
    let matcher = Matcher::build(&q)?;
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
        matcher.for_each_match(text, |m_start, m_end| {
            if total >= offset && hits.len() < 60 {
                let start = text[..m_start]
                    .char_indices()
                    .rev()
                    .nth(31)
                    .map_or(0, |(i, _)| i);
                let end = text[m_end..]
                    .char_indices()
                    .nth(52)
                    .map_or(text.len(), |(i, _)| m_end + i);
                hits.push(json!({"id":id,"n":count,"snippet":&text[start..end]}));
            }
            total += 1;
            count += 1;
        });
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
    let mut books_stmt = db.prepare(
        "select id, coalesce(json_extract(meta, '$.archived'),0)=1 from books order by rowid",
    )?;
    let mut volumes = books_stmt.query([])?;
    let mut index = builtins.len();
    let mut selected_extra: Vec<(usize, String)> = Vec::new();
    while let Some(book) = volumes.next()? {
        let slug = book.get_ref(0)?.as_str()?;
        if !book.get::<_, bool>(1)? && selected(index, slug) {
            selected_extra.push((index, slug.to_string()));
        }
        index += 1;
    }
    if selected_extra.len() == 1 {
        let (vol, ref slug) = selected_extra[0];
        let mut sections = db.prepare("select id,plain from chapters where book=? order by ord")?;
        let mut rows = sections.query([slug.as_str()])?;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            count += scan(row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?);
        }
        if count > 0 {
            counts[vol.to_string()] = json!(count);
        }
    } else if !selected_extra.is_empty() {
        let vol_by_book: HashMap<&str, usize> = selected_extra
            .iter()
            .map(|(vol, slug)| (slug.as_str(), *vol))
            .collect();
        let mut counts_by_vol: HashMap<usize, usize> = HashMap::new();
        let mut sections = db.prepare(
            "select c.book,c.id,c.plain from chapters c join books b on b.id=c.book \
             where coalesce(json_extract(b.meta,'$.archived'),0)!=1 order by b.rowid,c.ord",
        )?;
        let mut rows = sections.query([])?;
        while let Some(row) = rows.next()? {
            let slug = row.get_ref(0)?.as_str()?;
            if let Some(&vol) = vol_by_book.get(slug) {
                let c = scan(row.get_ref(1)?.as_str()?, row.get_ref(2)?.as_str()?);
                if c > 0 {
                    *counts_by_vol.entry(vol).or_insert(0) += c;
                }
            }
        }
        for (vol, _) in &selected_extra {
            if let Some(&c) = counts_by_vol.get(vol) {
                counts[vol.to_string()] = json!(c);
            }
        }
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

    #[test]
    fn books_batch_preserves_order_and_empty_books() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "create table books(id text,meta text,source text,stamp text,cover text,etag text,selection text);
             create table chapters(id text,book text,ord integer,title text,plain text);
             insert into books(id,meta) values ('b1','{\"name\":\"一\"}'),('b2','{\"name\":\"空\"}'),('b3','{\"name\":\"三\"}');
             insert into chapters(id,book,ord,title,plain) values
               ('b1_2','b1',1,'二',''),('b1_1','b1',0,'一',''),('b3_1','b3',0,'甲','');",
        )?;
        let list = books(&db)?;
        let imported: Vec<_> = list.iter().skip(embedded().0.len()).collect();
        assert_eq!(imported.len(), 3);
        assert_eq!(imported[0]["slug"], "b1");
        assert_eq!(imported[0]["chapters"][0]["id"], "b1_1");
        assert_eq!(imported[0]["chapters"][1]["id"], "b1_2");
        assert_eq!(imported[1]["slug"], "b2");
        assert_eq!(imported[1]["chapters"], json!([]));
        assert_eq!(imported[2]["slug"], "b3");
        assert_eq!(imported[2]["chapters"][0]["id"], "b3_1");
        Ok(())
    }

    #[test]
    fn fast_search_paths_match_unicode_regex_on_all_edge_cases() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "create table books(id text,meta text);
             create table chapters(id text,book text,ord integer,plain text);
             insert into books values ('b1','{}'),('b_arch','{\"archived\":true}'),('b2','{}');",
        )?;
        let prefix = "😀".repeat(35);
        let suffix = "🌊".repeat(60);
        let emoji_text = format!("{prefix}实践{suffix}");
        let rows = [
            ("b1_1", "b1", 0, emoji_text.as_str()),
            ("b1_2", "b1", 1, "aaa 人人人 实践 道 Sample+7.[X]"),
            ("arch_1", "b_arch", 0, "实践 道 aaa Sample+7.[x]"),
            ("b2_1", "b2", 0, "道与实践 ſimple Kelvin sample+7.[x] ÉCOLE Straße"),
        ];
        for (id, book, ord, plain) in rows {
            db.execute(
                "insert into chapters values (?1,?2,?3,?4)",
                rusqlite::params![id, book, ord, plain],
            )?;
        }

        // Verify matcher tier selection directly.
        assert!(matches!(Matcher::build("实践")?, Matcher::Literal(_)));
        assert!(matches!(Matcher::build("道")?, Matcher::Literal(_)));
        assert!(matches!(Matcher::build("fIeLdLoG")?, Matcher::AsciiCi { .. }));
        assert!(matches!(Matcher::build("Sample+7.[x]")?, Matcher::AsciiCi { .. }));
        assert!(matches!(Matcher::build("école")?, Matcher::Unicode(_)));

        // Compare search() against an inline Unicode regex oracle across every edge case.
        let active_rows = [
            (5usize, "b1_1", emoji_text.as_str()),
            (5usize, "b1_2", "aaa 人人人 实践 道 Sample+7.[X]"),
            (7usize, "b2_1", "道与实践 ſimple Kelvin sample+7.[x] ÉCOLE Straße"),
        ];
        for q in [
            "道",
            "实践",
            "aa",
            "人人",
            "sample+7.[x]",
            "simple",
            "kelvin",
            "école",
            "STRASSE",
            "不存在的词",
        ] {
            let re = regex::RegexBuilder::new(&regex::escape(q))
                .case_insensitive(true)
                .build()?;
            let mut expected_total = 0usize;
            let mut expected_hits = Vec::new();
            let mut expected_counts = json!({});
            for &(vol, id, text) in &active_rows {
                let mut count = 0usize;
                for m in re.find_iter(text) {
                    if expected_hits.len() < 60 {
                        let start = text[..m.start()]
                            .char_indices()
                            .rev()
                            .nth(31)
                            .map_or(0, |(i, _)| i);
                        let end = text[m.end()..]
                            .char_indices()
                            .nth(52)
                            .map_or(text.len(), |(i, _)| m.end() + i);
                        expected_hits.push(json!({"id":id,"n":count,"snippet":&text[start..end]}));
                    }
                    expected_total += 1;
                    count += 1;
                }
                if count > 0 {
                    let key = vol.to_string();
                    let prev = expected_counts[&key].as_u64().unwrap_or(0) as usize;
                    expected_counts[key] = json!(prev + count);
                }
            }
            let actual = search(&db, &json!({"q": q, "books": ["b1", "b_arch", "b2"]}))?;
            assert_eq!(actual["total"], expected_total, "total mismatch for {q}");
            assert_eq!(actual["counts"], expected_counts, "counts mismatch for {q}");
            assert_eq!(actual["hits"], json!(expected_hits), "hits mismatch for {q}");
        }
        // Emoji boundary sanity check: exactly 32 prefix chars + "实践" + 52 suffix chars.
        let emoji_hit = search(&db, &json!({"q": "实践", "bookId": "b1"}))?;
        assert_eq!(
            emoji_hit["hits"][0]["snippet"],
            format!("{}{}{}", "😀".repeat(32), "实践", "🌊".repeat(52))
        );
        Ok(())
    }
}
